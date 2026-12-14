import { NextRequest, NextResponse } from "next/server";

import { isAuthenticated } from "@/app/actions/is-authenticated";
import { copyScripts } from "@/app/actions/scripts";
import { startOrJoinImportJob, buildImportContentKey, buildImportLogicalKey, IMPORT_JOB_EXPORT_STOPPED_MESSAGE, IMPORT_JOB_MAX_DURATION_MS } from "@/lib/import-jobs";
import logger from "@/lib/logger";

export async function POST(req: NextRequest) {
    try {
        const isAuthorised = await isAuthenticated();

        if (!isAuthorised.yes) return NextResponse.json({ errors: ['Unauthorised'], });

        const body = await req.json();

        const requestKey: string = body.requestKey || isAuthorised.user?.userId || '';
        if (!requestKey) return NextResponse.json({ errors: ['Missing requestKey'], });

        // Imports can take several minutes for large scripts (many DB writes +
        // remote file downloads). Rather than holding this request open the
        // whole time (which is what was hitting nginx's proxy_read_timeout),
        // kick the import off in the background and respond immediately; the
        // frontend gets the actual result over the socket channel already
        // used for progress (see lib/import-jobs.ts / lib/in-progress.ts).
        //
        // startOrJoinImportJob also makes retried/duplicated requests for the
        // same logical import (same user+site+scripts+overwrite target)
        // idempotent: a duplicate while one is already running joins the
        // in-flight job instead of starting a second import.
        const keyParams = {
            requestKey,
            userId: isAuthorised.user?.userId,
            fromRemoteSiteId: body.fromRemoteSiteId,
            toRemoteSiteId: body.toRemoteSiteId,
            scriptsIds: body.scriptsIds,
            overWriteScriptWithId: body.overWriteScriptWithId,
            overwriteDataKeys: !!body.overwriteDataKeys,
            overwriteDrugsLibraryItems: !!body.overwriteDrugsLibraryItems,
            dryRun: !!body.dryRun,
            confirmSourceMismatch: !!body.confirmSourceMismatch,
            keepTargetOnly: body.keepTargetOnly !== false,
            lowerConfidentiality: Array.isArray(body.lowerConfidentiality) ? body.lowerConfidentiality.map(String) : [],
            removeTargetOnlyOptions: Array.isArray(body.removeTargetOnlyOptions) ? body.removeTargetOnlyOptions.map(String) : [],
        };
        const { resume, ...copyParams } = body;
        const job = startOrJoinImportJob({
            requestKey,
            logicalKey: buildImportLogicalKey(keyParams),
            // polls ask for a job already started; they never start one
            resume: !!resume,
            contentKey: buildImportContentKey(keyParams),
            // an export runs on the other editor, which is not rolled back if this job is stopped
            stoppedMessage: body.toRemoteSiteId ? IMPORT_JOB_EXPORT_STOPPED_MESSAGE(IMPORT_JOB_MAX_DURATION_MS) : undefined,
            run: () => copyScripts({ ...copyParams, requestKey, }),
        });

        if (job.status === 'pending') {
            return NextResponse.json({ success: true, started: true, requestKey, });
        }

        return NextResponse.json(job.result);
    } catch(e: any) {
        logger.log('/api/scripts/copy', e);
        return NextResponse.json({ errors: [e.message], });
    }
}
