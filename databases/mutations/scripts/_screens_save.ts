import type { DataContractWarning } from "@/lib/data-contract";
import { desc, eq, inArray, Query } from 'drizzle-orm';
import * as uuid from 'uuid';

import logger from '@/lib/logger';
import db from '@/databases/pg/drizzle';
import type { DbOrTransaction } from '@/databases/pg/db-client';
import { screens, screensDrafts, scripts, scriptsDrafts } from '@/databases/pg/schema';
import socket from '@/lib/socket';
import { ScreenType } from '../../queries/scripts/_screens_get';
import { removeHexCharacters } from '../../utils'
import { normalizeSelectionRuleItems, validateSelectionRules } from '@/lib/selection-rules';
import { assertDraftOwner } from "@/lib/server/draft-owner";
import { normalizeScreenTableConfig, tableCollectionName, tableLegacyCollectionLabel, validateScreenTable } from '@/lib/screen-table-config';
import { queueContentWrite } from "@/lib/server/content-write-lock";
import { throwIfImportCancelled } from "@/lib/server/import-cancellation";
import { describeError } from '@/lib/server/db-errors';


export type SaveScreensData = Partial<ScreenType> & {
    /** The revision the editor loaded (see lib/entity-revision.ts); checked by the save action. */
    baseRevision?: string;
};

export type SaveScreensResponse = { 
    success: boolean; 
    errors?: string[]; 
    warnings?: string[];
    /** Changes to data that devices already collect (see lib/data-contract). */
    dataContract?: DataContractWarning;
    info?: { query?: Query; };
};

export type DraftOrigin = "editor" | "data_key_sync" | "import" | "other";

function summarizeSelectionRuleWarnings(contextLabel: string, warnings: string[]) {
    if (!warnings.length) return [];

    const counters = {
        assignedItemIds: 0,
        remappedDuplicateItemIds: 0,
        remappedForbidWith: 0,
        droppedSelfForbidWith: 0,
        droppedUnknownForbidWith: 0,
        other: [] as string[],
    };

    warnings.forEach((warning) => {
        if (warning.startsWith('Assigned generated itemId ')) counters.assignedItemIds++;
        else if (warning.startsWith('Remapped duplicate itemId ')) counters.remappedDuplicateItemIds++;
        else if (warning.startsWith('Remapped forbidWith ')) counters.remappedForbidWith++;
        else if (warning.startsWith('Dropped self-referencing forbidWith ')) counters.droppedSelfForbidWith++;
        else if (warning.startsWith('Dropped unknown forbidWith ')) counters.droppedUnknownForbidWith++;
        else counters.other.push(warning);
    });

    const summary: string[] = [];
    if (counters.assignedItemIds) summary.push(`${contextLabel}: assigned generated itemIds to ${counters.assignedItemIds} item${counters.assignedItemIds === 1 ? '' : 's'}`);
    if (counters.remappedDuplicateItemIds) summary.push(`${contextLabel}: remapped ${counters.remappedDuplicateItemIds} duplicate itemId${counters.remappedDuplicateItemIds === 1 ? '' : 's'}`);
    if (counters.remappedForbidWith) summary.push(`${contextLabel}: remapped ${counters.remappedForbidWith} forbidWith link${counters.remappedForbidWith === 1 ? '' : 's'}`);
    if (counters.droppedSelfForbidWith) summary.push(`${contextLabel}: dropped ${counters.droppedSelfForbidWith} self-referencing forbidWith link${counters.droppedSelfForbidWith === 1 ? '' : 's'}`);
    if (counters.droppedUnknownForbidWith) summary.push(`${contextLabel}: dropped ${counters.droppedUnknownForbidWith} unknown forbidWith link${counters.droppedUnknownForbidWith === 1 ? '' : 's'}`);

    return [...summary, ...counters.other.map((warning) => `${contextLabel}: ${warning}`)];
}

