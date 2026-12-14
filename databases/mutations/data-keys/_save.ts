import { count, eq, or } from 'drizzle-orm';
import * as uuid from 'uuid';

import logger from '@/lib/logger';
import db from '@/databases/pg/drizzle';
import type { DbOrTransaction } from '@/databases/pg/db-client';
import { dataKeys, dataKeysDrafts } from '@/databases/pg/schema';
import socket from '@/lib/socket';
import { _getDataKeys, _getDataKeysRefs } from '@/databases/queries/data-keys';
import { normalizeIncomingDataKeyPatch, rebaseDataKeyOptions } from '@/lib/data-key-save';
import { validateDataKeyOptionsAddition } from '@/lib/data-key-children';
import { normalizeDataKeyType } from '@/lib/data-key-types';
import { isNuidManagedDataKey, NUID_MANAGED } from '@/lib/nuid-search';
import {
    FRACTION_DENOMINATOR_SUFFIX,
    FRACTION_NUMERATOR_SUFFIX,
    getFractionStorageKeys,
    validateFractionDataKey,
    validateFractionStorageKeyClashes,
} from '@/lib/fraction-data-keys';
import { assertDraftOwner } from '@/lib/server/draft-owner';
import { _updateDataKeysRefs } from './_update_data_keys_refs';
import { _syncConditionRefsAfterReplacement } from './_sync_condition_refs';
import { throwIfImportCancelled } from '@/lib/server/import-cancellation';
import { createProgressReporter } from '@/lib/in-progress';
import {
    ContentWriteBusyError,
    describeWriter,
    holdsContentWriteLock,
    lockContentWritesInTransaction,
    withContentWriteLock,
} from '@/lib/server/content-write-lock';
import { describeDatabaseError } from '@/lib/server/db-errors';
import { checkDataKeyDuplicates } from '@/lib/data-key-duplicate-check';
import { _findDataKeyNameLabelMatches } from '@/databases/queries/data-keys/_find-name-label-matches';
import { reportKeyDescriber, runRecordedDataKeyOperation, type OperationPreview } from './_recorded-operation';
import type { DataKeyDraftOrigin } from '@/databases/pg/_data-keys';
import {
    _deleteReferencedDataKeyOptions,
    type UnlinkReplacementDataKey,
} from './_delete-referenced-options';
import { uniqueValues } from '@/lib/unique-values';
import { describeError } from '@/lib/server/db-errors';

export type SaveDataKeysData = Partial<typeof dataKeys.$inferSelect> & {
    deletedUniqueKeys?: string[];
    /**
     * Unlinked child uniqueKey -> the key that replaces it in the questions owned by
     * this data key. Any key of the same type from the library; it must be in the saved
     * `options` array (the editor puts it where the removed option was). Unmapped
     * unlinked children are removed from the owned questions.
     */
    optionReplacements?: Record<string, string>;
    /**
     * The option list the editor started from. When the key changed since (another user, an import),
     * only this edit's own additions and removals are applied to the current list instead of replacing it.
     */
    baseOptions?: string[];
};

export type SaveDataKeysParams = {
    data: SaveDataKeysData[],
    broadcastAction?: boolean,
    userId?: string;
    updateRefs?: boolean;
    allowConfidentialDowngrade?: boolean;
    draftOrigin?: DataKeyDraftOrigin;
    propagatedDraftOrigin?: Extract<DataKeyDraftOrigin, "data_key_sync" | "import">;
    /**
     * Passed to _updateDataKeysRefs: scripts the references update leaves as they are, apart from
     * confidentiality (an import's own scripts). Their conditions are not rewritten for renames either.
     */
    keepAsImportedScriptIds?: string[];
    /** Passed to _updateDataKeysRefs: this editor's own entities in those scripts, which follow the library. */
    followLibraryEntityIds?: string[];
    client?: DbOrTransaction;
    /**
     * Run the save, report what it would change in the scripts, then roll back.
     * Saves that unlink options from a parent are always recorded this way, so
     * they can be previewed and reverted.
     */
    dryRun?: boolean;
    /**
     * Whether linked option lists (NEOAPP-1606) follow this save. Default yes for editor saves. A data key
     * operation (merge) turns it off: it is reverted from a snapshot of its own scope only, and copies made in
     * other lists would survive the revert. Those lists then show as not matching until they are aligned.
     */
    syncLinkedLists?: boolean;
    /** Reports the save's stages to the client that started it (see lib/in-progress). */
    progressKey?: string;
};

export type SaveDataKeysResponse = {
    success: boolean;
    errors?: string[];
    /** Saved, but worth telling the user (e.g. an imported option pool that mixes data types). */
    warnings?: string[];
    info?: {
        refs?: Pick<Awaited<ReturnType<typeof _updateDataKeysRefs>>, 'info' | 'affected'>;
        /** Conditions rewritten because a key or option was renamed. */
        conditionsRewritten?: number;
    };
    /** What changes (dry run) or changed (recorded unlink) in each script. */
    preview?: OperationPreview;
    /** The recorded operation, for its report and revert. */
    operationId?: string;
};

const describeOthersDrafts = (items: { title: string; scriptTitle?: string }[]) =>
    items.slice(0, 10).map(item => `${item.scriptTitle ? `${item.scriptTitle} > ` : ''}${item.title}`).join('; ') +
    (items.length > 10 ? '; ...' : '');

