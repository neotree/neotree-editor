import { and, eq, inArray, isNull, or } from 'drizzle-orm';

import logger from '@/lib/logger';
import db from '@/databases/pg/drizzle';
import type { DbOrTransaction } from '@/databases/pg/db-client';
import { problems, problemsDrafts, pendingDeletion, scriptsDrafts, } from '@/databases/pg/schema';
import socket from '@/lib/socket';
import { assertDraftOwner } from "@/lib/server/draft-owner";
import { queueContentWrite } from "@/lib/server/content-write-lock";

export type DeleteProblemsData = {
    problemsIds?: string[];
    scriptsIds?: string[];
    broadcastAction?: boolean;
    confirmDeleteAll?: boolean;
    userId?: string | null;
    draftOrigin?: "editor" | "data_key_sync" | "import" | "other";
    client?: DbOrTransaction;
};

export type DeleteProblemsResponse = { 
    success: boolean; 
    errors?: string[]; 
};

export async function _deleteAllProblemsDrafts(opts?: {
    userId?: string | null;
}): Promise<boolean> {
    try {
        await db.delete(problemsDrafts).where(!opts?.userId ? undefined : eq(problemsDrafts.createdByUserId, opts.userId));
        return true;
    } catch(e: any) {
        throw e;
    }
}

async function _deleteProblemsNow(
    { 
        problemsIds = [], 
        scriptsIds = [], 
        confirmDeleteAll,
        broadcastAction,
        userId,
        draftOrigin = "editor",
        client,
    }: DeleteProblemsData,
) {
    const response: DeleteProblemsResponse = { success: false, };
    const executor = client || db;

    try {
        // nobody could see, publish or discard a draft without an owner
        await assertDraftOwner(userId);
        const shouldConfirmDeleteAll = !scriptsIds.length && !problemsIds.length && !confirmDeleteAll;
        if (shouldConfirmDeleteAll) throw new Error('You&apos;re about to delete all the problems, please confirm this action!');

        // delete drafts
        await executor.delete(problemsDrafts).where(and(
            !problemsIds.length ? undefined : inArray(problemsDrafts.problemDraftId, problemsIds),
            !scriptsIds.length ? undefined : or(
                inArray(problemsDrafts.scriptId, scriptsIds),
                inArray(problemsDrafts.scriptDraftId, scriptsIds)
            ),
        ));

        // insert config keys into pendingDeletion, we'll delete them when data is published
        const problemsArr = await executor
            .select({
                problemId: problems.problemId,
                problemScriptId: problems.scriptId,
                scriptDraftId: scriptsDrafts.scriptDraftId,
                pendingDeletion: pendingDeletion,
            })
            .from(problems)
            .leftJoin(pendingDeletion, eq(pendingDeletion.problemId, problems.problemId))
            .leftJoin(scriptsDrafts, eq(scriptsDrafts.scriptId, problems.scriptId))
            .where(and(
                isNull(problems.deletedAt),
                isNull(pendingDeletion),
                !problemsIds.length ? undefined : inArray(problems.problemId, problemsIds),
                !scriptsIds.length ? undefined : inArray(problems.scriptId, scriptsIds),
            ));

        const pendingDeletionInsertData = problemsArr.map(s => ({
            ...s,
            draftOrigin,
            createdByUserId: userId,
        }));
        
        if (pendingDeletionInsertData.length) await executor.insert(pendingDeletion).values(pendingDeletionInsertData);

        response.success = true;
    } catch(e: any) {
        response.success = false;
        response.errors = [e.message];
        logger.error('_deleteProblems ERROR', e.message);
    } finally {
        if (!response?.errors?.length && broadcastAction) socket.emit('data_changed', 'delete_problems');
        return response;
    }
}

/** Queued behind this editor's other content writers (lib/server/content-write-lock.ts), unless inside a caller's transaction. */
export async function _deleteProblems(...args: Parameters<typeof _deleteProblemsNow>): ReturnType<typeof _deleteProblemsNow> {
    return queueContentWrite('a problem deletion', args[0] as any, async () => {
        // A linked script's CDS-suggested list is kept identical to its linked lists (NEOAPP-1606).
        const { withLinkedOptionListSync, cdsMemberPicker } = await import('@/databases/mutations/linked-option-lists');
        // only the linked lists of the scripts these rows belong to (deleting a whole script deletes the script
        // first, so its lists read as gone and nothing is synced)
        const pick = cdsMemberPicker('cds_problems', {
            scriptIds: args[0].scriptsIds || [],
            rowIds: args[0].problemsIds || [],
            unknownRows: !args[0].scriptsIds?.length && !args[0].problemsIds?.length,
            client: args[0].client,
        });
        return withLinkedOptionListSync({
            draftOrigin: args[0].draftOrigin,
            userId: args[0].userId || undefined,
            client: args[0].client,
            pick,
        }, () => _deleteProblemsNow(...args));
    });
}