function normalizeScreenSelectionRuleItemIds(screen: SaveScreensData): {
    value: SaveScreensData;
    warnings: string[];
} {
    const screenItems = normalizeSelectionRuleItems(screen.items || [], () => uuid.v4());
    const fieldWarnings: string[] = [];
    const fields = (screen.fields || []).map((field, fieldIndex) => {
        const result = normalizeSelectionRuleItems(field.items || [], () => uuid.v4());
        const fieldLabel = field.label || field.key || `field ${fieldIndex}`;
        fieldWarnings.push(...summarizeSelectionRuleWarnings(`Field "${fieldLabel}" items`, result.warnings));
        return {
            ...field,
            items: result.items,
        };
    });

    return {
        value: {
            ...screen,
            // Partial saves (e.g. only a title) must not turn missing lists into empty ones.
            ...(screen.items === undefined ? {} : { items: screenItems.items }),
            ...(screen.fields === undefined ? {} : { fields }),
        },
        warnings: [
            ...summarizeSelectionRuleWarnings('Screen items', screenItems.warnings),
            ...fieldWarnings,
        ],
    };
}

function getConfidentialDataKeyIds(screen: SaveScreensData) {
    const ids = new Set<string>();

    if (screen.confidential && screen.keyId) {
        ids.add(screen.keyId);
    }

    for (const field of screen.fields || []) {
        if (field?.confidential && field?.keyId) {
            ids.add(field.keyId);
        }
    }

    for (const item of screen.items || []) {
        if (item?.confidential && item?.keyId) {
            ids.add(item.keyId);
        }
    }

    return Array.from(ids).filter(Boolean);
}

function getConfidentialLabelOnlyDataKeyIds(screen: SaveScreensData) {
    const ids = new Set<string>();

    if (screen.confidentialLabelOnly && screen.keyId) {
        ids.add(screen.keyId);
    }

    for (const field of screen.fields || []) {
        if (field?.confidentialLabelOnly && field?.keyId) {
            ids.add(field.keyId);
        }
    }

    for (const item of screen.items || []) {
        if (item?.confidentialLabelOnly && item?.keyId) {
            ids.add(item.keyId);
        }
    }

    return Array.from(ids).filter(Boolean);
}