async function createNewUniqueKey(executor: DbOrTransaction, uniqueKey?: string): Promise<string> {
    uniqueKey = `${uniqueKey || ''}`.trim();
    uniqueKey = uniqueKey || uuid.v4()
    const [{ count: existing, }] = await executor
        .select({ count: count(dataKeys.uniqueKey), })
        .from(dataKeys)
        .where(eq(dataKeys.uniqueKey, uniqueKey));
    if (existing) return await createNewUniqueKey(executor);
    return uniqueKey;
}

async function enforceDraftOriginForTouchedDataKeys({
    uniqueKeys,
    userId,
    draftOrigin,
    client,
}: {
    uniqueKeys: string[];
    userId?: string;
    draftOrigin: DataKeyDraftOrigin;
    client: DbOrTransaction;
}) {
    if (!uniqueKeys.length) return;

    const touchedPublishedDataKeys = await _getDataKeys({ uniqueKeys, client, });
    if (touchedPublishedDataKeys.errors?.length) {
        throw new Error(touchedPublishedDataKeys.errors.join(', '));
    }

    const touchedPublishedIds = touchedPublishedDataKeys.data
        .map((item) => item.uuid)
        .filter((value): value is string => !!value);

    const drafts = await client.query.dataKeysDrafts.findMany({
        where: userId ? eq(dataKeysDrafts.createdByUserId, userId) : undefined,
    });

    const touchedUniqueKeys = new Set(uniqueKeys.filter(Boolean));
    const touchedDataKeyIds = new Set(touchedPublishedIds);
    const touchedDraftIds = drafts
        .filter((draft) => (
            touchedUniqueKeys.has(`${draft.uniqueKey || ''}`) ||
            (draft.dataKeyId ? touchedDataKeyIds.has(draft.dataKeyId) : false)
        ))
        .map((draft) => draft.uuid);

    for (const draftId of touchedDraftIds) {
        await client
            .update(dataKeysDrafts)
            .set({ draftOrigin })
            .where(eq(dataKeysDrafts.uuid, draftId));
    }
}

async function buildOptionUnlinkPlan({
    deletedUniqueKeys,
    optionReplacements,
    parentUniqueKey,
    savedOptions,
    hasExistingEntity,
    client,
}: {
    deletedUniqueKeys: string[];
    optionReplacements: Record<string, string>;
    parentUniqueKey: string;
    savedOptions: string[];
    hasExistingEntity: boolean;
    client: DbOrTransaction;
}): Promise<null | {
    parentUniqueKey: string;
    deletedUniqueKeys: string[];
    replacements: Record<string, UnlinkReplacementDataKey>;
}> {
    const savedOptionSet = new Set(savedOptions.map(option => `${option || ''}`.trim()).filter(Boolean));
    const normalizedDeleted = Array.from(new Set(
        deletedUniqueKeys
            .map(key => `${key || ''}`.trim())
            .filter(key => key && !savedOptionSet.has(key)),
    ));
    if (!normalizedDeleted.length) return null;

    // A brand-new data key has no screens bound to it yet, so there is nothing to unlink.
    if (!hasExistingEntity) return null;

    const normalizedParent = `${parentUniqueKey || ''}`.trim();
    if (!normalizedParent) {
        throw new Error('Cannot unlink options from a data key that has no unique key.');
    }

    const options = new Set(savedOptions.map(o => `${o || ''}`.trim()).filter(Boolean));
    const deletedSet = new Set(normalizedDeleted);

    const replacementEntries = Object.entries(optionReplacements || {})
        .map(([removed, replacement]) => [`${removed || ''}`.trim(), `${replacement || ''}`.trim()] as const)
        .filter(([removed, replacement]) => removed && replacement && deletedSet.has(removed));

    const lookupKeys = Array.from(new Set([
        ...normalizedDeleted,
        ...replacementEntries.map(([, replacement]) => replacement),
    ]));
    const lookup = await _getDataKeys({ uniqueKeys: lookupKeys, client, });
    if (lookup.errors?.length) throw new Error(lookup.errors.join(', '));
    const byUniqueKey = new Map(lookup.data.map(k => [k.uniqueKey, k]));

    const replacements: Record<string, UnlinkReplacementDataKey> = {};

    for (const [removedKey, replacementKey] of replacementEntries) {
        const removed = byUniqueKey.get(removedKey);
        const replacement = byUniqueKey.get(replacementKey);
        const removedTitle = removed?.name || removed?.label || removedKey;

        if (!replacement) {
            throw new Error(`The replacement selected for unlinked option "${removedTitle}" could not be found.`);
        }
        if ((removed?.options || []).length) {
            throw new Error(`"${removedTitle}" is a parent data key and cannot be replaced. Unlink it without a replacement instead.`);
        }
        if (deletedSet.has(replacementKey)) {
            throw new Error(`"${replacement.name || replacementKey}" cannot replace "${removedTitle}" because it is also being unlinked.`);
        }
        if (!options.has(replacementKey)) {
            throw new Error(`"${replacement.name || replacementKey}" cannot replace "${removedTitle}" because it is not in this data key's options.`);
        }
        const removedType = normalizeDataKeyType(removed?.dataType);
        const replacementType = normalizeDataKeyType(replacement.dataType);
        if (removed && removedType !== replacementType) {
            throw new Error(`"${replacement.name || replacementKey}" cannot replace "${removedTitle}" because it uses a different data type.`);
        }

        replacements[removedKey] = {
            uniqueKey: replacement.uniqueKey,
            name: replacement.name || '',
            label: replacement.label || '',
            confidential: replacement.confidential,
            replacedName: removed?.name || '',
        };
    }

    return {
        parentUniqueKey: normalizedParent,
        deletedUniqueKeys: normalizedDeleted,
        replacements,
    };
}

