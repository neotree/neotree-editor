import { eq, inArray } from 'drizzle-orm';

import logger from '@/lib/logger';
import db from '@/databases/pg/drizzle';
import { dataKeys, dataKeysDrafts, pendingDeletion, } from '@/databases/pg/schema';
import socket from '@/lib/socket';
import { type DataKey, _getDataKeys } from '@/databases/queries/data-keys';
import { _getDiagnoses, _getProblems, _getScreens, _getScripts } from '@/databases/queries/scripts';
import { buildDataKeysDeleteImpact, type DataKeyDeleteImpactItem } from '@/lib/data-key-delete-impact';
import { getDataKeyReplacementCompatibilityError } from '@/lib/data-key-option-compatibility';
import { getBlockedChildDeletions, getDataKeyParentTitle } from '@/lib/data-key-children';
import { resolveScriptRemovalExclusions, resolveScriptsOnlyPlan } from '@/lib/data-key-script-removals';
import { assertDraftOwner } from '@/lib/server/draft-owner';
import { _deleteReferencedDataKeyOptions } from './_delete-referenced-options';
import { _updateDataKeysRefs } from './_update_data_keys_refs';
import { reportKeyDescriber, runRecordedDataKeyOperation, type OperationPreview } from './_recorded-operation';
import { _syncConditionRefsAfterReplacement } from './_sync_condition_refs';
import { uniqueValues } from '@/lib/unique-values';

export type DeleteDataKeysParams = {
    dataKeysIds: string[];
    broadcastAction?: boolean;
    userId?: string | null;
    replacements?: Record<string, string>;
    /**
     * "Delete anyway": permits deleting used keys without a replacement. Any
     * replacements provided are still applied; the remaining references are
     * removed/cleared from the affected scripts. Never the default — the UI
     * sets this only after an explicit user confirmation.
     */
    allowMissingReplacements?: boolean;
    /**
     * Per-script exceptions to a chosen replacement: target uuid -> scriptIds
     * whose references are REMOVED instead of replaced. Validated against the
     * freshly computed impact; unknown script ids fall back to the default
     * action (replace).
     */
    scriptRemovals?: Record<string, string[]>;
    /**
     * "Selected scripts only": target uuid -> scriptIds the operation applies
     * to. When set, the keys STAY in the library — only the selected scripts
     * change (replaced, or removed where there is no replacement / the script
     * is in `scriptRemovals`). Unselected scripts are never touched.
     */
    scriptsOnly?: Record<string, string[]>;
    /**
     * Replace each key with its replacement in EVERY script that uses it now, keeping the keys in the
     * library (Replace on a standalone option). The scripts come from the usage computed here, never
     * from the client, so a script that started using the key after the dialog opened is included.
     * Every key needs a replacement; nothing is removed.
     */
    replaceEverywhere?: boolean;
    /** Run everything, report what would change, then roll back. */
    dryRun?: boolean;
};

export type DeleteDataKeysResponse = {
    success: boolean;
    errors?: string[];
    /** What changes (dry run) or changed (real run) in each script. */
    preview?: OperationPreview & { deletedDataKeyIds: string[] };
    /** The recorded operation, for its report and revert (real runs only). */
    operationId?: string;
};

function getDataKeyTitle(dataKey?: Pick<DataKey, 'name' | 'label' | 'uniqueKey'> | null) {
    return dataKey?.name || dataKey?.label || dataKey?.uniqueKey || 'Data key';
}