async function resolveScriptReference(
    executor: DbOrTransaction,
    scriptId: string,
) {
    /**
     * Resolve against the merged entity state, not the raw payload.
     * Partial saves can omit scriptId in the request, while the final merged
     * screen still has a valid scriptId from the existing draft/published row.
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

async function promoteDataKeysAsConfidential(uniqueKeys: string[], userId?: string, client?: DbOrTransaction) {
    const ids = Array.from(new Set(uniqueKeys.filter(Boolean)));
    if (!ids.length) return;

    const { _getDataKeys } = await import('@/databases/queries/data-keys');
    const { _saveDataKeys } = await import('@/databases/mutations/data-keys');

    const dataKeysRes = await _getDataKeys({ uniqueKeys: ids, returnDraftsIfExist: true, client });
    if (dataKeysRes.errors?.length) {
        throw new Error(dataKeysRes.errors.join(', '));
    }

    const updates = dataKeysRes.data
        .filter((key) => !key?.confidential)
        .map((key) => ({
            uuid: key.uuid,
            uniqueKey: key.uniqueKey,
            confidential: true,
            confidentialLabelOnly: false,
        }));

    if (!updates.length) return;

    // Join the caller's transaction — opening a fresh one here while the caller
    // holds locks on the same draft rows would deadlock.
    const saveRes = await _saveDataKeys({
        data: updates,
        userId,
        updateRefs: false,
        broadcastAction: false,
        client,
    });

    if (saveRes.errors?.length || !saveRes.success) {
        throw new Error(saveRes.errors?.join(', ') || 'Failed to promote confidential data keys');
    }
}

async function promoteDataKeysAsConfidentialLabelOnly(uniqueKeys: string[], userId?: string, client?: DbOrTransaction) {
    const ids = Array.from(new Set(uniqueKeys.filter(Boolean)));
    if (!ids.length) return;

    const { _getDataKeys } = await import('@/databases/queries/data-keys');
    const { _saveDataKeys } = await import('@/databases/mutations/data-keys');

    const dataKeysRes = await _getDataKeys({ uniqueKeys: ids, returnDraftsIfExist: true, client });
    if (dataKeysRes.errors?.length) {
        throw new Error(dataKeysRes.errors.join(', '));
    }

    const updates = dataKeysRes.data
        .filter((key) => !key?.confidentialLabelOnly && !key?.confidential)
        .map((key) => ({
            uuid: key.uuid,
            uniqueKey: key.uniqueKey,
            confidentialLabelOnly: true,
        }));

    if (!updates.length) return;

    // Same as above: stay inside the caller's transaction.
    const saveRes = await _saveDataKeys({
        data: updates,
        userId,
        updateRefs: false,
        broadcastAction: false,
        client,
    });

    if (saveRes.errors?.length || !saveRes.success) {
        throw new Error(saveRes.errors?.join(', ') || 'Failed to promote confidential-label-only data keys');
    }
}

async function _saveScreensNow({ data, broadcastAction, userId, client, draftOrigin: requestedDraftOrigin = "editor" }: {
    data: SaveScreensData[],
    broadcastAction?: boolean;
    userId?: string;
    client?: DbOrTransaction;
    draftOrigin?: DraftOrigin;
}) {
    const response: SaveScreensResponse = { success: false, };
    data = removeHexCharacters(data)
    const errors = [];
    const warnings: string[] = [];
    const info: SaveScreensResponse['info'] = {};
    const confidentialDataKeyIds = new Set<string>();
    const confidentialLabelOnlyDataKeyIds = new Set<string>();
    const executor = client || db;
    
    try {
        // nobody could see, publish or discard a draft without an owner
        await assertDraftOwner(userId);
        let index = 0;
        for (const { screenId: itemScreenId, baseRevision: _baseRevision, revision: _revision, ...item } of data) {
            // an import stopped by its watchdog (outside the per-item catch, so it ends the save)
            throwIfImportCancelled();
            try {
                index++;
                const normalized = normalizeScreenSelectionRuleItemIds(item);
                // Partial saves (e.g. only a title) must not clear the table settings.
                const tableConfig = item.tableConfig === undefined
                    ? undefined
                    : normalizeScreenTableConfig(item, () => uuid.v4());
                const normalizedItem = {
                    ...normalized.value,
                    ...(tableConfig === undefined ? {} : { tableConfig }),
                    // A table's rows are stored under a collection named after the table, unless
                    // the screen already has one (renaming a table must not move its data).
                    ...(!tableConfig || `${item.collectionName || ''}`.trim() ? {} : {
                        collectionName: tableCollectionName(tableConfig.title),
                    }),
                    // Older apps show a table as a repeatable form, which needs a collection label field.
                    ...(!tableConfig || !Array.isArray(item.fields) ? {} : {
                        collectionLabel: tableLegacyCollectionLabel(item.fields),
                    }),
                };

                const screenId = itemScreenId || uuid.v4();

                const screenLabel = normalizedItem.title || normalizedItem.label || itemScreenId || `screen ${index}`;
                if (normalized.warnings.length) {
                    warnings.push(...normalized.warnings.map((warning) => `Screen "${screenLabel}": ${warning}`));
                }
                const validationErrors = [
                    ...validateSelectionRules(normalizedItem.items || [], `Screen "${screenLabel}" items`),
                    ...(normalizedItem.fields || []).flatMap((field, fieldIndex) =>
                        validateSelectionRules(
                            field.items || [],
                            `Screen "${screenLabel}" field "${field.label || field.key || fieldIndex}" items`
                        )
                    ),
                    ...validateScreenTable(normalizedItem, screenLabel),
                ];

                if (validationErrors.length) {
                    errors.push(...validationErrors);
                }

                getConfidentialDataKeyIds(normalizedItem).forEach((id) => confidentialDataKeyIds.add(id));
                getConfidentialLabelOnlyDataKeyIds(normalizedItem).forEach((id) => confidentialLabelOnlyDataKeyIds.add(id));

                if (!errors.length) {
                    const draft = !itemScreenId ? null : await executor.query.screensDrafts.findFirst({
                        where: eq(screensDrafts.screenDraftId, screenId),
                    });

                    const published = (draft || !itemScreenId) ? null : await executor.query.screens.findFirst({
                        where: eq(screens.screenId, screenId),
                    });

                    if (draft) {                        
                        const persistedDraftOrigin = requestedDraftOrigin;

                        // Persist the normalised items (generated itemIds, remapped selection rules); saving
                        // the raw payload meant the ids were regenerated on every save.
                        const data = {
                            ...draft.data,
                            ...normalizedItem,
                        } as typeof draft.data;
                        
                        const q = executor
                            .update(screensDrafts)
                            .set({
                                data,
                                position: data.position,
                                draftOrigin: persistedDraftOrigin,
                                // A draft nobody owns cannot be published by anyone ("publish my changes");
                                // whoever edits it next takes it over.
                                ...(!draft.createdByUserId && userId ? { createdByUserId: userId } : {}),
                            }).where(eq(screensDrafts.screenDraftId, screenId));

                        info.query = q.toSQL();

                        await q.execute();
                    } else {
                        let position = item.position || published?.position;
                        if (!position) {
                            const screen = await executor.query.screens.findFirst({
                                columns: { position: true, },
                                orderBy: desc(screens.position),
                            });

                            const screenDraft = await executor.query.screensDrafts.findFirst({
                                columns: { position: true, },
                                orderBy: desc(screensDrafts.position),
                            });

                            position = Math.max(0, screen?.position || 0, screenDraft?.position || 0) + 1;
                        }

                        const data = {
                            ...published,
                            ...normalizedItem,
                            screenId,
                            version: published?.version ? (published.version + 1) : 1,
                            position,
                        } as typeof screensDrafts.$inferInsert['data'];

                        if (data.scriptId) {
                            const { scriptDraftId, scriptId } = await resolveScriptReference(executor, data.scriptId);

                            if (scriptDraftId || scriptId) {
                                const q = executor.insert(screensDrafts).values({
                                    data,
                                    type: data.type,
                                    scriptId,
                                    scriptDraftId,
                                    screenDraftId: screenId,
                                    position: data.position,
                                    screenId: published?.screenId,
                                    createdByUserId: userId,
                                    draftOrigin: requestedDraftOrigin,
                                });

                                info.query = q.toSQL();

                                await q.execute();
                            } else {
                                errors.push(`Could not save screen ${index}: ${data.title}, because script was not found`);
                            }
                        } else {
                            errors.push(`Could not save screen ${index}: ${data.title}, because scriptId was not specified`);
                        }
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
            if (confidentialDataKeyIds.size) {
                await promoteDataKeysAsConfidential(Array.from(confidentialDataKeyIds), userId, client);
            }
            if (confidentialLabelOnlyDataKeyIds.size) {
                await promoteDataKeysAsConfidentialLabelOnly(Array.from(confidentialLabelOnlyDataKeyIds), userId, client);
            }
            response.success = true;
        }
        if (warnings.length) {
            response.warnings = Array.from(new Set(warnings));
        }
    } catch(e: any) {
        response.success = false;
        response.errors = [e.message];
        response.info = info;
        logger.error('_saveScreens ERROR', e.message);
    } finally {
        if (!response?.errors?.length && broadcastAction) socket.emit('data_changed', 'save_screens');
        return response;
    }
}

/** Queued behind this editor's other content writers (lib/server/content-write-lock.ts), unless inside a caller's transaction. */
export async function _saveScreens(...args: Parameters<typeof _saveScreensNow>): ReturnType<typeof _saveScreensNow> {
    return queueContentWrite('a screen save', args[0] as any, async () => {
        // Items of linked screens/fields are kept identical to their linked lists (NEOAPP-1606).
        const { withLinkedOptionListSync } = await import('@/databases/mutations/linked-option-lists');
        const screenIds = new Set(args[0].data.map((screen) => `${screen.screenId || ''}`).filter(Boolean));
        return withLinkedOptionListSync({
            draftOrigin: args[0].draftOrigin,
            userId: args[0].userId,
            client: args[0].client,
            pick: (member) => (member.kind === 'screen_items' || member.kind === 'field_items') && screenIds.has(member.screenId),
        }, () => _saveScreensNow(...args));
    });
}