export async function _saveDataKeys(params: SaveDataKeysParams): Promise<SaveDataKeysResponse> {
    // Options of linked data keys are kept identical to their linked lists (NEOAPP-1606). A dry run changes nothing.
    const saveAndSync = async () => {
        if (params.dryRun || params.syncLinkedLists === false) return saveDataKeysNow(params);
        const { withLinkedOptionListSync, getScreenKeyId } = await import('@/databases/mutations/linked-option-lists');
        const uniqueKeys = new Set(params.data.map((item) => `${item.uniqueKey || ''}`).filter(Boolean));
        return withLinkedOptionListSync({
            draftOrigin: params.draftOrigin,
            userId: params.userId,
            client: params.client,
            // A save may name the key by uuid only, so every linked list is checked when uniqueKeys are missing.
            // Besides the keys themselves, the questions using them are followed: saving a key's options updates
            // those questions' items too, and that change must reach the lists they are linked with.
            pick: async (member) => {
                const all = !uniqueKeys.size || params.data.some((item) => !item.uniqueKey);
                if (member.kind === 'data_key') return all || uniqueKeys.has(member.dataKeyId);
                if (member.kind === 'field_items') return all || uniqueKeys.has(member.fieldKeyId);
                if (member.kind === 'screen_items') {
                    if (all) return true;
                    const keyId = await getScreenKeyId(member.screenId, params.client);
                    return !!keyId && uniqueKeys.has(keyId);
                }
                return false;
            },
        }, () => saveDataKeysNow(params));
    };
    // A standalone save waits its turn behind this editor's other writers (an import, a publish, another
    // save) instead of colliding with them; inside a caller's transaction the caller already holds it.
    if (params.client || holdsContentWriteLock()) return saveAndSync();
    try {
        return await withContentWriteLock(
            { label: await describeWriter(params.draftOrigin === 'import' ? 'an import of data keys' : 'a data key save', params.userId) },
            () => saveAndSync(),
        );
    } catch (e: any) {
        if (!(e instanceof ContentWriteBusyError)) throw e;
        logger.error('_saveDataKeys BUSY', e.message);
        return { success: false, errors: [describeError(e)], };
    }
}

