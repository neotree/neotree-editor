import { inArray } from 'drizzle-orm';

import db from '@/databases/pg/drizzle';
import type { DbOrTransaction } from '@/databases/pg/db-client';
import {
    dataKeys,
    dataKeysDrafts,
    diagnosesDrafts,
    pendingDeletion,
    problemsDrafts,
    screensDrafts,
    scriptsDrafts,
} from '@/databases/pg/schema';
import { addToSelection, collectReferencedKeyIds, type DraftSelection } from '@/lib/draft-selection';

/**
 * Publishing a selection (NEOAPP-1608). Before selections, all of a user's drafts went out together, so what a
 * change depended on always went with it. With a selection the publisher can tick a change without what it
 * needs, possibly on another page of the queue. This adds what is needed:
 *
 * - a never-published script, for the screens, diagnoses and problems of it that are selected;
 * - a new data key (or one being renamed) that a selected script, screen, diagnosis or problem uses, and the
 *   new keys a selected new key lists as its options;
 * - for a selected data key: the drafts its save cascaded into the scripts (draftOrigin "data_key_sync",
 *   e.g. a rename), so published scripts don't keep the old name. A draft the rename reached that has been
 *   edited since (no longer "data_key_sync") holds the new name with other edits: it is not added silently,
 *   the publisher is asked to select it too;
 * - for a selected script deletion: the script's other queued changes, which would otherwise stay queued
 *   against a deleted script.
 *
 * Only changes the publisher may publish are added (theirs, or everyone's for an admin publishing everyone's).
 * Something needed that belongs to someone else is returned as `blocked`: the selection can't go out without it.
 */
/** Something the expansion added, by the entity type the pending draft queue uses and every id it goes by. */
export type AddedEntity = { entityType: 'script' | 'screen' | 'diagnosis' | 'problem' | 'data_key'; ids: string[] };

