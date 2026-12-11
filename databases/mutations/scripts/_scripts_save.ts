import { normaliseScriptIdType } from "@/lib/script-id-type";
import { desc, eq, Query } from 'drizzle-orm';
import { scriptContentChanged, stripScriptComputedProps } from '@/lib/script-computed-props';
import * as uuid from 'uuid';

import logger from '@/lib/logger';
import db from '@/databases/pg/drizzle';
import type { DbOrTransaction } from '@/databases/pg/db-client';
import { scripts, scriptsDrafts } from '@/databases/pg/schema';
import socket from '@/lib/socket';
import { _getScript, ScriptType } from '../../queries/scripts/_scripts_get';
import { removeHexCharacters } from '../../utils'
import { _getScreens } from '@/databases/queries/scripts';
import { assertDraftOwner } from "@/lib/server/draft-owner";
import { queueContentWrite } from "@/lib/server/content-write-lock";
import { describeError } from '@/lib/server/db-errors';

export type SaveScriptsData = Partial<ScriptType> & {
    /** The revision the editor loaded (see lib/entity-revision.ts); checked by the save action. */
    baseRevision?: string;
};

export type SaveScriptsResponse = { 
    success: boolean; 
    errors?: string[]; 
    info?: { query?: Query; };
};

export type ScriptDraftOrigin = "editor" | "data_key_sync" | "import" | "other";

async function _saveScriptsNow({ data, broadcastAction, syncSilently, userId, draftOrigin = "editor", client, }: {
    data: SaveScriptsData[],
    broadcastAction?: boolean;
    userId?: string;
    syncSilently?: boolean;
    draftOrigin?: ScriptDraftOrigin;
    client?: DbOrTransaction;
}) {
    const response: SaveScriptsResponse = { success: false, };
    const errors = [];
    const info: SaveScriptsResponse['info'] = {};
     data = removeHexCharacters(data)

    const executor = client || db;

    try {
        // nobody could see, publish or discard a draft without an owner
        await assertDraftOwner(userId);
        let index = 0;
        for (const { scriptId: itemScriptId, baseRevision: _baseRevision, revision: _revision, ...item } of data) {
            try {
                index++;

                // Only "nuid" or "muid" may reach a draft; the published column rejects anything else.
                if ('idType' in item) item.idType = normaliseScriptIdType(item.idType);

                const scriptId = itemScriptId || uuid.v4();

                if (!errors.length) {
                    const draft = !itemScriptId ? null : await executor.query.scriptsDrafts.findFirst({
                        where: eq(scriptsDrafts.scriptDraftId, scriptId),
                    });

                    const published = (draft || !itemScriptId) ? null : await executor.query.scripts.findFirst({
                        where: eq(scripts.scriptId, scriptId),
                    });

                    if (draft) {
                        // Computed properties never live in a draft (a copy from an older save is dropped).
                        const data = stripScriptComputedProps({
                            ...draft.data,
                            ...item,
                        }) as typeof draft.data;
                        
                        const q = executor
                            .update(scriptsDrafts)
                            .set({
                                data,
                                position: data.position,
                                hospitalId: data.hospitalId,
                                archived: data.archived,
                                draftOrigin,
                                // an ownerless draft is taken over by whoever edits it next (see _screens_save)
                                ...(!draft.createdByUserId && userId ? { createdByUserId: userId } : {}),
                            }).where(eq(scriptsDrafts.scriptDraftId, scriptId));

                        info.query = q.toSQL();

                        await q.execute();
                    } else {
                        let position = item.position || published?.position;
                        if (!position) {
                            const script = await executor.query.scripts.findFirst({
                                columns: { position: true, },
                                orderBy: desc(scripts.position),
                            });

                            const scriptDraft = await executor.query.scriptsDrafts.findFirst({
                                columns: { position: true, },
                                orderBy: desc(scriptsDrafts.position),
                            });

                            position = Math.max(0, script?.position || 0, scriptDraft?.position || 0) + 1;
                        }

                        const data = stripScriptComputedProps({
                            ...published,
                            ...item,
                            scriptId,
                            version: published?.version ? (published.version + 1) : 1,
                            position,
                        }) as typeof scriptsDrafts.$inferInsert['data'];

                        // A save that changes nothing (e.g. Save with no edits) leaves no draft behind.
                        if (published && !scriptContentChanged(published as Record<string, any>, data as Record<string, any>)) {
                            continue;
                        }

                        const q = executor.insert(scriptsDrafts).values({
                            data,
                            scriptDraftId: scriptId,
                            position: data.position,
                            archived: data.archived,
                            hospitalId: data.hospitalId,
                            scriptId: published?.scriptId,
                            draftOrigin,
                            createdByUserId: userId,
                            createdAt: new Date(),
                            updatedAt: new Date(),
                        });

                        info.query = q.toSQL();

                        await q.execute();
                    }
                }
            } catch(e: any) {
                errors.push(describeError(e));
            }
        }

        if (errors.length) {
            response.errors = errors;
            response.info = info;
        } else {
            response.success = true;
        }
    } catch(e: any) {
        response.success = false;
        response.errors = [e.message];
        response.info = info;
        logger.error('_saveScripts ERROR', e.message);
    } finally {
        if (!response?.errors?.length && broadcastAction && !syncSilently) {
            socket.emit('data_changed', 'save_scripts');}
        return response;
    }
}

 

/** Queued behind this editor's other content writers (lib/server/content-write-lock.ts), unless inside a caller's transaction. */
export async function _saveScripts(...args: Parameters<typeof _saveScriptsNow>): ReturnType<typeof _saveScriptsNow> {
    return queueContentWrite('a script save', args[0] as any, () => _saveScriptsNow(...args));
}