async function saveDataKeysNow({
    data: dataParam,
    broadcastAction,
    updateRefs = true,
    userId,
    draftOrigin = "editor",
    propagatedDraftOrigin,
    keepAsImportedScriptIds,
    followLibraryEntityIds,
    client,
    dryRun,
    progressKey,
}: SaveDataKeysParams): Promise<SaveDataKeysResponse> {
    const response: SaveDataKeysResponse = { success: false, };
    const progress = createProgressReporter(progressKey);
    // an editor save never writes into another user's (or an ownerless) unpublished draft
    const refuseOthersDrafts = draftOrigin === 'editor' && !!userId;

    try {
        // Nobody can see, publish, or discard a draft without an owner.
        await assertDraftOwner(userId);
        let refsSaved = 0;
        let saveWarnings: string[] = [];

        const executeSave = async (executor: DbOrTransaction) => {
            progress.step('checking');
            const errors: string[] = [];
            const warnings: string[] = [];
            saveWarnings = warnings;
            const propagationMatchUniqueKeysByDataKey: Record<string, string[]> = {};
            // Name changes (old -> new): scripts follow them, so conditions must too.
            const nameRenames: { from: string; to: string }[] = [];
            const trackRename = (from?: string | null, to?: string | null) => {
                const previous = `${from || ''}`.trim();
                const next = `${to || ''}`.trim();
                if (previous && next && previous.toLowerCase() !== next.toLowerCase()) nameRenames.push({ from: previous, to: next });
            };

            const resolveConfidential = ({
                incoming,
                existing,
                fallback,
            }: {
                incoming: SaveDataKeysData;
                existing?: Partial<typeof dataKeys.$inferSelect> | null;
                fallback?: boolean | null;
            }) => {
                if (typeof incoming.confidential === 'boolean') return incoming.confidential;
                if (typeof existing?.confidential === 'boolean') return existing.confidential;
                if (typeof fallback === 'boolean') return fallback;
                return true;
            };

            const resolveConfidentialLabelOnly = ({
                incoming,
                existing,
                fallback,
            }: {
                incoming: SaveDataKeysData;
                existing?: Partial<typeof dataKeys.$inferSelect> | null;
                fallback?: boolean | null;
            }) => {
                if (typeof incoming.confidentialLabelOnly === 'boolean') return incoming.confidentialLabelOnly;
                if (typeof existing?.confidentialLabelOnly === 'boolean') return existing.confidentialLabelOnly;
                if (typeof fallback === 'boolean') return fallback;
                return false;
            };

            const data = dataParam.map(item => {
                return {
                    ...item,
                    uuid: item.uuid || uuid.v4(),
                    isNewUuid: !item.uuid,
                };
            });

            const uniqueKeys: string[] = [];

            if (draftOrigin === 'editor') {
                data.forEach((item) => errors.push(...validateFractionDataKey(item)));

                // A fraction key stores its numbers under <name>_numerator and <name>_denominator:
                // no other key may take those names, in this save or already stored.
                try {
                    const lookupNames = new Set<string>();
                    for (const item of data) {
                        const name = `${item.name || ''}`.trim();
                        if (!name) continue;
                        lookupNames.add(name.toLowerCase());
                        const storage = getFractionStorageKeys(name);
                        lookupNames.add(storage.numeratorKey.toLowerCase());
                        lookupNames.add(storage.denominatorKey.toLowerCase());
                        for (const suffix of [FRACTION_NUMERATOR_SUFFIX, FRACTION_DENOMINATOR_SUFFIX]) {
                            if (name.toLowerCase().endsWith(suffix) && name.length > suffix.length) {
                                lookupNames.add(name.slice(0, -suffix.length).toLowerCase());
                            }
                        }
                    }
                    if (lookupNames.size) {
                        const stored = await _getDataKeys({ names: Array.from(lookupNames), client: executor, });
                        if (stored.errors?.length) throw new Error(stored.errors.join(', '));
                        for (const item of data) {
                            const isSelf = (k: { uuid?: string | null; uniqueKey?: string | null; }) =>
                                (!!item.uniqueKey && `${k.uniqueKey || ''}` === `${item.uniqueKey}`) ||
                                (!!item.uuid && `${k.uuid || ''}` === `${item.uuid}`);
                            const incoming = data.filter(other => other !== item);
                            const incomingNames = new Set(incoming.map(k => `${k.name || ''}`.trim().toLowerCase()));
                            const others = [
                                ...incoming,
                                // a stored key renamed or retyped in this same save counts as it will be
                                ...(stored.data || []).filter(k =>
                                    !isSelf(k) &&
                                    !incoming.some(other => (
                                        (!!other.uniqueKey && `${k.uniqueKey || ''}` === `${other.uniqueKey}`) ||
                                        (!!other.uuid && `${k.uuid || ''}` === `${other.uuid}`)
                                    )) &&
                                    !incomingNames.has(`${k.name || ''}`.trim().toLowerCase())
                                ),
                            ];
                            errors.push(...validateFractionStorageKeyClashes(item, others));
                        }
                    }
                } catch (e: any) {
                    logger.error('_saveDataKeys fraction storage key check ERROR', e?.message);
                    errors.push('Could not check fraction storage key names; please try again.');
                }
            }

            if (errors.length) {
                throw new Error(errors.join(', '));
            }

            // The library the new options are checked against: what is stored, with this save's keys laid
            // over it. A save can create a parent and its new options together (an import does: DEV added an
            // option key, and the parent that lists it comes in the same batch); whichever is written first,
            // the options it is creating count as existing, and cycles are checked on the result.
            let validationLibraryCache: Awaited<ReturnType<typeof _getDataKeys>>['data'] | null = null;
            const getValidationLibrary = async () => {
                if (!validationLibraryCache) {
                    const res = await _getDataKeys({ client: executor });
                    if (res.errors?.length) throw new Error(res.errors.join(', '));
                    const stored = res.data;
                    const byUuid = new Map(stored.map((k) => [`${k.uuid || ''}`, k] as const));
                    const byUniqueKey = new Map(stored.map((k) => [`${k.uniqueKey || ''}`.trim(), k] as const));
                    const library = new Map(byUniqueKey);
                    data.forEach((item) => {
                        const base = byUuid.get(`${item.uuid || ''}`) || byUniqueKey.get(`${item.uniqueKey || ''}`.trim());
                        const uniqueKey = `${item.uniqueKey || base?.uniqueKey || ''}`.trim();
                        if (!uniqueKey) return;
                        library.set(uniqueKey, {
                            ...(base || {}),
                            uuid: base?.uuid || item.uuid,
                            uniqueKey,
                            name: item.name ?? base?.name ?? '',
                            label: item.label ?? base?.label ?? '',
                            dataType: item.dataType ?? base?.dataType ?? '',
                            options: (item.options ?? base?.options ?? []) as string[],
                        } as (typeof stored)[number]);
                    });
                    validationLibraryCache = Array.from(library.values());
                }
                return validationLibraryCache;
            };

            let index = 0;
            for (
                const {
                    uuid: dataKeyUuid,
                    isNewUuid,
                    createdAt,
                    publishDate,
                    deletedAt,
                    updatedAt,
                    deletedUniqueKeys = [],
                    baseOptions,
                    optionReplacements = {},
                    ...item
                } of data
            ) {
                // an import stopped by its watchdog (outside the per-key catch, so it ends the save)
                throwIfImportCancelled();
                try {
                    const normalizedItem = normalizeIncomingDataKeyPatch(item);

                    index++;

                    if (!errors.length) {
                        const draft = isNewUuid ? null : await executor.query.dataKeysDrafts.findFirst({
                            where: or(
                                eq(dataKeysDrafts.uuid, dataKeyUuid),
                                !normalizedItem.uniqueKey ? undefined :  eq(dataKeysDrafts.uniqueKey, normalizedItem.uniqueKey)
                            ),
                        });

                        const published = (draft || isNewUuid) ? null : await executor.query.dataKeys.findFirst({
                            where: or(
                                eq(dataKeys.uuid, dataKeyUuid),
                                !normalizedItem.uniqueKey ? undefined : eq(dataKeys.uniqueKey, normalizedItem.uniqueKey)
                            ),
                        });

                        // An editor never creates a second key with the very same name (casing included):
                        // checked for new keys and renames. Imports and syncs mirror another library as is.
                        if (draftOrigin === 'editor' && typeof normalizedItem.name === 'string') {
                            const nextName = normalizedItem.name.trim();
                            const currentData = (typeof draft?.data === 'string' ? JSON.parse(draft.data) : draft?.data) as { name?: string; uuid?: string; } | undefined;
                            const currentName = `${currentData?.name ?? published?.name ?? ''}`.trim();
                            if (nextName && (!(draft || published) || nextName !== currentName)) {
                                const matches = await _findDataKeyNameLabelMatches({ name: nextName });
                                if (matches.errors?.length) throw new Error(matches.errors[0]);
                                const ownUuid = currentData?.uuid || published?.uuid || dataKeyUuid;
                                const clash = checkDataKeyDuplicates({ name: nextName, existing: matches.data, excludeUuid: ownUuid }).sameName[0];
                                if (clash) {
                                    throw new Error(`A data key named "${clash.name}" already exists${clash.dataType ? ` (${clash.dataType})` : ''}${clash.label ? ` — "${clash.label}"` : ''}. Use that key instead of creating another.`);
                                }
                            }
                        }

                        // The editor's list was made from `baseOptions`: apply only its own additions and
                        // removals to what is stored now, so a concurrent change is not overwritten.
                        if (Array.isArray(baseOptions) && Array.isArray(normalizedItem.options) && (draft || published)) {
                            normalizedItem.options = rebaseDataKeyOptions({
                                incoming: normalizedItem.options,
                                base: baseOptions,
                                replacements: optionReplacements,
                                current: ((draft ? draft.data?.options : published?.options) || []) as string[],
                            });
                        }

                        const existingUniqueKey = draft?.data?.uniqueKey || published?.uniqueKey || normalizedItem.uniqueKey || '';
                        const previousOptions = (draft?.data?.options || published?.options || []) as string[];
                        const nextOptions = normalizedItem.options !== undefined
                            ? (normalizedItem.options || [])
                            : previousOptions;
                        // An option still on the published key also counts as removable when the draft
                        // no longer lists it.
                        const publishedOptionsForDraft = !draft?.dataKeyId ? [] : ((await executor.query.dataKeys.findFirst({
                            where: eq(dataKeys.uuid, draft.dataKeyId),
                            columns: { options: true, },
                        }))?.options || []) as string[];
                        const reconciledDeletedUniqueKeys = deletedUniqueKeys.filter(key =>
                            (previousOptions.includes(key) || publishedOptionsForDraft.includes(key)) && !nextOptions.includes(key),
                        );

                        // Newly added options must exist, keep the pool single-typed,
                        // and never create circular references.
                        if (nextOptions.some(option => !previousOptions.includes(option))) {
                            const validationLibrary = await getValidationLibrary();
                            const parentEntry = validationLibrary.find((k) => `${k.uniqueKey || ''}`.trim() === `${existingUniqueKey}`.trim());
                            const parentTitle = normalizedItem.label || normalizedItem.name || parentEntry?.label || parentEntry?.name || existingUniqueKey;
                            const optionsError = validateDataKeyOptionsAddition({
                                dataKeys: validationLibrary,
                                parentUniqueKey: existingUniqueKey,
                                previousOptions,
                                nextOptions,
                                // an import mirrors the source editor, which already has this option pool
                                ...(draftOrigin === 'import' ? {
                                    onTypeMismatch: (message: string) => warnings.push(
                                        `Data key "${parentTitle}": ${message} Imported as it is on the source editor.`,
                                    ),
                                } : {}),
                            });
                            if (optionsError) throw new Error(optionsError);
                        }

                        // Validate the unlink plan BEFORE writing the draft so a bad
                        // replacement can never leave a half-applied save behind.
                        const unlinkPlan = await buildOptionUnlinkPlan({
                            deletedUniqueKeys: reconciledDeletedUniqueKeys,
                            optionReplacements,
                            parentUniqueKey: existingUniqueKey,
                            savedOptions: nextOptions,
                            hasExistingEntity: !!draft || !!published,
                            client: executor,
                        });

                        if (draft) {
                            const publishedForDraft = !draft.dataKeyId ? null : await executor.query.dataKeys.findFirst({
                                where: eq(dataKeys.uuid, draft.dataKeyId),
                                columns: {
                                    confidential: true,
                                    confidentialLabelOnly: true,
                                    name: true,
                                },
                            });

                            const data = {
                                ...draft.data,
                                ...normalizedItem,
                            };
                            const resolvedConfidential = resolveConfidential({
                                incoming: normalizedItem,
                                existing: draft.data,
                                fallback: publishedForDraft?.confidential,
                            });
                            const resolvedConfidentialLabelOnly = resolveConfidentialLabelOnly({
                                incoming: normalizedItem,
                                existing: draft.data,
                                fallback: publishedForDraft?.confidentialLabelOnly,
                            });
                            if (resolvedConfidential && resolvedConfidentialLabelOnly) {
                                errors.push(
                                    `Data key "${data.name || dataKeyUuid}" cannot be both Confidential and Confidential (label only).`,
                                );
                                continue;
                            }
                            data.confidential = resolvedConfidential;
                            data.confidentialLabelOnly = resolvedConfidentialLabelOnly;

                            // Keys created for NUID Search edit like any other; only the
                            // provenance marker is kept when an edit doesn't send it.
                            if (isNuidManagedDataKey(draft.data as any)) {
                                (data as any).metadata = { ...((data as any).metadata || {}), managed: NUID_MANAGED };
                            }

                            await executor
                                .update(dataKeysDrafts)
                                .set({
                                    data,
                                    name: data.name,
                                    uniqueKey: data.uniqueKey,
                                    draftOrigin,
                                    // An ownerless draft is claimed by the next authenticated editor.
                                    ...(!draft.createdByUserId && userId ? { createdByUserId: userId } : {}),
                                })
                                // The draft may have matched by uniqueKey under a different uuid.
                                .where(eq(dataKeysDrafts.uuid, draft.uuid));
                            trackRename(draft.data?.name, data.name);

                            if (data.uniqueKey) {
                                propagationMatchUniqueKeysByDataKey[data.uniqueKey] = Array.from(new Set([
                                    `${draft.uniqueKey || ''}`.trim(),
                                    `${normalizedItem.uniqueKey || ''}`.trim(),
                                    `${data.uniqueKey || ''}`.trim(),
                                ].filter(Boolean)));
                            }

                            if (data.uniqueKey) uniqueKeys.push(data.uniqueKey);
                        } else {
                            const uniqueKey = published?.uniqueKey || await createNewUniqueKey(executor, normalizedItem.uniqueKey || '');

                            const data = {
                                ...published,
                                ...normalizedItem,
                                uniqueKey,
                                uuid: dataKeyUuid,
                                version: published?.version ? (published.version + 1) : 1,
                            } as typeof dataKeys.$inferSelect;
                            const resolvedConfidential = resolveConfidential({ incoming: normalizedItem, existing: published });
                            const resolvedConfidentialLabelOnly = resolveConfidentialLabelOnly({ incoming: normalizedItem, existing: published });
                            if (resolvedConfidential && resolvedConfidentialLabelOnly) {
                                errors.push(
                                    `Data key "${data.name || dataKeyUuid}" cannot be both Confidential and Confidential (label only).`,
                                );
                                continue;
                            }
                            data.confidential = resolvedConfidential;
                            data.confidentialLabelOnly = resolvedConfidentialLabelOnly;

                            if (isNuidManagedDataKey(published as any)) {
                                data.metadata = { ...((data as any).metadata || {}), managed: NUID_MANAGED } as any;
                            }

                            await executor.insert(dataKeysDrafts).values({
                                data,
                                uuid: dataKeyUuid,
                                dataKeyId: published?.uuid,
                                name: data.name,
                                uniqueKey,
                                draftOrigin,
                                createdByUserId: userId,
                            });
                            trackRename(published?.name, data.name);

                            if (data.uniqueKey) {
                                propagationMatchUniqueKeysByDataKey[data.uniqueKey] = Array.from(new Set([
                                    `${published?.uniqueKey || ''}`.trim(),
                                    `${normalizedItem.uniqueKey || ''}`.trim(),
                                    `${data.uniqueKey || ''}`.trim(),
                                ].filter(Boolean)));
                            }

                            uniqueKeys.push(data.uniqueKey);
                        }

                        if (unlinkPlan) {
                            progress.step('unlinking');
                            const unlinkRes = await _deleteReferencedDataKeyOptions({
                                userId,
                                uniqueKeys: unlinkPlan.deletedUniqueKeys,
                                scope: {
                                    parentUniqueKeys: [unlinkPlan.parentUniqueKey],
                                    replacements: unlinkPlan.replacements,
                                },
                                client: executor,
                            });
                            if (unlinkRes.errors?.length) throw new Error(unlinkRes.errors.join(', '));
                            if (unlinkRes.skipped?.length && refuseOthersDrafts) {
                                throw new Error(
                                    `Not saved: removing ${reconciledDeletedUniqueKeys.length === 1 ? 'this option' : 'these options'} would change ${unlinkRes.skipped.length === 1 ? 'a question' : `${unlinkRes.skipped.length} questions`} that another user is still editing (unpublished): ` +
                                    describeOthersDrafts(unlinkRes.skipped) +
                                    '. Ask them to publish or discard their changes first (an admin can take over drafts that have no owner).',
                                );
                            }
                            if (unlinkRes.skipped?.length) {
                                warnings.push(
                                    `${unlinkRes.skipped.length} question${unlinkRes.skipped.length === 1 ? '' : 's'} still list the removed option${reconciledDeletedUniqueKeys.length === 1 ? '' : 's'} because another user has unpublished changes there: ` +
                                    describeOthersDrafts(unlinkRes.skipped),
                                );
                            }
                        }
                    }
                } catch(e: any) {
                    errors.push(describeError(e));
                }
            }

            // Any per-item failure aborts and rolls back the whole save — a
            // partially-applied batch is worse than a retried one.
            if (errors.length) {
                throw new Error(errors.join(', '));
            }

            if (draftOrigin === "import") {
                await enforceDraftOriginForTouchedDataKeys({
                    uniqueKeys,
                    userId,
                    draftOrigin,
                    client: executor,
                });
            }

            if (updateRefs && uniqueKeys.length) {
                const { data: savedDataKeys, } = await _getDataKeys({ uniqueKeys, client: executor, });
                const updateRefsRes = await _updateDataKeysRefs({
                    dataKeys: savedDataKeys,
                    broadcastAction: false,
                    userId,
                    draftOrigin: propagatedDraftOrigin || (draftOrigin === "import" ? "import" : "data_key_sync"),
                    matchUniqueKeysByDataKey: propagationMatchUniqueKeysByDataKey,
                    keepAsImportedScriptIds,
                    followLibraryEntityIds,
                    client: executor,
                    onProgress: (stage, done, total) => {
                        progress.step(stage);
                        if (total) progress.count(stage, done || 0, total);
                    },
                });
                if (updateRefsRes.errors?.length || !updateRefsRes.success) {
                    throw new Error(updateRefsRes.errors?.length
                        ? updateRefsRes.errors.join(', ')
                        : 'Failed to update related scripts references');
                }
                refsSaved = (updateRefsRes.info?.savedScreens || 0)
                    + (updateRefsRes.info?.savedDiagnoses || 0)
                    + (updateRefsRes.info?.savedProblems || 0);
                response.info = {
                    ...response.info,
                    refs: {
                        info: updateRefsRes.info,
                        affected: updateRefsRes.affected,
                    },
                };

                const othersDrafts = updateRefsRes.othersDrafts || [];
                if (othersDrafts.length && refuseOthersDrafts) {
                    throw new Error(
                        `Not saved: this change would also update ${othersDrafts.length === 1 ? 'a question' : `${othersDrafts.length} questions`} that another user is still editing (unpublished): ` +
                        describeOthersDrafts(othersDrafts) +
                        '. Ask them to publish or discard their changes first (an admin can take over drafts that have no owner).',
                    );
                }
                if (othersDrafts.length) {
                    warnings.push(
                        `${othersDrafts.length} question${othersDrafts.length === 1 ? ' is' : 's are'} in another user's unpublished draft and ${othersDrafts.length === 1 ? 'was' : 'were'} updated there; ${othersDrafts.length === 1 ? 'it goes' : 'they go'} live when that user publishes: ` +
                        describeOthersDrafts(othersDrafts),
                    );
                }

                // The refs sync renamed field keys and option values in these
                // scripts; bring their conditions along ($Old, $Parent = 'Old').
                // Each rename is only applied where the script itself shows it.
                // A script kept as imported is left out, unless the import kept some of this editor's own
                // entities in it: they were renamed with the library, and their conditions must follow.
                // (The rename evidence rule leaves the imported parts' text alone where it still means
                // something.)
                const keptAsImported = new Set(keepAsImportedScriptIds || []);
                const followingLibrary = !!followLibraryEntityIds?.length;
                const affectedScriptIds = (updateRefsRes.affected?.scripts || [])
                    .map((script) => script.scriptId)
                    .filter((scriptId) => !!scriptId && (followingLibrary || !keptAsImported.has(scriptId)));
                if (nameRenames.length && affectedScriptIds.length) {
                    progress.step('conditions');
                    const conditionsRes = await _syncConditionRefsAfterReplacement({
                        renamesByScriptId: Object.fromEntries(affectedScriptIds.map((scriptId) => [scriptId, nameRenames])),
                        userId,
                        client: executor,
                        refuseOthersDrafts,
                    });
                    if (conditionsRes.errors?.length) throw new Error(conditionsRes.errors.join(', '));
                    response.info = { ...response.info, conditionsRewritten: conditionsRes.rewritten };
                }
            }

            if (warnings.length) {
                response.warnings = [...(response.warnings || []), ...warnings];
            }
        };

        // Unlinking options from a parent rewrites the scripts that use it:
        // record it (preview, conflict check, revert) like merges and deletes.
        const unlinkItems = dataParam.filter((item) => (item.deletedUniqueKeys || []).some((key) => `${key || ''}`.trim()));
        const recorded = !client && (dryRun || unlinkItems.length > 0);

        // Run atomically: either every draft write, unlink sync, and refs update
        // lands, or none do. With a client we run inside the caller's transaction
        // as a savepoint (same connection, so no deadlock): a failure undoes only
        // this save's writes, and a dry run rolls itself back.
        if (client) {
            const DRY_RUN = new Error('data key save dry run');
            try {
                await client.transaction(async (savepoint) => {
                    await executeSave(savepoint);
                    if (dryRun) throw DRY_RUN;
                });
            } catch (e) {
                if (e !== DRY_RUN) throw e;
            }
        } else if (recorded) {
            const parentKeys = uniqueValues(dataParam.map((item) => item.uniqueKey || ''));
            const childKeys = uniqueValues(unlinkItems.flatMap((item) => [
                ...(item.deletedUniqueKeys || []),
                ...Object.values(item.optionReplacements || {}),
            ]));
            const involved = await _getDataKeys({ uniqueKeys: uniqueValues([...parentKeys, ...childKeys]) });
            if (involved.errors?.length) throw new Error(involved.errors[0]);
            const byUniqueKey = new Map(involved.data.map((dataKey) => [dataKey.uniqueKey, dataKey]));
            const byId = new Map(involved.data.map((dataKey) => [dataKey.uuid, dataKey]));

            // The save rewrites the scripts that reference the saved keys.
            const refs = !parentKeys.length ? { data: [] as { refType: string; data: any }[] } : await _getDataKeysRefs({ uniqueKeys: parentKeys });
            const scriptTitles = new Map<string, string>();
            const scriptIds = uniqueValues(refs.data.map((ref) => {
                const scriptId = `${ref.data?.scriptId || ref.data?.scriptDraftId || ''}`;
                if (scriptId && ref.data?.scriptTitle) scriptTitles.set(scriptId, ref.data.scriptTitle);
                return scriptId;
            }));

            const parent = byUniqueKey.get(parentKeys[0]);
            const parentTitle = parent?.name || parent?.label || parentKeys[0] || 'data key';
            const unlinkedKeys = uniqueValues(unlinkItems.flatMap((item) => item.deletedUniqueKeys || []));
            const replacedCount = unlinkedKeys.filter((key) => unlinkItems.some((item) => `${item.optionReplacements?.[key] || ''}`.trim())).length;
            const removedCount = unlinkedKeys.length - replacedCount;
            const operationTitle = [
                removedCount ? `Unlink ${removedCount} option${removedCount === 1 ? '' : 's'}` : '',
                replacedCount ? `${removedCount ? 'replace' : 'Replace'} ${replacedCount} option${replacedCount === 1 ? '' : 's'}` : '',
            ].filter(Boolean).join(' and ');

            const outcome = await runRecordedDataKeyOperation({
                dryRun,
                userId,
                snapshotScope: {
                    scriptIds,
                    dataKeyIds: uniqueValues([...dataParam.map((item) => item.uuid || ''), ...involved.data.map((dataKey) => dataKey.uuid)]),
                    dataKeyUniqueKeys: uniqueValues([...parentKeys, ...childKeys]),
                },
                titles: {
                    script: (id) => scriptTitles.get(id) || 'a script',
                    dataKey: (id) => byId.get(id)?.name || 'a data key',
                },
                describeKey: reportKeyDescriber(byUniqueKey),
                run: async (tx) => {
                    await executeSave(tx);
                    // the report and the before/after snapshot are built next
                    progress.step('recording');
                },
                record: () => ({
                    kind: 'unlink',
                    title: `${operationTitle} ${replacedCount ? 'in' : 'from'} “${parentTitle}”`,
                    scope: 'library',
                    subjectUniqueKey: parentKeys[0] || '',
                    subjectName: parentTitle,
                    affectedUniqueKeys: uniqueValues(unlinkItems.flatMap((item) => item.deletedUniqueKeys || [])),
                    scriptIds,
                    request: {
                        parentUniqueKey: parentKeys[0],
                        deletedUniqueKeys: uniqueValues(unlinkItems.flatMap((item) => item.deletedUniqueKeys || [])),
                        optionReplacements: Object.assign({}, ...unlinkItems.map((item) => item.optionReplacements || {})),
                        unlinkedKeys: childKeys.map((uniqueKey) => {
                            const key = byUniqueKey.get(uniqueKey);
                            return { uniqueKey, name: key?.name || '', label: key?.label || '' };
                        }),
                    },
                    reportExtras: { deletedDataKeyIds: [] },
                }),
            });

            response.preview = outcome.preview;
            response.operationId = outcome.operationId;

            if (!dryRun) {
                socket.emit('data_changed', 'save_data_keys');
                if (broadcastAction && refsSaved) socket.emit('data_changed', 'save_scripts');
            }
        } else {
            await db.transaction(async (tx) => {
                await lockContentWritesInTransaction(tx);
                await executeSave(tx);
            });

            // Emit only when we own the transaction — a joined transaction may
            // still roll back after we return.
            socket.emit('data_changed', 'save_data_keys');
            if (broadcastAction && refsSaved) socket.emit('data_changed', 'save_scripts');
        }

        if (saveWarnings.length) response.warnings = Array.from(new Set(saveWarnings));
        response.success = true;
        return response;
    } catch(e: any) {
        // Drizzle wraps database errors ("Failed query: …"); the reason (constraint, detail) is on e.cause.
        const cause = e?.cause;
        const reason = cause?.message
            ? [cause.message, cause.detail, cause.constraint_name || cause.constraint ? `constraint ${cause.constraint_name || cause.constraint}` : ''].filter(Boolean).join(' | ')
            : '';
        response.success = false;
        // what happened, in words (lib/server/db-errors.ts); the raw query stays in the log
        response.errors = [describeDatabaseError(e) ? `The data keys could not be saved: ${describeDatabaseError(e)}.` : e.message];
        logger.error('_saveDataKeys ERROR', e.message, reason ? `CAUSE: ${reason}` : '');
        return { success: false, errors: response.errors, };
    } finally {
        progress.finish();
    }
}

