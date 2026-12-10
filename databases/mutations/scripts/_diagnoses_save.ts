import { desc, eq, inArray, Query } from 'drizzle-orm';
import * as uuid from 'uuid';

import logger from '@/lib/logger';
import db from '@/databases/pg/drizzle';
import type { DbOrTransaction } from '@/databases/pg/db-client';
import { diagnoses, diagnosesDrafts, scripts, scriptsDrafts } from '@/databases/pg/schema';
import socket from '@/lib/socket';
import { DiagnosisType } from '../../queries/scripts/_diagnoses_get';
import { removeHexCharacters } from '../../utils'
import type { DraftOrigin } from './_screens_save';
import { assertDraftOwner } from "@/lib/server/draft-owner";
import { queueContentWrite } from "@/lib/server/content-write-lock";
import { throwIfImportCancelled } from "@/lib/server/import-cancellation";
import { describeError } from '@/lib/server/db-errors';

export type SaveDiagnosesData = Partial<DiagnosisType> & {
    /** The revision the editor loaded (see lib/entity-revision.ts); checked by the save action. */
    baseRevision?: string;
};

export type SaveDiagnosesResponse = { 
    success: boolean; 
    errors?: string[]; 
};

async function resolveScriptReference(
    executor: DbOrTransaction,
    scriptId: string,
) {
    /**
     * Resolve against the merged entity state, not only the incoming payload.
     * Partial saves can omit scriptId in the request while the final merged
     * diagnosis still legitimately belongs to a script.
     */
    const scriptDraft = await executor.query.scriptsDrafts.findFirst({
        where: eq(scriptsDrafts.scriptDraftId, scriptId),
        columns: { scriptDraftId: true, },
    });

    const publishedScript = await executor.query.scripts.findFirst({
        where: eq(scripts.scriptId, scriptId),
        columns: { scriptId: true, },
    });

    return {
        scriptDraftId: scriptDraft?.scriptDraftId,
        scriptId: publishedScript?.scriptId,
    };
}

async function _saveDiagnosesNow({ data, broadcastAction, syncSilently, userId, client, draftOrigin: requestedDraftOrigin = "editor" }: {
    data: SaveDiagnosesData[],
    broadcastAction?: boolean;
    userId?: string;
    syncSilently?: boolean;
    client?: DbOrTransaction;
    draftOrigin?: DraftOrigin;
}) {
    const response: SaveDiagnosesResponse = { success: false, };
    data = removeHexCharacters(data)
    const errors = [];
    let sqlInfo: { [key: string]: Query; } = {};
    const executor = client || db;

    try {
        // nobody could see, publish or discard a draft without an owner
        await assertDraftOwner(userId);
        let index = 0;
        for (const { diagnosisId: itemDiagnosisId, baseRevision: _baseRevision, revision: _revision, ...item } of data) {
            // an import stopped by its watchdog (outside the per-item catch, so it ends the save)
            throwIfImportCancelled();
            try {
                index++;

                const diagnosisId = itemDiagnosisId || uuid.v4();

                if (!errors.length) {
                    const draft = !itemDiagnosisId ? null : await executor.query.diagnosesDrafts.findFirst({
                        where: eq(diagnosesDrafts.diagnosisDraftId, diagnosisId),
                    });

                    const published = (draft || !itemDiagnosisId) ? null : await executor.query.diagnoses.findFirst({
                        where: eq(diagnoses.diagnosisId, diagnosisId),
                    });

                    if (draft) {
                        const data = {
                            ...draft.data,
                            ...item,
                        } as typeof draft.data;
                        
                        const persistedDraftOrigin = requestedDraftOrigin;
                        const q = executor
                            .update(diagnosesDrafts)
                            .set({
                                data,
                                position: data.position,
                                draftOrigin: persistedDraftOrigin,
                                // an ownerless draft is taken over by whoever edits it next (see _screens_save)
                                ...(!draft.createdByUserId && userId ? { createdByUserId: userId } : {}),
                            }).where(eq(diagnosesDrafts.diagnosisDraftId, diagnosisId));

                        sqlInfo[`${diagnosisId} - updateDiagnosisDraft`] = q.toSQL();

                        await q.execute();
                    } else {
                        let position = item.position || published?.position;
                        if (!position) {
                            const diagnosis = await executor.query.diagnoses.findFirst({
                                columns: { position: true, },
                                orderBy: desc(diagnoses.position),
                            });

                            const diagnosisDraft = await executor.query.diagnosesDrafts.findFirst({
                                columns: { position: true, },
                                orderBy: desc(diagnosesDrafts.position),
                            });

                            position = Math.max(0, diagnosis?.position || 0, diagnosisDraft?.position || 0) + 1;
                        }

                        const data = {
                            ...published,
                            ...item,
                            diagnosisId,
                            version: published?.version ? (published.version + 1) : 1,
                            position,
                        } as typeof diagnosesDrafts.$inferInsert['data'];

                        if (data.scriptId) {
                            const { scriptDraftId, scriptId } = await resolveScriptReference(executor, data.scriptId);

                            if (scriptDraftId || scriptId) {
                                const q = executor.insert(diagnosesDrafts).values({
                                    data,
                                    scriptId,
                                    scriptDraftId,
                                    diagnosisDraftId: diagnosisId,
                                    position: data.position,
                                    diagnosisId: published?.diagnosisId,
                                    createdByUserId: userId,
                                    draftOrigin: requestedDraftOrigin,
                                });

                                sqlInfo[`${diagnosisId} - createDiagnosisDraft`] = q.toSQL();

                                await q.execute();
                            } else {
                                errors.push(`Could not save diagnosis ${index}: ${data.name}, because script was not found`);
                            }
                        } else {
                            errors.push(`Could not save diagnosis ${index}: ${data.name}, because scriptId was not specified`);
                        }
                    }
                }
            } catch(e: any) {
                errors.push(describeError(e));
                logger.error('saveDiagnosis SQL (FAILED)', JSON.stringify(sqlInfo));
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
        logger.error('_saveDiagnoses ERROR', e.message);
    } finally {
        if (!response?.errors?.length && broadcastAction && !syncSilently) socket.emit('data_changed', 'save_diagnoses');
        return response;
    }
}

/** Queued behind this editor's other content writers (lib/server/content-write-lock.ts), unless inside a caller's transaction. */
export async function _saveDiagnoses(...args: Parameters<typeof _saveDiagnosesNow>): ReturnType<typeof _saveDiagnosesNow> {
    return queueContentWrite('a diagnosis save', args[0] as any, async () => {
        // A linked script's CDS-suggested list is kept identical to its linked lists (NEOAPP-1606).
        const { withLinkedOptionListSync, cdsMemberPicker } = await import('@/databases/mutations/linked-option-lists');
        // only the linked lists of the scripts these rows belong to
        const rows = args[0].data || [];
        const pick = cdsMemberPicker('cds_diagnoses', {
            scriptIds: rows.map((row) => row.scriptId),
            rowIds: rows.filter((row) => !row.scriptId && row.diagnosisId).map((row) => `${row.diagnosisId}`),
            unknownRows: rows.some((row) => !row.scriptId && !row.diagnosisId),
            client: args[0].client,
        });
        return withLinkedOptionListSync({
            draftOrigin: args[0].draftOrigin,
            userId: args[0].userId || undefined,
            client: args[0].client,
            pick,
        }, () => _saveDiagnosesNow(...args));
    });
}