async function applyRequiredDeletionReplacements({
    targets,
    allDataKeys,
    impact,
    replacements,
    allowMissingReplacements,
    scriptRemovals,
    excludeScriptIdsByAlias: excludeScriptIdsByAliasParam,
    onlyScriptIdsByAlias,
    userId,
    client,
}: {
    targets: DataKey[];
    allDataKeys: DataKey[];
    impact: DataKeyDeleteImpactItem[];
    replacements: Record<string, string>;
    allowMissingReplacements?: boolean;
    scriptRemovals?: Record<string, string[]>;
    /** Overrides the exclusions derived from `scriptRemovals` (scripts-only mode). */
    excludeScriptIdsByAlias?: Record<string, string[]>;
    /** Scripts-only mode: the only scripts each alias may be rewritten in. */
    onlyScriptIdsByAlias?: Record<string, string[]>;
    userId?: string | null;
    client: Parameters<typeof _updateDataKeysRefs>[0]["client"];
}) {
    const usedTargetIds = new Set(impact.filter((item) => item.scripts.length > 0).map((item) => item.dataKeyId));
    const usedTargets = targets.filter((target) => usedTargetIds.has(target.uuid));
    if (!usedTargets.length) return;

    const replacementIds = uniqueValues(Object.values(replacements || {}));
    const targetsById = new Map(targets.map((target) => [target.uuid, target]));
    const replacementById = new Map(allDataKeys
        .filter((dataKey) => replacementIds.includes(dataKey.uuid))
        .map((replacement) => [replacement.uuid, replacement]));
    const deletedIds = new Set(targets.map((target) => target.uuid));
    const aliasesByReplacementUniqueKey: Record<string, string[]> = {};
    const replacementKeysById = new Map<string, DataKey>();
    const appliedReplacements: { target: DataKey; replacement: DataKey }[] = [];

    for (const target of usedTargets) {
        const replacementId = `${replacements?.[target.uuid] || ''}`.trim();
        const targetTitle = getDataKeyTitle(target);

        // Parent keys (keys with child options) are never replaced — a valid
        // replacement would need a superset option pool, which is practically
        // unsatisfiable. Their references are removed instead, which needs the
        // same explicit "delete anyway" as any key left without a replacement.
        if ((target.options || []).length) {
            if (replacementId) {
                throw new Error(`"${targetTitle}" is a parent data key and cannot be replaced. Delete it without a replacement instead.`);
            }
            if (allowMissingReplacements) continue;
            throw new Error(`"${targetTitle}" is a parent data key used in scripts. It can't be replaced, so deleting it removes it from those scripts: confirm "Delete anyway" to go ahead.`);
        }

        if (!replacementId) {
            // "Delete anyway": the user explicitly accepted that this key's
            // references get removed instead of replaced.
            if (allowMissingReplacements) continue;
            throw new Error(`Choose a replacement before deleting "${targetTitle}" because it is used in scripts.`);
        }

        if (!targetsById.has(target.uuid)) {
            throw new Error(`Could not validate "${targetTitle}" for deletion.`);
        }

        const replacement = replacementById.get(replacementId);
        if (!replacement) {
            throw new Error(`The replacement selected for "${targetTitle}" could not be found.`);
        }

        if (deletedIds.has(replacement.uuid)) {
            throw new Error(`"${getDataKeyTitle(replacement)}" cannot replace "${targetTitle}" because it is also being deleted.`);
        }

        const compatibilityError = getDataKeyReplacementCompatibilityError({
            target,
            replacement,
        });
        if (compatibilityError) {
            throw new Error(`"${getDataKeyTitle(replacement)}" cannot replace "${targetTitle}". ${compatibilityError}`);
        }

        if (!target.uniqueKey || !replacement.uniqueKey) {
            throw new Error(`"${targetTitle}" cannot be safely replaced because it is missing a unique key.`);
        }

        const aliases = aliasesByReplacementUniqueKey[replacement.uniqueKey] || [];
        aliasesByReplacementUniqueKey[replacement.uniqueKey] = uniqueValues([...aliases, target.uniqueKey]);

        replacementKeysById.set(replacement.uuid, replacement);
        appliedReplacements.push({ target, replacement });
    }

    const replacementKeys = Array.from(replacementKeysById.values());
    if (!replacementKeys.length) return;

    // Per-script exceptions: references in these scripts are left for the strip
    // step to remove instead of being rewritten to the replacement. Unknown or
    // stale script ids are dropped so new usage gets the default action.
    const excludeScriptIdsByAlias = excludeScriptIdsByAliasParam || resolveScriptRemovalExclusions({
        impact,
        replacements: replacements || {},
        scriptRemovals: scriptRemovals || {},
    });

    // Only rewrite references that point at the deleted keys. Existing usages of
    // the replacement keys should not be touched by a delete-replace operation.
    const updateRes = await _updateDataKeysRefs({
        dataKeys: replacementKeys,
        userId: userId || undefined,
        draftOrigin: "data_key_sync",
        broadcastAction: false,
        matchUniqueKeysByDataKey: aliasesByReplacementUniqueKey,
        includePrimaryUniqueKeys: false,
        excludeScriptIdsByAlias,
        onlyScriptIdsByAlias,
        client,
    });

    if (updateRes.errors?.length) {
        throw new Error(updateRes.errors[0]);
    }

    // Conditions refer to keys by name, so a replacement with a different name
    // would leave `$Old` behind. Rewrite them in the scripts that received it.
    const renamesByScriptId: Record<string, { from: string; to: string }[]> = {};
    for (const { target, replacement } of appliedReplacements) {
        const excluded = new Set(excludeScriptIdsByAlias[target.uniqueKey] || []);
        const only = onlyScriptIdsByAlias?.[target.uniqueKey] ? new Set(onlyScriptIdsByAlias[target.uniqueKey]) : null;
        const scripts = impact.find((item) => item.dataKeyId === target.uuid)?.scripts || [];
        for (const { scriptId } of scripts) {
            if (excluded.has(scriptId) || (only && !only.has(scriptId))) continue;
            (renamesByScriptId[scriptId] ||= []).push({ from: target.name || '', to: replacement.name || '' });
        }
    }

    const conditionsRes = await _syncConditionRefsAfterReplacement({
        renamesByScriptId,
        userId: userId || undefined,
        client,
    });
    if (conditionsRes.errors?.length) {
        throw new Error(conditionsRes.errors[0]);
    }
}