export async function _saveDataKeysIfNotExist({
    data,
    ...params
}: SaveDataKeysParams): Promise<SaveDataKeysResponse> {
    try {
        const uniqueKeys = data.map(item => item.uniqueKey!).filter(n => n);

        const saved = await _getDataKeys({ uniqueKeys, client: params.client, });

        data = data.filter(item => {
            const existing = saved.data.find(dk => dk.uniqueKey === item.uniqueKey);

            if (existing) return false;

            return true;
        });

        const res = await _saveDataKeys({
            ...params,
            data: data.map(item => ({
                ...item,
                uuid: undefined,
                id: undefined,
                createdAt: undefined,
                updatedAt: undefined,
                publishDate: undefined,
                deletedAt: undefined,
                version: undefined,
                createdByUserId: params.userId,
            })),
        });

        return res;
    } catch(e: any) {
        return {
            success: false,
            errors: [describeError(e)],
        };
    }
}

export async function _saveDataKeysUpdateIfExist({
    data,
    ...params
}: SaveDataKeysParams): Promise<SaveDataKeysResponse> {
    try {
        const uniqueKeys = data.map(item => item.uniqueKey!).filter(n => n);

        const saved = await _getDataKeys({ uniqueKeys, client: params.client, });

        const res = await _saveDataKeys({
            ...params,
            data: data.map(item => {
                const existing = saved.data.find(dk => dk.uniqueKey === item.uniqueKey);

                return {
                    ...item,
                    uuid: existing?.uuid,
                    id: existing?.id,
                    createdAt: existing?.createdAt,
                    updatedAt: existing?.updatedAt,
                    publishDate: existing?.publishDate,
                    deletedAt: existing?.deletedAt,
                    version: existing?.version,
                    createdByUserId: params.userId,
                };
            }),
        });

        return res;
    } catch(e: any) {
        return {
            success: false,
            errors: [describeError(e)],
        };
    }
}