export async function _expandPublishSelection({
    selection,
    userId,
    client = db,
}: {
    selection: DraftSelection;
    /** Whose drafts may be published: null = everyone's. */
    userId: string | null;
    client?: DbOrTransaction;
}): Promise<{ selection: DraftSelection; added: string[]; blocked: string[]; addedEntities: AddedEntity[] }> {
    const next: DraftSelection = JSON.parse(JSON.stringify(selection));
    const added: string[] = [];
    const blocked = new Set<string>();

    const [scriptRows, screenRows, diagnosisRows, problemRows, keyRows, deletionRows] = await Promise.all([
        client.select({
            id: scriptsDrafts.scriptDraftId, scriptId: scriptsDrafts.scriptId, entityId: scriptsDrafts.scriptId, data: scriptsDrafts.data,
            owner: scriptsDrafts.createdByUserId, origin: scriptsDrafts.draftOrigin,
        }).from(scriptsDrafts),
        client.select({
            id: screensDrafts.screenDraftId, scriptId: screensDrafts.scriptId, scriptDraftId: screensDrafts.scriptDraftId, entityId: screensDrafts.screenId,
            data: screensDrafts.data, owner: screensDrafts.createdByUserId, origin: screensDrafts.draftOrigin,
        }).from(screensDrafts),
        client.select({
            id: diagnosesDrafts.diagnosisDraftId, scriptId: diagnosesDrafts.scriptId, scriptDraftId: diagnosesDrafts.scriptDraftId, entityId: diagnosesDrafts.diagnosisId,
            data: diagnosesDrafts.data, owner: diagnosesDrafts.createdByUserId, origin: diagnosesDrafts.draftOrigin,
        }).from(diagnosesDrafts),
        client.select({
            id: problemsDrafts.problemDraftId, scriptId: problemsDrafts.scriptId, scriptDraftId: problemsDrafts.scriptDraftId, entityId: problemsDrafts.problemId,
            data: problemsDrafts.data, owner: problemsDrafts.createdByUserId, origin: problemsDrafts.draftOrigin,
        }).from(problemsDrafts),
        client.select({
            id: dataKeysDrafts.uuid, uniqueKey: dataKeysDrafts.uniqueKey, dataKeyId: dataKeysDrafts.dataKeyId,
            name: dataKeysDrafts.name, data: dataKeysDrafts.data, owner: dataKeysDrafts.createdByUserId,
        }).from(dataKeysDrafts),
        client.select({
            id: pendingDeletion.id, scriptId: pendingDeletion.scriptId, screenScriptId: pendingDeletion.screenScriptId,
            diagnosisScriptId: pendingDeletion.diagnosisScriptId, problemScriptId: pendingDeletion.problemScriptId,
            screenId: pendingDeletion.screenId, diagnosisId: pendingDeletion.diagnosisId, problemId: pendingDeletion.problemId,
            owner: pendingDeletion.createdByUserId,
        }).from(pendingDeletion),
    ]);

    const publishedKeyIds = Array.from(new Set(keyRows.map((k) => k.dataKeyId).filter(Boolean))) as string[];
    const publishedKeyNames = new Map(
        (publishedKeyIds.length
            ? await client.select({ uuid: dataKeys.uuid, name: dataKeys.name }).from(dataKeys).where(inArray(dataKeys.uuid, publishedKeyIds))
            : []
        ).map((k) => [k.uuid, k.name]),
    );
    // New keys, and existing keys whose draft renames them: what is published can't use them until they go out.
    const keyNeedsPublishing = (key: typeof keyRows[number]) => !key.dataKeyId || publishedKeyNames.get(key.dataKeyId) !== key.name;

    const mayPublish = (owner: string | null) => !userId || owner === userId;
    const need = <T extends string | number>(list: T[], id: T, owner: string | null, title: string, reason: string) => {
        if (list.includes(id)) return false;
        if (!mayPublish(owner)) {
            blocked.add(`${title} (${reason}), which someone else is still working on`);
            return false;
        }
        list.push(id);
        added.push(`${title} (${reason})`);
        return true;
    };

    const titleOf = (data: unknown, fallback: string) => {
        const d = (data || {}) as Record<string, any>;
        return `${d.title || d.name || d.label || fallback}`;
    };

    const children = [
        { rows: screenRows, ids: () => next.screenDraftIds, kind: 'screen' },
        { rows: diagnosisRows, ids: () => next.diagnosisDraftIds, kind: 'diagnosis' },
        { rows: problemRows, ids: () => next.problemDraftIds, kind: 'problem' },
    ] as const;

    // Each rule can select something another rule depends on: repeat until nothing more is added.
    for (let round = 0, changed = true; changed && round < 20; round++) {
        changed = false;

        const selectedScripts = scriptRows.filter((row) => next.scriptDraftIds.includes(row.id));
        const selectedChildren = children.flatMap((child) => child.rows.filter((row) => child.ids().includes(row.id)));

        // A screen, diagnosis or problem of a never-published script goes out with the script.
        for (const child of selectedChildren) {
            if (child.scriptId || !child.scriptDraftId) continue;
            const script = scriptRows.find((row) => row.id === child.scriptDraftId);
            if (script) changed = need(next.scriptDraftIds, script.id, script.owner, `script "${titleOf(script.data, 'Untitled script')}"`, 'never published, its changes need it') || changed;
        }

        // New or renamed data keys the selected script content uses.
        const used = new Set<string>();
        [...selectedScripts, ...selectedChildren].forEach((row) => collectReferencedKeyIds(row.data, used));
        for (const key of keyRows) {
            if (!used.has(key.uniqueKey) || !keyNeedsPublishing(key)) continue;
            changed = need(next.dataKeyDraftUuids, key.id, key.owner, `data key "${key.name}"`,
                key.dataKeyId ? 'renamed, used by the selected changes' : 'new, used by the selected changes') || changed;
        }

        const selectedKeys = keyRows.filter((key) => next.dataKeyDraftUuids.includes(key.id));
        for (const key of selectedKeys) {
            // A new key's options must exist when it does.
            if (!key.dataKeyId) {
                const options = new Set(((key.data as { options?: unknown })?.options as string[] | undefined || []).map(String));
                for (const option of keyRows) {
                    if (!options.has(option.uniqueKey) || option.dataKeyId) continue;
                    changed = need(next.dataKeyDraftUuids, option.id, option.owner, `data key "${option.name}"`, `new option of "${key.name}"`) || changed;
                }
            }
            // What saving the key changed in the scripts (a rename, its options in questions): same release.
            // Someone else's cascades are theirs to publish; only the publisher's own are added.
            for (const child of [
                { rows: scriptRows, ids: () => next.scriptDraftIds, kind: 'script' },
                ...children,
            ]) {
                for (const row of child.rows) {
                    if (row.origin !== 'data_key_sync' || child.ids().includes(row.id) || !mayPublish(row.owner)) continue;
                    if (!collectReferencedKeyIds(row.data).has(key.uniqueKey)) continue;
                    changed = need(child.ids() as string[], row.id, row.owner, `${child.kind} "${titleOf(row.data, `Untitled ${child.kind}`)}"`, `updated by the change to data key "${key.name}"`) || changed;
                }
            }
            // A rename that reached a draft edited since: published without it, the live copy keeps the old name.
            // That draft has other edits, so it is not added behind the publisher's back; they select it too.
            // (Drafts of something never published are skipped: nothing live has the old name.)
            if (key.dataKeyId && keyNeedsPublishing(key)) {
                for (const child of [
                    { rows: scriptRows, ids: () => next.scriptDraftIds, kind: 'script' },
                    ...children,
                ]) {
                    for (const row of child.rows) {
                        if (row.origin === 'data_key_sync' || !row.entityId || child.ids().includes(row.id) || !mayPublish(row.owner)) continue;
                        if (!collectReferencedKeyIds(row.data).has(key.uniqueKey)) continue;
                        blocked.add(`${child.kind} "${titleOf(row.data, `Untitled ${child.kind}`)}" (uses data key "${key.name}", which is renamed, and has been edited since): select it as well`);
                    }
                }
            }
        }

        // A script deletion takes the script's other queued changes with it; left queued they would point at a
        // deleted script. (Before selections they always went out together.)
        const deletedScriptIds = deletionRows.filter((row) => next.pendingDeletionIds.includes(row.id) && row.scriptId).map((row) => row.scriptId as string);
        for (const scriptId of deletedScriptIds) {
            for (const row of scriptRows) {
                if (row.scriptId !== scriptId || !mayPublish(row.owner)) continue;
                changed = need(next.scriptDraftIds, row.id, row.owner, `script "${titleOf(row.data, 'Untitled script')}"`, 'its deletion is selected') || changed;
            }
            for (const child of children) {
                for (const row of child.rows) {
                    if (row.scriptId !== scriptId || !mayPublish(row.owner)) continue;
                    changed = need(child.ids() as string[], row.id, row.owner, `${child.kind} "${titleOf(row.data, `Untitled ${child.kind}`)}"`, 'its script\'s deletion is selected') || changed;
                }
            }
            const childDeletions = deletionRows.filter((row) => !row.scriptId && mayPublish(row.owner)
                && [row.screenScriptId, row.diagnosisScriptId, row.problemScriptId].includes(scriptId));
            const newDeletions = childDeletions.map((row) => row.id).filter((id) => !next.pendingDeletionIds.includes(id));
            if (addToSelection(next.pendingDeletionIds, newDeletions)) {
                added.push(`${newDeletions.length} queued deletion${newDeletions.length === 1 ? '' : 's'} in a script whose deletion is selected`);
                changed = true;
            }
        }
    }

    // What was added, so the publisher's browser can forget its local change log for those entities too.
    const addedEntities: AddedEntity[] = [];
    const newIds = <T>(after: T[], before: T[]) => after.filter((id) => !before.includes(id));
    const idsOf = (...ids: unknown[]) => Array.from(new Set(ids.filter((id): id is string => typeof id === 'string' && !!id)));
    newIds(next.scriptDraftIds, selection.scriptDraftIds).forEach((id) => {
        const row = scriptRows.find((r) => r.id === id);
        addedEntities.push({ entityType: 'script', ids: idsOf(id, row?.scriptId, (row?.data as any)?.scriptId) });
    });
    for (const [rows, after, before, entityType, idKey] of [
        [screenRows, next.screenDraftIds, selection.screenDraftIds, 'screen', 'screenId'],
        [diagnosisRows, next.diagnosisDraftIds, selection.diagnosisDraftIds, 'diagnosis', 'diagnosisId'],
        [problemRows, next.problemDraftIds, selection.problemDraftIds, 'problem', 'problemId'],
    ] as const) {
        newIds(after, before).forEach((id) => {
            const row = (rows as typeof screenRows).find((r) => r.id === id);
            addedEntities.push({ entityType, ids: idsOf(id, row?.entityId, (row?.data as any)?.[idKey]) });
        });
    }
    newIds(next.dataKeyDraftUuids, selection.dataKeyDraftUuids).forEach((id) => {
        const row = keyRows.find((r) => r.id === id);
        addedEntities.push({ entityType: 'data_key', ids: idsOf(id, row?.dataKeyId) });
    });
    newIds(next.pendingDeletionIds, selection.pendingDeletionIds).forEach((id) => {
        const row = deletionRows.find((r) => r.id === id);
        if (row?.screenId) addedEntities.push({ entityType: 'screen', ids: [row.screenId] });
        else if (row?.diagnosisId) addedEntities.push({ entityType: 'diagnosis', ids: [row.diagnosisId] });
        else if (row?.problemId) addedEntities.push({ entityType: 'problem', ids: [row.problemId] });
    });

    return { selection: next, added, blocked: Array.from(blocked), addedEntities };
}
