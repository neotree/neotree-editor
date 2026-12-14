import { and, eq, inArray, isNull, or } from 'drizzle-orm';

import logger from '@/lib/logger';
import db from '@/databases/pg/drizzle';
import type { DbOrTransaction } from '@/databases/pg/db-client';
import { diagnoses, diagnosesDrafts, pendingDeletion, scriptsDrafts, } from '@/databases/pg/schema';
import socket from '@/lib/socket';
import { assertDraftOwner } from "@/lib/server/draft-owner";
import { queueContentWrite } from "@/lib/server/content-write-lock";

export type DeleteDiagnosesData = {
    diagnosesIds?: string[];
    scriptsIds?: string[];
    broadcastAction?: boolean;
    confirmDeleteAll?: boolean;
    userId?: string | null;
    draftOrigin?: "editor" | "data_key_sync" | "import" | "other";
    client?: DbOrTransaction;
};

export type DeleteDiagnosesResponse = { 
    success: boolean; 
    errors?: string[]; 
};

export async function _deleteAllDiagnosesDrafts(opts?: {
    userId?: string | null;
}): Promise<boolean> {
    try {
        await db.delete(diagnosesDrafts).where(!opts?.userId ? undefined : eq(diagnosesDrafts.createdByUserId, opts.userId));
        return true;
    } catch(e: any) {
        throw e;
    }
}

async function _deleteDiagnosesNow(
    { 
        diagnosesIds = [], 
        scriptsIds = [], 
        confirmDeleteAll,
        broadcastAction,
        userId,
        draftOrigin = "editor",
        client,
    }: DeleteDiagnosesData,
) {
    const response: DeleteDiagnosesResponse = { success: false, };
    const executor = client || db;

    try {
        // nobody could see, publish or discard a draft without an owner
        await assertDraftOwner(userId);
        const shouldConfirmDeleteAll = !scriptsIds.length && !diagnosesIds.length && !confirmDeleteAll;
        if (shouldConfirmDeleteAll) throw new Error('You&apos;re about to delete all the diagnoses, please confirm this action!');

        // delete drafts
        await executor.delete(diagnosesDrafts).where(and(
            !diagnosesIds.length ? undefined : inArray(diagnosesDrafts.diagnosisDraftId, diagnosesIds),
            !scriptsIds.length ? undefined : or(
                inArray(diagnosesDrafts.scriptId, scriptsIds),
                inArray(diagnosesDrafts.scriptDraftId, scriptsIds)
            ),
        ));

        // insert config keys into pendingDeletion, we'll delete them when data is published
        const diagnosesArr = await executor
            .select({
                diagnosisId: diagnoses.diagnosisId,
                diagnosisScriptId: diagnoses.scriptId,
                scriptDraftId: scriptsDrafts.scriptDraftId,
                pendingDeletion: pendingDeletion,
            })
            .from(diagnoses)
            .leftJoin(pendingDeletion, eq(pendingDeletion.diagnosisId, diagnoses.diagnosisId))
            .leftJoin(scriptsDrafts, eq(scriptsDrafts.scriptId, diagnoses.scriptId))
            .where(and(
                isNull(diagnoses.deletedAt),
                isNull(pendingDeletion),
                !diagnosesIds.length ? undefined : inArray(diagnoses.diagnosisId, diagnosesIds),
                !scriptsIds.length ? undefined : inArray(diagnoses.scriptId, scriptsIds),
            ));

        const pendingDeletionInsertData = diagnosesArr.map(s => ({
            ...s,
            draftOrigin,
            createdByUserId: userId,
        }));
        
        if (pendingDeletionInsertData.length) await executor.insert(pendingDeletion).values(pendingDeletionInsertData);

        response.success = true;
    } catch(e: any) {
        response.success = false;
        response.errors = [e.message];
        logger.error('_deleteDiagnoses ERROR', e.message);
    } finally {
        if (!response?.errors?.length && broadcastAction) socket.emit('data_changed', 'delete_diagnoses');
        return response;
    }
}

/** Queued behind this editor's other content writers (lib/server/content-write-lock.ts), unless inside a caller's transaction. */
export async function _deleteDiagnoses(...args: Parameters<typeof _deleteDiagnosesNow>): ReturnType<typeof _deleteDiagnosesNow> {
    return queueContentWrite('a diagnosis deletion', args[0] as any, async () => {
        // A linked script's CDS-suggested list is kept identical to its linked lists (NEOAPP-1606).
        const { withLinkedOptionListSync, cdsMemberPicker } = await import('@/databases/mutations/linked-option-lists');
        // only the linked lists of the scripts these rows belong to (deleting a whole script deletes the script
        // first, so its lists read as gone and nothing is synced)
        const pick = cdsMemberPicker('cds_diagnoses', {
            scriptIds: args[0].scriptsIds || [],
            rowIds: args[0].diagnosesIds || [],
            unknownRows: !args[0].scriptsIds?.length && !args[0].diagnosesIds?.length,
            client: args[0].client,
        });
        return withLinkedOptionListSync({
            draftOrigin: args[0].draftOrigin,
            userId: args[0].userId || undefined,
            client: args[0].client,
            pick,
        }, () => _deleteDiagnosesNow(...args));
    });
}
