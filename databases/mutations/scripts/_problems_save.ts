import { desc, eq, Query } from 'drizzle-orm';
import * as uuid from 'uuid';

import logger from '@/lib/logger';
import db from '@/databases/pg/drizzle';
import type { DbOrTransaction } from '@/databases/pg/db-client';
import { problems, problemsDrafts, scripts, scriptsDrafts } from '@/databases/pg/schema';
import socket from '@/lib/socket';
import { ProblemType } from '../../queries/scripts/_problems_get';
import { removeHexCharacters } from '../../utils'
import type { DraftOrigin } from './_screens_save';
import { assertDraftOwner } from "@/lib/server/draft-owner";
import { queueContentWrite } from "@/lib/server/content-write-lock";
import { throwIfImportCancelled } from "@/lib/server/import-cancellation";
import { describeError } from '@/lib/server/db-errors';

export type SaveProblemsData = Partial<ProblemType> & {
    /** The revision the editor loaded (see lib/entity-revision.ts); checked by the save action. */
    baseRevision?: string;
};

export type SaveProblemsResponse = { 
    success: boolean; 
    errors?: string[]; 
};

async function _saveProblemsNow({ data, broadcastAction, syncSilently, userId, client, draftOrigin: requestedDraftOrigin = "editor" }: {
    data: SaveProblemsData[],
    broadcastAction?: boolean;
    userId?: string;
    syncSilently?: boolean;
    client?: DbOrTransaction;
    draftOrigin?: DraftOrigin;
}) {
    const response: SaveProblemsResponse = { success: false, };
    data = removeHexCharacters(data)
    const errors = [];
    let sqlInfo: { [key: string]: Query; } = {};
    const executor = client || db;

    try {
        // nobody could see, publish or discard a draft without an owner
        await assertDraftOwner(userId);
        let index = 0;
        for (const { problemId: itemProblemId, baseRevision: _baseRevision, revision: _revision, ...item } of data) {
            // an import stopped by its watchdog (outside the per-item catch, so it ends the save)
            throwIfImportCancelled();
            try {
                index++;

                const problemId = itemProblemId || uuid.v4();

                if (!errors.length) {
                    const getProblemDraftQuery = executor.query.problemsDrafts.findFirst({
                        where: eq(problemsDrafts.problemDraftId, problemId),
                    });

                    sqlInfo[`${problemId} - getProblemDraftQuery`] = getProblemDraftQuery.toSQL();

                    const draft = !itemProblemId ? null : await getProblemDraftQuery.execute();

                    const getPublishedProblemQuery = executor.query.problems.findFirst({
                        where: eq(problems.problemId, problemId),
                    });

                    sqlInfo[`${problemId} - getPublishedProblemQuery`] = getPublishedProblemQuery.toSQL();

                    const published = (draft || !itemProblemId) ? null : await getPublishedProblemQuery.execute();

                    if (draft) {
                        const data = {
                            ...draft.data,
                            ...item,
                        } as typeof draft.data;
                        
                        const persistedDraftOrigin = requestedDraftOrigin;
                        const q = executor
                            .update(problemsDrafts)
                            .set({
                                data,
                                position: data.position,
                                draftOrigin: persistedDraftOrigin,
                                // an ownerless draft is taken over by whoever edits it next (see _screens_save)
                                ...(!draft.createdByUserId && userId ? { createdByUserId: userId } : {}),
                            }).where(eq(problemsDrafts.problemDraftId, problemId));

                        sqlInfo[`${problemId} - updateProblemDraft`] = q.toSQL();

                        await q.execute();
                    } else {
                        let position = item.position || published?.position;
                        if (!position) {
                            const problem = await executor.query.problems.findFirst({
                                columns: { position: true, },
                                orderBy: desc(problems.position),
                            });

                            const problemDraft = await executor.query.problemsDrafts.findFirst({
                                columns: { position: true, },
                                orderBy: desc(problemsDrafts.position),
                            });

                            position = Math.max(0, problem?.position || 0, problemDraft?.position || 0) + 1;
                        }

                        const data = {
                            ...published,
                            ...item,
                            problemId,
                            version: published?.version ? (published.version + 1) : 1,
                            position,
                        } as typeof problemsDrafts.$inferInsert['data'];

                        if (data.scriptId) {
                            const scriptDraft = await executor.query.scriptsDrafts.findFirst({
                                where: eq(scriptsDrafts.scriptDraftId, data.scriptId),
                                columns: { scriptDraftId: true, },
                            });

                            const publishedScript = await executor.query.scripts.findFirst({
                                where: eq(scripts.scriptId, data.scriptId),
                                columns: { scriptId: true, },
                            });

                            if (scriptDraft || publishedScript) {
                                const q = executor.insert(problemsDrafts).values({
                                    data,
                                    scriptId: publishedScript?.scriptId,
                                    scriptDraftId: scriptDraft?.scriptDraftId,
                                    problemDraftId: problemId,
                                    position: data.position,
                                    problemId: published?.problemId,
                                    createdByUserId: userId,
                                    draftOrigin: requestedDraftOrigin,
                                });

                                sqlInfo[`${problemId} - createProblemDraft`] = q.toSQL();

                                await q.execute();
                            } else {
                                errors.push(`Could not save problem ${index}: ${data.name}, because script was not found`);
                            }
                        } else {
                            errors.push(`Could not save problem ${index}: ${data.name}, because scriptId was not specified`);
                        }
                    }
                }
            } catch(e: any) {
                errors.push(describeError(e));
                logger.error('saveProblem SQL (FAILED)', JSON.stringify(sqlInfo));
            }
        }

        if (errors.length) {
            response.errors = errors;
        } else {
            response.success = true;
        }
    } catch(e: any) {
        response.success = false;
        response.errors = [e.message];
        logger.error('_saveProblems ERROR', e.message);
    } finally {
        if (!response?.errors?.length && broadcastAction && !syncSilently) socket.emit('data_changed', 'save_problems');
        return response;
    }
}

/** Queued behind this editor's other content writers (lib/server/content-write-lock.ts), unless inside a caller's transaction. */
export async function _saveProblems(...args: Parameters<typeof _saveProblemsNow>): ReturnType<typeof _saveProblemsNow> {
    return queueContentWrite('a problem save', args[0] as any, async () => {
        // A linked script's CDS-suggested list is kept identical to its linked lists (NEOAPP-1606).
        const { withLinkedOptionListSync, cdsMemberPicker } = await import('@/databases/mutations/linked-option-lists');
        // only the linked lists of the scripts these rows belong to
        const rows = args[0].data || [];
        const pick = cdsMemberPicker('cds_problems', {
            scriptIds: rows.map((row) => row.scriptId),
            rowIds: rows.filter((row) => !row.scriptId && row.problemId).map((row) => `${row.problemId}`),
            unknownRows: rows.some((row) => !row.scriptId && !row.problemId),
            client: args[0].client,
        });
        return withLinkedOptionListSync({
            draftOrigin: args[0].draftOrigin,
            userId: args[0].userId || undefined,
            client: args[0].client,
            pick,
        }, () => _saveProblemsNow(...args));
    });
}