/**
 * Drops the keys' drafts and queues the published rows for deletion on the
 * next publish. Callers must already have cleared or replaced their references.
 */
export async function queueDataKeysDeletion({
    dataKeysIds,
    userId,
    client,
}: {
    dataKeysIds: string[];
    userId?: string | null;
    client: NonNullable<Parameters<typeof _updateDataKeysRefs>[0]["client"]>;
}) {
    if (!dataKeysIds.length) return;

    await client.delete(dataKeysDrafts).where(inArray(dataKeysDrafts.uuid, dataKeysIds));

    const dataKeysArr = await client
        .select({
            dataKeyId: dataKeys.uuid,
            pendingDeletion: pendingDeletion.dataKeyId,
        })
        .from(dataKeys)
        .leftJoin(pendingDeletion, eq(pendingDeletion.dataKeyId, dataKeys.uuid))
        .where(inArray(dataKeys.uuid, dataKeysIds));

    const pendingDeletionInsertData = dataKeysArr.filter(s => !s.pendingDeletion).map(s => ({
        dataKeyId: s.dataKeyId,
        createdByUserId: userId,
    }));

    if (pendingDeletionInsertData.length) await client.insert(pendingDeletion).values(pendingDeletionInsertData);
}

export async function _deleteAllDataKeysDrafts(opts?: {
    userId?: string | null;
}): Promise<boolean> {
    try {
        await db.delete(dataKeysDrafts).where(!opts?.userId ? undefined : eq(dataKeysDrafts.createdByUserId, opts.userId));
        return true;
    } catch(e: any) {
        throw e;
    }
}

