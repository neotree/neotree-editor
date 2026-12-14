import { and, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm';

import db from '@/databases/pg/drizzle';
import type { DbOrTransaction } from '@/databases/pg/db-client';
import {
    diagnosesDrafts,
    pendingDeletion,
    problemsDrafts,
    scriptImportSources,
    screensDrafts,
    scriptsDrafts,
    scripts,
    type ScriptImportSnapshot,
    type ScriptImportTargetSnapshot,
} from '@/databases/pg/schema';
import { _getDiagnoses, _getProblems, _getScreens } from '@/databases/queries/scripts';
import logger from '@/lib/logger';
import { describeError } from '@/lib/server/db-errors';

export type ScriptImportSource = typeof scriptImportSources.$inferSelect;

export async function _getScriptImportSource(targetScriptId: string, client?: DbOrTransaction) {
    const executor = client || db;
    const row = await executor.query.scriptImportSources.findFirst({
        where: eq(scriptImportSources.targetScriptId, targetScriptId),
    });
    return row || null;
}

/**
 * The snapshot the next import into this script should merge against: the pending one while the last
 * import is still unpublished (the drafts were built from it), otherwise the published one.
 */
export function getImportBase(row: ScriptImportSource | null): ScriptImportSnapshot | null {
    if (!row) return null;
    return row.pendingSnapshot || row.baseSnapshot || null;
}

/**
 * This editor's copy of a script as an import left it, kept with that import's snapshot: the next import
 * tells what changed here since by comparing with it, not with what the source had (the two differ
 * wherever this editor kept its own value or never took the source's).
 * `withDrafts`: an import that left drafts is captured with them (as the import reads its target), so
 * edits made here before that import is published count as this editor's own, not as the import's.
 */
export async function captureTargetSnapshot(
    scriptId: string,
    client?: DbOrTransaction,
    { withDrafts = false }: { withDrafts?: boolean } = {},
): Promise<ScriptImportTargetSnapshot> {
    const executor = client || db;
    const [published, draft, screensRes, diagnosesRes, problemsRes] = await Promise.all([
        executor.query.scripts.findFirst({ where: and(eq(scripts.scriptId, scriptId), isNull(scripts.deletedAt)) }),
        withDrafts
            ? executor.query.scriptsDrafts.findFirst({ where: eq(scriptsDrafts.scriptDraftId, scriptId), columns: { data: true } })
            : Promise.resolve(undefined),
        _getScreens({ scriptsIds: [scriptId], returnDraftsIfExist: withDrafts, client: executor }),
        _getDiagnoses({ scriptsIds: [scriptId], returnDraftsIfExist: withDrafts, client: executor }),
        _getProblems({ scriptsIds: [scriptId], returnDraftsIfExist: withDrafts, client: executor }),
    ]);
    const errors = [...(screensRes.errors || []), ...(diagnosesRes.errors || []), ...(problemsRes.errors || [])];
    if (errors.length) throw new Error(errors.join(', '));
    const script = (draft?.data || published) as Record<string, any> | undefined;
    return {
        capturedAt: new Date().toISOString(),
        // the same shape the import reads the target script in (_getScripts adds isArchived)
        script: (script ? { ...script, isArchived: script.archived } : {}) as Record<string, any>,
        screens: screensRes.data as Record<string, any>[],
        diagnoses: diagnosesRes.data as Record<string, any>[],
        problems: problemsRes.data as Record<string, any>[],
    };
}

/**
 * Remember what an import brought in. When the import left drafts behind the snapshot stays pending
 * until they are published; when nothing needed saving the published state already matches it.
 */
export async function _recordScriptImport({
    targetScriptId,
    sourceSiteId,
    sourceSiteLink,
    snapshot,
    sourceFingerprint,
    userId,
    hasDrafts,
    client,
}: {
    targetScriptId: string;
    sourceSiteId?: string | null;
    sourceSiteLink?: string | null;
    snapshot: ScriptImportSnapshot;
    /** Fingerprint of the source's published script as the source editor computes it (content sync). */
    sourceFingerprint?: string | null;
    userId?: string | null;
    hasDrafts: boolean;
    client?: DbOrTransaction;
}) {
    const executor = client || db;
    const existing = await _getScriptImportSource(targetScriptId, executor);
    // This editor's copy as the import left it is what the next import compares with: published when the
    // import settled at once, with the import's drafts while it is pending (kept when they are published).
    snapshot = { ...snapshot, target: await captureTargetSnapshot(targetScriptId, executor, { withDrafts: hasDrafts }) };
    const values = {
        sourceSiteId: sourceSiteId || null,
        sourceSiteLink: sourceSiteLink || null,
        sourceScriptId: snapshot.sourceScriptId,
        ...(hasDrafts
            ? { pendingSnapshot: snapshot, pendingByUserId: userId || null, pendingSourceFingerprint: sourceFingerprint || null }
            : {
                baseSnapshot: snapshot,
                pendingSnapshot: null,
                pendingByUserId: null,
                pendingSourceFingerprint: null,
                // a new sync point; the target side is recorded once the caller's transaction commits
                sourceFingerprint: sourceFingerprint || null,
                targetFingerprint: null,
                syncedAt: null,
            }),
    };
    if (existing) {
        await executor.update(scriptImportSources).set(values).where(eq(scriptImportSources.targetScriptId, targetScriptId));
    } else {
        await executor.insert(scriptImportSources).values({ targetScriptId, ...values });
    }
}

/** For each script (of the given ids): how many drafts and queued deletions it still has. */
export async function _countScriptDrafts(scriptIds: string[], client?: DbOrTransaction) {
    const executor = client || db;
    const counts = new Map<string, number>();
    if (!scriptIds.length) return counts;
    const wanted = new Set(scriptIds);
    const rows = await Promise.all([
        executor.select({ a: scriptsDrafts.scriptId, b: scriptsDrafts.scriptDraftId }).from(scriptsDrafts)
            .where(or(inArray(scriptsDrafts.scriptId, scriptIds), inArray(scriptsDrafts.scriptDraftId, scriptIds))),
        executor.select({ a: screensDrafts.scriptId, b: screensDrafts.scriptDraftId }).from(screensDrafts)
            .where(or(inArray(screensDrafts.scriptId, scriptIds), inArray(screensDrafts.scriptDraftId, scriptIds))),
        executor.select({ a: diagnosesDrafts.scriptId, b: diagnosesDrafts.scriptDraftId }).from(diagnosesDrafts)
            .where(or(inArray(diagnosesDrafts.scriptId, scriptIds), inArray(diagnosesDrafts.scriptDraftId, scriptIds))),
        executor.select({ a: problemsDrafts.scriptId, b: problemsDrafts.scriptDraftId }).from(problemsDrafts)
            .where(or(inArray(problemsDrafts.scriptId, scriptIds), inArray(problemsDrafts.scriptDraftId, scriptIds))),
        executor.select({ a: pendingDeletion.screenScriptId, b: pendingDeletion.diagnosisScriptId, c: pendingDeletion.problemScriptId, d: pendingDeletion.scriptId })
            .from(pendingDeletion)
            .where(or(
                inArray(pendingDeletion.screenScriptId, scriptIds),
                inArray(pendingDeletion.diagnosisScriptId, scriptIds),
                inArray(pendingDeletion.problemScriptId, scriptIds),
                inArray(pendingDeletion.scriptId, scriptIds),
            )),
    ]);
    rows.flat().forEach((row: Record<string, string | null>) => {
        // one row counts once for each script it belongs to
        new Set(Object.values(row).filter((id): id is string => !!id && wanted.has(id)))
            .forEach((id) => counts.set(id, (counts.get(id) || 0) + 1));
    });
    return counts;
}

/** Scripts (of the given ids) that still have drafts or queued deletions. */
export async function _getScriptsWithDrafts(scriptIds: string[], client?: DbOrTransaction) {
    const counts = await _countScriptDrafts(scriptIds, client);
    return new Set(Array.from(counts.keys()));
}

/**
 * For each script with an unsettled import: how many drafts and queued deletions it has. Read before a
 * selective publish or discard, so that settling can tell an import that went out (or was discarded) in part.
 */
export async function _countPendingImportDrafts(client?: DbOrTransaction) {
    const executor = client || db;
    const pending = await executor.select({ targetScriptId: scriptImportSources.targetScriptId })
        .from(scriptImportSources)
        .where(isNotNull(scriptImportSources.pendingSnapshot));
    return _countScriptDrafts(pending.map(p => p.targetScriptId), executor);
}

/**
 * Scripts with an unsettled import that still have drafts. A publish reads this before it publishes, so
 * that afterwards it can tell an import it published from one whose drafts went another way.
 */
export async function _getPendingImportScriptsWithDrafts(client?: DbOrTransaction) {
    const executor = client || db;
    const pending = await executor.select({ targetScriptId: scriptImportSources.targetScriptId })
        .from(scriptImportSources)
        .where(isNotNull(scriptImportSources.pendingSnapshot));
    return _getScriptsWithDrafts(pending.map(p => p.targetScriptId), executor);
}

/**
 * After a publish: an import whose drafts this publish published (none are left) becomes the base for the
 * next import, with this editor's copy as that import left it. An import whose drafts were already gone before the
 * publish (undone one by one) never went live, so it is forgotten, like a discarded one.
 * After a discard: an import whose drafts are all gone is forgotten (the previous base still applies).
 *
 * Selective publish / discard (`queuedBefore`): an import that still has drafts but lost some here is marked as
 * having gone out (or been discarded) in part. Once its last drafts go, one that went out in part becomes the
 * base even if those last drafts are discarded: part of it is live. And one that lost drafts to a discard takes
 * this editor's published copy as its target, so what was discarded counts as this editor's own choice, not as
 * something the import brought in.
 */
export async function _settlePendingScriptImports({
    outcome,
    withDraftsBeforePublish,
    queuedBefore,
    client,
}: {
    outcome: 'published' | 'discarded';
    /** From _getPendingImportScriptsWithDrafts, read before publishing. Without it, every settled import is promoted. */
    withDraftsBeforePublish?: Set<string>;
    /** From _countPendingImportDrafts, read before a selective publish or discard (in the same transaction). */
    queuedBefore?: Map<string, number>;
    client?: DbOrTransaction;
}): Promise<{ success: boolean; errors?: string[]; promotedScriptIds?: string[] }> {
    const executor = client || db;
    try {
        const pending = await executor.query.scriptImportSources.findMany({
            where: isNotNull(scriptImportSources.pendingSnapshot),
        });
        if (!pending.length) return { success: true, promotedScriptIds: [] };
        const promotedScriptIds: string[] = [];

        const left = await _countScriptDrafts(pending.map(p => p.targetScriptId), executor);

        for (const row of pending) {
            const partial = row.pendingSnapshot!.partial || {};
            const remaining = left.get(row.targetScriptId) || 0;

            if (remaining > 0) {
                if (queuedBefore && remaining < (queuedBefore.get(row.targetScriptId) || 0)) {
                    const mark = outcome === 'published' ? 'published' : 'discarded';
                    if (!partial[mark]) {
                        await executor.update(scriptImportSources)
                            .set({ pendingSnapshot: { ...row.pendingSnapshot!, partial: { ...partial, [mark]: true } } })
                            .where(eq(scriptImportSources.id, row.id));
                    }
                }
                continue;
            }

            const publishedNow = outcome === 'published' &&
                (!withDraftsBeforePublish || withDraftsBeforePublish.has(row.targetScriptId));
            const published = publishedNow || !!partial.published;
            // Some of the import never went out (discarded, or undone before this publish): what is live is
            // this editor's published copy, so that is the target, not the copy the import's drafts made.
            const recapture = !!partial.discarded || !publishedNow;
            await executor
                .update(scriptImportSources)
                .set(published
                    ? {
                        baseSnapshot: (({ partial: _partial, ...snapshot }) => snapshot)({
                            ...row.pendingSnapshot!,
                            // recorded with the import; a pending record from before that is captured now
                            target: (!recapture && row.pendingSnapshot!.target) || await captureTargetSnapshot(row.targetScriptId, executor),
                        }),
                        pendingSnapshot: null,
                        pendingByUserId: null,
                        sourceFingerprint: row.pendingSourceFingerprint,
                        pendingSourceFingerprint: null,
                        targetFingerprint: null,
                        syncedAt: null,
                    }
                    : { pendingSnapshot: null, pendingByUserId: null, pendingSourceFingerprint: null })
                .where(eq(scriptImportSources.id, row.id));
            if (published) promotedScriptIds.push(row.targetScriptId);
        }
        return { success: true, promotedScriptIds };
    } catch (e: any) {
        logger.error('_settlePendingScriptImports ERROR', e.message);
        return { success: false, errors: [describeError(e)] };
    }
}