export async function _deleteDataKeys(
    { dataKeysIds: dataKeysIdsParam, broadcastAction, userId, replacements = {}, allowMissingReplacements, scriptRemovals: scriptRemovalsParam = {}, scriptsOnly: scriptsOnlyParam, replaceEverywhere, dryRun, }: DeleteDataKeysParams,
) {
    const response: DeleteDataKeysResponse = { success: false, };
    // Replace everywhere works out its scripts from the usage below, never from the request.
    let scriptsOnly = replaceEverywhere ? {} as Record<string, string[]> : scriptsOnlyParam;
    const scriptRemovals = replaceEverywhere ? {} as Record<string, string[]> : scriptRemovalsParam;

    try {
        // nobody could see, publish or discard a draft without an owner
        await assertDraftOwner(userId);
        const dataKeysIds = uniqueValues(dataKeysIdsParam);

        if (dataKeysIds.length) {
            const [dataKeysRes, screensRes, diagnosesRes, problemsRes, scriptsRes] = await Promise.all([
                _getDataKeys({ returnDraftsIfExist: true }),
                _getScreens({ returnDraftsIfExist: true }),
                _getDiagnoses({ returnDraftsIfExist: true }),
                _getProblems({ returnDraftsIfExist: true }),
                _getScripts({ returnDraftsIfExist: true }),
            ]);
            const loadErrors = [
                ...(dataKeysRes.errors || []),
                ...(screensRes.errors || []),
                ...(diagnosesRes.errors || []),
                ...(problemsRes.errors || []),
                ...(scriptsRes.errors || []),
            ];
            if (loadErrors.length) throw new Error(loadErrors[0]);

            const targets = dataKeysRes.data.filter((dataKey) => dataKeysIds.includes(dataKey.uuid));

            // Child keys stay deletable only when every parent that links them is
            // part of the same deletion batch; otherwise the parent would keep a
            // dangling option reference.
            const blockedChildDeletions = getBlockedChildDeletions({
                dataKeys: dataKeysRes.data,
                targets,
            });
            if (blockedChildDeletions.length) {
                const blocked = blockedChildDeletions[0];
                const parentTitles = blocked.parents.map((parent) => `"${getDataKeyParentTitle(parent)}"`).join(', ');
                const childTitle = blocked.name || blocked.label || blocked.uniqueKey;
                // Selected scripts deletes nothing from the library, but an option swapped inside scripts
                // would no longer be one its parent offers: options change through their parent.
                throw new Error(scriptsOnly
                    ? `"${childTitle}" is an option of ${parentTitles}, so it can't be replaced or removed script by script: ` +
                        `that would leave screens showing an option the parent doesn't offer. Open the parent data key and unlink it there ` +
                        `(choose a replacement to swap it), which updates every script using that parent.`
                    : `Cannot delete "${childTitle}" because it is a child option of ${parentTitles}. ` +
                        `Unlink it from the parent data key${blocked.parents.length === 1 ? '' : 's'} first.`);
            }

            const impact = buildDataKeysDeleteImpact({
                dataKeys: dataKeysRes.data,
                screens: screensRes.data,
                diagnoses: diagnosesRes.data,
                problems: problemsRes.data,
                scripts: scriptsRes.data,
                dataKeysIds,
            });

            if (replaceEverywhere) {
                const missing = targets.find((target) => !replacements?.[target.uuid]);
                if (missing) throw new Error(`Choose a replacement for "${getDataKeyTitle(missing)}".`);
                scriptsOnly = Object.fromEntries(impact.map((item) => [item.dataKeyId, item.scripts.map((script) => script.scriptId)]));
            }

            const byUniqueKey = new Map(dataKeysRes.data.map((dataKey) => [dataKey.uniqueKey, dataKey]));
            const byId = new Map(dataKeysRes.data.map((dataKey) => [dataKey.uuid, dataKey]));
            const scriptTitles = new Map<string, string>();
            impact.forEach((item) => item.scripts.forEach((script) => scriptTitles.set(script.scriptId, script.scriptTitle)));
            const replacementIds = uniqueValues(Object.values(replacements || {}));
            const replacementKeys = dataKeysRes.data.filter((dataKey) => replacementIds.includes(dataKey.uuid));
            const titleOf = (dataKey?: DataKey) => getDataKeyTitle(dataKey);
            const subject = targets.length === 1 ? `“${titleOf(targets[0])}”` : `${targets.length} data keys`;
            const operationParams = {
                dryRun,
                userId,
                titles: {
                    script: (id: string) => scriptTitles.get(id) || 'a script',
                    dataKey: (id: string) => titleOf(byId.get(id)),
                },
                describeKey: reportKeyDescriber(byUniqueKey),
            };

            if (scriptsOnly) {
                if (replaceEverywhere && !Object.values(scriptsOnly).some((scriptIds) => scriptIds.length)) {
                    throw new Error('Nothing to replace: no script uses this data key any more.');
                }
                const plan = resolveScriptsOnlyPlan({
                    impact,
                    replacements,
                    scriptSelections: scriptsOnly,
                    scriptRemovals,
                });
                if (!plan.selectedCount) {
                    throw new Error('Select at least one script to apply this change to.');
                }

                // Only keys that change somewhere take part; the rest stay as they are.
                const selectedKeys = new Set(Object.keys(plan.stripScriptIdsByUniqueKey));
                const selectedTargets = targets.filter((target) => selectedKeys.has(target.uniqueKey));
                const selectedReplacements = Object.fromEntries(Object.entries(replacements)
                    .filter(([targetId]) => selectedTargets.some((target) => target.uuid === targetId)));
                const selectedScriptIds = uniqueValues(Object.values(plan.stripScriptIdsByUniqueKey).flat());
                // Every script using every changed key, each replaced, none removed: the key was
                // replaced everywhere (Replace on a standalone option), not script by script.
                const replacedEverywhere = selectedTargets.length > 0 && selectedTargets.every((target) => {
                    if (!selectedReplacements[target.uuid]) return false;
                    const used = impact.find((item) => item.dataKeyId === target.uuid)?.scripts.map((script) => script.scriptId) || [];
                    const chosen = new Set(scriptsOnly?.[target.uuid] || []);
                    const removed = new Set(scriptRemovals?.[target.uuid] || []);
                    return used.every((scriptId) => chosen.has(scriptId) && !removed.has(scriptId));
                });

                const outcome = await runRecordedDataKeyOperation({
                    ...operationParams,
                    snapshotScope: {
                        scriptIds: selectedScriptIds,
                        dataKeyIds: uniqueValues([...selectedTargets.map((key) => key.uuid), ...replacementIds]),
                        dataKeyUniqueKeys: uniqueValues([...selectedTargets.map((key) => key.uniqueKey), ...replacementKeys.map((key) => key.uniqueKey)]),
                    },
                    run: async (tx) => {
                        await applyRequiredDeletionReplacements({
                            targets: selectedTargets,
                            allDataKeys: dataKeysRes.data,
                            impact,
                            replacements: selectedReplacements,
                            // Removal is the explicit choice for keys without a replacement.
                            allowMissingReplacements: true,
                            excludeScriptIdsByAlias: plan.replaceExclusionsByUniqueKey,
                            onlyScriptIdsByAlias: plan.replaceScriptIdsByUniqueKey,
                            userId,
                            client: tx,
                        });

                        const res = await _deleteReferencedDataKeyOptions({
                            userId: userId || undefined,
                            uniqueKeys: Array.from(selectedKeys),
                            scriptIdsByUniqueKey: plan.stripScriptIdsByUniqueKey,
                            client: tx,
                        });
                        if (res.errors?.length) throw new Error(res.errors[0]);
                        if (res.skipped?.length) {
                            throw new Error(
                                `Not saved: ${res.skipped.length === 1 ? 'a referenced draft is' : `${res.skipped.length} referenced drafts are`} still being edited by another user.`,
                            );
                        }
                    },
                    record: () => ({
                        kind: 'scripts',
                        title: replacedEverywhere
                            ? `Replace ${subject} in every script`
                            : `${Object.keys(selectedReplacements).length ? 'Replace or remove' : 'Remove'} ${subject} in selected scripts`,
                        scope: 'scripts',
                        subjectUniqueKey: selectedTargets[0]?.uniqueKey || '',
                        subjectName: titleOf(selectedTargets[0]),
                        affectedUniqueKeys: selectedTargets.map((key) => key.uniqueKey),
                        scriptIds: selectedScriptIds,
                        request: {
                            dataKeysIds,
                            replacements: selectedReplacements,
                            scriptRemovals,
                            scriptsOnly,
                            replacementKeys: replacementKeys.map((key) => ({ uuid: key.uuid, uniqueKey: key.uniqueKey, name: key.name, label: key.label })),
                            targetKeys: selectedTargets.map((key) => ({ uuid: key.uuid, uniqueKey: key.uniqueKey, name: key.name, label: key.label })),
                        },
                        reportExtras: { deletedDataKeyIds: [] },
                    }),
                });

                response.preview = { ...outcome.preview, deletedDataKeyIds: [] };
                response.operationId = outcome.operationId;
                response.success = true;
                return response;
            }

            const impactedScriptIds = uniqueValues(impact.flatMap((item) => item.scripts.map((script) => script.scriptId)));
            const outcome = await runRecordedDataKeyOperation({
                ...operationParams,
                snapshotScope: {
                    scriptIds: impactedScriptIds,
                    dataKeyIds: uniqueValues([...dataKeysIds, ...replacementIds]),
                    dataKeyUniqueKeys: uniqueValues([...targets.map((key) => key.uniqueKey), ...replacementKeys.map((key) => key.uniqueKey)]),
                },
                run: async (tx) => {
                    await applyRequiredDeletionReplacements({
                        targets,
                        allDataKeys: dataKeysRes.data,
                        impact,
                        replacements,
                        allowMissingReplacements,
                        scriptRemovals,
                        userId,
                        client: tx,
                    });

                    // Replacements have already rewritten their reachable references. Only strip
                    // a replaced key in scripts where the user explicitly chose removal; otherwise
                    // a missed rewrite must fail visibly instead of silently becoming a deletion.
                    const replacedTargetIds = new Set(
                        Object.entries(replacements)
                            .filter(([, replacementId]) => !!`${replacementId || ''}`.trim())
                            .map(([targetId]) => targetId),
                    );
                    const unreplacedUniqueKeys = uniqueValues(
                        targets
                            .filter(target => !replacedTargetIds.has(target.uuid))
                            .map(target => target.uniqueKey || ''),
                    );
                    const replacementRemovalScripts = resolveScriptRemovalExclusions({
                        impact,
                        replacements,
                        scriptRemovals,
                    });

                    const cleanupResults = [];
                    if (unreplacedUniqueKeys.length) {
                        cleanupResults.push(await _deleteReferencedDataKeyOptions({
                            userId: userId || undefined,
                            uniqueKeys: unreplacedUniqueKeys,
                            client: tx,
                        }));
                    }
                    const replacementKeysToStrip = Object.keys(replacementRemovalScripts);
                    if (replacementKeysToStrip.length) {
                        cleanupResults.push(await _deleteReferencedDataKeyOptions({
                            userId: userId || undefined,
                            uniqueKeys: replacementKeysToStrip,
                            scriptIdsByUniqueKey: replacementRemovalScripts,
                            client: tx,
                        }));
                    }

                    for (const cleanup of cleanupResults) {
                        if (cleanup.errors?.length) throw new Error(cleanup.errors[0]);
                        if (cleanup.skipped?.length) {
                            throw new Error(
                                `Not saved: ${cleanup.skipped.length === 1 ? 'a referenced draft is' : `${cleanup.skipped.length} referenced drafts are`} still being edited by another user.`,
                            );
                        }
                    }

                    await queueDataKeysDeletion({ dataKeysIds, userId, client: tx });
                },
                record: () => ({
                    kind: 'delete',
                    title: `${replacementIds.length ? 'Replace and delete' : 'Delete'} ${subject}`,
                    scope: 'library',
                    subjectUniqueKey: targets[0]?.uniqueKey || '',
                    subjectName: titleOf(targets[0]),
                    affectedUniqueKeys: targets.map((key) => key.uniqueKey),
                    scriptIds: impactedScriptIds,
                    request: {
                        dataKeysIds,
                        replacements,
                        allowMissingReplacements: !!allowMissingReplacements,
                        scriptRemovals,
                        replacementKeys: replacementKeys.map((key) => ({ uuid: key.uuid, uniqueKey: key.uniqueKey, name: key.name, label: key.label })),
                        targetKeys: targets.map((key) => ({ uuid: key.uuid, uniqueKey: key.uniqueKey, name: key.name, label: key.label })),
                    },
                    reportExtras: { deletedDataKeyIds: dataKeysIds },
                }),
            });

            response.preview = { ...outcome.preview, deletedDataKeyIds: dataKeysIds };
            response.operationId = outcome.operationId;
        }

        response.success = true;
    } catch(e: any) {
        response.success = false;
        response.errors = [e.message];
        logger.error('_deleteDataKeys ERROR', e.message);
    } finally {
        if (!response?.errors?.length && broadcastAction && !dryRun) {
            socket.emit('data_changed', scriptsOnly ? 'save_scripts' : 'delete_data_keys');
        }
        return response;
    }
}
