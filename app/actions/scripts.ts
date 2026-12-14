'use server';

import { v4 } from "uuid";
import type { ScriptField } from "@/types";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";

import db from "@/databases/pg/drizzle";
import { runAsInternalCall, trustedDraftOrigin } from "@/lib/server/internal-call";
import type { DbOrTransaction } from "@/databases/pg/db-client";
import {
    screens,
    diagnoses,
    problems,
    screensDrafts,
    diagnosesDrafts,
    problemsDrafts,
    pendingDeletion,
    scripts as scriptsTable,
    scriptsDrafts,
    users as usersTable,
    dataKeys as dataKeysTable,
    dataKeysDrafts as dataKeysDraftsTable,
    scriptImportSources as scriptImportSourcesTable,
    sites as sitesTable,
    type ScriptImportSnapshot,
    type ScriptImportTargetSnapshot,
} from "@/databases/pg/schema";
import * as mutations from "@/databases/mutations/scripts";
import * as queries from "@/databases/queries/scripts";
import { _saveDrugsLibraryItemsUpdateIfExists, _saveDrugsLibraryItemsIfKeysNotExist } from "@/databases/mutations/drugs-library";
import { _saveDataKeys } from "@/databases/mutations/data-keys";
import { _updateDataKeysRefs } from "@/databases/mutations/data-keys/_update_data_keys_refs";
import { normalizeIncomingDataKeyPatch } from "@/lib/data-key-save";
import { syncScriptConditionReferences } from "@/lib/data-key-condition-sync";
import { _getSiteApiKey, } from '@/databases/queries/sites';
import logger from "@/lib/logger";
import {
    buildDataContract,
    diffDataContracts,
    toDataContractWarning,
    type DataContractWarning,
} from "@/lib/data-contract";
import {
    ContentWriteBusyError,
    describeWriter,
    IMPORT_WRITE_WAIT_MS,
    lockContentWritesInTransaction,
    runContentTransaction,
    withContentWriteLock,
} from "@/lib/server/content-write-lock";
import { describeError } from "@/lib/server/db-errors";
import socket from "@/lib/socket";
import { getSiteAxiosClient } from "@/lib/server/axios";
import { isAllowed } from "./is-allowed";
import { _getDataKeys } from "@/databases/queries/data-keys";
import { _getConfigKeys } from "@/databases/queries/config-keys";
import { _getDrugsLibraryItems } from "@/databases/queries/drugs-library";
import { parseImportedDataKeys, scrapDataKeys } from "@/lib/data-keys";
import { relatedDataKeyTypes } from "@/lib/data-key-types";
import { _getEditorInfo } from "@/databases/queries/editor-info";
import { getIntegrityPolicyState } from "@/lib/integrity-policy";
import { createIntegrityImportSnapshot } from "./integrity-imports";
import {
    buildScriptOutcomeReferencePatches,
    collectNewOutcomeKeyCollisions,
    collectScriptConditionFindings,
    collectScriptOutcomeReferences,
    hrefForConditionEntity,
    buildConditionReportSignature,
    isSupersededConditionReportSignature,
    getConfigurationConditionKeySignature,
    getScriptConditionInputsStamp,
    getOutcomeCollectionForScreenType,
    isOutcomeCollectionName,
    type OutcomeCollectionName,
    type OutcomeReferenceFinding,
} from "@/lib/conditional-expression";
import { buildScriptConditionKeys } from "@/lib/conditional-expression/script-keys";
import {
    findScriptFieldKeyCollisions,
    type FieldKeyCollision,
    type FieldKeyCollisionKind,
    type FieldKeyCollisionSeverity,
} from "@/lib/field-key-collisions";
import { getConditionKeyRegistry } from "@/lib/server/condition-key-registry";
import { collectNuidSearchPublishErrors, getActiveNuidSearchFields, indexDataKeysById, resolveNuidLibraryKeys } from "@/lib/nuid-search";
import { applyLibraryKeyToNuidField, getNuidFieldTypeForDataKey, type NuidLibraryKeyFull } from "@/lib/nuid-search/fields";
import { BROADCAST_ACTIONS_IN_PROGRESS, broadcastActionInProgress as _broadcastActionInProgress } from "@/lib/in-progress";
import {
    assertContentEditable,
    fetchRemoteImportBase,
    fetchRemoteScriptFingerprints,
    getContentSyncSettings,
    recordTargetFingerprints,
    clearContentSyncStatusCache,
} from "@/lib/server/content-sync";
import { loadRemoteDataKeys, loadRemoteScripts, loadRemoteScriptsWithItems, uploadRemoteFiles } from "./remote";
import { uploadReferencedFileIfMissing } from "@/lib/files";
import { actingUserHeaders } from "@/lib/acting-user";
import { escapeLikePattern } from "@/lib/sql-like";
import { currentImportSignal, throwIfImportCancelled, withImportCancellation } from "@/lib/server/import-cancellation";
import {
    assignMergedPositions,
    contentChanged,
    createMergeReport,
    dropStaleKeptKeyIds,
    ENTITY_ID_FIELD,
    TARGET_ONLY_OPTION_ID,
    invertImportSnapshot,
    itemsNotIn,
    mergeEntity,
    OPTION_ITEM_SPEC,
    orderMergedEntities,
    planEntityMerge,
    SCREEN_ITEM_SPEC,
    SCRIPT_SPEC,
    summariseMergeReport,
    type EntityKind,
    type EntityMergePlan,
} from "@/lib/import-merge";
import { findOptionUsageInConditions, type OptionUsageQuery } from "@/lib/conditional-expression/option-usage";
import { EMPTY_ENTITY_COUNTS, importedKeyRenames, sortImportRenames, unlinkedReferencesWarning, type ScriptImportChange, type ScriptImportPreview, type ScriptImportTargetOnlyOption } from "@/lib/script-import-preview";
import {
    _getScriptImportSource,
    _getScriptsWithDrafts,
    _recordScriptImport,
    getImportBase,
} from "@/databases/mutations/scripts/_script_import_sources";

export const getScriptsMetadata: typeof queries._getScriptsMetadata = async (...args) => {
    return queries._getScriptsMetadata(...args);
};

// DIAGNOSES
export const countScreens: typeof queries._countScreens = async (...args) => {
    try {
        await isAllowed();
        return await queries._countScreens(...args);
    } catch (e: any) {
        logger.error('countScreens ERROR', e.message);
        return { errors: [describeError(e)], data: queries._defaultScreensCount, };
    }
};

export const getScreens: typeof queries._getScreens = async (...args) => {
    try {
        await isAllowed();
        return await queries._getScreens(...args);
    } catch(e: any) {
        logger.error('getScreens ERROR', e.message);
        return { errors: [describeError(e)], data: [], };
    }
};

export const listScreens: typeof queries._listScreens = async (...args) => {
    try {
        await isAllowed();
        return await queries._listScreens(...args);
    } catch (e: any) {
        logger.error('listScreens ERROR', e.message);
        return { errors: [describeError(e)], data: [], };
    }
};

export const getScreen: typeof queries._getScreen = async (...args) => {
    await isAllowed();
    return await queries._getScreen(...args);
};

/**
 * Resolves the script IDs affected by an entity delete so their cached CE report
 * can be refreshed afterwards. Reads scriptId from both the published and draft
 * tables of whichever entity ids were supplied, unioned with any explicit
 * scriptsIds. Must be called BEFORE the delete (entities still resolvable).
 */
async function resolveDeleteAffectedScriptIds(params: any): Promise<string[]> {
    const ids = new Set<string>();
    for (const id of ((params?.scriptsIds || []) as any[])) if (id) ids.add(`${id}`);

    const screensIds = ((params?.screensIds || []) as any[]).filter(Boolean);
    const diagnosesIds = ((params?.diagnosesIds || []) as any[]).filter(Boolean);
    const problemsIds = ((params?.problemsIds || []) as any[]).filter(Boolean);

    const lookups: Promise<{ scriptId: string | null }[]>[] = [];
    if (screensIds.length) {
        lookups.push(db.select({ scriptId: screens.scriptId }).from(screens).where(inArray(screens.screenId, screensIds)));
        lookups.push(db.select({ scriptId: screensDrafts.scriptId }).from(screensDrafts).where(inArray(screensDrafts.screenId, screensIds)));
    }
    if (diagnosesIds.length) {
        lookups.push(db.select({ scriptId: diagnoses.scriptId }).from(diagnoses).where(inArray(diagnoses.diagnosisId, diagnosesIds)));
        lookups.push(db.select({ scriptId: diagnosesDrafts.scriptId }).from(diagnosesDrafts).where(inArray(diagnosesDrafts.diagnosisId, diagnosesIds)));
    }
    if (problemsIds.length) {
        lookups.push(db.select({ scriptId: problems.scriptId }).from(problems).where(inArray(problems.problemId, problemsIds)));
        lookups.push(db.select({ scriptId: problemsDrafts.scriptId }).from(problemsDrafts).where(inArray(problemsDrafts.problemId, problemsIds)));
    }

    try {
        for (const rows of await Promise.all(lookups)) {
            for (const r of rows) if (r?.scriptId) ids.add(`${r.scriptId}`);
        }
    } catch (e: any) {
        logger.error('resolveDeleteAffectedScriptIds ERROR', e?.message);
    }
    return Array.from(ids);
}

async function resolveSaveAffectedScriptIds(
    data: any[] = [],
    entity: "screen" | "diagnosis" | "problem",
): Promise<string[]> {
    const params = {
        scriptsIds: data.map((item) => item?.scriptId).filter(Boolean),
        screensIds: entity === "screen" ? data.map((item) => item?.screenId).filter(Boolean) : [],
        diagnosesIds: entity === "diagnosis" ? data.map((item) => item?.diagnosisId).filter(Boolean) : [],
        problemsIds: entity === "problem" ? data.map((item) => item?.problemId).filter(Boolean) : [],
    };
    return resolveDeleteAffectedScriptIds(params);
}

export const deleteScreens: typeof mutations._deleteScreens = async params => {
    try {
        const session = await isAllowed();
        // where the change comes from is decided here, not by the caller (see lib/server/internal-call.ts)
        params = { ...params, draftOrigin: trustedDraftOrigin((params as any)?.draftOrigin, session) } as typeof params;

        const affectedScriptIds = await resolveDeleteAffectedScriptIds(params);
        await assertScriptsEditable(session, affectedScriptIds, params?.draftOrigin);
        const res = await mutations._deleteScreens({
            ...params,
            userId: session.user?.userId,
        });
        if (res?.success !== false) void recomputeScriptsConditionErrors(affectedScriptIds);
        return res;
    } catch (e: any) {
        logger.error('deleteScreens ERROR', e.message);
        return { errors: [describeError(e)], success: false, };
    }
};

type OutcomeCollisionBaseline = {
    screens?: any[];
    diagnoses?: any[];
    problems?: any[];
};

/** Thrown inside an import transaction to roll it back and return this response instead. */
class ImportRolledBack extends Error {
    constructor(public response: Awaited<ReturnType<typeof saveScriptsWithItems>>) {
        super((response.errors || []).join(', ') || 'Import failed');
    }
}

/** Content sync: refuse changes to scripts that this editor only receives from its source editor. */
async function assertScriptsEditable(
    session: Awaited<ReturnType<typeof isAllowed>>,
    scriptIds: (string | null | undefined)[],
    draftOrigin?: string | null,
) {
    await assertContentEditable({
        area: 'scripts',
        scriptIds,
        userRole: session.user?.role,
        viaApiKey: session.viaApiKey,
        draftOrigin,
    });
}

type EditorSaveKind = 'screen' | 'diagnosis' | 'problem' | 'script';

/**
 * Guards for saves made from the editor forms (screen, diagnosis, problem, script), recognised by the
 * `baseRevision` they send:
 *  - an entity with a draft owned by another user cannot be overwritten (the "is working on this" lock
 *    used to be enforced only in the UI);
 *  - a form sends the revision it loaded; if the stored entity changed since (another user, an import, a
 *    data key update), saving the whole form would silently undo that change, so the save is refused.
 * Imports and data-key updates use other draft origins and are not editor saves.
 */
async function checkEditorSaveConflicts(
    kind: EditorSaveKind,
    incoming: any[],
    userId?: string | null,
    draftOrigin?: string,
): Promise<string | null> {
    if (draftOrigin && draftOrigin !== 'editor') return null;
    const noun = { screen: 'Screen', diagnosis: 'Diagnosis', problem: 'Problem', script: 'Script' }[kind];
    for (const item of incoming) {
        const id = item?.[{ screen: 'screenId', diagnosis: 'diagnosisId', problem: 'problemId', script: 'scriptId' }[kind]];
        // Only full form saves carry the revision they loaded; partial updates (reordering, automatic
        // label alignment) are left alone.
        if (!id || !item?.baseRevision) continue;
        const current = kind === 'screen'
            ? await queries._getScreen({ screenId: id, returnDraftIfExists: true, })
            : kind === 'diagnosis'
                ? await queries._getDiagnosis({ diagnosisId: id, returnDraftIfExists: true, })
                : kind === 'problem'
                    ? await queries._getProblem({ problemId: id, returnDraftIfExists: true, })
                    : await queries._getScript({ scriptId: id, returnDraftIfExists: true, });
        const entity = current.data as (Record<string, any> & { revision?: string; isDraft?: boolean; draftCreatedByUserId?: string | null; }) | null | undefined;
        if (!entity) continue;
        const name = entity.title || entity.label || entity.name || id;
        const owner = entity.isDraft ? entity.draftCreatedByUserId : null;
        if (owner && userId && owner !== userId) {
            return `${noun} "${name}" has unpublished changes by another user. They need to publish or discard them first.`;
        }
        if (item.baseRevision && entity.revision && item.baseRevision !== entity.revision) {
            return `${noun} "${name}" was changed since you opened it (by another user, an import or a data key update). Your changes were not saved. Reload the page to see the latest version, then make your changes again.`;
        }
    }
    return null;
}

/**
 * Data contract check on save: compares each affected script as devices have it
 * (published) with the same script after this save, so the editor learns that a
 * change (e.g. required → optional, key removed) alters collected data while it
 * is still a draft. Warns only; never blocks or fails the save.
 */
async function dataContractSaveWarnings(incoming: any[]): Promise<DataContractWarning | undefined> {
    try {
        const ids = new Set(incoming.map((s) => s?.screenId).filter(Boolean));
        const live = ids.size ? await queries._getScreens({ screensIds: [...ids], returnDraftsIfExist: false }) : null;
        const scriptsIds = [...new Set([...incoming, ...(live?.data || [])].map((s) => s?.scriptId).filter(Boolean))];
        if (!scriptsIds.length) return undefined;

        const published = await queries._getScreens({ scriptsIds, returnDraftsIfExist: false });
        if (published.errors?.length) return undefined;

        // Merge over the published screen: some callers send partial screens (e.g. reorder sends only positions).
        const byId = new Map(incoming.map((s) => [s?.screenId, s]));
        const after = [
            ...published.data.map((s) => ({ ...s, ...byId.get(s.screenId) })),
            ...incoming.filter((s) => !published.data.some((p) => p.screenId === s?.screenId)),
        ];

        const titles = new Map(published.data.map((s) => [s.scriptId, s.scriptTitle]));
        const diff = diffDataContracts(buildDataContract(published.data), buildDataContract(after));
        return toDataContractWarning(diff, (id) => titles.get(id));
    } catch (e: any) {
        logger.error("dataContractSaveWarnings ERROR", e.message);
        return undefined;
    }
}

/**
 * Shared screen save implementation. `collisionBaseline` is deliberately an
 * internal second argument: ordinary editor requests must always load their
 * baseline from persistence, while trusted copy/import flows can carry the
 * source entity forward after minting a new id.
 */
async function saveScreensInternal(
    params: Parameters<typeof mutations._saveScreens>[0],
    collisionBaseline?: OutcomeCollisionBaseline,
): Promise<Awaited<ReturnType<typeof mutations._saveScreens>>> {
    try {
        const session = await isAllowed();
        // where the change comes from is decided here, not by the caller (see lib/server/internal-call.ts)
        params = { ...params, draftOrigin: trustedDraftOrigin((params as any)?.draftOrigin, session) } as typeof params;
        const incoming = (params?.data || []) as any[];

        await assertScriptsEditable(session, await resolveSaveAffectedScriptIds(incoming, "screen"), params?.draftOrigin);
        const blocked = await checkEditorSaveConflicts('screen', incoming, session.user?.userId, params?.draftOrigin);
        if (blocked) return { success: false, errors: [blocked], };

        const affectedScriptIds = await resolveSaveAffectedScriptIds(incoming, "screen");
        let collisions = collectNewOutcomeKeyCollisions({ screens: incoming });
        if (collisions.length) {
            if (collisionBaseline?.screens) {
                collisions = collectNewOutcomeKeyCollisions(
                    { screens: incoming },
                    { screens: collisionBaseline.screens },
                );
            } else {
                const screenIds = incoming.map((screen) => screen?.screenId).filter(Boolean);
                const current = screenIds.length
                    ? await queries._getScreens({ screensIds: screenIds, returnDraftsIfExist: true })
                    : { data: [] as any[], errors: undefined };
                if (current.errors?.length) throw new Error(current.errors.join(", "));
                collisions = collectNewOutcomeKeyCollisions({ screens: incoming }, { screens: current.data });
            }
        }
        if (collisions.length) return { success: false, errors: collisions.map((collision) => collision.message) };
        const res = await mutations._saveScreens({
            ...params,
            userId: session.user?.userId,
        });
        // Skip when running inside a caller-managed transaction (params.client):
        // the write isn't committed yet, so a recompute here would read stale
        // data. The caller is responsible for recomputing once it commits.
        if (res?.success !== false && !params?.client) {
            void recomputeScriptsConditionErrors(affectedScriptIds);
            const dataContract = await dataContractSaveWarnings(incoming);
            if (dataContract) return { ...res, dataContract };
        }
        return res;
    } catch (e: any) {
        logger.error('getSys ERROR', e.message);
        return { errors: [describeError(e)], success: false, };
    }
}

export const saveScreens: typeof mutations._saveScreens = async params => saveScreensInternal(params);

/**
 * Undo the signed-in user's draft of one screen, so it goes back to its published
 * version. Offered after a save that changes data devices already collect.
 */
type RevertScreenDraftResponse = { success: boolean; errors?: string[] };

export async function revertScreenDraft({ screenId }: { screenId: string }): Promise<RevertScreenDraftResponse> {
    try {
        const session = await isAllowed(["update_screens"]);
        const userId = session.user?.userId;
        if (!userId || !screenId) throw new Error("Nothing to undo");

        // Under the content-write lock, like every other write to drafts.
        const label = await describeWriter("an undo of a screen's changes", userId);
        const removed = await runContentTransaction({ label }, (tx) =>
            tx
                .delete(screensDrafts)
                .where(and(eq(screensDrafts.screenId, screenId), eq(screensDrafts.createdByUserId, userId)))
                .returning({ scriptId: screensDrafts.scriptId }),
        );
        if (!removed.length) throw new Error("There are no draft changes of yours on this screen to undo");

        void recomputeScriptsConditionErrors(removed.map((r) => r.scriptId));
        return { success: true };
    } catch (e: any) {
        logger.error("revertScreenDraft ERROR", e.message);
        return { success: false, errors: [describeError(e)] };
    }
}

// DIAGNOSES
export const countDiagnoses: typeof queries._countDiagnoses = async (...args) => {
    try {
        await isAllowed();
        return await queries._countDiagnoses(...args);
    } catch (e: any) {
        logger.error('countDiagnoses ERROR', e.message);
        return { errors: [describeError(e)], data: queries._defaultDiagnosesCount, };
    }
};

export const getDiagnoses: typeof queries._getDiagnoses = async (...args) => {
    try {
        await isAllowed();
        return await queries._getDiagnoses(...args);
    } catch (e: any) {
        logger.error('getDiagnoses ERROR', e.message);
        return { errors: [describeError(e)], data: [], };
    }
};

export const getDiagnosis: typeof queries._getDiagnosis = async (...args) => {
    await isAllowed();
    return await queries._getDiagnosis(...args);
};

export const deleteDiagnoses: typeof mutations._deleteDiagnoses = async params => {
    try {
        const session = await isAllowed();
        // where the change comes from is decided here, not by the caller (see lib/server/internal-call.ts)
        params = { ...params, draftOrigin: trustedDraftOrigin((params as any)?.draftOrigin, session) } as typeof params;
        const affectedScriptIds = await resolveDeleteAffectedScriptIds(params);
        await assertScriptsEditable(session, affectedScriptIds, params?.draftOrigin);
        const referenced = await getDeleteOutcomeReferences("Diagnoses", params?.diagnosesIds || []);
        if (referenced.length) {
            return {
                success: false,
                errors: [buildReferencedOutcomeDeleteMessage("diagnoses", referenced)],
            };
        }
        const res = await mutations._deleteDiagnoses({
            ...params,
            userId: session.user?.userId,
        });
        if (res?.success !== false) void recomputeScriptsConditionErrors(affectedScriptIds);
        return res;
    } catch (e: any) {
        logger.error('deleteDiagnoses ERROR', e.message);
        return { errors: [describeError(e)], success: false, };
    }
};

// PROBLEMS
export const countProblems: typeof queries._countProblems = async (...args) => {
    try {
        await isAllowed();
        return await queries._countProblems(...args);
    } catch (e: any) {
        logger.error('countProblems ERROR', e.message);
        return { errors: [describeError(e)], data: queries._defaultProblemsCount, };
    }
};

export const getProblems: typeof queries._getProblems = async (...args) => {
    try {
        await isAllowed();
        return await queries._getProblems(...args);
    } catch (e: any) {
        logger.error('getProblems ERROR', e.message);
        return { errors: [describeError(e)], data: [], };
    }
};

export const getProblem: typeof queries._getProblem = async (...args) => {
    await isAllowed();
    return await queries._getProblem(...args);
};

export const deleteProblems: typeof mutations._deleteProblems = async params => {
    try {
        const session = await isAllowed();
        // where the change comes from is decided here, not by the caller (see lib/server/internal-call.ts)
        params = { ...params, draftOrigin: trustedDraftOrigin((params as any)?.draftOrigin, session) } as typeof params;
        const affectedScriptIds = await resolveDeleteAffectedScriptIds(params);
        await assertScriptsEditable(session, affectedScriptIds, params?.draftOrigin);
        const referenced = await getDeleteOutcomeReferences("Problems", params?.problemsIds || []);
        if (referenced.length) {
            return {
                success: false,
                errors: [buildReferencedOutcomeDeleteMessage("problems", referenced)],
            };
        }
        const res = await mutations._deleteProblems({
            ...params,
            userId: session.user?.userId,
        });
        if (res?.success !== false) void recomputeScriptsConditionErrors(affectedScriptIds);
        return res;
    } catch (e: any) {
        logger.error('deleteProblems ERROR', e.message);
        return { errors: [describeError(e)], success: false, };
    }
};

async function saveDiagnosesInternal(
    params: Parameters<typeof mutations._saveDiagnoses>[0],
    collisionBaseline?: OutcomeCollisionBaseline,
): Promise<Awaited<ReturnType<typeof mutations._saveDiagnoses>>> {
    try {
        const session = await isAllowed();
        // where the change comes from is decided here, not by the caller (see lib/server/internal-call.ts)
        params = { ...params, draftOrigin: trustedDraftOrigin((params as any)?.draftOrigin, session) } as typeof params;
        const incoming = (params?.data || []) as any[];
        await assertScriptsEditable(session, await resolveSaveAffectedScriptIds(incoming, "diagnosis"), params?.draftOrigin);
        const blocked = await checkEditorSaveConflicts('diagnosis', incoming, session.user?.userId, params?.draftOrigin);
        if (blocked) return { success: false, errors: [blocked], };
        const affectedScriptIds = await resolveSaveAffectedScriptIds(incoming, "diagnosis");
        let collisions = collectNewOutcomeKeyCollisions({ diagnoses: incoming });
        if (collisions.length) {
            if (collisionBaseline?.diagnoses) {
                collisions = collectNewOutcomeKeyCollisions(
                    { diagnoses: incoming },
                    { diagnoses: collisionBaseline.diagnoses },
                );
            } else {
                const diagnosisIds = incoming.map((diagnosis) => diagnosis?.diagnosisId).filter(Boolean);
                const current = diagnosisIds.length
                    ? await queries._getDiagnoses({ diagnosesIds: diagnosisIds, returnDraftsIfExist: true })
                    : { data: [] as any[], errors: undefined };
                if (current.errors?.length) throw new Error(current.errors.join(", "));
                collisions = collectNewOutcomeKeyCollisions({ diagnoses: incoming }, { diagnoses: current.data });
            }
        }
        if (collisions.length) return { success: false, errors: collisions.map((collision) => collision.message) };
        const res = await saveOutcomeEntityWithReferenceRewrite("diagnosis", params, session.user?.userId);
        // See saveScreensInternal: skip while inside a caller-managed transaction.
        if (res?.success !== false && !params?.client) void recomputeScriptsConditionErrors(affectedScriptIds);
        return res;
    } catch (e: any) {
        logger.error('saveDiagnoses ERROR', e.message);
        return { errors: [describeError(e)], success: false, };
    }
}

export const saveDiagnoses: typeof mutations._saveDiagnoses = async params => saveDiagnosesInternal(params);

async function saveProblemsInternal(
    params: Parameters<typeof mutations._saveProblems>[0],
    collisionBaseline?: OutcomeCollisionBaseline,
): Promise<Awaited<ReturnType<typeof mutations._saveProblems>>> {
    try {
        const session = await isAllowed();
        // where the change comes from is decided here, not by the caller (see lib/server/internal-call.ts)
        params = { ...params, draftOrigin: trustedDraftOrigin((params as any)?.draftOrigin, session) } as typeof params;
        const incoming = (params?.data || []) as any[];
        await assertScriptsEditable(session, await resolveSaveAffectedScriptIds(incoming, "problem"), params?.draftOrigin);
        const blocked = await checkEditorSaveConflicts('problem', incoming, session.user?.userId, params?.draftOrigin);
        if (blocked) return { success: false, errors: [blocked], };
        const affectedScriptIds = await resolveSaveAffectedScriptIds(incoming, "problem");
        let collisions = collectNewOutcomeKeyCollisions({ problems: incoming });
        if (collisions.length) {
            if (collisionBaseline?.problems) {
                collisions = collectNewOutcomeKeyCollisions(
                    { problems: incoming },
                    { problems: collisionBaseline.problems },
                );
            } else {
                const problemIds = incoming.map((problem) => problem?.problemId).filter(Boolean);
                const current = problemIds.length
                    ? await queries._getProblems({ problemsIds: problemIds, returnDraftsIfExist: true })
                    : { data: [] as any[], errors: undefined };
                if (current.errors?.length) throw new Error(current.errors.join(", "));
                collisions = collectNewOutcomeKeyCollisions({ problems: incoming }, { problems: current.data });
            }
        }
        if (collisions.length) return { success: false, errors: collisions.map((collision) => collision.message) };
        const res = await saveOutcomeEntityWithReferenceRewrite("problem", params, session.user?.userId);
        // See saveScreensInternal: skip while inside a caller-managed transaction.
        if (res?.success !== false && !params?.client) void recomputeScriptsConditionErrors(affectedScriptIds);
        return res;
    } catch (e: any) {
        logger.error('saveProblems ERROR', e.message);
        return { errors: [describeError(e)], success: false, };
    }
}

export const saveProblems: typeof mutations._saveProblems = async params => saveProblemsInternal(params);

// SCRIPTS
export const countScripts: typeof queries._countScripts = async (...args) => {
    try {
        await isAllowed();
        return await queries._countScripts(...args);
    } catch (e: any) {
        logger.error('countScripts ERROR', e.message);
        return { errors: [describeError(e)], data: queries._defaultScriptsCount, };
    }
};

export const getScripts: typeof queries._getScripts = async (...args) => {
    try {
        await isAllowed();
        return await queries._getScripts(...args);
    } catch (e: any) {
        logger.error('getScripts ERROR', e.message);
        return { errors: [describeError(e)], data: [], };
    }
};

export const getScript: typeof queries._getScript = async (...args) => {
    await isAllowed();
    return await queries._getScript(...args);
};

export const deleteScripts: typeof mutations._deleteScripts = async params => {
    try {
        const session = await isAllowed();
        // where the change comes from is decided here, not by the caller (see lib/server/internal-call.ts)
        params = { ...params, draftOrigin: trustedDraftOrigin((params as any)?.draftOrigin, session) } as typeof params;
        // Content sync: on a target editor only super users delete scripts (e.g. ones deleted on the source);
        // it is never part of a hotfix.
        if (session.user?.role !== 'super_user') await assertScriptsEditable(session, [], (params as any)?.draftOrigin);
        return await mutations._deleteScripts({
            ...params,
            userId: session.user?.userId,
        });
    } catch (e: any) {
        logger.error('deleteScripts ERROR', e.message);
        return { errors: [describeError(e)], success: false, };
    }
};

export const saveScripts: typeof mutations._saveScripts = async params => {
    try {
        const session = await isAllowed();
        // where the change comes from is decided here, not by the caller (see lib/server/internal-call.ts)
        params = { ...params, draftOrigin: trustedDraftOrigin((params as any)?.draftOrigin, session) } as typeof params;
        await assertScriptsEditable(session, (((params as any)?.data || []) as any[]).map((d) => d?.scriptId), (params as any)?.draftOrigin);
        const blocked = await checkEditorSaveConflicts('script', ((params as any)?.data || []) as any[], session.user?.userId, (params as any)?.draftOrigin);
        if (blocked) return { success: false, errors: [blocked], data: undefined, };
        const res = await mutations._saveScripts({
            ...params,
            userId: session.user?.userId,
        });
        // See saveScreensInternal: skip while inside a caller-managed transaction.
        if (res?.success !== false && !(params as any)?.client) void recomputeScriptsConditionErrors(((params as any)?.data || []).map((d: any) => d?.scriptId));
        return res;
    } catch (e: any) {
        logger.error('saveScripts ERROR', e.message);
        return { errors: [describeError(e)], data: undefined, success: false, };
    }
};

type GetScriptsWithItemsResponse = {
    errors?: string[];
    data: (Awaited<ReturnType<typeof queries._getScripts>>['data'][0] & {
        screens: Awaited<ReturnType<typeof queries._getScreens>>['data'][0][];
        diagnoses: Awaited<ReturnType<typeof queries._getDiagnoses>>['data'][0][];
        problems: Awaited<ReturnType<typeof queries._getProblems>>['data'][0][];
        drugsLibrary: Awaited<ReturnType<typeof queries._getScriptsDrugsLibrary>>['data'][0][];
        dataKeys: Awaited<ReturnType<typeof scrapDataKeys>>;
    })[];
};

export async function getScriptsWithItems(
    params: Parameters<typeof queries._getScripts>[0],
    options?: { withDataKeys?: boolean },
): Promise<GetScriptsWithItemsResponse> {
    const data: GetScriptsWithItemsResponse['data'] = [];
    const errors: string[] = [];

    try {
        const returnDraftsIfExist = params?.returnDraftsIfExist !== false;
        const withDataKeys = options?.withDataKeys !== false;
        const scripts = await queries._getScripts({ ...params, returnDraftsIfExist });
        const { data: dataKeys, } = withDataKeys ? await _getDataKeys() : { data: [] };

        scripts.errors?.forEach(e => errors.push(e));

        const includePendingDeletion = params?.includePendingDeletion;
        for (const s of scripts.data) {
            const screens = await queries._getScreens({ scriptsIds: [s.scriptId], returnDraftsIfExist, includePendingDeletion, });
            const diagnoses = await queries._getDiagnoses({ scriptsIds: [s.scriptId], returnDraftsIfExist, includePendingDeletion, });
            const problems = await queries._getProblems({ scriptsIds: [s.scriptId], returnDraftsIfExist, includePendingDeletion, });
            const drugsLibrary = await queries._getScriptsDrugsLibrary({ scriptsIds: [s.scriptId], returnDraftsIfExist, includePendingDeletion, });

            screens.errors?.forEach(e => errors.push(e));
            diagnoses.errors?.forEach(e => errors.push(e));
            problems.errors?.forEach(e => errors.push(e));

            const drugsLibraryItems = drugsLibrary.data
                .filter(d => {
                    const drugScreens = screens.data.filter(s => ['drugs', 'fluids', 'feeds'].includes(s.type));
                    return (
                        !!drugScreens.find(s => (s.drugs || []).map(d => d.key).includes(d.key)) ||
                        !!drugScreens.find(s => (s.fluids || []).map(d => d.key).includes(d.key)) ||
                        !!drugScreens.find(s => (s.feeds || []).map(d => d.key).includes(d.key))
                    );
                });

            const scrappedDataKeys = withDataKeys ? await scrapDataKeys({
                scripts: [s] as any,
                dataKeys,
                screens: screens.data,
                diagnoses: diagnoses.data,
                problems: problems.data,
                drugsLibrary: drugsLibraryItems,
            }) : [];

            data.push({
                ...s,
                screens: screens.data,
                diagnoses: diagnoses.data,
                problems: problems.data,
                dataKeys: scrappedDataKeys,
                drugsLibrary: drugsLibraryItems,
            });
        }

        if (errors.length) return { errors, data: [], };

        return { data, };
    } catch (e: any) {
        logger.error('getScriptsWithItems ERROR', e.message);
        return { data: [], errors: [describeError(e)], };
    }
}

export type ScriptConditionErrorInput = {
    scriptId: string;
    /** Only live NUID fields (NUID Search on) count as script keys. */
    nuidSearchEnabled?: boolean | null;
    nuidSearchFields?: any;
    eligibilityCriteria?: any;
};

export type ScriptConditionReport = {
    count: number;
    findings: { location: string; href?: string; message?: string }[];
    /** Invalidates cached reports when the effective Configuration keys change. */
    configurationSignature?: string;
    /**
     * Covers the per-script inputs the validation reads: Configuration keys,
     * the script's own NUID/eligibility expressions, and its screens, diagnoses
     * and problems. Readers refresh any report that no longer matches, so a
     * missed write-site recompute self-corrects instead of leaving a
     * permanently wrong badge. Data key library changes are swept separately —
     * they affect every script, so they must not expire reports one read at a time.
     */
    inputsSignature?: string;
};

async function getScriptContentStamps(scriptIds: string[]): Promise<Map<string, string>> {
    const stamps = new Map<string, string>();
    if (!scriptIds.length) return stamps;

    try {
        const rows = await db.execute<{ scriptId: string; source: string; count: string; updated: string | null }>(sql`
            select script_id as "scriptId", source, count(*)::text as count, max(updated_at)::text as updated
            from (
                select script_id, 'sc' as source, updated_at from nt_screens where deleted_at is null
                union all select script_id, 'scd' as source, updated_at from nt_screens_drafts
                union all select script_id, 'dg' as source, updated_at from nt_diagnoses where deleted_at is null
                union all select script_id, 'dgd' as source, updated_at from nt_diagnoses_drafts
                union all select script_id, 'pr' as source, updated_at from nt_problems where deleted_at is null
                union all select script_id, 'prd' as source, updated_at from nt_problems_drafts
            ) entities
            where script_id in (${sql.join(scriptIds.map((id) => sql`${id}`), sql`, `)})
            group by script_id, source
        `);

        const byScript = new Map<string, string[]>();
        for (const row of rows as any[] as { scriptId: string; source: string; count: string; updated: string | null }[]) {
            const id = `${row.scriptId || ''}`;
            if (!id) continue;
            const list = byScript.get(id) || [];
            list.push(`${row.source}:${row.count || 0}:${row.updated || ''}`);
            byScript.set(id, list);
        }
        byScript.forEach((parts, id) => stamps.set(id, parts.sort((a, b) => a.localeCompare(b)).join('|')));
    } catch (e: any) {
        logger.error('getScriptContentStamps ERROR', e?.message);
    }

    return stamps;
}

async function getScriptConditionInputStamps(scriptIds: string[]): Promise<Map<string, string>> {
    const stamps = new Map<string, string>();
    if (!scriptIds.length) return stamps;

    try {
        // One join rather than a published read plus a drafts read: this runs on
        // every cached-report check, so the extra round trip showed up on every
        // scripts-list load.
        const rows = await db
            .select({
                scriptId: scriptsTable.scriptId,
                nuidSearchEnabled: scriptsTable.nuidSearchEnabled,
                nuidSearchFields: scriptsTable.nuidSearchFields,
                eligibilityCriteria: scriptsTable.eligibilityCriteria,
                draftData: scriptsDrafts.data,
            })
            .from(scriptsTable)
            .leftJoin(scriptsDrafts, eq(scriptsDrafts.scriptId, scriptsTable.scriptId))
            .where(inArray(scriptsTable.scriptId, scriptIds));

        for (const row of rows) {
            const id = `${row.scriptId || ''}`;
            if (!id) continue;
            // A draft supersedes its published row, matching the draft-inclusive report.
            stamps.set(id, getScriptConditionInputsStamp((row.draftData || row) as any));
        }
    } catch (e: any) {
        logger.error('getScriptConditionInputStamps ERROR', e?.message);
    }

    return stamps;
}


type ConditionReportStamps = {
    contentStamps: Map<string, string>;
    inputStamps: Map<string, string>;
};

/**
 * The stamp reads, which depend on nothing but the script ids.
 *
 * Separated from signature assembly so a caller can start them alongside its
 * own reads — the Configuration keys and the cached reports — instead of
 * waiting for those first. Only the final hash needs the Configuration
 * signature, and by then everything is already in hand.
 */
async function fetchConditionReportStamps(ids: string[]): Promise<ConditionReportStamps> {
    const [contentStamps, inputStamps] = await Promise.all([
        getScriptContentStamps(ids),
        getScriptConditionInputStamps(ids),
    ]);
    return { contentStamps, inputStamps };
}

function buildConditionReportSignatures(
    ids: string[],
    configurationSignature: string,
    stamps: ConditionReportStamps,
): Map<string, string> {
    const expected = new Map<string, string>();
    for (const id of ids) {
        expected.set(id, buildConditionReportSignature({
            configuration: configurationSignature,
            inputs: stamps.inputStamps.get(id) || '',
            content: stamps.contentStamps.get(id) || '',
        }));
    }
    return expected;
}

async function resolveConditionReportSignatures(
    scriptIds: (string | null | undefined)[],
    configurationSignature: string,
): Promise<Map<string, string>> {
    const ids = Array.from(new Set((scriptIds || []).map((id) => `${id || ''}`).filter(Boolean)));
    if (!ids.length) return new Map<string, string>();
    return buildConditionReportSignatures(ids, configurationSignature, await fetchConditionReportStamps(ids));
}

function buildConditionReport(scriptId: string, script: any, inputsSignature?: string): ScriptConditionReport {
    const findings = collectScriptConditionFindings(script);
    return {
        count: findings.length,
        configurationSignature: getConfigurationConditionKeySignature(script?.configurationKeys || []),
        inputsSignature,
        findings: findings.slice(0, 100).map((f) => ({
            location: f.location,
            href: hrefForConditionEntity(scriptId, f.entity),
            message: f.errors[0]?.message,
        })),
    };
}

export type OutcomeReferenceImpact = {
    count: number;
    occurrences: number;
    findings: (OutcomeReferenceFinding & { href: string })[];
};

async function loadOutcomeReferenceImpact({
    scriptId,
    collection,
    values,
    excludeDiagnosisIds,
    excludeProblemIds,
    sourceEntityId,
}: {
    scriptId: string;
    collection: OutcomeCollectionName;
    values?: string[];
    excludeDiagnosisIds?: string[];
    excludeProblemIds?: string[];
    sourceEntityId?: string;
}): Promise<OutcomeReferenceImpact> {
    const result = await getScriptsWithItems({ scriptsIds: [scriptId], returnDraftsIfExist: true });
    if (result.errors?.length) throw new Error(result.errors.join(", "));
    const script = result.data[0];
    if (!script) throw new Error("Script was not found");

    let effectiveValues = values || [];
    const excludedOutcomeIds = new Set([
        ...(collection === "Diagnoses" ? excludeDiagnosisIds || [] : excludeProblemIds || []),
        ...(sourceEntityId ? [sourceEntityId] : []),
    ]);
    if (effectiveValues.length && excludedOutcomeIds.size) {
        const idField = collection === "Diagnoses" ? "diagnosisId" : "problemId";
        const outcomes = collection === "Diagnoses" ? script.diagnoses || [] : script.problems || [];
        const survivingKeys = new Set(outcomes
            .filter((outcome: any) => !excludedOutcomeIds.has(`${outcome?.[idField] || ""}`))
            .map((outcome: any) => `${outcome?.key || ""}`.trim().toLowerCase())
            .filter(Boolean));
        effectiveValues = effectiveValues.filter((value) => !survivingKeys.has(`${value}`.trim().toLowerCase()));
    }

    const findings = effectiveValues.length || !(values || []).length
        ? collectScriptOutcomeReferences(script, collection, effectiveValues, {
            diagnosisIds: excludeDiagnosisIds,
            problemIds: excludeProblemIds,
          }).map((finding) => ({
            ...finding,
            href: hrefForConditionEntity(scriptId, finding.entity),
          }))
        : [];
    return {
        count: findings.length,
        occurrences: findings.reduce((sum, finding) => sum + finding.occurrences, 0),
        findings,
    };
}

/** Read-only impact preview used before an outcome rename or delete. */
export async function getOutcomeReferenceImpact(params: {
    scriptId: string;
    collection: OutcomeCollectionName;
    values?: string[];
    excludeDiagnosisIds?: string[];
    excludeProblemIds?: string[];
    sourceEntityId?: string;
}): Promise<{ data?: OutcomeReferenceImpact; errors?: string[] }> {
    try {
        await isAllowed();
        if (!params?.scriptId) throw new Error("Missing scriptId");
        if (!isOutcomeCollectionName(params?.collection)) throw new Error("Invalid outcome collection");
        return { data: await loadOutcomeReferenceImpact(params) };
    } catch (e: any) {
        logger.error("getOutcomeReferenceImpact ERROR", e?.message);
        return { errors: [e?.message || "Failed to inspect conditional-expression references"] };
    }
}

type DeleteOutcomeReference = OutcomeReferenceFinding & { scriptId: string };

async function getDeleteOutcomeReferences(
    collection: OutcomeCollectionName,
    entityIds: string[],
): Promise<DeleteOutcomeReference[]> {
    const ids = Array.from(new Set((entityIds || []).filter(Boolean)));
    if (!ids.length) return [];

    const entitiesResult = collection === "Diagnoses"
        ? await queries._getDiagnoses({ diagnosesIds: ids, returnDraftsIfExist: true })
        : await queries._getProblems({ problemsIds: ids, returnDraftsIfExist: true });
    if (entitiesResult.errors?.length) throw new Error(entitiesResult.errors.join(", "));
    const entities = entitiesResult.data;
    const byScript = new Map<string, string[]>();
    entities.forEach((entity: any) => {
        const scriptId = `${entity?.scriptId || ""}`;
        const entityId = `${(collection === "Diagnoses" ? entity?.diagnosisId : entity?.problemId) || ""}`;
        if (!scriptId || !entityId) return;
        byScript.set(scriptId, [...(byScript.get(scriptId) || []), entityId]);
    });

    const findings: DeleteOutcomeReference[] = [];
    await runWithConcurrency(Array.from(byScript.entries()), 4, async ([scriptId, excludedIds]) => {
        const allOutcomesResult = collection === "Diagnoses"
            ? await queries._getDiagnoses({ scriptsIds: [scriptId], returnDraftsIfExist: true })
            : await queries._getProblems({ scriptsIds: [scriptId], returnDraftsIfExist: true });
        if (allOutcomesResult.errors?.length) throw new Error(allOutcomesResult.errors.join(", "));
        const allOutcomes = allOutcomesResult.data;
        const excludedSet = new Set(excludedIds);
        const survivingKeys = new Set(allOutcomes
            .filter((entity: any) => !excludedSet.has(`${(collection === "Diagnoses" ? entity?.diagnosisId : entity?.problemId) || ""}`))
            .map((entity: any) => `${entity?.key || ""}`.trim().toLowerCase())
            .filter(Boolean));
        const values = entities
            .filter((entity: any) => `${entity?.scriptId || ""}` === scriptId)
            .map((entity: any) => `${entity?.key || ""}`.trim())
            .filter((value) => !!value && !survivingKeys.has(value.toLowerCase()));
        if (!values.length) return;
        const impact = await loadOutcomeReferenceImpact({
            scriptId,
            collection,
            values,
            excludeDiagnosisIds: collection === "Diagnoses" ? excludedIds : undefined,
            excludeProblemIds: collection === "Problems" ? excludedIds : undefined,
        });
        findings.push(...impact.findings.map((finding) => ({ ...finding, scriptId })));
    });
    return findings;
}

function buildReferencedOutcomeDeleteMessage(label: string, findings: DeleteOutcomeReference[]): string {
    const locations = Array.from(new Set(findings.map((finding) => finding.location)));
    const preview = locations.slice(0, 8).map((location) => `• ${location}`).join("\n");
    const more = locations.length > 8 ? `\n• and ${locations.length - 8} more` : "";
    return `Cannot delete these ${label} because ${locations.length} conditional expression${locations.length === 1 ? "" : "s"} still reference them. Update the references first:\n${preview}${more}`;
}

function mergePatches(items: any[], patches: any[], idField: string): any[] {
    const merged = new Map<string, any>();
    [...items, ...patches].forEach((item) => {
        const id = `${item?.[idField] || ""}`;
        if (!id) return;
        merged.set(id, { ...(merged.get(id) || {}), ...item });
    });
    return Array.from(merged.values());
}

async function saveOutcomeEntityWithReferenceRewrite(
    kind: "diagnosis" | "problem",
    params: any,
    userId?: string,
): Promise<any> {
    const saveDirect = () => kind === "diagnosis"
        ? mutations._saveDiagnoses({ ...params, userId })
        : mutations._saveProblems({ ...params, userId });
    const items = (params?.data || []) as any[];
    if (items.length !== 1) return saveDirect();

    const item = items[0];
    const idField = kind === "diagnosis" ? "diagnosisId" : "problemId";
    const entityId = `${item?.[idField] || ""}`;
    if (!entityId || item?.key === undefined) return saveDirect();

    const currentResult = kind === "diagnosis"
        ? await queries._getDiagnosis({ diagnosisId: entityId, returnDraftIfExists: true })
        : await queries._getProblem({ problemId: entityId, returnDraftIfExists: true });
    if (currentResult.errors?.length) throw new Error(currentResult.errors.join(", "));
    const current: any = currentResult.data;
    const oldKey = `${current?.key || ""}`.trim();
    const newKey = `${item?.key || ""}`.trim();
    if (!current || !oldKey || !newKey || oldKey === newKey) return saveDirect();

    const scriptId = `${item?.scriptId || current?.scriptId || ""}`;
    if (!scriptId) throw new Error(`Cannot rename ${kind}: script reference is missing`);
    const scriptsResult = await getScriptsWithItems({ scriptsIds: [scriptId], returnDraftsIfExist: true });
    if (scriptsResult.errors?.length) throw new Error(scriptsResult.errors.join(", "));
    const script: any = scriptsResult.data[0];
    if (!script) throw new Error("Cannot rename outcome: script was not found");

    const collection: OutcomeCollectionName = kind === "diagnosis" ? "Diagnoses" : "Problems";
    const entityList = kind === "diagnosis" ? script.diagnoses : script.problems;
    const oldKeyStillProduced = (entityList || []).some((entity: any) => (
        `${entity?.[idField] || ""}` !== entityId
        && `${entity?.key || ""}`.trim().toLowerCase() === oldKey.toLowerCase()
    ));
    const overlaid = (entityList || []).map((entity: any) =>
        `${entity?.[idField] || ""}` === entityId ? { ...entity, ...item } : entity,
    );
    const scriptWithIncoming = {
        ...script,
        ...(kind === "diagnosis" ? { diagnoses: overlaid } : { problems: overlaid }),
    };
    const patches = oldKeyStillProduced
        ? { screens: [], diagnoses: [], problems: [], script: undefined, findings: [], occurrences: 0 }
        : buildScriptOutcomeReferencePatches(scriptWithIncoming, collection, oldKey, newKey);

    await runContentTransaction({ label: await describeWriter('a save that renames an outcome key', userId) }, async (tx) => {
        const diagnosisData = mergePatches(kind === "diagnosis" ? items : [], patches.diagnoses, "diagnosisId");
        const problemData = mergePatches(kind === "problem" ? items : [], patches.problems, "problemId");
        const results: any[] = [];
        if (patches.screens.length) results.push(await mutations._saveScreens({ data: patches.screens, userId, client: tx, draftOrigin: "editor" }));
        if (diagnosisData.length) results.push(await mutations._saveDiagnoses({ data: diagnosisData, userId, client: tx, syncSilently: true, draftOrigin: "editor" }));
        if (problemData.length) results.push(await mutations._saveProblems({ data: problemData, userId, client: tx, syncSilently: true, draftOrigin: "editor" }));
        if (patches.script) results.push(await mutations._saveScripts({ data: [patches.script], userId, client: tx, syncSilently: true, draftOrigin: "editor" }));
        const errors = results.flatMap((result) => result?.errors || []);
        if (errors.length || results.some((result) => result?.success === false)) {
            throw new Error(errors.join(", ") || "Failed to update conditional-expression references");
        }
    });

    if (params?.broadcastAction && !params?.syncSilently) {
        socket.emit("data_changed", kind === "diagnosis" ? "save_diagnoses" : "save_problems");
    }
    return { success: true };
}

/**
 * Lean, batched (no N+1) computation of CE reports for the given scripts —
 * one query each for screens/diagnoses/problems + one for the data-key
 * registry, grouped and scrapped in memory. Reflects PUBLISHED content (the
 * persisted per-script report, kept fresh on write, is draft-inclusive).
 */
async function computeConditionReportsLean(
    inputs: ScriptConditionErrorInput[],
    configurationKeys: any[],
    opts?: { signatures?: Map<string, string> },
): Promise<Record<string, ScriptConditionReport>> {
    const scriptIds = inputs.map((s) => `${s?.scriptId || ''}`).filter(Boolean);
    if (!scriptIds.length) return {};

    const [screenRows, diagnosisRows, problemRows, dataKeysRes] = await Promise.all([
        db
            .select({
                scriptId: screens.scriptId,
                screenId: screens.screenId,
                key: screens.key,
                label: screens.label,
                title: screens.title,
                type: screens.type,
                position: screens.position,
                condition: screens.condition,
                skipToCondition: screens.skipToCondition,
                fields: screens.fields,
                items: screens.items,
                drugs: screens.drugs,
                fluids: screens.fluids,
                feeds: screens.feeds,
            })
            .from(screens)
            .leftJoin(pendingDeletion, eq(pendingDeletion.screenId, screens.screenId))
            .where(and(isNull(screens.deletedAt), isNull(pendingDeletion.id), inArray(screens.scriptId, scriptIds))),
        db
            .select({
                scriptId: diagnoses.scriptId,
                diagnosisId: diagnoses.diagnosisId,
                key: diagnoses.key,
                name: diagnoses.name,
                expression: diagnoses.expression,
                symptoms: diagnoses.symptoms,
            })
            .from(diagnoses)
            .leftJoin(pendingDeletion, eq(pendingDeletion.diagnosisId, diagnoses.diagnosisId))
            .where(and(isNull(diagnoses.deletedAt), isNull(pendingDeletion.id), inArray(diagnoses.scriptId, scriptIds))),
        db
            .select({
                scriptId: problems.scriptId,
                problemId: problems.problemId,
                key: problems.key,
                name: problems.name,
                expression: problems.expression,
                symptoms: problems.symptoms,
            })
            .from(problems)
            .leftJoin(pendingDeletion, eq(pendingDeletion.problemId, problems.problemId))
            .where(and(isNull(problems.deletedAt), isNull(pendingDeletion.id), inArray(problems.scriptId, scriptIds))),
        _getDataKeys({ returnDraftsIfExist: true }),
    ]);

    if (dataKeysRes.errors?.length) throw new Error(dataKeysRes.errors.join(", "));
    const globalDataKeys = dataKeysRes.data || [];
    const dataKeyIndex = indexDataKeysById(globalDataKeys as any);

    const groupByScript = <T extends { scriptId?: string | null }>(rows: T[] = []) => {
        const map = new Map<string, T[]>();
        for (const row of rows) {
            const id = `${row?.scriptId || ''}`;
            if (!id) continue;
            const arr = map.get(id);
            if (arr) arr.push(row);
            else map.set(id, [row]);
        }
        return map;
    };

    const screensByScript = groupByScript(screenRows);
    const diagnosesByScript = groupByScript(diagnosisRows);
    const problemsByScript = groupByScript(problemRows);

    const DRUG_SCREEN_TYPES = ['drugs', 'fluids', 'feeds'];
    const drugKeysOf = (scriptScreens: any[]) => {
        const keys = new Set<string>();
        for (const scr of scriptScreens) {
            if (!DRUG_SCREEN_TYPES.includes(`${scr?.type}`)) continue;
            for (const item of [...(scr?.drugs || []), ...(scr?.fluids || []), ...(scr?.feeds || [])]) {
                if (item?.key) keys.add(`${item.key}`);
            }
        }
        return keys;
    };
    const allDrugKeys = drugKeysOf(screenRows as any[]);
    const drugItemsRes: Awaited<ReturnType<typeof _getDrugsLibraryItems>> = allDrugKeys.size
        ? await _getDrugsLibraryItems({ keys: Array.from(allDrugKeys) })
        : { data: [] as any[] };
    if (drugItemsRes.errors?.length) throw new Error(drugItemsRes.errors.join(", "));
    const drugItemsByKey = new Map<string, any>();
    for (const d of drugItemsRes.data || []) if (d?.key) drugItemsByKey.set(`${d.key}`, d);

    const reports: Record<string, ScriptConditionReport> = {};
    const signatures = opts?.signatures
        ?? await resolveConditionReportSignatures(scriptIds, getConfigurationConditionKeySignature(configurationKeys));

    await runWithConcurrency(inputs, 6, async (s) => {
        const scriptId = `${s?.scriptId || ''}`;
        if (!scriptId) return;

        const scriptScreens = screensByScript.get(scriptId) || [];
        const scriptDiagnoses = diagnosesByScript.get(scriptId) || [];
        const scriptProblems = problemsByScript.get(scriptId) || [];
        const scriptDrugs = Array.from(drugKeysOf(scriptScreens as any[]))
            .map((k) => drugItemsByKey.get(k))
            .filter(Boolean);

        // Live NUID search keys count as script keys, as in the script editor (getScriptsConditionKeys).
        const nuidSearchFields = getActiveNuidSearchFields(s as any) as any[];
        const dataKeys = await scrapDataKeys({
            scripts: [{ nuidSearchFields }] as any,
            dataKeys: globalDataKeys,
            screens: scriptScreens as any,
            diagnoses: scriptDiagnoses as any,
            problems: scriptProblems as any,
            drugsLibrary: scriptDrugs as any,
        });

        reports[scriptId] = buildConditionReport(scriptId, {
            scriptId,
            dataKeys,
            screens: scriptScreens,
            diagnoses: scriptDiagnoses,
            problems: scriptProblems,
            drugsLibrary: scriptDrugs,
            nuidSearchFields,
            nuidDataKeys: resolveNuidLibraryKeys(nuidSearchFields, dataKeyIndex),
            eligibilityCriteria: s?.eligibilityCriteria,
            configurationKeys,
        }, signatures.get(scriptId));
    });

    return reports;
}

/**
 * Correctness-first refresh for reports whose Configuration signature is
 * stale. Unlike the published lean fallback, this reads each effective script
 * with its drafts so a global Configuration edit cannot erase draft-only CE
 * findings from the cached report.
 */
async function computeConditionReportsDraftInclusive(
    inputs: ScriptConditionErrorInput[],
    configurationKeys: any[],
    opts?: { dataKeys?: any[]; dataKeyIndex?: Map<string, any>; signatures?: Map<string, string> },
): Promise<Record<string, ScriptConditionReport>> {
    const scriptIds = inputs.map((input) => `${input?.scriptId || ''}`).filter(Boolean);
    if (!scriptIds.length) return {};

    // Keep this path lean: publish and Configuration invalidation can refresh
    // many scripts at once, so query only CE-relevant columns and never load
    // image blobs, hospital relations, or one full script graph per id.
    const [
        scriptRows,
        scriptDraftRows,
        screenRows,
        screenDraftRows,
        diagnosisRows,
        diagnosisDraftRows,
        problemRows,
        problemDraftRows,
        registry,
    ] = await Promise.all([
        db.select({
            scriptId: scriptsTable.scriptId,
            nuidSearchEnabled: scriptsTable.nuidSearchEnabled,
            nuidSearchFields: scriptsTable.nuidSearchFields,
            eligibilityCriteria: scriptsTable.eligibilityCriteria,
        }).from(scriptsTable).where(and(isNull(scriptsTable.deletedAt), inArray(scriptsTable.scriptId, scriptIds))),
        db.select({
            scriptId: scriptsDrafts.scriptId,
            scriptDraftId: scriptsDrafts.scriptDraftId,
            data: scriptsDrafts.data,
        })
            .from(scriptsDrafts)
            .where(or(
                inArray(scriptsDrafts.scriptId, scriptIds),
                inArray(scriptsDrafts.scriptDraftId, scriptIds),
            )),
        db.select({
            scriptId: screens.scriptId,
            screenId: screens.screenId,
            key: screens.key,
            label: screens.label,
            title: screens.title,
            type: screens.type,
            position: screens.position,
            condition: screens.condition,
            skipToCondition: screens.skipToCondition,
            fields: screens.fields,
            items: screens.items,
            drugs: screens.drugs,
            fluids: screens.fluids,
            feeds: screens.feeds,
        }).from(screens)
            .leftJoin(pendingDeletion, eq(pendingDeletion.screenId, screens.screenId))
            .where(and(isNull(screens.deletedAt), isNull(pendingDeletion.id), inArray(screens.scriptId, scriptIds))),
        db.select({
            screenId: screensDrafts.screenId,
            scriptId: screensDrafts.scriptId,
            scriptDraftId: screensDrafts.scriptDraftId,
            data: screensDrafts.data,
        })
            .from(screensDrafts)
            .where(or(
                inArray(screensDrafts.scriptId, scriptIds),
                inArray(screensDrafts.scriptDraftId, scriptIds),
            )),
        db.select({
            scriptId: diagnoses.scriptId,
            diagnosisId: diagnoses.diagnosisId,
            key: diagnoses.key,
            name: diagnoses.name,
            position: diagnoses.position,
            expression: diagnoses.expression,
            symptoms: diagnoses.symptoms,
        }).from(diagnoses)
            .leftJoin(pendingDeletion, eq(pendingDeletion.diagnosisId, diagnoses.diagnosisId))
            .where(and(isNull(diagnoses.deletedAt), isNull(pendingDeletion.id), inArray(diagnoses.scriptId, scriptIds))),
        db.select({
            diagnosisId: diagnosesDrafts.diagnosisId,
            scriptId: diagnosesDrafts.scriptId,
            scriptDraftId: diagnosesDrafts.scriptDraftId,
            data: diagnosesDrafts.data,
        })
            .from(diagnosesDrafts)
            .where(or(
                inArray(diagnosesDrafts.scriptId, scriptIds),
                inArray(diagnosesDrafts.scriptDraftId, scriptIds),
            )),
        db.select({
            scriptId: problems.scriptId,
            problemId: problems.problemId,
            key: problems.key,
            name: problems.name,
            position: problems.position,
            expression: problems.expression,
            symptoms: problems.symptoms,
        }).from(problems)
            .leftJoin(pendingDeletion, eq(pendingDeletion.problemId, problems.problemId))
            .where(and(isNull(problems.deletedAt), isNull(pendingDeletion.id), inArray(problems.scriptId, scriptIds))),
        db.select({
            problemId: problemsDrafts.problemId,
            scriptId: problemsDrafts.scriptId,
            scriptDraftId: problemsDrafts.scriptDraftId,
            data: problemsDrafts.data,
        })
            .from(problemsDrafts)
            .where(or(
                inArray(problemsDrafts.scriptId, scriptIds),
                inArray(problemsDrafts.scriptDraftId, scriptIds),
            )),
        opts?.dataKeys
            ? Promise.resolve({ data: opts.dataKeys, errors: undefined })
            : _getDataKeys({ returnDraftsIfExist: true }),
    ]);
    if (registry.errors?.length) throw new Error(registry.errors.join(", "));

    const globalDataKeys = registry.data || [];
    const dataKeyIndex = opts?.dataKeyIndex ?? indexDataKeysById(globalDataKeys as any);

    const groupPublished = <T extends { scriptId?: string | null }>(rows: T[]) => {
        const grouped = new Map<string, T[]>();
        for (const row of rows) {
            const scriptId = `${row?.scriptId || ''}`;
            if (!scriptId) continue;
            const current = grouped.get(scriptId);
            if (current) current.push(row);
            else grouped.set(scriptId, [row]);
        }
        return grouped;
    };
    const requestedIds = new Set(scriptIds);
    const resolveDraftScriptId = (row: { scriptId?: string | null; scriptDraftId?: string | null; data?: any }) => {
        const candidates = [
            row?.scriptId,
            row?.scriptDraftId,
            row?.data?.scriptId,
            row?.data?.scriptDraftId,
        ].map((candidate) => `${candidate || ''}`).filter(Boolean);
        return candidates.find((candidate) => requestedIds.has(candidate)) || '';
    };
    const groupDrafts = <T extends { scriptId?: string | null; scriptDraftId?: string | null; data?: any }>(rows: T[], idField: string) => {
        const grouped = new Map<string, any[]>();
        for (const row of rows) {
            const data = row?.data || {};
            const scriptId = resolveDraftScriptId(row);
            if (!scriptId) continue;
            const effective = {
                ...data,
                scriptId,
                [idField]: data?.[idField] || (row as any)?.[idField],
            };
            const current = grouped.get(scriptId);
            if (current) current.push(effective);
            else grouped.set(scriptId, [effective]);
        }
        return grouped;
    };
    const mergeEffective = <T extends Record<string, any>>(
        published: T[],
        drafts: T[],
        idField: string,
    ): T[] => {
        const draftedIds = new Set(drafts.map((row) => `${row?.[idField] || ''}`).filter(Boolean));
        return [...published.filter((row) => !draftedIds.has(`${row?.[idField] || ''}`)), ...drafts];
    };

    const publishedScripts = new Map(scriptRows.map((row) => [`${row.scriptId}`, row]));
    const draftScripts = new Map(
        scriptDraftRows
            .map((row) => [resolveDraftScriptId(row), row.data] as const)
            .filter(([scriptId]) => !!scriptId),
    );
    const publishedScreens = groupPublished(screenRows);
    const draftScreens = groupDrafts(screenDraftRows, 'screenId');
    const publishedDiagnoses = groupPublished(diagnosisRows);
    const draftDiagnoses = groupDrafts(diagnosisDraftRows, 'diagnosisId');
    const publishedProblems = groupPublished(problemRows);
    const draftProblems = groupDrafts(problemDraftRows, 'problemId');

    const effectiveById = new Map<string, {
        input: ScriptConditionErrorInput;
        screens: any[];
        diagnoses: any[];
        problems: any[];
        script: any;
    }>();
    const allDrugKeys = new Set<string>();
    for (const input of inputs) {
        const scriptId = `${input?.scriptId || ''}`;
        if (!scriptId || (!publishedScripts.has(scriptId) && !draftScripts.has(scriptId))) continue;
        const effectiveScreens = mergeEffective(publishedScreens.get(scriptId) || [], draftScreens.get(scriptId) || [], 'screenId');
        const effectiveDiagnoses = mergeEffective(publishedDiagnoses.get(scriptId) || [], draftDiagnoses.get(scriptId) || [], 'diagnosisId');
        const effectiveProblems = mergeEffective(publishedProblems.get(scriptId) || [], draftProblems.get(scriptId) || [], 'problemId');
        collectDrugKeysFromScreens(effectiveScreens).forEach((key) => allDrugKeys.add(key));
        effectiveById.set(scriptId, {
            input,
            screens: effectiveScreens,
            diagnoses: effectiveDiagnoses,
            problems: effectiveProblems,
            script: {
                ...(publishedScripts.get(scriptId) || {}),
                ...(draftScripts.get(scriptId) || {}),
                scriptId,
            },
        });
    }

    const drugItemsResult = allDrugKeys.size
        ? await _getDrugsLibraryItems({ keys: Array.from(allDrugKeys) })
        : { data: [] as any[], errors: undefined };
    if (drugItemsResult.errors?.length) throw new Error(drugItemsResult.errors.join(", "));
    const drugItemsByKey = new Map<string, any>();
    for (const item of drugItemsResult.data || []) {
        const key = `${item?.key || ''}`;
        if (key) drugItemsByKey.set(key, item);
    }

    const reports: Record<string, ScriptConditionReport> = {};
    const signatures = opts?.signatures
        ?? await resolveConditionReportSignatures(scriptIds, getConfigurationConditionKeySignature(configurationKeys));
    await runWithConcurrency(Array.from(effectiveById.entries()), 6, async ([scriptId, effective]) => {
        const drugKeys = collectDrugKeysFromScreens(effective.screens);
        const drugsLibrary = Array.from(drugKeys).map((key) => drugItemsByKey.get(key)).filter(Boolean);
        // Live NUID search keys count as script keys, as in the script editor (getScriptsConditionKeys).
        const nuidSearchFields = getActiveNuidSearchFields({
            nuidSearchEnabled: effective.script?.nuidSearchEnabled ?? effective.input?.nuidSearchEnabled,
            nuidSearchFields: effective.script?.nuidSearchFields || effective.input?.nuidSearchFields || [],
        }) as any[];
        const dataKeys = await scrapDataKeys({
            scripts: [{ nuidSearchFields }] as any,
            dataKeys: globalDataKeys as any,
            screens: effective.screens as any,
            diagnoses: effective.diagnoses as any,
            problems: effective.problems as any,
            drugsLibrary: drugsLibrary as any,
        });
        reports[scriptId] = buildConditionReport(scriptId, {
            ...effective.script,
            scriptId,
            screens: effective.screens,
            diagnoses: effective.diagnoses,
            problems: effective.problems,
            drugsLibrary,
            dataKeys,
            configurationKeys,
            nuidSearchFields,
            nuidDataKeys: resolveNuidLibraryKeys(nuidSearchFields, dataKeyIndex),
            eligibilityCriteria: effective.script?.eligibilityCriteria !== undefined
                ? effective.script.eligibilityCriteria
                : effective.input?.eligibilityCriteria,
        }, signatures.get(scriptId));
    });
    return reports;
}

const DRUG_SCREEN_TYPES = ['drugs', 'fluids', 'feeds'];
function collectDrugKeysFromScreens(scriptScreens: any[]): Set<string> {
    const keys = new Set<string>();
    for (const scr of scriptScreens || []) {
        if (!DRUG_SCREEN_TYPES.includes(`${scr?.type}`)) continue;
        for (const item of [...(scr?.drugs || []), ...(scr?.fluids || []), ...(scr?.feeds || [])]) {
            if (item?.key) keys.add(`${item.key}`);
        }
    }
    return keys;
}

/**
 * Lean, draft-inclusive computation of a script's condition keys (the scrapped
 * data keys a conditional expression may reference).
 *
 * This powers the child-entity CE badges (screens/diagnoses/problems rows) and
 * the condition editors' autocomplete. It returns the same `scrapDataKeys`
 * output as `getScriptsWithItems` plus script-scoped virtual Diagnoses/Problems
 * collections, while selecting only the columns needed to build both.
 *
 * Draft-inclusive: a draft entity supersedes its published counterpart, and
 * draft-only entities are included, matching `getScriptsWithItems`.
 */
export async function getScriptsConditionKeys(
    scriptIds: string[],
): Promise<{ data: {
    scriptId: string;
    dataKeys: any[];
    conditionKeys: ReturnType<typeof buildScriptConditionKeys>;
    conditionScreens: { screenId?: string; type?: string; key?: string; title?: string; position?: number }[];
}[]; errors?: string[] }> {
    try {
        const ids = Array.from(new Set((scriptIds || []).map((s) => `${s || ''}`).filter(Boolean)));
        if (!ids.length) return { data: [] };

        const draftMatch = (scriptCol: any, scriptDraftCol: any) =>
            or(inArray(scriptCol, ids), inArray(scriptDraftCol, ids));

        const [
            scripts,
            pubScreens, 
            draftScreens, 
            pubDiag, 
            draftDiag, 
            pubProb, 
            draftProb, 
            dataKeysRes, 
            configurationKeysRes
        ] = await Promise.all([
            getScripts({ scriptsIds: ids, }),
            db.select({
                scriptId: screens.scriptId, screenId: screens.screenId, key: screens.key,
                label: screens.label, title: screens.title, type: screens.type,
                position: screens.position,
                fields: screens.fields, items: screens.items,
                drugs: screens.drugs, fluids: screens.fluids, feeds: screens.feeds,
            })
                .from(screens)
                .leftJoin(pendingDeletion, eq(pendingDeletion.screenId, screens.screenId))
                .where(and(isNull(screens.deletedAt), isNull(pendingDeletion.id), inArray(screens.scriptId, ids))),
            db.select({ screenId: screensDrafts.screenId, data: screensDrafts.data })
                .from(screensDrafts)
                .where(draftMatch(screensDrafts.scriptId, screensDrafts.scriptDraftId)),
            db.select({
                scriptId: diagnoses.scriptId, diagnosisId: diagnoses.diagnosisId,
                key: diagnoses.key, name: diagnoses.name, position: diagnoses.position, symptoms: diagnoses.symptoms,
            })
                .from(diagnoses)
                .leftJoin(pendingDeletion, eq(pendingDeletion.diagnosisId, diagnoses.diagnosisId))
                .where(and(isNull(diagnoses.deletedAt), isNull(pendingDeletion.id), inArray(diagnoses.scriptId, ids))),
            db.select({ diagnosisId: diagnosesDrafts.diagnosisId, data: diagnosesDrafts.data })
                .from(diagnosesDrafts)
                .where(draftMatch(diagnosesDrafts.scriptId, diagnosesDrafts.scriptDraftId)),
            db.select({
                scriptId: problems.scriptId, problemId: problems.problemId,
                key: problems.key, name: problems.name, position: problems.position, symptoms: problems.symptoms,
            })
                .from(problems)
                .leftJoin(pendingDeletion, eq(pendingDeletion.problemId, problems.problemId))
                .where(and(isNull(problems.deletedAt), isNull(pendingDeletion.id), inArray(problems.scriptId, ids))),
            db.select({ problemId: problemsDrafts.problemId, data: problemsDrafts.data })
                .from(problemsDrafts)
                .where(draftMatch(problemsDrafts.scriptId, problemsDrafts.scriptDraftId)),
            // Shared with the group layout's prefetch for this request, so the
            // registry is loaded once per page render rather than twice.
            getConditionKeyRegistry(),
            _getConfigKeys({ returnDraftsIfExist: true }),
        ]);

        if (dataKeysRes.errors?.length) throw new Error(dataKeysRes.errors.join(", "));
        if (configurationKeysRes.errors?.length) throw new Error(configurationKeysRes.errors.join(", "));

        // A draft supersedes its published counterpart; draft-only entities are added.
        const mergeEntities = <T extends Record<string, any>>(pub: T[], drafts: { data: any }[], idField: string) => {
            const draftedIds = new Set(drafts.map((d: any) => d[idField]).filter(Boolean));
            return [
                ...pub.filter((p) => !draftedIds.has((p as any)[idField])),
                ...drafts.map((d) => d.data),
            ];
        };

        const mergedScreens = mergeEntities(pubScreens as any[], draftScreens as any[], 'screenId');
        const mergedDiagnoses = mergeEntities(pubDiag as any[], draftDiag as any[], 'diagnosisId');
        const mergedProblems = mergeEntities(pubProb as any[], draftProb as any[], 'problemId');

        const drugKeys = collectDrugKeysFromScreens(mergedScreens);
        const drugItems = drugKeys.size
            ? (await _getDrugsLibraryItems({ keys: Array.from(drugKeys) })).data || []
            : [];

        const dataKeys = await scrapDataKeys({
            // Fields kept while NUID Search is off aren't live: their keys aren't script keys.
            scripts: (scripts.data || []).map((s: any) => ({ ...s, nuidSearchFields: getActiveNuidSearchFields(s) })),
            dataKeys: dataKeysRes.data || [],
            screens: mergedScreens as any,
            diagnoses: mergedDiagnoses as any,
            problems: mergedProblems as any,
            drugsLibrary: drugItems as any,
        });
        const conditionKeys = buildScriptConditionKeys({
            dataKeys,
            configurationKeys: configurationKeysRes.data || [],
            diagnoses: mergedDiagnoses,
            problems: mergedProblems,
            screens: mergedScreens,
        });

        // The keys route is called per script, so one combined entry is enough.
        const conditionScreens = mergedScreens.map((screen: any) => ({
            screenId: screen?.screenId,
            type: screen?.type,
            key: getOutcomeCollectionForScreenType(screen?.type) || screen?.key,
            title: screen?.title,
            position: screen?.position,
        }));
        return { data: [{ scriptId: ids[0], dataKeys, conditionKeys, conditionScreens }] };
    } catch (e: any) {
        logger.error('getScriptsConditionKeys ERROR', e?.message);
        return { data: [], errors: [describeError(e)] };
    }
}

/**
 * Returns a map of scriptId -> CE error report for scripts that have any error.
 * Called ONCE (not per row) by the scripts list, asynchronously, so it adds no
 * render latency.
 *
 * Prefers the precomputed `conditionErrorReport` column (kept fresh on write,
 * draft-inclusive) and computes the effective draft state for missing or stale
 * reports. A
 * Configuration-key signature makes old cache entries self-expire during a
 * normal read, with no migration or backfill job.
 */
/**
 * Coalesces reader-side refreshes so concurrent page loads that both notice the
 * same stale script compute it once.
 *
 * `recomputeInFlight` only guards the recompute entry points; readers call the
 * batch computation directly and would otherwise duplicate the work — and the
 * persist that follows is fire-and-forget, so a second read arriving before the
 * write lands would start again from scratch.
 *
 * Ids already being computed are awaited; the rest are computed as one batch,
 * so batching survives the guard.
 */
const readerComputeInFlight = new Map<string, Promise<Record<string, ScriptConditionReport>>>();

async function computeConditionReportsCoalesced(
    inputs: ScriptConditionErrorInput[],
    configurationKeys: any[],
    opts?: { dataKeys?: any[]; dataKeyIndex?: Map<string, any>; signatures?: Map<string, string> },
): Promise<Record<string, ScriptConditionReport>> {
    const result: Record<string, ScriptConditionReport> = {};
    const waits: Promise<void>[] = [];
    const todo: ScriptConditionErrorInput[] = [];

    for (const input of inputs) {
        const id = `${input?.scriptId || ''}`;
        if (!id) continue;
        const existing = readerComputeInFlight.get(id);
        if (existing) {
            waits.push(existing.then((reports) => {
                if (reports[id]) result[id] = reports[id];
            }).catch(() => { /* the owning call logs it */ }));
        } else {
            todo.push(input);
        }
    }

    if (todo.length) {
        const promise = computeConditionReportsDraftInclusive(todo, configurationKeys, opts);
        const ids = todo.map((input) => `${input?.scriptId || ''}`).filter(Boolean);
        ids.forEach((id) => readerComputeInFlight.set(id, promise));
        try {
            Object.assign(result, await promise);
        } finally {
            ids.forEach((id) => {
                if (readerComputeInFlight.get(id) === promise) readerComputeInFlight.delete(id);
            });
        }
    }

    await Promise.all(waits);
    return result;
}

/**
 * Forces one script's CE report to be recomputed and returns the fresh count.
 *
 * The signature check should keep reports honest on its own; this is the manual
 * way out when a badge still looks wrong, so nobody has to wait on a fix to
 * clear a stale indicator.
 */
export async function recheckScriptConditionErrors(scriptId: string): Promise<{
    count: number;
    errors?: string[];
}> {
    try {
        await isAllowed();
        const id = `${scriptId || ''}`;
        if (!id) return { count: 0, errors: ['A script id is required'] };

        await recomputeScriptConditionErrors(id);

        const [row] = await db
            .select({ report: scriptsTable.conditionErrorReport })
            .from(scriptsTable)
            .where(eq(scriptsTable.scriptId, id));

        return { count: (row?.report as ScriptConditionReport | null)?.count || 0 };
    } catch (e: any) {
        logger.error('recheckScriptConditionErrors ERROR', e.message);
        return { count: 0, errors: [describeError(e)] };
    }
}

export async function getScriptsConditionErrors(
    scripts: ScriptConditionErrorInput[],
): Promise<{ data: Record<string, ScriptConditionReport>; errors: string[] }> {
    try {
        const scriptIds = (scripts || []).map((s) => `${s?.scriptId || ''}`).filter(Boolean);
        if (!scriptIds.length) return { data: {}, errors: [] };

        // None of these three reads depends on the others, so they run together:
        // run serially they made this call about twice as slow as it needed to be.
        const [configurationKeysRes, reportRows, stamps] = await Promise.all([
            _getConfigKeys({ returnDraftsIfExist: true }),
            db
                .select({ scriptId: scriptsTable.scriptId, report: scriptsTable.conditionErrorReport })
                .from(scriptsTable)
                .where(inArray(scriptsTable.scriptId, scriptIds))
                // Column not migrated yet — fall through to computing everything lean.
                .catch(() => [] as { scriptId: string; report: unknown }[]),
            fetchConditionReportStamps(scriptIds),
        ]);
        if (configurationKeysRes.errors?.length) throw new Error(configurationKeysRes.errors.join(", "));
        const configurationKeys = configurationKeysRes.data || [];
        const configurationSignature = getConfigurationConditionKeySignature(configurationKeys);

        const persisted = new Map<string, ScriptConditionReport | null>();
        for (const row of reportRows) persisted.set(`${row.scriptId}`, (row.report as ScriptConditionReport | null) || null);

        const signatures = buildConditionReportSignatures(scriptIds, configurationSignature, stamps);

        const result: Record<string, ScriptConditionReport> = {};
        const missing: ScriptConditionErrorInput[] = [];
        const stale: ScriptConditionErrorInput[] = [];
        const refreshInBackground: ScriptConditionErrorInput[] = [];
        for (const s of scripts) {
            const id = `${s?.scriptId || ''}`;
            if (!id) continue;
            const report = persisted.get(id);
            const expected = signatures.get(id);
            // A report is only trusted while the inputs it was computed from are
            // unchanged.
            if (report && !!expected && report.inputsSignature === expected) {
                result[id] = report;
            } else if (report && !report.inputsSignature && report.configurationSignature === configurationSignature) {
                // Written before signatures existed. It still passes the check
                // that was in force when it was written, so serve it and re-sign
                // out of band.
                result[id] = report;
                refreshInBackground.push(s);
            } else if (report && isSupersededConditionReportSignature(report.inputsSignature, expected)) {
                // The script is unchanged; only the validation rules moved on.
                // Every script hits this at once after such a deploy, so it is
                // explicitly not the inline `stale` path.
                result[id] = report;
                refreshInBackground.push(s);
            } else if (report) {
                stale.push(s);
            } else {
                missing.push(s);
            }
        }

        if (refreshInBackground.length) {
            void (async () => {
                try {
                    const computed = await computeConditionReportsCoalesced(refreshInBackground, configurationKeys, { signatures });
                    await persistConditionReports(computed);
                } catch (e: any) {
                    logger.error('getScriptsConditionErrors background refresh ERROR', e?.message);
                }
            })();
        }

        if (missing.length) {
            const computed = await computeConditionReportsCoalesced(missing, configurationKeys, { signatures });
            Object.assign(result, computed);
            void persistConditionReports(computed);
        }
        if (stale.length) {
            const computed = await computeConditionReportsCoalesced(stale, configurationKeys, { signatures });
            Object.assign(result, computed);
            void persistConditionReports(computed);
        }

        const pruned: Record<string, ScriptConditionReport> = {};
        for (const [id, report] of Object.entries(result)) {
            if (report && report.count > 0) pruned[id] = report;
        }
        return { data: pruned, errors: [] };
    } catch (e: any) {
        logger.error('getScriptsConditionErrors ERROR', e.message);
        return { data: {}, errors: [describeError(e)] };
    }
}

/** Does the actual per-script CE report computation + persist. Never throws. */
async function doRecomputeScriptConditionErrors(
    id: string,
    opts?: {
        dataKeys?: any[];
        dataKeyIndex?: Map<string, any>;
        configurationKeys?: any[];
        signatures?: Map<string, string>;
    },
): Promise<void> {
    try {
        let configurationKeys = opts?.configurationKeys;
        if (configurationKeys === undefined) {
            const configurationKeysRes = await _getConfigKeys({ returnDraftsIfExist: true });
            if (configurationKeysRes.errors?.length) {
                logger.error('recomputeScriptConditionErrors Configuration ERROR', configurationKeysRes.errors.join(", "));
                return;
            }
            configurationKeys = configurationKeysRes.data || [];
        }
        const configurationSignature = getConfigurationConditionKeySignature(configurationKeys);
        const signatures = opts?.signatures
            ?? await resolveConditionReportSignatures([id], configurationSignature);
        const reports = await computeConditionReportsDraftInclusive(
            [{ scriptId: id }],
            configurationKeys,
            { dataKeys: opts?.dataKeys, dataKeyIndex: opts?.dataKeyIndex, signatures },
        );
        const report = reports[id] ?? {
                count: 0,
                findings: [],
                configurationSignature,
                inputsSignature: signatures.get(id),
            };
        await db.update(scriptsTable).set({ conditionErrorReport: report }).where(eq(scriptsTable.scriptId, id));
    } catch (e: any) {
        logger.error('recomputeScriptConditionErrors ERROR', e?.message);
    }
}


const recomputeInFlight = new Map<string, { dirty: boolean; promise: Promise<void> }>();

/**
 * Recomputes a single script's CE report (draft-inclusive) and persists it.
 * Coalesced per script + fire-and-forget from save paths; never throws.
 *
 * Pass a prebuilt `dataKeyIndex` when recomputing many scripts so the registry
 * is loaded once for the batch instead of once per script.
 */
export async function recomputeScriptConditionErrors(
    scriptId: string,
    opts?: {
        dataKeys?: any[];
        dataKeyIndex?: Map<string, any>;
        configurationKeys?: any[];
        signatures?: Map<string, string>;
    },
): Promise<void> {
    const id = `${scriptId || ''}`;
    if (!id) return;

    const active = recomputeInFlight.get(id);
    if (active) {
        active.dirty = true;
        await active.promise;
        return;
    }

    const state = { dirty: false, promise: Promise.resolve() };
    recomputeInFlight.set(id, state);
    state.promise = (async () => {
        try {
            do {
                state.dirty = false;
                await doRecomputeScriptConditionErrors(id, opts);
            } while (state.dirty);
        } finally {
            recomputeInFlight.delete(id);
        }
    })();

    await state.promise;
}

/** Runs tasks with a bounded concurrency so batches don't stampede the DB. */
async function runWithConcurrency<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
    let nextIndex = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (nextIndex < items.length) {
            const item = items[nextIndex++];
            await task(item);
        }
    });
    await Promise.all(workers);
}

/**
 * Recomputes several scripts' CE reports in one draft-aware lean batch.
 * Per-script in-flight state is still honoured so a save racing the batch is
 * followed by one final refresh of that script before callers are released.
 */
export async function recomputeScriptsConditionErrors(scriptIds: (string | null | undefined)[]): Promise<void> {
    const ids = Array.from(new Set((scriptIds || []).map((s) => `${s || ''}`).filter(Boolean)));
    if (!ids.length) return;
    
    let dataKeyIndex: Map<string, any> | undefined;
    let dataKeys: any[] | undefined;
    let configurationKeys: any[] | undefined;
    try {
        const registry = await _getDataKeys({ returnDraftsIfExist: true });
        if (registry.errors?.length) logger.error('recomputeScriptsConditionErrors registry ERROR', registry.errors.join(", "));
        else {
            dataKeys = registry.data || [];
            dataKeyIndex = indexDataKeysById(dataKeys as any);
        }
    } catch (e: any) {
        logger.error('recomputeScriptsConditionErrors registry ERROR', e?.message);
    }
    try {
        const configurationKeysRes = await _getConfigKeys({ returnDraftsIfExist: true });
        if (configurationKeysRes.errors?.length) {
            logger.error('recomputeScriptsConditionErrors Configuration ERROR', configurationKeysRes.errors.join(", "));
            return;
        }
        configurationKeys = configurationKeysRes.data || [];
    } catch (e: any) {
        logger.error('recomputeScriptsConditionErrors Configuration ERROR', e?.message);
        return;
    }
    const resolvedConfigurationKeys = configurationKeys || [];
    
    const ownedStates: { id: string; dirty: boolean; promise: Promise<void> }[] = [];
    const alreadyInFlight: string[] = [];
    for (const id of ids) {
        if (recomputeInFlight.has(id)) {
            alreadyInFlight.push(id);
            continue;
        }
        const state = { id, dirty: false, promise: Promise.resolve() };
        ownedStates.push(state);
        recomputeInFlight.set(id, state);
    }

    const batchPromise = (async () => {
        try {
            const reports = await computeConditionReportsDraftInclusive(
                ownedStates.map(({ id }) => ({ scriptId: id })),
                resolvedConfigurationKeys,
                { dataKeys, dataKeyIndex },
            );
            await persistConditionReports(reports);

            // Any save that arrived during the batch marked its state dirty.
            // Re-read only those scripts until their latest committed state is
            // represented; the common publish path remains a single batch.
            // Drain globally, not once per worker. A clean state can become
            // dirty while another state's refresh is awaiting I/O; rechecking
            // the full owned set closes that save-vs-cleanup race.
            while (ownedStates.some((state) => state.dirty)) {
                const dirtyStates = ownedStates.filter((state) => state.dirty);
                dirtyStates.forEach((state) => { state.dirty = false; });
                // These scripts changed after the batch resolved, so their
                // signatures have to be re-read — once for the set, not once
                // per script.
                const signatures = await resolveConditionReportSignatures(
                    dirtyStates.map(({ id }) => id),
                    getConfigurationConditionKeySignature(resolvedConfigurationKeys),
                );
                await runWithConcurrency(dirtyStates, 6, async (state) => {
                    await doRecomputeScriptConditionErrors(state.id, {
                        dataKeys,
                        dataKeyIndex,
                        configurationKeys: resolvedConfigurationKeys,
                        signatures,
                    });
                });
            }
        } catch (e: any) {
            logger.error('recomputeScriptsConditionErrors batch ERROR', e?.message);
        } finally {
            for (const state of ownedStates) {
                if (recomputeInFlight.get(state.id) === state) recomputeInFlight.delete(state.id);
            }
        }
    })();
    for (const state of ownedStates) state.promise = batchPromise;

    const inFlightSignatures = alreadyInFlight.length
        ? await resolveConditionReportSignatures(
            alreadyInFlight,
            getConfigurationConditionKeySignature(resolvedConfigurationKeys),
        )
        : undefined;

    await Promise.all([
        batchPromise,
        runWithConcurrency(alreadyInFlight, 6, (id) =>
            recomputeScriptConditionErrors(id, {
                dataKeys,
                dataKeyIndex,
                configurationKeys: resolvedConfigurationKeys,
                signatures: inFlightSignatures,
            }),
        ),
    ]);
}

/**
 * Writes already-computed reports back to the `conditionErrorReport` column so
 * they don't have to be recomputed on the next read. This is what makes the
 * cache self-populate: the first read that computes-lean warms the column, and
 * every subsequent read is a plain indexed select. Fire-and-forget; a failure
 * here (e.g. column not migrated) must never surface to the caller.
 */
async function persistConditionReports(reports: Record<string, ScriptConditionReport>): Promise<void> {
    const entries = Object.entries(reports || {});
    if (!entries.length) return;
    try {
        await runWithConcurrency(entries, 6, async ([id, report]) => {
            await db
                .update(scriptsTable)
                .set({ conditionErrorReport: report })
                .where(eq(scriptsTable.scriptId, id))
                .catch((e: any) => logger.error('persistConditionReports row ERROR', e?.message));
        });
    } catch (e: any) {
        logger.error('persistConditionReports ERROR', e?.message);
    }
}

export type ScriptFieldKeyCollisionReport = {
    scriptId: string;
    title: string;
    blocking: number;
    warnings: number;
    /** How many of each rule fired, so a summary can name them individually. */
    byKind: Partial<Record<FieldKeyCollisionKind, number>>;
    examples: {
        /** Which rule fired, so a reader can name it from FIELD_KEY_COLLISION_RULES. */
        kind: FieldKeyCollisionKind;
        severity: FieldKeyCollisionSeverity;
        /** The key as the author spelled it, for a badge that has room for one detail. */
        displayKey: string;
        location: string;
        message: string;
        href?: string;
    }[];
};

/**
 * Summarizes duplicate field keys across the scripts being published.
 *
 * Unlike the conditional-expression gate this needs no precomputed column:
 * collisions are a group-by over each screen's `fields`, and conditions are only
 * parsed for keys that actually repeat — which is rare. One screens query per
 * publish covers the whole scope. Never throws: a failure here must not block
 * publishing.
 */
export async function getScriptsWithFieldKeyCollisions(opts?: { scriptIds?: string[] }): Promise<{
    scripts: ScriptFieldKeyCollisionReport[];
    totalBlocking: number;
    totalWarnings: number;
    /** Per-rule totals across the whole scope, for the publish summary headline. */
    totalsByKind: Partial<Record<FieldKeyCollisionKind, number>>;
}> {
    const empty = {
        scripts: [] as ScriptFieldKeyCollisionReport[],
        totalBlocking: 0,
        totalWarnings: 0,
        totalsByKind: {} as Partial<Record<FieldKeyCollisionKind, number>>,
    };
    try {
        const scopeIds = opts?.scriptIds;
        if (scopeIds && !scopeIds.length) return empty;

        const scriptFilter = scopeIds?.length
            ? and(isNull(scriptsTable.deletedAt), inArray(scriptsTable.scriptId, scopeIds))
            : isNull(scriptsTable.deletedAt);

        const [scriptRows, screenRows, draftRows] = await Promise.all([
            db.select({ scriptId: scriptsTable.scriptId, title: scriptsTable.title })
                .from(scriptsTable)
                .where(scriptFilter),
            db.select({
                scriptId: screens.scriptId,
                screenId: screens.screenId,
                title: screens.title,
                label: screens.label,
                key: screens.key,
                position: screens.position,
                condition: screens.condition,
                repeatable: screens.repeatable,
                fields: screens.fields,
                // A single/multi select screen keeps its options here rather
                // than on a field, so without this its duplicate option values
                // are invisible to the badge and to the publish gate.
                items: screens.items,
            })
                .from(screens)
                .leftJoin(pendingDeletion, eq(pendingDeletion.screenId, screens.screenId))
                .where(
                    scopeIds?.length
                        ? and(isNull(screens.deletedAt), isNull(pendingDeletion.id), inArray(screens.scriptId, scopeIds))
                        : and(isNull(screens.deletedAt), isNull(pendingDeletion.id)),
                ),
            db.select({ scriptId: screensDrafts.scriptId, screenId: screensDrafts.screenId, data: screensDrafts.data })
                .from(screensDrafts)
                .where(scopeIds?.length ? inArray(screensDrafts.scriptId, scopeIds) : undefined),
        ]);

        // A draft supersedes its published screen; draft-only screens are added.
        const draftedScreenIds = new Set<string>();
        for (const row of draftRows) {
            const id = `${row?.screenId || (row?.data as any)?.screenId || ''}`;
            if (id) draftedScreenIds.add(id);
        }

        const screensByScript = new Map<string, any[]>();
        const pushScreen = (scriptId: string, screen: any) => {
            if (!scriptId) return;
            const list = screensByScript.get(scriptId);
            if (list) list.push(screen);
            else screensByScript.set(scriptId, [screen]);
        };

        for (const row of screenRows) {
            if (draftedScreenIds.has(`${row?.screenId || ''}`)) continue;
            pushScreen(`${row?.scriptId || ''}`, row);
        }
        for (const row of draftRows) {
            const data = (row?.data || {}) as any;
            pushScreen(`${row?.scriptId || data?.scriptId || ''}`, data);
        }

        const scripts: ScriptFieldKeyCollisionReport[] = [];
        let totalBlocking = 0;
        let totalWarnings = 0;
        const totalsByKind: Partial<Record<FieldKeyCollisionKind, number>> = {};

        for (const script of scriptRows) {
            const scriptId = `${script?.scriptId || ''}`;
            const scriptScreens = screensByScript.get(scriptId) || [];
            if (!scriptScreens.length) continue;

            const collisions = findScriptFieldKeyCollisions({ scriptId, screens: scriptScreens as any });
            if (!collisions.length) continue;

            const blocking = collisions.filter((c: FieldKeyCollision) => c.severity === 'blocking');
            const warnings = collisions.length - blocking.length;
            totalBlocking += blocking.length;
            totalWarnings += warnings;

            // Counted off the collisions already in hand — no extra scan.
            const byKind: Partial<Record<FieldKeyCollisionKind, number>> = {};
            for (const c of collisions) {
                byKind[c.kind] = (byKind[c.kind] || 0) + 1;
                totalsByKind[c.kind] = (totalsByKind[c.kind] || 0) + 1;
            }

            scripts.push({
                scriptId,
                title: `${script?.title || 'Untitled script'}`,
                blocking: blocking.length,
                warnings,
                byKind,
                examples: (blocking.length ? blocking : collisions).slice(0, 5).map((c) => ({
                    kind: c.kind,
                    severity: c.severity,
                    displayKey: c.displayKey,
                    location: c.location,
                    message: c.message,
                    href: c.screenId ? `/script/${scriptId}/screen/${c.screenId}` : `/script/${scriptId}?section=screens`,
                })),
            });
        }

        // Worst offenders first.
        scripts.sort((a, b) => (b.blocking - a.blocking) || (b.warnings - a.warnings));
        return { scripts, totalBlocking, totalWarnings, totalsByKind };
    } catch (e: any) {
        logger.error('getScriptsWithFieldKeyCollisions ERROR', e?.message);
        return empty;
    }
}

/**
 * Summarizes scripts that carry conditional-expression errors, for the
 * publish-time gate.
 *
 * Prefers the precomputed `conditionErrorReport` column (kept fresh on every
 * save) and lazily computes lean for any missing report or Configuration-key
 * signature mismatch. This self-heals during normal reads without a migration
 * or backfill job. Never throws: a failure here must not block publishing.
 *
 * Pass `scriptIds` to restrict the check to the scripts actually being published
 * (the publish scope) — an empty array means "no scripts in scope" and returns
 * nothing; omit it to scan every script. `forceRefresh` computes the effective
 * draft state in the request itself, including scripts that have never had a
 * published row and therefore cannot carry a persisted report yet.
 */
export async function getScriptsWithConditionErrors(opts?: { scriptIds?: string[]; forceRefresh?: boolean }): Promise<{
    scripts: { scriptId: string; title: string; count: number }[];
    totalFindings: number;
}> {
    try {
        const scopeIds = opts?.scriptIds
            ? Array.from(new Set(opts.scriptIds.map((id) => `${id || ''}`).filter(Boolean)))
            : undefined;
        if (scopeIds && !scopeIds.length) return { scripts: [], totalFindings: 0 };
        const scopeSet = scopeIds ? new Set(scopeIds) : undefined;

        const configurationKeysRes = await _getConfigKeys({ returnDraftsIfExist: true });
        if (configurationKeysRes.errors?.length) throw new Error(configurationKeysRes.errors.join(", "));
        const configurationKeys = configurationKeysRes.data || [];
        const configurationSignature = getConfigurationConditionKeySignature(configurationKeys);

        const [rows, draftRows] = await Promise.all([
            db
                .select({
                    scriptId: scriptsTable.scriptId,
                    title: scriptsTable.title,
                    report: scriptsTable.conditionErrorReport,
                    nuidSearchEnabled: scriptsTable.nuidSearchEnabled,
                    nuidSearchFields: scriptsTable.nuidSearchFields,
                    eligibilityCriteria: scriptsTable.eligibilityCriteria,
                })
                .from(scriptsTable)
                .where(
                    scopeIds
                        ? and(isNull(scriptsTable.deletedAt), inArray(scriptsTable.scriptId, scopeIds))
                        : isNull(scriptsTable.deletedAt),
                ),
            db
                .select({
                    scriptId: scriptsDrafts.scriptId,
                    scriptDraftId: scriptsDrafts.scriptDraftId,
                    data: scriptsDrafts.data,
                })
                .from(scriptsDrafts)
                .where(scopeIds ? or(
                    inArray(scriptsDrafts.scriptId, scopeIds),
                    inArray(scriptsDrafts.scriptDraftId, scopeIds),
                ) : undefined),
        ]);

        type EffectiveScript = ScriptConditionErrorInput & {
            title: string;
            report: ScriptConditionReport | null;
            hasDraft: boolean;
        };
        const effectiveById = new Map<string, EffectiveScript>();
        for (const row of rows) {
            const id = `${row.scriptId || ''}`;
            if (!id) continue;
            effectiveById.set(id, {
                scriptId: id,
                title: `${row.title || 'Untitled script'}`,
                report: (row.report as ScriptConditionReport | null) || null,
                hasDraft: false,
                nuidSearchEnabled: row.nuidSearchEnabled,
                nuidSearchFields: row.nuidSearchFields,
                eligibilityCriteria: row.eligibilityCriteria,
            });
        }
        for (const row of draftRows) {
            const data = row?.data || {};
            const candidates = [data?.scriptId, row?.scriptDraftId, row?.scriptId]
                .map((candidate) => `${candidate || ''}`)
                .filter(Boolean);
            const id = scopeSet
                ? candidates.find((candidate) => scopeSet.has(candidate))
                : candidates[0];
            if (!id) continue;
            const current = effectiveById.get(id);
            effectiveById.set(id, {
                scriptId: id,
                title: data?.title !== undefined
                    ? `${data.title || 'Untitled script'}`
                    : current?.title || 'Untitled script',
                report: current?.report || null,
                hasDraft: true,
                nuidSearchEnabled: data?.nuidSearchEnabled !== undefined
                    ? data.nuidSearchEnabled
                    : current?.nuidSearchEnabled,
                nuidSearchFields: data?.nuidSearchFields !== undefined
                    ? data.nuidSearchFields
                    : current?.nuidSearchFields,
                eligibilityCriteria: data?.eligibilityCriteria !== undefined
                    ? data.eligibilityCriteria
                    : current?.eligibilityCriteria,
            });
        }

        const titleById = new Map<string, string>();
        const counts = new Map<string, number>();
        const missing: ScriptConditionErrorInput[] = [];
        const stale: ScriptConditionErrorInput[] = [];
        const refresh: ScriptConditionErrorInput[] = [];

        const signatures = await resolveConditionReportSignatures(
            Array.from(effectiveById.keys()),
            configurationSignature,
        );

        for (const row of effectiveById.values()) {
            const id = row.scriptId;
            titleById.set(id, row.title);
            const input = {
                scriptId: id,
                nuidSearchFields: row.nuidSearchFields,
                eligibilityCriteria: row.eligibilityCriteria,
            };
            const expected = signatures.get(id);
            if (opts?.forceRefresh) {
                refresh.push(input);
            } else if (row.report && !!expected && row.report.inputsSignature === expected) {
                const report = row.report;
                counts.set(id, report.count || 0);
            } else if (row.report || row.hasDraft) {
                // Draft-only scripts have no published cache row. They must use
                // the same draft-inclusive computation as stale published rows.
                stale.push(input);
            } else {
                missing.push(input);
            }
        }

        if (refresh.length) {
            const computed = await computeConditionReportsCoalesced(refresh, configurationKeys, { signatures });
            for (const [id, report] of Object.entries(computed)) {
                counts.set(id, report?.count || 0);
            }
            await persistConditionReports(computed);
        }
        // Lazily fill in never-computed scripts (also self-heals the column
        // for next time — computeConditionReportsLean is a bounded bulk query).
        if (missing.length) {
            const computed = await computeConditionReportsLean(missing, configurationKeys, { signatures });
            for (const [id, report] of Object.entries(computed)) {
                counts.set(id, report?.count || 0);
            }
            void persistConditionReports(computed);
        }
        if (stale.length) {
            const computed = await computeConditionReportsCoalesced(stale, configurationKeys, { signatures });
            for (const [id, report] of Object.entries(computed)) {
                counts.set(id, report?.count || 0);
            }
            void persistConditionReports(computed);
        }

        const scripts: { scriptId: string; title: string; count: number }[] = [];
        let totalFindings = 0;
        counts.forEach((count, id) => {
            if (count > 0) {
                scripts.push({ scriptId: id, title: titleById.get(id) || 'Untitled script', count });
                totalFindings += count;
            }
        });
        // Worst offenders first.
        scripts.sort((a, b) => b.count - a.count);
        return { scripts, totalFindings };
    } catch (e: any) {
        // Column not migrated yet, or a transient DB error — degrade to "no warnings".
        logger.error('getScriptsWithConditionErrors ERROR', e?.message);
        return { scripts: [], totalFindings: 0 };
    }
}

/**
 * A file an entity being saved refers to: the copy this import already made (uploadRemoteFiles), or, outside
 * a transaction, a copy made now. Inside a transaction there is no network call: it held the transaction and
 * this editor's write lock open for as long as the other editor took to answer, per image (up to
 * REMOTE_EDITOR_TIMEOUT_MS each), and it only retried files the import had already failed to copy.
 */
async function resolveReferencedFile(
    file: any,
    uploadedFiles: Awaited<ReturnType<typeof uploadRemoteFiles>>['data'],
    inTransaction: boolean,
) {
    if (!file) return file;
    const uploaded = uploadedFiles[file.fileId || file.data];
    if (uploaded) return uploaded;
    if (inTransaction) return file;
    return (await uploadReferencedFileIfMissing(file)).file;
}

async function saveScriptScreens({
    screens,
    scriptId,
    preserveScreensIds,
    preservePositions,
    draftOrigin,
    uploadedFiles = {},
    oldScriptId,
    client,
}: {
    preserveScreensIds?: boolean;
    /** Keep the incoming position (merge imports place entities explicitly). */
    preservePositions?: boolean;
    scriptId: string;
    draftOrigin?: "editor" | "data_key_sync" | "import" | "other";
    screens: Awaited<ReturnType<typeof getScriptsWithItems>>['data'][0]['screens'];
    uploadedFiles?: Awaited<ReturnType<typeof uploadRemoteFiles>>['data'];
    // Pass this when the caller already knows it (e.g. it just saved the
    // script in the same transaction) to skip a redundant lookup that, inside
    // an open transaction, would race the not-yet-committed script insert.
    oldScriptId?: string | null;
    client?: DbOrTransaction;
}): Promise<{
    errors?: string[];
    success: boolean;
    saved: number;
}> {
    try {
        let saved = 0;
        const errors: string[] = [];

        if (oldScriptId === undefined) {
            const script = await queries._getScript({ scriptId, returnDraftIfExists: true, });
            if (script.errors?.length) throw new Error(script.errors.join(', '));
            if (!script.data) throw new Error('Script not found');
            oldScriptId = script.data.oldScriptId;
        }

        const incomingScreens: any[] = [];
        const collisionBaselineScreens: any[] = [];

        for (const screen of screens) {
            const {
                id,
                publishDate,
                createdAt,
                updatedAt,
                isDraft,
                isDeleted,
                deletedAt,
                version,
                oldScriptId: _ignoreOldScriptId,
                oldScreenId,
                screenId: _ignoreScreenId,
                scriptId: _ignoreScriptId,
                scriptTitle: _ignoreScriptTitle,
                hospitalName: _ignoreHospitalName,
                draftCreatedByUserId: _ignoreDraftCreatedByUserId,
                position,
                ...s
            } = screen;

            let screenId = v4();
            if (preserveScreensIds && _ignoreScreenId) screenId = _ignoreScreenId;

            try {
                for (const prop of ['image1', 'image2', 'image3', 'contentTextImage'] as const) {
                    if (s[prop]) s[prop] = await resolveReferencedFile(s[prop], uploadedFiles, !!client);
                }
            } catch (e: any) {
                logger.error('process image', e.message);
            }

            incomingScreens.push({
                ...s,
                scriptId,
                oldScriptId,
                screenId,
                ...(preservePositions && typeof position === 'number' ? { position, } : {}),
            });
            // Rebase the trusted source onto the minted id so unchanged
            // legacy collisions retain the same stable path identity.
            collisionBaselineScreens.push({ ...screen, scriptId, screenId });
        }

        if (errors.length) return { errors, saved: 0, success: false, };

        if (incomingScreens.length) {
            const res = await saveScreensInternal(
                { data: incomingScreens, draftOrigin, client },
                { screens: collisionBaselineScreens },
            );

            res.errors?.forEach(e => errors.push(e || ''));

            if (!res.errors?.length) saved = incomingScreens.length;
        }

        if (errors.length) return { errors, saved, success: false, };

        if (!client) void recomputeScriptConditionErrors(scriptId);
        return { saved, success: true, };
    } catch (e: any) {
        logger.error('saveScriptScreens ERROR', e.message);
        return { saved: 0, success: false, errors: [describeError(e)], };
    }
}

async function saveScriptDiagnoses({
    diagnoses,
    scriptId,
    preserveDiagnosesIds,
    preservePositions,
    draftOrigin,
    uploadedFiles = {},
    oldScriptId,
    client,
}: {
    preserveDiagnosesIds?: boolean;
    /** Keep the incoming position (merge imports place entities explicitly). */
    preservePositions?: boolean;
    scriptId: string;
    draftOrigin?: "editor" | "data_key_sync" | "import" | "other";
    diagnoses: Awaited<ReturnType<typeof getScriptsWithItems>>['data'][0]['diagnoses'];
    uploadedFiles?: Awaited<ReturnType<typeof uploadRemoteFiles>>['data'];
    oldScriptId?: string | null;
    client?: DbOrTransaction;
}): Promise<{
    errors?: string[];
    success: boolean;
    saved: number;
}> {
    try {
        let saved = 0;
        const errors: string[] = [];

        if (oldScriptId === undefined) {
            const script = await queries._getScript({ scriptId, returnDraftIfExists: true, });
            if (script.errors?.length) throw new Error(script.errors.join(', '));
            if (!script.data) throw new Error('Script not found');
            oldScriptId = script.data.oldScriptId;
        }

        const incomingDiagnoses: any[] = [];
        const collisionBaselineDiagnoses: any[] = [];

        for (const diagnosis of diagnoses) {
            const {
                id,
                publishDate,
                createdAt,
                updatedAt,
                isDraft,
                isDeleted,
                deletedAt,
                version,
                oldDiagnosisId,
                diagnosisId: _ignoreDiagnosisId,
                scriptId: _ignoreScriptId,
                scriptTitle: _ignoreScriptTitle,
                hospitalName: _ignoreHospitalName,
                draftCreatedByUserId: _ignoreDraftCreatedByUserId,
                position,
                ...d
            } = diagnosis;

            let diagnosisId = v4();
            if (preserveDiagnosesIds && _ignoreDiagnosisId) diagnosisId = _ignoreDiagnosisId;

            try {
                for (const prop of ['image1', 'image2', 'image3'] as const) {
                    if (d[prop]) d[prop] = await resolveReferencedFile(d[prop], uploadedFiles, !!client);
                }
            } catch (e: any) {
                logger.error('process image', e.message);
            }

            incomingDiagnoses.push({
                ...d,
                scriptId,
                oldScriptId,
                diagnosisId,
                ...(preservePositions && typeof position === 'number' ? { position, } : {}),
            });
            collisionBaselineDiagnoses.push({ ...diagnosis, scriptId, diagnosisId });
        }

        if (errors.length) return { errors, saved: 0, success: false, };

        if (incomingDiagnoses.length) {
            const res = await saveDiagnosesInternal(
                { data: incomingDiagnoses, draftOrigin, client },
                { diagnoses: collisionBaselineDiagnoses },
            );

            res.errors?.forEach(e => errors.push(e || ''));

            if (!res.errors?.length) saved = incomingDiagnoses.length;
        }

        if (errors.length) return { errors, saved, success: false, };

        if (!client) void recomputeScriptConditionErrors(scriptId);
        return { saved, success: true, };
    } catch (e: any) {
        logger.error('saveScriptDiagnoses ERROR', e.message);
        return { saved: 0, success: false, errors: [describeError(e)], };
    }
}

async function saveScriptProblems({
    problems,
    scriptId,
    preserveProblemsIds,
    preservePositions,
    draftOrigin,
    uploadedFiles = {},
    oldScriptId,
    client,
}: {
    preserveProblemsIds?: boolean;
    /** Keep the incoming position (merge imports place entities explicitly). */
    preservePositions?: boolean;
    scriptId: string;
    draftOrigin?: "editor" | "data_key_sync" | "import" | "other";
    problems: Awaited<ReturnType<typeof getScriptsWithItems>>['data'][0]['problems'];
    uploadedFiles?: Awaited<ReturnType<typeof uploadRemoteFiles>>['data'];
    oldScriptId?: string | null;
    client?: DbOrTransaction;
}): Promise<{
    errors?: string[];
    success: boolean;
    saved: number;
}> {
    try {
        let saved = 0;
        const errors: string[] = [];

        if (oldScriptId === undefined) {
            const script = await queries._getScript({ scriptId, returnDraftIfExists: true, });
            if (script.errors?.length) throw new Error(script.errors.join(', '));
            if (!script.data) throw new Error('Script not found');
            oldScriptId = script.data.oldScriptId;
        }

        const incomingProblems: any[] = [];
        const collisionBaselineProblems: any[] = [];

        for (const problem of problems) {
            const {
                id,
                publishDate,
                createdAt,
                updatedAt,
                isDraft,
                isDeleted,
                deletedAt,
                version,
                problemId: _ignoreProblemId,
                scriptId: _ignoreScriptId,
                scriptTitle: _ignoreScriptTitle,
                hospitalName: _ignoreHospitalName,
                draftCreatedByUserId: _ignoreDraftCreatedByUserId,
                position,
                ...d
            } = problem;

            let problemId = v4();
            if (preserveProblemsIds && _ignoreProblemId) problemId = _ignoreProblemId;

            try {
                for (const prop of ['image1', 'image2', 'image3'] as const) {
                    if (d[prop]) d[prop] = await resolveReferencedFile(d[prop], uploadedFiles, !!client);
                }
            } catch (e: any) {
                logger.error('process image', e.message);
            }

            incomingProblems.push({
                ...d,
                scriptId,
                oldScriptId,
                problemId,
                ...(preservePositions && typeof position === 'number' ? { position, } : {}),
            });
            collisionBaselineProblems.push({ ...problem, scriptId, problemId });
        }

        if (errors.length) return { errors, saved: 0, success: false, };

        if (incomingProblems.length) {
            const res = await saveProblemsInternal(
                { data: incomingProblems, draftOrigin, client },
                { problems: collisionBaselineProblems },
            );

            res.errors?.forEach(e => errors.push(e || ''));

            if (!res.errors?.length) saved = incomingProblems.length;
        }

        if (errors.length) return { errors, saved, success: false, };

        if (!client) void recomputeScriptConditionErrors(scriptId);
        return { saved, success: true, };
    } catch (e: any) {
        logger.error('saveScriptProblems ERROR', e.message);
        return { saved: 0, success: false, errors: [describeError(e)], };
    }
}

export async function deleteScriptsItems({ scriptsIds, draftOrigin, client, }: {
    scriptsIds: string[];
    draftOrigin?: "editor" | "data_key_sync" | "import" | "other";
    client?: DbOrTransaction;
}): Promise<{
    errors?: string[];
    success: boolean;
}> {
    try {
        const errors: string[] = [];

        const delScreens = await deleteScreens({ scriptsIds, draftOrigin, client });
        delScreens.errors?.forEach(e => errors.push(e));

        const delDiagnoses = await deleteDiagnoses({ scriptsIds, draftOrigin, client });
        delDiagnoses.errors?.forEach(e => errors.push(e));

        const delProblems = await deleteProblems({ scriptsIds, draftOrigin, client });
        delProblems.errors?.forEach(e => errors.push(e));

        if (errors.length) return { errors, success: false, };

        return { success: true, };
    } catch (e: any) {
        logger.error('deleteScriptsItems ERROR', e.message);
        return { success: false, errors: [describeError(e)], };
    }
}

const saveScriptsWithItemsInfo = { 
    scripts: 0, 
    screens: 0, 
    diagnoses: 0, 
    problems: 0,
    dffItems: 0,
    dataKeys: 0,
};

export async function saveScriptsWithItems({ data, uploadedFiles, client, }: {
    uploadedFiles?: Awaited<ReturnType<typeof uploadRemoteFiles>>['data'];
    /** Save inside this transaction (each script then gets a savepoint in it). */
    client?: DbOrTransaction;
    data: (Awaited<ReturnType<typeof getScriptsWithItems>>['data'][0] & {
        overWriteScriptWithId?: string;
        draftOrigin?: "editor" | "data_key_sync" | "import" | "other";
        /** New copies keep the source's ids where they are free here (content sync: same ids on both editors). */
        keepSourceIds?: boolean;
    })[];
}): Promise<{
    errors?: string[];
    success: boolean;
    info: typeof saveScriptsWithItemsInfo,
    savedScriptIds?: string[];
    /** new script id -> source ids -> new ids, for scripts saved as new copies. */
    importIdMaps?: Record<string, {
        sourceScriptId: string;
        screens: Record<string, string>;
        diagnoses: Record<string, string>;
        problems: Record<string, string>;
    }>;
}> {
    const info = { ...saveScriptsWithItemsInfo };
    const savedScriptIds: string[] = [];
    const importIdMaps: NonNullable<Awaited<ReturnType<typeof saveScriptsWithItems>>['importIdMaps']> = {};

    try {
        const errors: string[] = [];

        const session = await isAllowed();
        data = data.map(item => ({ ...item, draftOrigin: trustedDraftOrigin(item.draftOrigin, session) }));
        for (const item of data) {
            if (item.draftOrigin === 'import') continue;
            await assertScriptsEditable(session, item.overWriteScriptWithId ? [item.overWriteScriptWithId] : [], item.draftOrigin || 'editor');
        }

        for (const { overWriteScriptWithId, draftOrigin, keepSourceIds, ...script } of data) {
            throwIfImportCancelled();
            const overWriteScript = !overWriteScriptWithId ? { data: null, } : await getScript({
                scriptId: overWriteScriptWithId,
                returnDraftIfExists: true,
            });

            overWriteScript.errors?.forEach(e => errors.push(e));
            if (errors.length) continue;

            if (overWriteScriptWithId && !overWriteScript?.data) {
                errors.push('Overwrite script was not found');
                continue;
            }

            const {
                id,
                screens: copiedScreens = [],
                diagnoses: copiedDiagnoses = [],
                problems: copiedProblems = [],
                drugsLibrary = [],
                dataKeys = [],
                publishDate,
                createdAt,
                updatedAt,
                isDraft,
                deletedAt,
                version,
                oldScriptId,
                scriptId: _ignoreScriptId,
                position,
                printSections = [],
                reviewConfigurations = [],
                ...s 
            } = script;

            const oldScreensIdsMap: { [key: string]: string; } = {};
            const oldDiagnosesIdsMap: { [key: string]: string; } = {};

            const takenIds = keepSourceIds && !overWriteScript?.data ? await getTakenEntityIds([
                _ignoreScriptId,
                ...copiedScreens.map(s => s.screenId),
                ...copiedDiagnoses.map(d => d.diagnosisId),
                ...copiedProblems.map(p => p.problemId),
            ]) : null;
            const idFor = (sourceId?: string | null) => (takenIds && sourceId && !takenIds.has(sourceId) ? sourceId : v4());

            let screens = copiedScreens.map(s => {
                const screenId = idFor(s.screenId);
                oldScreensIdsMap[s.screenId] = screenId;
                if (s.oldScreenId) oldScreensIdsMap[s.oldScreenId] = screenId;
                return { 
                    ...s, 
                    screenId,
                };
            });

            screens = screens.map(s => {
                return {
                    ...s,
                    skipToScreenId: (!s.skipToScreenId ? null : oldScreensIdsMap[s.skipToScreenId]) || null,
                };
            });

            const diagnoses = copiedDiagnoses.map(d => {
                const diagnosisId = idFor(d.diagnosisId);
                oldDiagnosesIdsMap[d.diagnosisId] = diagnosisId;
                if (d.oldDiagnosisId) oldDiagnosesIdsMap[d.oldDiagnosisId] = diagnosisId;
                return { ...d, diagnosisId, };
            });

            const oldProblemsIdsMap: { [key: string]: string; } = {};
            const problems = copiedProblems.map(d => {
                const problemId = idFor(d.problemId);
                oldProblemsIdsMap[d.problemId] = problemId;
                return { ...d, problemId, };
            });

            const scriptId = overWriteScript?.data?.scriptId || idFor(_ignoreScriptId);

            // Everything below writes to the DB for this one script (its
            // overwrite-delete, the script row, and its screens/diagnoses/
            // problems). Run it as a single transaction so a failure partway
            // through doesn't leave the script half-saved — either all of it
            // lands, or none of it does. Other scripts in this same import
            // are unaffected either way, matching the existing behavior of
            // `continue`-ing past a failed script.
            try {
                // Counts are only applied to `info`/`savedScriptIds` after this
                // resolves successfully (see below) — mutating them from inside
                // the callback would overcount if a later step in the same
                // transaction fails and rolls everything back.
                // Standalone, the save queues behind this editor's other writers (lib/server/content-write-lock.ts);
                // inside an import it is a savepoint of the import's transaction, which already holds the lock.
                const transact = client
                    ? <T,>(fn: (tx: DbOrTransaction) => Promise<T>) => client.transaction(fn as any) as Promise<T>
                    : <T,>(fn: (tx: DbOrTransaction) => Promise<T>) => runContentTransaction({ label: `a save of “${script.title || 'a script'}”` }, fn as any) as Promise<T>;
                const txInfo = await transact(async (tx) => {
                    if (overWriteScript?.data) {
                        const delRes = await deleteScriptsItems({
                            scriptsIds: [overWriteScript.data.scriptId],
                            draftOrigin,
                            client: tx,
                        });
                        if (delRes.errors?.length) throw new Error(delRes.errors.join(', '));
                    }

                    const res = await saveScripts({
                        data: [{
                            ...s,
                            scriptId,
                            version: 1,
                            printSections: printSections.map(s => ({
                                ...s,
                                screensIds: s.screensIds.map((id: string) => oldScreensIdsMap[id]).filter((id: string | undefined | null): id is string => !!id),
                            })),
                            reviewConfigurations: reviewConfigurations.map(c => ({
                                ...c,
                                screen: oldScreensIdsMap[c.screen],
                            })).filter((c): c is typeof c & { screen: string } => !!c.screen),
                        }],
                        draftOrigin,
                        client: tx,
                    });

                    if (res.errors?.length) throw new Error(res.errors.join(', '));

                    const saveScreens = await saveScriptScreens({
                        preserveScreensIds: true,
                        scriptId,
                        screens,
                        draftOrigin,
                        uploadedFiles,
                        oldScriptId,
                        client: tx,
                    });
                    if (saveScreens.errors?.length) throw new Error(saveScreens.errors.join(', '));

                    const saveDiagnoses = await saveScriptDiagnoses({
                        preserveDiagnosesIds: true,
                        scriptId,
                        diagnoses,
                        draftOrigin,
                        uploadedFiles,
                        oldScriptId,
                        client: tx,
                    });
                    if (saveDiagnoses.errors?.length) throw new Error(saveDiagnoses.errors.join(', '));

                    const saveProblems = await saveScriptProblems({
                        preserveProblemsIds: true,
                        scriptId,
                        problems,
                        draftOrigin,
                        uploadedFiles,
                        oldScriptId,
                        client: tx,
                    });
                    if (saveProblems.errors?.length) throw new Error(saveProblems.errors.join(', '));

                    return {
                        screens: saveScreens.saved,
                        diagnoses: saveDiagnoses.saved,
                        problems: saveProblems.saved,
                    };
                });

                info.screens += txInfo.screens;
                info.diagnoses += txInfo.diagnoses;
                info.problems += txInfo.problems;
                info.scripts++;
                savedScriptIds.push(scriptId);
                if (!overWriteScript?.data && _ignoreScriptId) {
                    importIdMaps[scriptId] = {
                        sourceScriptId: _ignoreScriptId,
                        screens: Object.fromEntries(copiedScreens.map(cs => [cs.screenId, oldScreensIdsMap[cs.screenId]])),
                        diagnoses: Object.fromEntries(copiedDiagnoses.map(cd => [cd.diagnosisId, oldDiagnosesIdsMap[cd.diagnosisId]])),
                        problems: oldProblemsIdsMap,
                    };
                }
            } catch (e: any) {
                logger.error('saveScriptsWithItems script ERROR', script.title, e.message, e?.cause?.message || '');
                errors.push(`“${script.title || 'Script'}” could not be saved: ${describeError(e)}`);
                continue;
            }
        }

        if (errors.length) return { success: false, errors, info, savedScriptIds, importIdMaps, };

        // Inside a caller's transaction (an import) nothing is committed yet: a recompute now would read the
        // old state from another connection and store a wrong report. The caller recomputes once it commits.
        if (!client) void recomputeScriptsConditionErrors(savedScriptIds);
        return { success: true, info, savedScriptIds, importIdMaps, };
    } catch (e: any) {
        logger.error('saveScriptsWithItems ERROR', e.message, e?.cause?.message || '');
        return { success: false, errors: [describeError(e)], info, savedScriptIds, };
    }
}

/* ------------------------------------------------------------------------------------------------ */
/* Importing from another editor                                                                    */
/* ------------------------------------------------------------------------------------------------ */

type RemoteScriptWithItems = Awaited<ReturnType<typeof loadRemoteScriptsWithItems>>['data'][0];

// Properties that describe a row rather than its content; they never travel between editors.
const IMPORT_ROW_KEYS = [
    'id',
    'publishDate',
    'createdAt',
    'updatedAt',
    'isDraft',
    'isDeleted',
    'deletedAt',
    'version',
    'draftCreatedByUserId',
    'scriptTitle',
    'hospitalName',
    // draft indicators the scripts query adds; they describe the source editor's drafts, not content
    'hasChangedItems',
    'hasDeletedItems',
    'hasDraftedScreens',
    'hasDraftedDiagnoses',
    'hasDraftedProblems',
    'itemsChangedByUserId',
    'hasUnownedChanges',
    'itemsDeletedByUserId',
    'screensDraftsCreatedByUserId',
    'diagnosesDraftsCreatedByUserId',
    'problemsDraftsCreatedByUserId',
    // cached condition-check results, recomputed by each editor for its own data
    'conditionErrorReport',
];

function withoutKeys<T extends Record<string, any>>(entity: T, keys: string[]): Record<string, any> {
    const out: Record<string, any> = {};
    Object.keys(entity || {}).forEach((key) => {
        if (!keys.includes(key)) out[key] = (entity as any)[key];
    });
    return out;
}

const scriptImportProps = (script: Record<string, any>) => withoutKeys(script, [
    ...IMPORT_ROW_KEYS,
    'scriptId',
    'oldScriptId',
    'hospitalId',
    'position',
    'screens',
    'diagnoses',
    'problems',
    'drugsLibrary',
    'dataKeys',
]);

async function getNextFreePosition(kind: EntityKind, client?: DbOrTransaction) {
    const executor = client || db;
    const [published, drafts] = kind === 'screens'
        ? await Promise.all([
            executor.select({ max: sql<number>`coalesce(max(${screens.position}), 0)` }).from(screens),
            executor.select({ max: sql<number>`coalesce(max(${screensDrafts.position}), 0)` }).from(screensDrafts),
        ])
        : kind === 'diagnoses'
            ? await Promise.all([
                executor.select({ max: sql<number>`coalesce(max(${diagnoses.position}), 0)` }).from(diagnoses),
                executor.select({ max: sql<number>`coalesce(max(${diagnosesDrafts.position}), 0)` }).from(diagnosesDrafts),
            ])
            : await Promise.all([
                executor.select({ max: sql<number>`coalesce(max(${problems.position}), 0)` }).from(problems),
                executor.select({ max: sql<number>`coalesce(max(${problemsDrafts.position}), 0)` }).from(problemsDrafts),
            ]);
    return Math.max(0, Number(published?.[0]?.max || 0), Number(drafts?.[0]?.max || 0)) + 1;
}

/**
 * Who else has unpublished work in this script. An import rewrites the script's drafts, so it must not
 * run over somebody else's (the "is working on this script" lock in the UI was never checked here).
 */
async function getOtherDraftOwners(scriptId: string, userId?: string | null) {
    const byScript = <A, B>(a: A, b: B) => or(eq(a as any, scriptId), eq(b as any, scriptId));
    const rows = await Promise.all([
        db.select({ owner: scriptsDrafts.createdByUserId }).from(scriptsDrafts).where(byScript(scriptsDrafts.scriptId, scriptsDrafts.scriptDraftId)),
        db.select({ owner: screensDrafts.createdByUserId }).from(screensDrafts).where(byScript(screensDrafts.scriptId, screensDrafts.scriptDraftId)),
        db.select({ owner: diagnosesDrafts.createdByUserId }).from(diagnosesDrafts).where(byScript(diagnosesDrafts.scriptId, diagnosesDrafts.scriptDraftId)),
        db.select({ owner: problemsDrafts.createdByUserId }).from(problemsDrafts).where(byScript(problemsDrafts.scriptId, problemsDrafts.scriptDraftId)),
        db.select({ owner: pendingDeletion.createdByUserId }).from(pendingDeletion).where(or(
            eq(pendingDeletion.scriptId, scriptId),
            eq(pendingDeletion.screenScriptId, scriptId),
            eq(pendingDeletion.diagnosisScriptId, scriptId),
            eq(pendingDeletion.problemScriptId, scriptId),
        )),
    ]);
    const owners = new Set<string | null>();
    rows.flat().forEach((row) => {
        if (!row.owner || row.owner !== userId) owners.add(row.owner || null);
    });
    if (!owners.size) return null;

    const ids = Array.from(owners).filter((id): id is string => !!id);
    const people = !ids.length ? [] : await db.query.users.findMany({
        where: inArray(usersTable.userId, ids),
        columns: { userId: true, displayName: true, email: true, },
    });
    const names = people.map(p => p.displayName || p.email);
    const parts: string[] = [];
    if (names.length) parts.push(`unpublished changes by ${names.join(', ')}`);
    if (owners.has(null)) parts.push('unpublished changes that have no owner (made through an API key or a script; an admin can publish or discard them)');
    return `This script has ${parts.join(' and ')}. Publish or discard them before importing into this script, otherwise the import would overwrite them.`;
}

/**
 * The import base for a target script. When the last import is still marked pending but its drafts are
 * gone, decide whether they were published or discarded by comparing publish dates.
 */
/**
 * The stored import record for a script, with an import whose drafts are gone settled (published or
 * discarded). `persist: false` (a preview) settles it in memory only: a preview never writes.
 */
async function resolveScriptImportBase(targetScriptId: string, sourceScriptId: string, { persist = true }: { persist?: boolean } = {}) {
    let row = await _getScriptImportSource(targetScriptId);
    if (row?.pendingSnapshot) {
        const withDrafts = await _getScriptsWithDrafts([targetScriptId]);
        if (!withDrafts.has(targetScriptId)) {
            const importedAt = new Date(row.pendingSnapshot.importedAt || 0).getTime();
            const [{ last } = { last: null }] = await db
                .select({ last: sql<string | null>`max(${screens.publishDate})` })
                .from(screens)
                .where(eq(screens.scriptId, targetScriptId));
            const published = !!last && new Date(last).getTime() >= importedAt;
            const settled = published
                ? {
                    baseSnapshot: row.pendingSnapshot,
                    pendingSnapshot: null,
                    pendingByUserId: null,
                    sourceFingerprint: row.pendingSourceFingerprint,
                    pendingSourceFingerprint: null,
                    targetFingerprint: null,
                    syncedAt: null,
                }
                : { pendingSnapshot: null, pendingByUserId: null, pendingSourceFingerprint: null };
            // (the target side of this sync point stays unknown: the publish may have been a while ago, and
            // today's fingerprint could hide changes made since)
            if (persist) {
                await db.update(scriptImportSourcesTable)
                    .set(settled)
                    .where(eq(scriptImportSourcesTable.id, row.id));
                row = await _getScriptImportSource(targetScriptId);
            } else {
                row = { ...row, ...settled };
            }
        }
    }
    // The row names the source of the last import, also one whose drafts were then discarded; its snapshot
    // still is the one from before. Only a snapshot taken from this source is a base for importing it.
    const snapshot = getImportBase(row);
    const sameSource = !!row && (snapshot?.sourceScriptId || row.sourceScriptId) === sourceScriptId;
    return { row, sameSource, base: sameSource ? snapshot : null };
}

/**
 * The common ancestor for an import into an existing script. Besides this editor's own record of earlier
 * imports, the other editor may have imported OUR script into ITS script more recently (e.g. LIVE imported
 * from DEV, and now DEV brings a LIVE hotfix back): that record's base, with ids turned around, is then
 * the more recent common ancestor.
 */
/**
 * What the merge compares with:
 *  - base: the source's copy at the last sync;
 *  - targetBase: this editor's copy at the last sync (null when not known: records made before it was
 *    kept, see lib/import-merge.ts);
 *  - keyPropsTrusted: base.dataKeys tells which key names and labels this editor took. Older local records
 *    stored the source's values even where this editor kept its own, so they can't tell that.
 */
async function resolveMergeBase(targetScriptId: string, sourceScriptId: string, fromRemoteSiteId: string, opts?: { persist?: boolean }) {
    const local = await resolveScriptImportBase(targetScriptId, sourceScriptId, opts);
    // An import still pending: its snapshot's target side is this editor's copy as that import left it (with
    // its drafts), so edits made here since count as this editor's own. A pending snapshot recorded before
    // targets were captured with the import has none: compared with the base, the drafts then show what was
    // kept or changed here, as before targets were recorded.
    const pending = !!local.base && local.base === local.row?.pendingSnapshot;
    const fromLocal = () => ({
        ...local,
        targetBase: !local.base ? undefined : (local.base.target || (pending ? undefined : null)),
        // A settled record without a target side was settled without this editor's copy being looked at
        // (its drafts went outside a publish): what this editor took is not known.
        keyPropsTrusted: !!local.base && local.base.version === 2 && (pending || !!local.base.target),
    });
    // our own pending import wins: the drafts here were built on it
    if (local.sameSource && local.row?.pendingSnapshot) return { ...fromLocal(), origin: 'local' as const };
    const remote = await fetchRemoteImportBase(fromRemoteSiteId, sourceScriptId, targetScriptId);
    const localAt = !local.base ? 0 : new Date(
        (local.row?.syncedAt as any) || local.base.importedAt || 0,
    ).getTime();
    const remoteAt = remote?.syncedAt ? new Date(remote.syncedAt).getTime() : 0;
    if (remote?.baseSnapshot && (!local.base || remoteAt > localAt)) {
        // The other editor imported OUR script: its snapshot is our copy at that sync (in our ids), and,
        // when recorded, its own copy once that import was published (in its ids: the source's here).
        const inverted = invertImportSnapshot(remote.baseSnapshot, sourceScriptId) as ScriptImportSnapshot;
        const theirs = remote.baseSnapshot.target;
        return {
            row: local.row,
            sameSource: true,
            base: theirs ? {
                ...inverted,
                script: theirs.script,
                screens: theirs.screens,
                diagnoses: theirs.diagnoses,
                problems: theirs.problems,
            } as ScriptImportSnapshot : inverted,
            targetBase: {
                capturedAt: remote.baseSnapshot.importedAt,
                script: remote.baseSnapshot.script,
                screens: remote.baseSnapshot.screens,
                diagnoses: remote.baseSnapshot.diagnoses,
                problems: remote.baseSnapshot.problems,
            } as ScriptImportTargetSnapshot,
            keyPropsTrusted: true,
            origin: 'remote' as const,
        };
    }
    return { ...fromLocal(), origin: local.base ? 'local' as const : null };
}

/** Ids (of the given kind) already used on this editor, in any state, so they cannot be reused. */
async function getTakenEntityIds(ids: string[]) {
    const wanted = Array.from(new Set(ids.filter(id => !!id && /^[0-9a-f-]{36}$/i.test(id))));
    if (!wanted.length) return new Set<string>();
    const rows = await Promise.all([
        db.select({ id: scriptsTable.scriptId }).from(scriptsTable).where(inArray(scriptsTable.scriptId, wanted)),
        db.select({ id: scriptsDrafts.scriptDraftId }).from(scriptsDrafts).where(inArray(scriptsDrafts.scriptDraftId, wanted)),
        db.select({ id: screens.screenId }).from(screens).where(inArray(screens.screenId, wanted)),
        db.select({ id: screensDrafts.screenDraftId }).from(screensDrafts).where(inArray(screensDrafts.screenDraftId, wanted)),
        db.select({ id: diagnoses.diagnosisId }).from(diagnoses).where(inArray(diagnoses.diagnosisId, wanted)),
        db.select({ id: diagnosesDrafts.diagnosisDraftId }).from(diagnosesDrafts).where(inArray(diagnosesDrafts.diagnosisDraftId, wanted)),
        db.select({ id: problems.problemId }).from(problems).where(inArray(problems.problemId, wanted)),
        db.select({ id: problemsDrafts.problemDraftId }).from(problemsDrafts).where(inArray(problemsDrafts.problemDraftId, wanted)),
    ]);
    return new Set(rows.flat().map(r => `${r.id}`));
}

type MergeImportPlan = Awaited<ReturnType<typeof planMergeImport>>;

/** Work out what merging `source` into the existing target script would change. Pure apart from reads. */
async function planMergeImport({
    source,
    targetScriptId,
    base,
    targetBase,
    keepTargetOnly,
    keepSameIds = false,
    removeTargetOnlyOptions = [],
    sourceLibraryKeyIds = new Set<string>(),
    libraryKeyName,
}: {
    source: RemoteScriptWithItems;
    targetScriptId: string;
    base: ScriptImportSnapshot | null;
    /** This editor's copy at the last sync; null = not known, undefined = same as the base (see resolveMergeBase). */
    targetBase?: ScriptImportTargetSnapshot | null;
    /** ScriptImportTargetOnlyOption ids to remove (chosen in the preview). */
    removeTargetOnlyOptions?: string[];
    /** This editor's uniqueKeys of the keys the source's library has (for ScriptImportTargetOnlyOption.knownOnSource). */
    sourceLibraryKeyIds?: Set<string>;
    keepTargetOnly: boolean;
    /** New screens, diagnoses and problems get the source's id when it is free here (content sync). */
    keepSameIds?: boolean;
    /** A library key's name once this import has saved its keys (undefined: not in the library). */
    libraryKeyName?: (uniqueKey: string) => string | undefined;
}) {
    const [scriptRes, screensRes, diagnosesRes, problemsRes] = await Promise.all([
        queries._getScript({ scriptId: targetScriptId, returnDraftIfExists: true, }),
        queries._getScreens({ scriptsIds: [targetScriptId], returnDraftsIfExist: true, }),
        queries._getDiagnoses({ scriptsIds: [targetScriptId], returnDraftsIfExist: true, }),
        queries._getProblems({ scriptsIds: [targetScriptId], returnDraftsIfExist: true, }),
    ]);
    const loadErrors = [...(scriptRes.errors || []), ...(screensRes.errors || []), ...(diagnosesRes.errors || []), ...(problemsRes.errors || [])];
    if (loadErrors.length) throw new Error(loadErrors.join(', '));
    if (!scriptRes.data) throw new Error('Overwrite script was not found');

    const target = {
        script: scriptRes.data as Record<string, any>,
        screens: screensRes.data as any[],
        diagnoses: diagnosesRes.data as any[],
        problems: problemsRes.data as any[],
    };

    const report = createMergeReport();
    const minted = new Map<string, string>();
    const takenIds = keepSameIds ? await getTakenEntityIds([
        ...source.screens.map((s: any) => s.screenId),
        ...source.diagnoses.map((d: any) => d.diagnosisId),
        ...source.problems.map((p: any) => p.problemId),
    ]) : new Set<string>();
    const newId = (sourceId: string) => {
        if (!minted.has(sourceId)) minted.set(sourceId, keepSameIds && sourceId && !takenIds.has(sourceId) ? sourceId : v4());
        return minted.get(sourceId)!;
    };

    const storedIdMap = base?.idMap || { screens: {}, diagnoses: {}, problems: {} };

    // Screens point at each other (skip-to) and the script points at screens (print sections, review).
    // Match first, then rewrite the source's and base's references into this editor's ids, then merge.
    const firstPass = planEntityMerge({
        kind: 'screens',
        source: source.screens,
        target: target.screens,
        base: base?.screens || null,
        storedIdMap: storedIdMap.screens || {},
        keepTargetOnly,
        newId,
        report: createMergeReport(),
    });
    const screenIdMap: Record<string, string> = { ...(storedIdMap.screens || {}), ...firstPass.idMap };
    [...source.screens, ...(base?.screens || [])].forEach((s: any) => {
        if (s.oldScreenId && screenIdMap[s.screenId]) screenIdMap[s.oldScreenId] = screenIdMap[s.screenId];
    });
    const remapScreen = (s: any) => ({
        ...s,
        skipToScreenId: s.skipToScreenId ? (screenIdMap[s.skipToScreenId] || null) : s.skipToScreenId,
    });
    const remapScript = (s: Record<string, any>) => ({
        ...s,
        printSections: (s.printSections || []).map((p: any) => ({
            ...p,
            screensIds: (p.screensIds || []).map((id: string) => screenIdMap[id]).filter(Boolean),
        })),
        reviewConfigurations: (s.reviewConfigurations || [])
            .map((c: any) => ({ ...c, screen: screenIdMap[c.screen] }))
            .filter((c: any) => !!c.screen),
    });

    // undefined without a base (first import) or when this editor's side is taken to equal it (an import
    // still pending), null when this editor's side of the base is not known
    const targetBaseList = (list?: Record<string, any>[]) => (!base || targetBase === undefined ? undefined : (targetBase ? (list || []) : null));

    const screensPlan = planEntityMerge({
        kind: 'screens',
        source: source.screens.map(remapScreen),
        target: target.screens,
        base: base ? base.screens.map(remapScreen) : null,
        storedIdMap: storedIdMap.screens || {},
        keepTargetOnly,
        newId,
        report,
        targetBase: targetBaseList(targetBase?.screens),
    });
    const diagnosesPlan = planEntityMerge({
        kind: 'diagnoses',
        source: source.diagnoses,
        target: target.diagnoses,
        base: base?.diagnoses || null,
        storedIdMap: storedIdMap.diagnoses || {},
        keepTargetOnly,
        newId,
        report,
        targetBase: targetBaseList(targetBase?.diagnoses),
    });
    const problemsPlan = planEntityMerge({
        kind: 'problems',
        source: source.problems,
        target: target.problems,
        base: base?.problems || null,
        storedIdMap: storedIdMap.problems || {},
        keepTargetOnly,
        newId,
        report,
        targetBase: targetBaseList(targetBase?.problems),
    });

    const targetScriptProps = scriptImportProps(target.script);
    const mergedScript = mergeEntity(
        remapScript(scriptImportProps(source)),
        targetScriptProps,
        base ? remapScript(scriptImportProps(base.script)) : null,
        SCRIPT_SPEC,
        'Script',
        report,
        undefined,
        !base || targetBase === undefined ? undefined : (targetBase ? scriptImportProps(targetBase.script || {}) : null),
    );
    const scriptChanges = Array.from(new Set([...Object.keys(mergedScript), ...Object.keys(targetScriptProps)]))
        .filter(key => contentChanged({ [key]: mergedScript[key] }, { [key]: targetScriptProps[key] }));
    const scriptChanged = scriptChanges.length > 0;

    // Options only the questions here have. They stay unless the person importing removes them. Some are
    // suggested for removal: the ones the source's library knows, or that the source's question has under
    // another code (the source most likely dropped or replaced them). That guess is only made where the
    // history can't tell: with a known history, an option the source's question did not have at the last
    // import was added here, so it is never suggested; one it had (and this editor changed) is.
    const removeOptionIds = new Set(removeTargetOnlyOptions);
    const historyKnown = !!base && targetBase !== null;
    const baseScreenById = new Map((base?.screens || []).map((s: any) => [`${s.screenId}`, s]));
    const targetOnlyOptions: ScriptImportTargetOnlyOption[] = [];
    // what the conditions of the merged script are checked against, per target-only option (usedBy below)
    const targetOnlyUsageQueries: OptionUsageQuery[] = [];
    const sourceScreenById = new Map(source.screens.map((s: any) => [`${s.screenId}`, remapScreen(s)]));
    const optionValue = (item: any) => `${item?.value ?? item?.id ?? item?.key ?? ''}`;
    const collectTargetOnly = <T extends Record<string, any>>(
        merged: T[],
        sourceList: any[],
        /** The source's question at the last import (undefined: not there then, or no base). */
        baseList: any[] | undefined,
        spec: typeof SCREEN_ITEM_SPEC,
        idPrefix: string,
        path: string,
        /** The question's key, which conditions compare the option against. */
        parent: string,
    ): T[] => {
        const onlyHere = new Set(itemsNotIn(merged, sourceList, spec));
        if (!onlyHere.size) return merged;
        const normalLabel = (item: any) => `${item?.label ?? ''}`.trim().toLowerCase();
        return merged.filter((item) => {
            if (!onlyHere.has(item)) return true;
            const id = `${idPrefix}|${item.itemId || optionValue(item)}`;
            const removed = removeOptionIds.has(id);
            const mayBeDroppedThere = !historyKnown || (!!baseList && !itemsNotIn([item], baseList, spec).length);
            const twin = mayBeDroppedThere && normalLabel(item) ? sourceList.find(s => normalLabel(s) === normalLabel(item)) : undefined;
            targetOnlyOptions.push({
                id,
                path,
                label: `${item.label ?? ''}`,
                value: optionValue(item),
                knownOnSource: mayBeDroppedThere && !!item.keyId && sourceLibraryKeyIds.has(`${item.keyId}`),
                ...(twin ? { sameLabelOnSource: optionValue(twin) } : {}),
                removed,
            });
            targetOnlyUsageQueries.push({ id, parent, value: optionValue(item), ...(item.key ? { ownKey: `${item.key}` } : {}) });
            // so a preview can tell which unlinked items go away with the options ticked for removal
            (item as any)[TARGET_ONLY_OPTION_ID] = id;
            return !removed;
        });
    };
    screensPlan.save.forEach((entry) => {
        if (entry.isNew || !entry.targetId) return;
        const sourceScreen = sourceScreenById.get(entry.sourceId);
        if (!sourceScreen) return;
        const baseScreen = baseScreenById.get(`${entry.sourceId}`);
        const merged = entry.entity;
        const title = `${merged.title || merged.label || merged.refId || ''}`;
        if (Array.isArray(merged.items) && merged.items.length) {
            merged.items = collectTargetOnly(merged.items, sourceScreen.items || [], baseScreen?.items, SCREEN_ITEM_SPEC, `${entry.targetId}|items`, `${title} > ${merged.label || merged.key || 'options'}`, `${merged.key || ''}`);
        }
        if (Array.isArray(merged.fields)) {
            merged.fields = merged.fields.map((field: any) => {
                if (!Array.isArray(field?.items) || !field.items.length) return field;
                const sourceField = (sourceScreen.fields || []).find((f: any) => (field.fieldId && f.fieldId === field.fieldId))
                    || (sourceScreen.fields || []).find((f: any) => field.key && f.key === field.key);
                if (!sourceField) return field; // the whole question is only here
                const baseField = (baseScreen?.fields || []).find((f: any) => sourceField.fieldId && f.fieldId === sourceField.fieldId)
                    || (baseScreen?.fields || []).find((f: any) => sourceField.key && f.key === sourceField.key);
                return {
                    ...field,
                    items: collectTargetOnly(field.items, sourceField.items || [], baseField?.items, OPTION_ITEM_SPEC, `${entry.targetId}|${field.fieldId || field.key}`, `${title} > ${field.label || field.key}`, `${field.key || ''}`),
                };
            });
        }
    });

    // Links this editor's items kept where the source's have none: unlinked when the key no longer has their name.
    const unlinkedReferences = libraryKeyName
        ? dropStaleKeptKeyIds([screensPlan, diagnosesPlan, problemsPlan].flatMap(p => p.save.map(e => e.entity)), libraryKeyName)
        : [];

    const placeEntities = async (kind: EntityKind, plan: EntityMergePlan, targetList: any[]) => {
        const idField = ENTITY_ID_FIELD[kind];
        const targetById = new Map(targetList.map(t => [`${t[idField]}`, t]));
        const ordered = orderMergedEntities(kind, plan, targetList);
        const { positions } = assignMergedPositions(
            ordered.map(o => {
                const id = `${o.targetId || o.entity[idField]}`;
                return { id, currentPosition: targetById.get(id)?.position ?? null };
            }),
            await getNextFreePosition(kind),
        );
        const toSave: any[] = [];
        // this editor's own entities the merge keeps (not the source's): they follow the library
        const keptIds: string[] = [];
        const counts = { ...EMPTY_ENTITY_COUNTS };
        ordered.forEach((o) => {
            const id = `${o.targetId || o.entity[idField]}`;
            const position = positions[id];
            const current = targetById.get(id);
            if (o.kept) {
                keptIds.push(id);
                counts.kept++;
                if (current && current.position !== position) {
                    counts.moved++;
                    toSave.push({ ...current, [idField]: id, position });
                }
                return;
            }
            if (o.isNew || !current) {
                counts.added++;
                toSave.push({ ...o.entity, [idField]: id, position });
                return;
            }
            if (contentChanged(o.entity, current)) {
                counts.updated++;
                toSave.push({ ...o.entity, [idField]: id, position });
            } else {
                counts.unchanged++;
                if (current.position !== position) {
                    counts.moved++;
                    toSave.push({ ...current, [idField]: id, position });
                }
            }
        });
        counts.removed = plan.remove.length;
        return { toSave, remove: plan.remove.map(r => r.targetId), counts, keptIds };
    };

    const [screensPlaced, diagnosesPlaced, problemsPlaced] = [
        await placeEntities('screens', screensPlan, target.screens),
        await placeEntities('diagnoses', diagnosesPlan, target.diagnoses),
        await placeEntities('problems', problemsPlan, target.problems),
    ];

    // The script as the import leaves it (before the library's own updates to it).
    const afterImport = (kind: EntityKind, placed: { toSave: any[]; remove: string[] }, list: any[]) => {
        const idField = ENTITY_ID_FIELD[kind];
        const byId = new Map(list.map((e) => [`${e[idField]}`, e]));
        placed.toSave.forEach((e) => byId.set(`${e[idField]}`, { ...(byId.get(`${e[idField]}`) || {}), ...e }));
        placed.remove.forEach((id) => byId.delete(`${id}`));
        return Array.from(byId.values());
    };
    const after = {
        script: (scriptChanged ? { ...target.script, ...mergedScript } : target.script) as Record<string, any>,
        screens: afterImport('screens', screensPlaced, target.screens),
        diagnoses: afterImport('diagnoses', diagnosesPlaced, target.diagnoses),
        problems: afterImport('problems', problemsPlaced, target.problems),
    };

    // A target-only option that a condition of the script (as the import leaves it) still compares against
    // would leave that condition invalid if removed: say where, and it is not suggested for removal.
    if (targetOnlyOptions.length) {
        const usage = findOptionUsageInConditions({
            screens: after.screens,
            diagnoses: after.diagnoses,
            problems: after.problems,
            nuidSearchFields: (after.script?.nuidSearchFields || []) as any[],
        }, targetOnlyUsageQueries);
        targetOnlyOptions.forEach((option) => {
            const usedBy = usage.get(option.id);
            if (usedBy?.length) option.usedBy = usedBy;
        });
    }

    // The id maps to remember: earlier mappings for source entities that still exist (so a deletion made
    // here stays recognised), overridden by this import's matches.
    const keepMapped = (stored: Record<string, string> = {}, sourceList: any[], idField: string, planMap: Record<string, string>) => {
        const sourceIds = new Set(sourceList.map(s => `${s[idField]}`));
        return {
            ...Object.fromEntries(Object.entries(stored).filter(([sid]) => sourceIds.has(sid))),
            ...planMap,
        };
    };
    const idMap = {
        screens: keepMapped(storedIdMap.screens, source.screens, 'screenId', screensPlan.idMap),
        diagnoses: keepMapped(storedIdMap.diagnoses, source.diagnoses, 'diagnosisId', diagnosesPlan.idMap),
        problems: keepMapped(storedIdMap.problems, source.problems, 'problemId', problemsPlan.idMap),
    };

    const summary = summariseMergeReport(report);
    const isOption = (path: string) => path.endsWith('> items');
    const changes: ScriptImportChange[] = report.events
        .filter(e => e.path.includes('>') || e.kind === 'replaced_without_history' || e.kind === 'kept_target_value')
        .map(e => ({ kind: e.kind, path: e.path, label: e.label, ...(e.props ? { props: e.props } : {}) }));
    const MAX_CHANGES = 300;

    const titleOf = (kind: EntityKind, e: any) => kind === 'screens' ? (e.title || e.label || e.refId || '') : (e.name || e.key || '');
    const kindName = (kind: EntityKind) => (kind === 'screens' ? 'screen' : kind === 'diagnoses' ? 'diagnosis' : 'problem') as 'screen' | 'diagnosis' | 'problem';
    const removedEntities = ([['screens', screensPlan], ['diagnoses', diagnosesPlan], ['problems', problemsPlan]] as [EntityKind, EntityMergePlan][])
        .flatMap(([kind, plan]) => plan.remove.map(r => ({
            kind: kindName(kind),
            title: titleOf(kind, r.entity),
            reason: r.reason === 'removed_by_source' ? 'Removed on the source since the last import' : 'Not in the source script',
        })));
    const keptEntities = ([['screens', screensPlan], ['diagnoses', diagnosesPlan], ['problems', problemsPlan]] as [EntityKind, EntityMergePlan][])
        .flatMap(([kind, plan]) => plan.keep.map(k => ({ kind: kindName(kind), title: titleOf(kind, k.entity) })));

    const preview: Omit<ScriptImportPreview, 'dataKeys' | 'warnings' | 'requiresConfirmation'> = {
        mode: 'merge',
        sourceScript: { scriptId: source.scriptId, title: source.title || '' },
        targetScript: { scriptId: targetScriptId, title: target.script.title || '' },
        firstImport: !base,
        scriptChanges,
        upToDate: !scriptChanged &&
            ![screensPlaced, diagnosesPlaced, problemsPlaced].some(p => p.toSave.length || p.remove.length),
        screens: screensPlaced.counts,
        diagnoses: diagnosesPlaced.counts,
        problems: problemsPlaced.counts,
        options: {
            added: summary.added.filter(e => isOption(e.path)).length,
            removedBySource: summary.removedBySource.filter(e => isOption(e.path)).length,
            keptTargetOnly: summary.keptTargetOnly.filter(e => isOption(e.path)).length,
            conflicts: summary.conflicts.filter(e => isOption(e.path)).length,
        },
        replacedWithoutHistory: summary.replacedWithoutHistory.length,
        targetHistoryUnknown: !!base && targetBase === null,
        ...(targetOnlyOptions.length ? { targetOnlyOptions } : {}),
        removedEntities,
        keptEntities,
        changes: changes.slice(0, MAX_CHANGES),
        changesTruncated: Math.max(0, changes.length - MAX_CHANGES),
    };

    return {
        target,
        after,
        preview,
        script: scriptChanged ? { ...mergedScript, scriptId: targetScriptId, hospitalId: target.script.hospitalId } : null,
        screens: screensPlaced,
        diagnoses: diagnosesPlaced,
        problems: problemsPlaced,
        idMap,
        unlinkedReferences,
    };
}

/** Write a planned merge as drafts of the target script, in one transaction. */
async function applyMergeImport({
    plan,
    targetScriptId,
    uploadedFiles,
    snapshot,
    sourceSiteId,
    sourceSiteLink,
    sourceFingerprint,
    userId,
    saveLibraries,
}: {
    plan: MergeImportPlan;
    targetScriptId: string;
    uploadedFiles?: Awaited<ReturnType<typeof uploadRemoteFiles>>['data'];
    snapshot: ScriptImportSnapshot;
    sourceSiteId?: string | null;
    sourceSiteLink?: string | null;
    sourceFingerprint?: string | null;
    userId?: string | null;
    /** Saves the import's drugs and data keys in the same transaction; throws to roll everything back. */
    saveLibraries?: (tx: DbOrTransaction, importedScriptIds?: string[], followLibraryEntityIds?: string[]) => Promise<void>;
}) {
    const draftOrigin = 'import' as const;
    const oldScriptId = plan.target.script.oldScriptId ?? null;
    return await db.transaction(async (tx) => {
        // listening first: a stop also cancels the wait for the database lock
        return withImportCancellation(tx, async () => {
            await lockContentWritesInTransaction(tx);
            if (plan.script) {
                const res = await saveScripts({ data: [plan.script as any], draftOrigin, client: tx });
                if (res.errors?.length) throw new Error(res.errors.join(', '));
            }

            if (plan.screens.remove.length) {
                // The source removed these; its own references to them went with it, so the editor's
                // outcome-reference guard (which reads the published state) does not apply here.
                const res = await mutations._deleteScreens({ screensIds: plan.screens.remove, draftOrigin, userId: userId || undefined, client: tx });
                if (res.errors?.length) throw new Error(res.errors.join(', '));
            }
            if (plan.screens.toSave.length) {
                const res = await saveScriptScreens({
                    screens: plan.screens.toSave,
                    scriptId: targetScriptId,
                    preserveScreensIds: true,
                    preservePositions: true,
                    draftOrigin,
                    uploadedFiles,
                    oldScriptId,
                    client: tx,
                });
                if (res.errors?.length) throw new Error(res.errors.join(', '));
            }

            if (plan.diagnoses.remove.length) {
                const res = await mutations._deleteDiagnoses({ diagnosesIds: plan.diagnoses.remove, draftOrigin, userId: userId || undefined, client: tx });
                if (res.errors?.length) throw new Error(res.errors.join(', '));
            }
            if (plan.diagnoses.toSave.length) {
                const res = await saveScriptDiagnoses({
                    diagnoses: plan.diagnoses.toSave,
                    scriptId: targetScriptId,
                    preserveDiagnosesIds: true,
                    preservePositions: true,
                    draftOrigin,
                    uploadedFiles,
                    oldScriptId,
                    client: tx,
                });
                if (res.errors?.length) throw new Error(res.errors.join(', '));
            }

            if (plan.problems.remove.length) {
                const res = await mutations._deleteProblems({ problemsIds: plan.problems.remove, draftOrigin, userId: userId || undefined, client: tx });
                if (res.errors?.length) throw new Error(res.errors.join(', '));
            }
            if (plan.problems.toSave.length) {
                const res = await saveScriptProblems({
                    problems: plan.problems.toSave,
                    scriptId: targetScriptId,
                    preserveProblemsIds: true,
                    preservePositions: true,
                    draftOrigin,
                    uploadedFiles,
                    oldScriptId,
                    client: tx,
                });
                if (res.errors?.length) throw new Error(res.errors.join(', '));
            }

            if (saveLibraries) {
                await saveLibraries(tx, [targetScriptId], [
                    ...plan.screens.keptIds,
                    ...plan.diagnoses.keptIds,
                    ...plan.problems.keptIds,
                ]);
            }

            const hasDrafts = (await _getScriptsWithDrafts([targetScriptId], tx)).has(targetScriptId);
            await _recordScriptImport({
                targetScriptId,
                sourceSiteId,
                sourceSiteLink,
                snapshot,
                sourceFingerprint,
                userId,
                hasDrafts,
                client: tx,
            });

            return {
                screens: plan.screens.toSave.length,
                diagnoses: plan.diagnoses.toSave.length,
                problems: plan.problems.toSave.length,
                hasDrafts,
            };
        });
    });
}

/** uniqueKeys this editor already uses for keys that are not live here (deleted, or queued for deletion). */
async function getTakenDataKeyUniqueKeys(uniqueKeys: string[], liveUniqueKeys: Set<string>) {
    const wanted = Array.from(new Set(uniqueKeys.filter(Boolean)));
    if (!wanted.length) return new Set<string>();
    const [published, drafts] = await Promise.all([
        db.select({ uniqueKey: dataKeysTable.uniqueKey }).from(dataKeysTable).where(inArray(dataKeysTable.uniqueKey, wanted)),
        db.select({ uniqueKey: dataKeysDraftsTable.uniqueKey }).from(dataKeysDraftsTable).where(inArray(dataKeysDraftsTable.uniqueKey, wanted)),
    ]);
    return new Set([...published, ...drafts].map(r => `${r.uniqueKey || ''}`).filter(uk => uk && !liveUniqueKeys.has(uk)));
}

/** Option uniqueKeys that screens outside `excludeScriptIds` still reference. */
/**
 * Which (parent key, option) pairs are used by screens outside the given scripts: the option listed under
 * a question whose own key is that parent (the screen's items, or a field's items). An option the source
 * removed from a key is kept on that key while such questions exist. The same option under OTHER parent
 * keys does not count: it is not affected by this key's list.
 */
async function getOptionsUsedOutsideScripts(
    pairs: { parent: string; option: string; }[],
    excludeScriptIds: string[],
): Promise<Set<string>> {
    const used = new Set<string>();
    const pairKey = (parent: string, option: string) => `${parent}|${option}`;
    const asArray = (value: any): any[] => {
        if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return []; } }
        return Array.isArray(value) ? value : [];
    };
    // every (question key, option) pair a screen lists: its own items, and each field's items
    const pairsUsedBy = (screen: { keyId?: string | null; items?: any; fields?: any; }, add: (parent: string, option: string) => void) => {
        const own = `${screen.keyId || ''}`;
        if (own) asArray(screen.items).forEach(i => { if (i?.keyId) add(own, i.keyId); });
        asArray(screen.fields).forEach(f => {
            if (f?.keyId) asArray(f?.items).forEach(i => { if (i?.keyId) add(f.keyId, i.keyId); });
        });
    };

    const byOption = new Map<string, Set<string>>();
    pairs.filter(p => p.parent && p.option).forEach(({ parent, option }) => {
        byOption.set(option, new Set([...(byOption.get(option) || []), parent]));
    });

    const notExcluded = (column: any) => excludeScriptIds.length ? sql`(${column} is null or ${column} not in (${sql.join(excludeScriptIds.map(id => sql`${id}`), sql`, `)}))` : sql`true`;
    // Cheap text pre-filter for all the options at once, then the exact check per question. This used to
    // scan the screens (published and drafts) once per option, one option after the other.
    const OPTIONS_PER_QUERY = 1000;
    const options = Array.from(byOption.keys());
    for (let i = 0; i < options.length; i += OPTIONS_PER_QUERY) {
        throwIfImportCancelled();
        const chunk = options.slice(i, i + OPTIONS_PER_QUERY);
        const patterns = sql`array[${sql.join(chunk.map(option => sql`${`%${escapeLikePattern(option)}%`}`), sql`, `)}]::text[]`;
        const [published, drafts] = await Promise.all([
            db.select({ keyId: screens.keyId, items: screens.items, fields: screens.fields }).from(screens).where(and(
                isNull(screens.deletedAt),
                notExcluded(screens.scriptId),
                or(sql`${screens.fields}::text like any (${patterns})`, sql`${screens.items}::text like any (${patterns})`),
            )),
            db.select({ data: screensDrafts.data }).from(screensDrafts).where(and(
                notExcluded(screensDrafts.scriptId),
                notExcluded(screensDrafts.scriptDraftId),
                sql`${screensDrafts.data}::text like any (${patterns})`,
            )),
        ]);
        // one walk over the screens found, looking each pair they list up (not every pair against every screen)
        const candidates = [...published, ...drafts.map(d => (d.data || {}) as any)];
        candidates.forEach(screen => pairsUsedBy(screen, (parent, option) => {
            if (byOption.get(option)?.has(parent)) used.add(pairKey(parent, option));
        }));
    }
    return used;
}

function toDataKeySavePayload(key: Awaited<ReturnType<typeof parseImportedDataKeys>>['dataKeys'][0]) {
    return {
        uuid: key.uuid,
        uniqueKey: key.uniqueKey,
        name: key.name,
        label: key.label,
        refId: key.refId,
        dataType: key.dataType,
        confidential: key.confidential,
        confidentialLabelOnly: key.confidentialLabelOnly,
        options: key.options,
        metadata: key.metadata,
    };
}

/**
 * The scripts on this editor that use each of these keys (in their screens, fields, items, diagnoses or
 * problems; drafts count as the current version). For the import preview's confidentiality choices: lowering
 * a key's confidentiality changes it everywhere it is used, not only in the imported script.
 */
/** Renamed keys listed in an import preview (the count is given in full). */
const RENAMES_SHOWN = 100;

async function scriptsUsingDataKeys(uniqueKeys: string[]): Promise<Map<string, { scriptId: string; title: string }[]>> {
    const result = new Map<string, { scriptId: string; title: string }[]>();
    const keys = Array.from(new Set(uniqueKeys.filter(Boolean)));
    if (!keys.length) return result;
    try {
        const list = (values: string[]) => sql`array[${sql.join(values.map(v => sql`${v}`), sql`, `)}]::text[]`;
        const rows = await db.execute(sql`
            with k(uk, pattern) as (select * from unnest(${list(keys)}, ${list(keys.map(k => `%${escapeLikePattern(k.toLowerCase())}%`))})),
            e(sid, t) as (
                select s.script_id::text, lower(row_to_json(s)::text) from nt_screens s
                    where s.deleted_at is null and not exists (select 1 from nt_screens_drafts d where d.screen_id = s.screen_id)
                union all select coalesce(d.script_id::text, d.script_draft_id::text), lower(d.data::text) from nt_screens_drafts d
                union all select s.script_id::text, lower(row_to_json(s)::text) from nt_diagnoses s
                    where s.deleted_at is null and not exists (select 1 from nt_diagnoses_drafts d where d.diagnosis_id = s.diagnosis_id)
                union all select coalesce(d.script_id::text, d.script_draft_id::text), lower(d.data::text) from nt_diagnoses_drafts d
                union all select s.script_id::text, lower(row_to_json(s)::text) from nt_problems s
                    where s.deleted_at is null and not exists (select 1 from nt_problems_drafts d where d.problem_id = s.problem_id)
                union all select coalesce(d.script_id::text, d.script_draft_id::text), lower(d.data::text) from nt_problems_drafts d
            ),
            used as (select distinct k.uk, e.sid from k join e on e.t like k.pattern)
            select used.uk, used.sid,
                coalesce(sd.data->>'title', sc.title, used.sid) as title
            from used
            left join nt_scripts sc on sc.script_id::text = used.sid
            left join nt_scripts_drafts sd on sd.script_id::text = used.sid or sd.script_draft_id::text = used.sid
            where sc.deleted_at is null
            order by 3
        `) as unknown as { uk: string; sid: string; title: string }[];
        rows.forEach(r => result.set(r.uk, [...(result.get(r.uk) || []), { scriptId: r.sid, title: r.title }]));
    } catch (e: any) {
        // only informs the choice: the preview goes on without it
        logger.error('scriptsUsingDataKeys ERROR', e.message);
    }
    return result;
}

/**
 * Saving an imported data key also updates every other script here that uses it (the same reference
 * update an edit in the data keys library makes), and those screens, diagnoses and problems become
 * drafts. A dry run of that update, against what the keys will be once saved, so the preview can say so.
 * Read-only; `excludeScriptIds` (the script being imported into) is rewritten by the import itself.
 */
async function previewDataKeyPropagation(params: Parameters<typeof planDataKeyPropagation>[0]): Promise<ScriptImportPreview['dataKeys']['otherScripts']> {
    try {
        return await planDataKeyPropagation(params);
    } catch (e: any) {
        // only informs the preview: it goes on without it
        logger.error('previewDataKeyPropagation ERROR', e?.message);
        return undefined;
    }
}

async function planDataKeyPropagation({
    keys,
    excludeScriptIds,
    userId,
}: {
    keys: Awaited<ReturnType<typeof parseImportedDataKeys>>['dataKeys'];
    excludeScriptIds: string[];
    userId?: string | null;
}): Promise<ScriptImportPreview['dataKeys']['otherScripts']> {
    // A key new to this library is included too: a script here may already point at its id (an older
    // import that kept the source editor's ids), and saving the key updates that script like any other.
    const toSave = keys.filter(k => k.uniqueKey);
    if (!toSave.length) return undefined;

    const { data: current } = await _getDataKeys({ uniqueKeys: toSave.map(k => k.uniqueKey), returnDraftsIfExist: true });
    const currentByKey = new Map(current.map(k => [k.uniqueKey, k]));
    type SavedKey = (typeof current)[number];
    const next = toSave.map(k => {
        const existing = currentByKey.get(k.uniqueKey);
        // as _saveDataKeys builds the saved key: the stored key overlaid with the incoming patch
        const { uuid: _uuid, ...patch } = normalizeIncomingDataKeyPatch(toDataKeySavePayload(k));
        if (existing) return { ...existing, ...patch, uniqueKey: existing.uniqueKey } as SavedKey;
        return { ...patch, uuid: k.uuid, uniqueKey: k.uniqueKey } as unknown as SavedKey;
    });

    const res = await _updateDataKeysRefs({ dataKeys: next, dryRun: true, userId: userId || undefined });
    if (!res.success || !res.preview) {
        logger.error('previewDataKeyPropagation ERROR', res.errors?.join(', '));
        return undefined;
    }

    const excluded = new Set(excludeScriptIds);
    type Entity = {
        scriptId?: string | null; scriptTitle?: string | null; isDraft?: boolean; draftCreatedByUserId?: string | null;
        screenId?: string; diagnosisId?: string; problemId?: string;
    };
    type Kind = 'screens' | 'diagnoses' | 'problems';
    const idOf = (e: Entity, kind: Kind) => (kind === 'screens' ? e.screenId : kind === 'diagnoses' ? e.diagnosisId : e.problemId) || '';
    // per script, the ids of the items that change (an item changed by both steps counts once)
    const byScript = new Map<string, { title: string; settings: boolean } & Record<Kind, Set<string>>>();
    const othersDraftIds = new Set<string>();
    const entry = (scriptId: string, title?: string | null) => {
        const found = byScript.get(scriptId) || { title: title || scriptId, settings: false, screens: new Set<string>(), diagnoses: new Set<string>(), problems: new Set<string>() };
        byScript.set(scriptId, found);
        return found;
    };
    const add = (e: Entity, kind: Kind) => {
        const id = idOf(e, kind);
        if (!e.scriptId || !id || excluded.has(e.scriptId)) return;
        entry(e.scriptId, e.scriptTitle)[kind].add(id);
        if (e.isDraft && (e.draftCreatedByUserId || null) !== (userId || null)) othersDraftIds.add(`${kind}:${id}`);
    };
    res.preview.screens.forEach(e => add(e as Entity, 'screens'));
    res.preview.diagnoses.forEach(e => add(e as Entity, 'diagnoses'));
    res.preview.problems.forEach(e => add(e as Entity, 'problems'));
    res.preview.scriptRecords.forEach(e => {
        if (e.scriptId && !excluded.has(e.scriptId)) entry(e.scriptId, e.scriptTitle).settings = true;
    });

    // The save's next step: where a key's name changes, conditions in the scripts the references update touched
    // follow it ($Old -> $New, $Key = 'Old' -> 'New'), as _saveDataKeys does with _syncConditionRefsAfterReplacement.
    // Planned on those scripts as the references update leaves them (its evidence is the renamed fields).
    const renames = next.flatMap(k => {
        const from = `${currentByKey.get(k.uniqueKey)?.name || ''}`.trim();
        const to = `${k.name || ''}`.trim();
        return from && to && from.toLowerCase() !== to.toLowerCase() ? [{ from, to }] : [];
    });
    const touchedScriptIds = Array.from(new Set((res.affected?.scripts || []).map(sc => sc.scriptId).filter(Boolean)));
    if (renames.length && touchedScriptIds.length) {
        const [screensRes, diagnosesRes, problemsRes] = await Promise.all([
            queries._getScreens({ scriptsIds: touchedScriptIds, returnDraftsIfExist: true }),
            queries._getDiagnoses({ scriptsIds: touchedScriptIds, returnDraftsIfExist: true }),
            queries._getProblems({ scriptsIds: touchedScriptIds, returnDraftsIfExist: true }),
        ]);
        const overlay = <T extends Entity>(rows: T[], updatedRows: Entity[], kind: Kind) => {
            const updatedById = new Map(updatedRows.map(e => [idOf(e, kind), e]));
            return rows.map(row => (updatedById.get(idOf(row, kind)) || row) as T);
        };
        const screens = overlay(screensRes.data as Entity[], res.preview.screens as Entity[], 'screens');
        const diagnoses = overlay(diagnosesRes.data as Entity[], res.preview.diagnoses as Entity[], 'diagnoses');
        const problems = overlay(problemsRes.data as Entity[], res.preview.problems as Entity[], 'problems');
        for (const scriptId of touchedScriptIds) {
            const inScript = <T extends Entity>(rows: T[]) => rows.filter(row => `${row.scriptId || ''}` === scriptId);
            const plan = syncScriptConditionReferences({
                screens: inScript(screens), diagnoses: inScript(diagnoses), problems: inScript(problems), renames,
            });
            const byId = <T extends Entity>(rows: T[], kind: Kind) => new Map(inScript(rows).map(row => [idOf(row, kind), row]));
            const screensById = byId(screens, 'screens');
            const diagnosesById = byId(diagnoses, 'diagnoses');
            const problemsById = byId(problems, 'problems');
            plan.screens.forEach(patch => { const e = screensById.get(patch.screenId); if (e) add(e, 'screens'); });
            plan.diagnoses.forEach(patch => { const e = diagnosesById.get(patch.diagnosisId); if (e) add(e, 'diagnoses'); });
            plan.problems.forEach(patch => { const e = problemsById.get(patch.problemId); if (e) add(e, 'problems'); });
        }
    }
    if (!byScript.size) return undefined;
    const othersDrafts = othersDraftIds.size;

    // A script whose settings change gets a draft, and a publish checks every NUID Search field of a
    // drafted script. Say which of them would still stop a publish once the import is in (the update
    // links what it safely can by name), so it is no surprise at publish time.
    const publishBlockers = await previewNuidPublishBlockers({
        scriptRecords: res.preview.scriptRecords.filter(e => e.scriptId && !excluded.has(e.scriptId)),
        incomingKeys: next,
    });

    const scripts = Array.from(byScript.entries()).map(([scriptId, e]) => ({
        scriptId, title: e.title, screens: e.screens.size, diagnoses: e.diagnoses.size, problems: e.problems.size, settings: e.settings,
    })).sort((a, b) =>
        (b.screens + b.diagnoses + b.problems) - (a.screens + a.diagnoses + a.problems) || a.title.localeCompare(b.title));
    return {
        scripts: scripts.slice(0, 50),
        totalScripts: scripts.length,
        screens: scripts.reduce((sum, e) => sum + e.screens, 0),
        diagnoses: scripts.reduce((sum, e) => sum + e.diagnoses, 0),
        problems: scripts.reduce((sum, e) => sum + e.problems, 0),
        othersDrafts,
        ...(publishBlockers.length ? { publishBlockers } : {}),
    };
}

type ImportedScriptState = { script: Record<string, any>; screens: any[]; diagnoses: any[]; problems: any[] };

/**
 * What an import does to the imported script's conditions: the ones it would leave invalid and how many it
 * fixes, checked as the condition report checks them. The script afterwards is the merge's result with the
 * save's own follow-ups applied (renamed keys and options in its questions, then conditions following the
 * renames), against the library as the import leaves it. Never fails the preview: it only informs.
 */
async function previewImportConditionImpact({
    scriptId,
    before,
    after,
    incomingKeys,
}: {
    scriptId: string;
    before: ImportedScriptState;
    after: ImportedScriptState;
    incomingKeys: { uniqueKey: string; name?: string | null; previousName?: string | null; isNew?: boolean; [key: string]: any }[];
}): Promise<ScriptImportPreview['conditionImpact']> {
    try {
        const [library, config] = await Promise.all([
            _getDataKeys({ returnDraftsIfExist: true }),
            _getConfigKeys({ returnDraftsIfExist: true }),
        ]);
        if (library.errors?.length) throw new Error(library.errors.join(', '));
        if (config.errors?.length) throw new Error(config.errors.join(', '));
        const configurationKeys = config.data || [];
        const current = (library.data || []) as any[];
        const incomingByUniqueKey = new Map(incomingKeys.map(k => [`${k.uniqueKey}`, k]));
        const libraryAfter = [
            ...current.map(k => incomingByUniqueKey.has(`${k.uniqueKey}`) ? { ...k, ...incomingByUniqueKey.get(`${k.uniqueKey}`) } : k),
            ...incomingKeys.filter(k => k.isNew),
        ];

        // Keys the import renames: the save renames them in the script's questions, then its conditions follow.
        const renamedByUniqueKey = new Map<string, { from: string; to: string }>();
        incomingKeys.forEach(k => {
            const from = `${k.previousName || ''}`.trim();
            const to = `${k.name || ''}`.trim();
            if (!k.isNew && from && to && from.toLowerCase() !== to.toLowerCase()) renamedByUniqueKey.set(`${k.uniqueKey}`, { from, to });
        });
        const renameRef = <T extends Record<string, any>>(ref: T, props: string[]): T => {
            const rename = ref?.keyId ? renamedByUniqueKey.get(`${ref.keyId}`) : undefined;
            if (!rename) return ref;
            const next: Record<string, any> = { ...ref };
            props.forEach(prop => { if (`${next[prop] ?? ''}`.trim().toLowerCase() === rename.from.toLowerCase()) next[prop] = rename.to; });
            return next as T;
        };
        let state: ImportedScriptState = after;
        if (renamedByUniqueKey.size) {
            state = {
                script: {
                    ...after.script,
                    nuidSearchFields: ((after.script?.nuidSearchFields || []) as any[]).map(f => renameRef(f, ['key'])),
                },
                screens: after.screens.map(screen => renameRef({
                    ...screen,
                    items: (screen.items || []).map((item: any) => renameRef(item, ['id', 'key', 'value'])),
                    fields: (screen.fields || []).map((field: any) => renameRef({
                        ...field,
                        items: (field.items || []).map((item: any) => renameRef(item, ['value'])),
                    }, ['key'])),
                }, ['key'])),
                diagnoses: after.diagnoses.map(d => renameRef({ ...d, symptoms: (d.symptoms || []).map((sy: any) => renameRef(sy, ['key'])) }, ['key'])),
                problems: after.problems.map(p => renameRef({ ...p, symptoms: (p.symptoms || []).map((sy: any) => renameRef(sy, ['key'])) }, ['key'])),
            };
            const plan = syncScriptConditionReferences({
                screens: state.screens,
                diagnoses: state.diagnoses,
                problems: state.problems,
                nuidSearchFields: state.script.nuidSearchFields || [],
                renames: Array.from(renamedByUniqueKey.values()),
            });
            const patch = <T extends Record<string, any>>(rows: T[], patches: Record<string, any>[], idField: string) => {
                const byId = new Map(patches.map(p => [`${p[idField]}`, p]));
                return rows.map(row => byId.has(`${row[idField]}`) ? { ...row, ...byId.get(`${row[idField]}`) } : row);
            };
            state = {
                script: plan.nuidSearchFields ? { ...state.script, nuidSearchFields: plan.nuidSearchFields } : state.script,
                screens: patch(state.screens, plan.screens, 'screenId'),
                diagnoses: patch(state.diagnoses, plan.diagnoses, 'diagnosisId'),
                problems: patch(state.problems, plan.problems, 'problemId'),
            };
        }

        const drugKeys = new Set([...collectDrugKeysFromScreens(before.screens), ...collectDrugKeysFromScreens(state.screens)]);
        const drugs = drugKeys.size ? await _getDrugsLibraryItems({ keys: Array.from(drugKeys) }) : { data: [] as any[] };
        const findingsOf = async (entities: ImportedScriptState, dataKeysLibrary: any[]) => {
            const screenDrugKeys = collectDrugKeysFromScreens(entities.screens);
            const drugsLibrary = (drugs.data || []).filter((item: any) => screenDrugKeys.has(`${item?.key || ''}`));
            const nuidSearchFields = getActiveNuidSearchFields(entities.script as any) as any[];
            const dataKeys = await scrapDataKeys({
                scripts: [{ nuidSearchFields }] as any,
                dataKeys: dataKeysLibrary as any,
                screens: entities.screens as any,
                diagnoses: entities.diagnoses as any,
                problems: entities.problems as any,
                drugsLibrary: drugsLibrary as any,
            });
            return collectScriptConditionFindings({
                ...entities.script,
                scriptId,
                screens: entities.screens,
                diagnoses: entities.diagnoses,
                problems: entities.problems,
                drugsLibrary,
                dataKeys,
                configurationKeys,
                nuidSearchFields,
                nuidDataKeys: resolveNuidLibraryKeys(nuidSearchFields, indexDataKeysById(dataKeysLibrary as any)),
            } as any);
        };
        const [beforeFindings, afterFindings] = [await findingsOf(before, current), await findingsOf(state, libraryAfter)];
        const id = (f: { location: string; errors: { message?: string }[] }) => `${f.location}\u0000${f.errors[0]?.message || ''}`;
        // The checker can report one problem several times (same place, same message): count it once.
        const unique = <T extends { location: string; errors: { message?: string }[] }>(list: T[]) =>
            Array.from(new Map(list.map(f => [id(f), f])).values());
        const beforeIds = new Set(beforeFindings.map(id));
        const afterIds = new Set(afterFindings.map(id));
        const added = unique(afterFindings).filter(f => !beforeIds.has(id(f)));
        const fixed = unique(beforeFindings).filter(f => !afterIds.has(id(f))).length;
        if (!added.length && !fixed) return undefined;
        return {
            findings: added.slice(0, 50).map(f => ({
                location: f.location,
                message: f.errors[0]?.message || '',
                href: hrefForConditionEntity(scriptId, f.entity),
            })),
            added: added.length,
            fixed,
        };
    } catch (e: any) {
        logger.error('previewImportConditionImpact ERROR', e.message);
        return undefined;
    }
}

/**
 * The NUID Search publish errors the scripts an import rewrites would have afterwards, checked as the
 * publish checks them: only scripts with NUID Search on, against the library as the import leaves it.
 * Never fails the preview: it only informs.
 */
async function previewNuidPublishBlockers({
    scriptRecords,
    incomingKeys,
}: {
    /**
     * nuidSearchEnabled: as the import leaves the script (otherwise as this editor has it). followsIncomingKeys:
     * the fields are as the merge leaves them, before saving the keys updates them (as _updateDataKeysRefs does).
     */
    scriptRecords: { scriptId: string; scriptTitle?: string; nuidSearchFields: ScriptField[]; nuidSearchEnabled?: boolean; followsIncomingKeys?: boolean }[];
    incomingKeys: { uniqueKey?: string | null; uuid?: string | null }[];
}): Promise<NonNullable<NonNullable<ScriptImportPreview['dataKeys']['otherScripts']>['publishBlockers']>> {
    try {
        if (!scriptRecords.length) return [];
        const ids = scriptRecords.map(e => e.scriptId);
        const [published, drafts, library] = await Promise.all([
            db.select({ scriptId: scriptsTable.scriptId, title: scriptsTable.title, enabled: scriptsTable.nuidSearchEnabled })
                .from(scriptsTable).where(and(inArray(scriptsTable.scriptId, ids), isNull(scriptsTable.deletedAt))),
            db.select({ scriptId: scriptsDrafts.scriptId, scriptDraftId: scriptsDrafts.scriptDraftId, data: scriptsDrafts.data })
                .from(scriptsDrafts).where(or(inArray(scriptsDrafts.scriptId, ids), inArray(scriptsDrafts.scriptDraftId, ids))),
            _getDataKeys({ returnDraftsIfExist: true }),
        ]);
        if (library.errors?.length) throw new Error(library.errors.join(', '));
        const enabled = new Map<string, { title?: string | null; enabled: boolean }>();
        published.forEach(row => enabled.set(row.scriptId, { title: row.title, enabled: !!row.enabled }));
        drafts.forEach(row => {
            const id = `${row.scriptDraftId || row.scriptId || ''}`;
            if (id) enabled.set(id, { title: row.data?.title, enabled: !!row.data?.nuidSearchEnabled });
        });
        const index = indexDataKeysById([...(library.data || []), ...incomingKeys] as any);
        const getLibraryKey = (id: string) => index.get(id) as any;
        // Saving the keys updates the fields on them, or on a key whose options they are (as _updateDataKeysRefs).
        const incomingIds = new Set(incomingKeys.flatMap(k => [k.uniqueKey, k.uuid]).map(id => `${id || ''}`.trim()).filter(Boolean));
        const followedIds = new Set(incomingIds);
        index.forEach((key: any) => {
            const options: any[] = Array.isArray(key?.options) ? key.options : [];
            if (key?.uniqueKey && options.some(o => incomingIds.has(`${typeof o === 'string' ? o : o?.uniqueKey || ''}`))) followedIds.add(`${key.uniqueKey}`);
        });
        const followIncoming = (field: ScriptField): ScriptField => {
            const key = field?.keyId && followedIds.has(`${field.keyId}`) ? getLibraryKey(`${field.keyId}`) as NuidLibraryKeyFull | undefined : undefined;
            return key && getNuidFieldTypeForDataKey(key) ? applyLibraryKeyToNuidField(field, key, getLibraryKey) : field;
        };

        return scriptRecords.flatMap(record => {
            const script = enabled.get(record.scriptId);
            if (!(record.nuidSearchEnabled ?? script?.enabled)) return [];
            const title = `${script?.title || record.scriptTitle || record.scriptId}`;
            const errors = collectNuidSearchPublishErrors(
                [{ title, nuidSearchEnabled: true, nuidSearchFields: record.followsIncomingKeys ? record.nuidSearchFields.map(followIncoming) : record.nuidSearchFields }],
                { getLibraryKey },
            ).map(line => line.startsWith(`${title}: `) ? line.slice(title.length + 2) : line);
            return errors.length ? [{ scriptId: record.scriptId, title, errors }] : [];
        });
    } catch (e: any) {
        logger.error('previewNuidPublishBlockers ERROR', e.message);
        return [];
    }
}

/**
 * Export = the target editor imports from this one. The target runs its normal import (merge, preview,
 * drafts owned by the person exporting), instead of this editor pushing whole scripts into it.
 */
async function exportScriptsViaRemoteImport({
    toRemoteSiteId,
    scriptsIds,
    requestKey,
    userEmail,
    dryRun,
    overwriteDataKeys,
    overwriteDrugsLibraryItems,
}: {
    toRemoteSiteId: string;
    scriptsIds: string[];
    requestKey?: string;
    userEmail?: string | null;
    dryRun?: boolean;
    overwriteDataKeys?: boolean;
    overwriteDrugsLibraryItems?: boolean;
}): Promise<Awaited<ReturnType<typeof saveScriptsWithItems>> & { preview?: ScriptImportPreview[]; warnings?: string[] }> {
    const info = { ...saveScriptsWithItemsInfo };
    if (!userEmail) return { success: false, errors: ['Exporting needs a signed-in user.'], info, };
    if (!scriptsIds.length) return { success: false, errors: ['Select the scripts to export.'], info, };

    const axiosClient = await getSiteAxiosClient(toRemoteSiteId);
    const headers = actingUserHeaders(userEmail);

    const remoteUser = await axiosClient.get(`/api/users/${encodeURIComponent(userEmail)}`, { headers });
    if (!remoteUser.data?.email) {
        return { success: false, errors: [`Your account (${userEmail}) does not exist on the target editor. Ask an admin there to add it, or import from the target editor instead.`], info, };
    }

    const ownUrl = `${process.env.NEXT_PUBLIC_APP_URL || ''}`.trim();
    const normalizeLink = (link?: string | null) => `${link || ''}`.trim().toLowerCase().replace(/\/+$/, '');
    const remoteSites = await axiosClient.get('/api/sites?data=' + encodeURIComponent(JSON.stringify({ types: ['webeditor'], })), { headers });
    const siteOnTarget = (remoteSites.data?.data || []).find((s: any) => ownUrl && normalizeLink(s.link) === normalizeLink(ownUrl));
    if (!siteOnTarget?.siteId) {
        return {
            success: false,
            errors: [`The target editor has no site entry for this editor (${ownUrl || 'NEXT_PUBLIC_APP_URL is not set'}). Add it to the target editor's sites so it can import from here.`],
            info,
        };
    }

    const body = {
        requestKey: `export-${requestKey || v4()}`,
        fromRemoteSiteId: siteOnTarget.siteId,
        scriptsIds,
        overwriteDataKeys: !!overwriteDataKeys,
        overwriteDrugsLibraryItems: !!overwriteDrugsLibraryItems,
        broadcastAction: true,
        dryRun: !!dryRun,
    };

    // The target runs the import in the background; ask again (same body = same job) until it settles.
    // Only the first request may start it: later ones are polls (`resume`), so a target that restarted
    // says it lost the job instead of running the import a second time. A few failed polls in a row
    // (network) are tolerated; then the export says what went wrong instead of waiting on.
    const targetName = await getSiteDisplayName(toRemoteSiteId);
    const startedAt = Date.now();
    const MAX_WAIT_MS = 25 * 60 * 1000;
    const MAX_FAILED_POLLS = 6;
    let failedPolls = 0;
    let first = true;
    while (true) {
        // This editor's own job was stopped (its watchdog): stop waiting for the target. The import there
        // goes on (or is stopped by its own watchdog); the message says so.
        if (currentImportSignal()?.aborted) {
            return { success: false, errors: [`Stopped waiting for ${targetName}: the export ran too long. ${targetName} may still finish the import: check its drafts before trying again.`], info, };
        }
        let data: { started?: boolean } & Awaited<ReturnType<typeof saveScriptsWithItems>> & { preview?: ScriptImportPreview[] };
        try {
            const res = await axiosClient.post('/api/scripts/copy', first ? body : { ...body, resume: true }, { headers });
            data = res.data;
            failedPolls = 0;
        } catch (e: any) {
            if (first || ++failedPolls >= MAX_FAILED_POLLS) {
                logger.error('exportScriptsViaRemoteImport ERROR', e.message);
                return {
                    success: false,
                    errors: [`The export to ${targetName} ${first ? 'could not start' : 'lost contact with it'}: ${describeError(e, targetName)}${first ? '' : ' It may still finish there: check its drafts before trying again.'}`],
                    info,
                };
            }
            await new Promise(resolve => setTimeout(resolve, 5000));
            continue;
        }
        first = false;
        if (!data?.started) {
            return {
                ...data,
                info: { ...info, ...(data?.info || {}) },
                errors: data?.errors?.map(e => `${targetName}: ${e}`),
                success: !!data?.success,
            };
        }
        if (Date.now() - startedAt > MAX_WAIT_MS) {
            return { success: false, errors: [`${targetName} is still importing after ${Math.round(MAX_WAIT_MS / 60000)} minutes. Check its drafts before trying again.`], info, };
        }
        await new Promise(resolve => setTimeout(resolve, 5000));
    }
}

/**
 * Import / copy scripts. Runs as an internal operation: the saves it makes with draftOrigin 'import' are
 * trusted as imports (see lib/server/internal-call.ts); its own checks decide whether it may run.
 */
export async function copyScripts(params?: Parameters<typeof copyScriptsInternal>[0]): ReturnType<typeof copyScriptsInternal> {
    const res = await runAsInternalCall(() => copyScriptsInternal(params));
    // an import changes what the sync status shows (pending imports, new sync points)
    if (res?.success && !params?.dryRun) clearContentSyncStatusCache();
    return res;
}

/** The other editor's name as people know it (Settings > Sites), for messages. */
async function getSiteDisplayName(siteId: string) {
    try {
        const site = await db.query.sites.findFirst({ where: eq(sitesTable.siteId, siteId), columns: { name: true, displayName: true, link: true } });
        return site?.displayName || site?.name || site?.link || 'the source editor';
    } catch {
        return 'the source editor';
    }
}

async function copyScriptsInternal(params?: {
    requestKey?: string;
    scriptsIds?: string[];
    confirmCopyAll?: boolean;
    toRemoteSiteId?: string;
    fromRemoteSiteId?: string;
    overWriteScriptWithId?: string;
    broadcastAction?: boolean;
    overwriteDataKeys?: boolean;
    overwriteDrugsLibraryItems?: boolean;
    /** Work out what the import would do and return it as `preview`, without saving anything. */
    dryRun?: boolean;
    /** The source script does not look like the one this script was imported from; import anyway. */
    confirmSourceMismatch?: boolean;
    /**
     * First import into an existing script (nothing remembered from an earlier import): keep the screens,
     * diagnoses and problems that only exist here. Defaults to true.
     */
    keepTargetOnly?: boolean;
    /**
     * Data keys (this editor's uniqueKeys) to lower to the source's confidentiality. An import never lowers
     * confidentiality otherwise; the preview lists the keys concerned (dataKeys.confidentiality).
     */
    lowerConfidentiality?: string[];
    /** Options only the questions here have, to remove (ScriptImportTargetOnlyOption ids from the preview). */
    removeTargetOnlyOptions?: string[];
}): Promise<Awaited<ReturnType<typeof saveScriptsWithItems>> & {
    warnings?: string[];
    preview?: ScriptImportPreview[];
    integrityImportReview?: {
        snapshotId: string | null;
        totalBlockingIssues: number;
        totalScripts: number;
        requiresAcceptance: boolean;
        details: Awaited<ReturnType<typeof createIntegrityImportSnapshot>>["reviewDetails"];
    } | null;
}> {
    const info = { ...saveScriptsWithItemsInfo };
    const startedAt = Date.now();
    const timings: Record<string, number> = {};
    const markTiming = (step: string, stepStartedAt: number) => {
        timings[step] = Date.now() - stepStartedAt;
    };

    const {
        requestKey,
        scriptsIds = [],
        confirmCopyAll,
        toRemoteSiteId,
        fromRemoteSiteId,
        broadcastAction,
        overWriteScriptWithId,
        overwriteDataKeys,
        overwriteDrugsLibraryItems,
        dryRun,
        confirmSourceMismatch,
        keepTargetOnly = true,
        lowerConfidentiality = [],
        removeTargetOnlyOptions = [],
    } = { ...params };

    const broadcastActionInProgress = (action: string, loading: boolean) => {
        return _broadcastActionInProgress(requestKey!, action, loading);
    };

    // Where the import is, for the message when it fails: people need to know what did not happen.
    let step = 'checking the import';
    let siteName = 'the source editor';
    const importFailure = (e: any) => e instanceof ContentWriteBusyError
        ? `The import did not save anything: ${e.message}`
        : `The import stopped while ${step}: ${describeError(e, siteName)}. Nothing was saved.`;

    try {
        const session = await isAllowed('import_scripts');
        const userId = session.user?.userId;
        const syncSettings = await getContentSyncSettings();

        // Content sync: a copy made on this editor is an edit; content that is synced only arrives by
        // importing it from the linked source editor.
        if (!fromRemoteSiteId && !toRemoteSiteId) {
            await assertScriptsEditable(session, overWriteScriptWithId ? [overWriteScriptWithId] : [], 'editor');
        }
        if (
            fromRemoteSiteId &&
            syncSettings.role === 'target' &&
            syncSettings.linkedSiteId &&
            fromRemoteSiteId !== syncSettings.linkedSiteId &&
            !session.viaApiKey
        ) {
            return { success: false, errors: ['This editor receives its content from its source editor only (Settings > Content sync). Import from that editor.'], info, };
        }

        if (!scriptsIds.length && !confirmCopyAll) throw new Error('You&apos;re about copy all the scripts, please confirm this action!');

        if (toRemoteSiteId) {
            return await exportScriptsViaRemoteImport({
                toRemoteSiteId,
                scriptsIds,
                requestKey,
                userEmail: session.user?.email,
                dryRun,
                overwriteDataKeys,
                overwriteDrugsLibraryItems,
            });
        }

        // An import into an existing script merges into it; it no longer replaces it wholesale.
        const isMergeImport = !!fromRemoteSiteId && !!overWriteScriptWithId;

        if (isMergeImport && scriptsIds.length !== 1) {
            return { success: false, errors: ['Import into an existing script takes exactly one source script.'], info, };
        }

        if (overWriteScriptWithId) {
            const blocked = await getOtherDraftOwners(overWriteScriptWithId, userId);
            if (blocked) return { success: false, errors: [blocked], info, };
        }

        let importedDataKeys: Awaited<ReturnType<typeof _getDataKeys>>['data'] = [];
        let scrappedDataKeys: Awaited<ReturnType<typeof scrapDataKeys>> = [];
        let importedDataKeyAffectedScriptIds: string[] = [];
        let importedFiles: Awaited<ReturnType<typeof uploadRemoteFiles>>['data'] = {};
        const warnings: string[] = [];

        let scripts: GetScriptsWithItemsResponse = { data: [], };
        let dataKeysToSave: Awaited<ReturnType<typeof parseImportedDataKeys>>['dataKeys'] = [];
        // Keys the source has less confidential than this editor (the person importing decides), by uniqueKey.
        const confidentialityChoices = new Map<string, NonNullable<ScriptImportPreview['dataKeys']['confidentiality']>[0]>();
        let dffItemsToSave: Awaited<ReturnType<typeof getScriptsWithItems>>['data'][0]['drugsLibrary'] = [];
        const dataKeySnapshots: Record<string, ScriptImportSnapshot['dataKeys']> = {};
        // This editor's uniqueKeys of every key the source's library has.
        const sourceLibraryKeyIds = new Set<string>();

        let siteUrl: undefined | string = undefined;
        let mergeBase: Awaited<ReturnType<typeof resolveMergeBase>> | null = null;

        // Content sync: the source's fingerprints are read BEFORE its content, so that a change made on the
        // source while this import runs shows up as "source ahead" rather than being hidden.
        let sourceFingerprints = new Map<string, string>();

        if (fromRemoteSiteId) {
            step = 'connecting to the source editor';
            siteName = await getSiteDisplayName(fromRemoteSiteId);
            const axiosClient = await getSiteAxiosClient(fromRemoteSiteId);
            step = `loading the scripts and data keys from ${siteName}`;
            sourceFingerprints = await fetchRemoteScriptFingerprints(fromRemoteSiteId, scriptsIds);

            siteUrl = axiosClient.defaults.baseURL;

            const importedDataKeysRes = await loadRemoteDataKeys({
                requestKey,
                remoteSiteId: fromRemoteSiteId,
                axiosClient,
            });
            if (importedDataKeysRes.errors?.length) return { success: false, errors: importedDataKeysRes.errors.map(e => `The import stopped while ${step}: ${e.replace(/the source editor/g, siteName)}`), info, };
            importedDataKeys = importedDataKeysRes.data;

            const res = await loadRemoteScriptsWithItems({
                dataKeys: importedDataKeys,
                requestKey,
                remoteSiteId: fromRemoteSiteId,
                axiosClient,
                scriptsIds,
            });

            if (res.errors?.length) return { success: false, errors: res.errors.map(e => `The import stopped while ${step}: ${e.replace(/the source editor/g, siteName)}`), info, };

            scripts = res;

            if (scriptsIds.length && !scripts.data.length) {
                return { success: false, errors: [`Script(s) not found on the source site: ${scriptsIds.join(', ')}`], info, };
            }

            throwIfImportCancelled();
            if (!dryRun) {
                step = `copying files from ${siteName}`;
                const uploadRes = await uploadRemoteFiles({
                    files: res.files,
                    requestKey,
                    remoteSiteId: fromRemoteSiteId,
                });
                importedFiles = uploadRes.data;
                // The import goes on without these: the screens keep pointing at wherever the file is stored now
                // (the source editor, or another editor the source took it from).
                const fileErrors = Array.from(new Set(uploadRes.errors || []));
                if (fileErrors.length) {
                    warnings.push(`Some images could not be copied to this editor, so they still point to where they are stored: ${fileErrors.slice(0, 5).join('; ')}${fileErrors.length > 5 ? ` (and ${fileErrors.length - 5} more)` : ''}`);
                }
            }

            timings['remote_fetch'] = importedDataKeysRes.time + res.time;
        }

        // Everything below reads and changes this editor's content. A real import runs it as this editor's only
        // writer (lib/server/content-write-lock.ts): another import, a data key save or a publish can no longer
        // save the same rows at the same time, which used to leave one of them waiting on the other, then
        // failing. It is also re-read here, after the wait, so the import works from the current state.
        let response: Awaited<ReturnType<typeof saveScriptsWithItems>> & {
            warnings?: string[];
            preview?: ScriptImportPreview[];
            integrityImportReview?: {
                snapshotId: string | null;
                totalBlockingIssues: number;
                totalScripts: number;
                requiresAcceptance: boolean;
                details: Awaited<ReturnType<typeof createIntegrityImportSnapshot>>["reviewDetails"];
            } | null;
        } = { success: true, info, };

        const runLocally = async (): Promise<typeof response | null> => {
            step = 'checking this editor';
            throwIfImportCancelled();
            if (overWriteScriptWithId) {
                const blocked = await getOtherDraftOwners(overWriteScriptWithId, userId);
                if (blocked) return { success: false, errors: [blocked], info, };
            }

            const { data: localDataKeys, } = await _getDataKeys({ includePendingDeletion: true, });

            if (!fromRemoteSiteId) {
                step = 'loading the scripts to copy';
                scripts = await getScriptsWithItems({ scriptsIds });
                if (scripts.errors) return { success: false, errors: scripts.errors, info, };
                if (scriptsIds.length && !scripts.data.length) {
                    return { success: false, errors: [`Script(s) not found: ${scriptsIds.join(', ')}`], info, };
                }
            }

            if (fromRemoteSiteId) {
                step = 'working out what changed';
                // Every script carries the same list (the keys scraped from all the imported scripts together,
                // see loadRemoteScriptsWithItems): concatenating them gave one copy per script, each one parsed
                // again for every script.
                scrappedDataKeys = scripts.data[0]?.dataKeys || [];
                scripts.data.forEach(({ drugsLibrary }) => {
                    dffItemsToSave = [...dffItemsToSave, ...drugsLibrary];
                });

                if (isMergeImport) {
                    mergeBase = await resolveMergeBase(overWriteScriptWithId!, scripts.data[0].scriptId, fromRemoteSiteId, { persist: !dryRun });
                }

                const liveUniqueKeys = new Set(localDataKeys.map(k => k.uniqueKey));
                const takenUniqueKeys = await getTakenDataKeyUniqueKeys(importedDataKeys.map(k => k.uniqueKey), liveUniqueKeys);
                const mode = overwriteDataKeys ? 'three_way' as const : 'additive' as const;

                let index = -1;
                const savedUniqueKeys = new Set<string>();
                const parseImportedStartedAt = Date.now();
                confidentialityChoices.clear();
                for (const s of scripts.data) {
                    index++;
                    throwIfImportCancelled();
                    // Only the source's published state is imported; say so when it has more.
                    if ((s as any).hasChangedItems || (s as any).hasDeletedItems || (s as any).isDraft) {
                        warnings.push(`"${s.title}" has unpublished changes on the source editor. They are not part of this import until they are published there.`);
                    }
                    const parseArgs = {
                        localDataKeys,
                        importedDataKeys,
                        importedScrappedKeys: scrappedDataKeys,
                        importedScreens: s.screens,
                        importedDiagnoses: s.diagnoses,
                        importedProblems: s.problems,
                        importedDrugsLibraryItems: s.drugsLibrary,
                        importedNuidSearchFields: (s.nuidSearchFields || []) as any[],
                        mode,
                        baseDataKeys: mergeBase?.base?.dataKeys || null,
                        basePropsTrusted: !!mergeBase?.keyPropsTrusted,
                        takenUniqueKeys,
                        lowerConfidentiality: Array.isArray(lowerConfidentiality) ? lowerConfidentiality.map(k => `${k}`) : [],
                    };
                    let parsed = await parseImportedDataKeys(parseArgs);

                    // Options the source removed are only removed from a key when no other script uses them.
                    const removalCandidates = parsed.dataKeys
                        .filter(k => k.canSave)
                        .flatMap(k => k.removedOptions.map(option => ({ parent: k.uniqueKey, option })));
                    if (removalCandidates.length) {
                        const usedElsewhere = await getOptionsUsedOutsideScripts(
                            removalCandidates,
                            overWriteScriptWithId ? [overWriteScriptWithId] : [],
                        );
                        if (usedElsewhere.size) {
                            parsed = await parseImportedDataKeys({
                                ...parseArgs,
                                isOptionUsedOutsideImport: (parent, option) => usedElsewhere.has(`${parent}|${option}`),
                            });
                        }
                    }

                    const { dataKeys, screens, diagnoses, problems, drugsLibrary, nuidSearchFields } = parsed;
                    dataKeys.forEach(k => { if (k.uniqueKey) sourceLibraryKeyIds.add(k.uniqueKey); });
                    parsed.warnings.forEach(w => warnings.push(w));

                    scripts.data[index].screens = screens as unknown as typeof s.screens;
                    scripts.data[index].diagnoses = diagnoses as unknown as typeof s.diagnoses;
                    scripts.data[index].problems = problems as unknown as typeof s.problems;
                    scripts.data[index].drugsLibrary = drugsLibrary as unknown as typeof s.drugsLibrary;
                    scripts.data[index].nuidSearchFields = nuidSearchFields as unknown as typeof s.nuidSearchFields;

                    // What the source has for every key this script uses (in this editor's ids): the base
                    // for the next import's three-way merge.
                    dataKeySnapshots[s.scriptId] = Object.fromEntries(
                        dataKeys.filter(k => k.isReferenced).map(k => [k.uniqueKey, k.sourceSnapshot]),
                    );

                    dataKeys.filter(k => k.isReferenced && k.confidentiality).forEach(k => {
                        if (confidentialityChoices.has(k.uniqueKey)) return;
                        confidentialityChoices.set(k.uniqueKey, {
                            uniqueKey: k.uniqueKey,
                            label: k.label || k.name,
                            name: k.name,
                            ...k.confidentiality!,
                        });
                    });

                    dataKeys.filter(k => k.canSave).forEach(k => {
                        if (savedUniqueKeys.has(k.uniqueKey)) return;
                        savedUniqueKeys.add(k.uniqueKey);
                        dataKeysToSave.push(k);
                    });
                }

                markTiming('parse_imported_data_keys', parseImportedStartedAt);
            }


            // The same drug can come with several scripts.
            const seenDrugKeys = new Set<string>();
            dffItemsToSave = dffItemsToSave.filter(item => {
                const key = `${item?.key || ''}`.toLowerCase();
                if (!item?.key || seenDrugKeys.has(key)) return false;
                seenDrugKeys.add(key);
                return true;
            });

            const dataKeysPreview: ScriptImportPreview['dataKeys'] = {
                created: dataKeysToSave.filter(k => k.isNew).length,
                updated: dataKeysToSave.filter(k => !k.isNew).length,
                optionsAdded: dataKeysToSave.filter(k => !k.isNew).reduce((sum, k) => sum + k.addedOptions.length, 0),
                optionsRemoved: dataKeysToSave.reduce((sum, k) => sum + k.removedOptions.length, 0),
                details: dataKeysToSave.slice(0, 200).map(k => ({
                    label: k.label || k.name,
                    isNew: k.isNew,
                    added: k.isNew ? 0 : k.addedOptions.length,
                    removed: k.removedOptions.length,
                    changed: k.changedProps,
                    ...(k.keptProps?.length ? { kept: k.keptProps } : {}),
                })),
                ...(confidentialityChoices.size ? { confidentiality: Array.from(confidentialityChoices.values()) } : {}),
            };
            const typeChanges = dataKeysToSave
                .filter(k => !k.isNew && k.changedProps.includes('dataType') && k.previousDataType)
                .map(k => ({
                    uniqueKey: k.uniqueKey,
                    label: `${k.label || k.name || ''}`,
                    name: `${k.name || ''}`,
                    from: `${k.previousDataType}`,
                    to: `${k.dataType || ''}`,
                    related: relatedDataKeyTypes(k.previousDataType, k.dataType),
                }))
                // unrelated first: those are the ones to look at
                .sort((a, b) => Number(a.related) - Number(b.related) || a.label.localeCompare(b.label));
            if (typeChanges.length) dataKeysPreview.typeChanges = typeChanges;
            // The name is the value devices store: a renamed key or option changes what every script using it records.
            let renames = importedKeyRenames(dataKeysToSave);
            if (renames.length) {
                if (dryRun) {
                    const usedIn = await scriptsUsingDataKeys(renames.map(r => r.uniqueKey));
                    renames.forEach(r => {
                        r.usedIn = (usedIn.get(r.uniqueKey) || []).filter(sc => !overWriteScriptWithId || sc.scriptId !== overWriteScriptWithId);
                    });
                }
                renames = sortImportRenames(renames);
                dataKeysPreview.renames = renames.slice(0, RENAMES_SHOWN);
                dataKeysPreview.totalRenames = renames.length;
            }
            if (dryRun && dataKeysPreview.confidentiality?.length) {
                const usedIn = await scriptsUsingDataKeys(dataKeysPreview.confidentiality.map(c => c.uniqueKey));
                dataKeysPreview.confidentiality.forEach(c => { c.usedIn = usedIn.get(c.uniqueKey) || []; });
            }
            const unrelatedTypeChanges = (dataKeysPreview.typeChanges || []).filter(c => !c.related);
            if (dryRun && unrelatedTypeChanges.length) {
                const usedIn = await scriptsUsingDataKeys(unrelatedTypeChanges.map(c => c.uniqueKey));
                unrelatedTypeChanges.forEach(c => { c.usedIn = usedIn.get(c.uniqueKey) || []; });
            }

            // Drugs and data keys are saved in the same transaction as the scripts: if any part fails,
            // nothing is saved (screens referencing options their data key doesn't have, or the reverse).
            const libraryInfo = { dffItems: 0, dataKeys: 0, };
            // importedScriptIds: the scripts this import writes. Saving a key updates every script that uses
            // it; these stay as the source has them (names, labels, optional), only confidentiality follows.
            // followLibraryEntityIds: this editor's own screens, diagnoses and problems a merge kept in them,
            // which follow the library like any other script.
            const saveLibraries = async (tx: DbOrTransaction, importedScriptIds: string[] = [], followLibraryEntityIds: string[] = []) => {
                if (dffItemsToSave.length) {
                    step = 'saving the drugs library';
                    await broadcastActionInProgress(BROADCAST_ACTIONS_IN_PROGRESS.saving_dff, true);
                    const saveDrugsStartedAt = Date.now();
                    const res = overwriteDrugsLibraryItems ?
                        await _saveDrugsLibraryItemsUpdateIfExists({ data: dffItemsToSave, userId, client: tx, })
                        :
                        await _saveDrugsLibraryItemsIfKeysNotExist({ data: dffItemsToSave, userId, client: tx, });
                    await broadcastActionInProgress(BROADCAST_ACTIONS_IN_PROGRESS.saving_dff, false);
                    markTiming('save_drugs_library_items', saveDrugsStartedAt);
                    if (!res.success) throw new Error((res.errors || ['Failed to save drugs library items']).join(', '));
                    libraryInfo.dffItems = dffItemsToSave.length;
                }

                if (dataKeysToSave.length) {
                    step = 'saving data keys';
                    await broadcastActionInProgress(BROADCAST_ACTIONS_IN_PROGRESS.saving_data_keys, true);
                    const saveDataKeysStartedAt = Date.now();
                    const res = await _saveDataKeys({
                        data: dataKeysToSave.map(toDataKeySavePayload),
                        userId,
                        draftOrigin: fromRemoteSiteId ? 'import' : 'editor',
                        propagatedDraftOrigin: fromRemoteSiteId ? 'import' : 'data_key_sync',
                        keepAsImportedScriptIds: fromRemoteSiteId ? importedScriptIds : [],
                        followLibraryEntityIds: fromRemoteSiteId ? followLibraryEntityIds : [],
                        client: tx,
                    });
                    await broadcastActionInProgress(BROADCAST_ACTIONS_IN_PROGRESS.saving_data_keys, false);
                    markTiming('save_data_keys', saveDataKeysStartedAt);
                    if (!res.success) throw new Error((res.errors || ['Failed to save data keys']).join(', '));
                    libraryInfo.dataKeys = dataKeysToSave.length;
                    res.warnings?.forEach(w => warnings.push(w));
                    importedDataKeyAffectedScriptIds = ((("info" in res) ? res.info?.refs?.affected?.scripts : []) || [])
                        .map((script: { scriptId?: string | null }) => script.scriptId)
                        .filter((value): value is string => !!value);
                }
            };

            response = { success: true, info, };

            if (isMergeImport && scripts.data.length) {
                const source = scripts.data[0] as unknown as RemoteScriptWithItems;
                // Key names as the library has them once this import has saved its keys.
                const localKeyNames = new Map(localDataKeys.map(k => [`${k.uniqueKey}`, `${k.name ?? ''}`]));
                const savedKeyNames = new Map(dataKeysToSave.map(k => [`${k.uniqueKey}`, `${k.name ?? ''}`]));
                const targetScriptId = overWriteScriptWithId!;

                throwIfImportCancelled();
                const plan = await planMergeImport({
                    source,
                    targetScriptId,
                    base: mergeBase?.base || null,
                    targetBase: mergeBase?.targetBase,
                    keepTargetOnly,
                    removeTargetOnlyOptions: Array.isArray(removeTargetOnlyOptions) ? removeTargetOnlyOptions.map(String) : [],
                    sourceLibraryKeyIds,
                    keepSameIds: syncSettings.role !== 'off' && syncSettings.keepSameIds,
                    libraryKeyName: (uniqueKey) => savedKeyNames.get(uniqueKey) ?? localKeyNames.get(uniqueKey),
                });
                // A preview lists them (the screen leaves out the options ticked for removal); an import says what it did.
                const unlinkedWarning = dryRun ? null : unlinkedReferencesWarning(plan.unlinkedReferences);
                if (unlinkedWarning) warnings.push(unlinkedWarning);

                // Guard against importing the wrong script: the source must be the one this script was
                // imported from before, or (first import) carry the same title.
                let sourceMismatch: string | undefined;
                const normalizeTitle = (t?: string | null) => `${t || ''}`.trim().toLowerCase();
                if (mergeBase?.origin === 'remote') {
                    // the other editor's records link these two scripts
                } else if (mergeBase?.row && !mergeBase.sameSource) {
                    sourceMismatch = `This script was last imported from a different source script (${mergeBase.row.sourceScriptId}). Importing "${source.title}" (${source.scriptId}) will treat it as a first import.`;
                } else if (!mergeBase?.row && normalizeTitle(source.title) !== normalizeTitle(plan.target.script.title)) {
                    sourceMismatch = `The source script "${source.title}" does not have the same title as this script ("${plan.target.script.title}"). Check the script ID before importing.`;
                }

                if (dryRun) {
                    dataKeysPreview.otherScripts = await previewDataKeyPropagation({
                        keys: dataKeysToSave, excludeScriptIds: [targetScriptId], userId,
                    });
                }

                const preview: ScriptImportPreview = {
                    ...plan.preview,
                    upToDate: plan.preview.upToDate && !dataKeysToSave.length,
                    dataKeys: dataKeysPreview,
                    warnings: Array.from(new Set(warnings)),
                    requiresConfirmation: sourceMismatch && !confirmSourceMismatch ? { sourceMismatch } : null,
                    ...(dryRun && plan.unlinkedReferences.length ? { unlinkedReferences: plan.unlinkedReferences } : {}),
                };

                if (dryRun) {
                    // The imported script's own NUID Search fields, as the merge leaves them: a publish checks them too.
                    const ownBlockers = await previewNuidPublishBlockers({
                        scriptRecords: [{
                            scriptId: targetScriptId,
                            scriptTitle: plan.after.script.title,
                            nuidSearchFields: (Array.isArray(plan.after.script.nuidSearchFields) ? plan.after.script.nuidSearchFields : []) as ScriptField[],
                            nuidSearchEnabled: !!plan.after.script.nuidSearchEnabled,
                            followsIncomingKeys: true,
                        }],
                        incomingKeys: dataKeysToSave as any[],
                    });
                    if (ownBlockers.length) preview.publishBlockers = ownBlockers;
                    const conditionImpact = await previewImportConditionImpact({
                        scriptId: targetScriptId,
                        before: plan.target,
                        after: plan.after,
                        incomingKeys: dataKeysToSave as any[],
                    });
                    if (conditionImpact) preview.conditionImpact = conditionImpact;
                    return { success: true, info, preview: [preview], warnings: preview.warnings, };
                }

                if (sourceMismatch && !confirmSourceMismatch) {
                    return { success: false, errors: [sourceMismatch], info, preview: [preview], };
                }

                step = 'saving the scripts';
                throwIfImportCancelled();
                await broadcastActionInProgress(BROADCAST_ACTIONS_IN_PROGRESS.saving_scripts, true);
                const saveScriptsStartedAt = Date.now();
                try {
                    const snapshot: ScriptImportSnapshot = {
                        sourceScriptId: source.scriptId,
                        importedAt: new Date().toISOString(),
                        script: scriptImportProps(source),
                        screens: source.screens as any[],
                        diagnoses: source.diagnoses as any[],
                        problems: source.problems as any[],
                        dataKeys: dataKeySnapshots[source.scriptId] || {},
                        idMap: plan.idMap,
                        version: 2,
                    };
                    const saved = await applyMergeImport({
                        plan,
                        targetScriptId,
                        uploadedFiles: importedFiles,
                        snapshot,
                        sourceSiteId: fromRemoteSiteId,
                        sourceSiteLink: siteUrl,
                        sourceFingerprint: sourceFingerprints.get(source.scriptId) || null,
                        userId,
                        saveLibraries,
                    });
                    // Nothing to publish: the published state here already matches, so this is a sync point now.
                    if (!saved.hasDrafts) await recordTargetFingerprints([targetScriptId]);
                    info.scripts = 1;
                    info.screens = saved.screens;
                    info.diagnoses = saved.diagnoses;
                    info.problems = saved.problems;
                    response = { success: true, info, savedScriptIds: [targetScriptId], preview: [preview], };
                    void recomputeScriptsConditionErrors([targetScriptId]);
                } catch (e: any) {
                    logger.error('copyScripts merge ERROR', step, e.message, e?.cause?.message || '');
                    response = { success: false, errors: [importFailure(e)], info, };
                }
                markTiming('merge_import', saveScriptsStartedAt);
                await broadcastActionInProgress(BROADCAST_ACTIONS_IN_PROGRESS.saving_scripts, false);
            } else if (scripts.data.length) {
                if (dryRun) {
                    dataKeysPreview.otherScripts = await previewDataKeyPropagation({
                        keys: dataKeysToSave,
                        // copied over an existing script: that one is replaced by the import itself
                        excludeScriptIds: overWriteScriptWithId ? [overWriteScriptWithId] : [],
                        userId,
                    });
                    const preview: ScriptImportPreview[] = scripts.data.map(s => ({
                        mode: 'new_copy',
                        sourceScript: { scriptId: s.scriptId, title: s.title || '' },
                        targetScript: null,
                        firstImport: true,
                        upToDate: false,
                        screens: { ...EMPTY_ENTITY_COUNTS, added: s.screens.length },
                        diagnoses: { ...EMPTY_ENTITY_COUNTS, added: s.diagnoses.length },
                        problems: { ...EMPTY_ENTITY_COUNTS, added: s.problems.length },
                        options: { added: 0, removedBySource: 0, keptTargetOnly: 0, conflicts: 0 },
                        removedEntities: [],
                        keptEntities: [],
                        changes: [],
                        changesTruncated: 0,
                        dataKeys: dataKeysPreview,
                        warnings: Array.from(new Set(warnings)),
                        requiresConfirmation: null,
                    }));
                    return { success: true, info, preview, warnings, };
                }

                step = 'saving the scripts';
                throwIfImportCancelled();
                await broadcastActionInProgress(BROADCAST_ACTIONS_IN_PROGRESS.saving_scripts, true);

                const saveScriptsStartedAt = Date.now();
                try {
                    response = await db.transaction(async (tx) => {
                        // listening first: a stop also cancels the wait for the database lock
                        return withImportCancellation(tx, async () => {
                            await lockContentWritesInTransaction(tx);
                            const res = await saveScriptsWithItems({
                                client: tx,
                                uploadedFiles: importedFiles,
                                data: scripts.data.map(s => ({
                                    ...(withoutKeys(s, IMPORT_ROW_KEYS) as typeof s),
                                    overWriteScriptWithId,
                                    keepSourceIds: !!fromRemoteSiteId && syncSettings.role !== 'off' && syncSettings.keepSameIds,
                                    draftOrigin: fromRemoteSiteId ? 'import' : 'editor',
                                    hospitalId: undefined!,
                                    hospitalName: undefined!,
                                })),
                            });
                            if (!res.success || res.errors?.length) throw new ImportRolledBack(res);

                            await saveLibraries(tx, res.savedScriptIds || []);

                            // Remember where each new copy came from, so a later import into it can merge (after the libraries:
                            // saving them can still touch the copies, and the record keeps the copies as the import left them).
                            if (fromRemoteSiteId) {
                                for (const [newScriptId, maps] of Object.entries(res.importIdMaps || {})) {
                                    const source = scripts.data.find(s => s.scriptId === maps.sourceScriptId);
                                    if (!source) continue;
                                    await _recordScriptImport({
                                        targetScriptId: newScriptId,
                                        sourceSiteId: fromRemoteSiteId,
                                        sourceSiteLink: siteUrl,
                                        sourceFingerprint: sourceFingerprints.get(source.scriptId) || null,
                                        userId,
                                        hasDrafts: true,
                                        snapshot: {
                                            sourceScriptId: source.scriptId,
                                            importedAt: new Date().toISOString(),
                                            script: scriptImportProps(source),
                                            screens: source.screens as any[],
                                            diagnoses: source.diagnoses as any[],
                                            problems: source.problems as any[],
                                            dataKeys: dataKeySnapshots[source.scriptId] || {},
                                            idMap: { screens: maps.screens, diagnoses: maps.diagnoses, problems: maps.problems },
                                            version: 2,
                                        },
                                        client: tx,
                                    });
                                }
                            }
                            return res;
                        });
                    });
                    void recomputeScriptsConditionErrors(response.savedScriptIds || []);
                } catch (e: any) {
                    logger.error('copyScripts save ERROR', step, e.message, e?.cause?.message || '');
                    response = e instanceof ImportRolledBack
                        ? { ...e.response, errors: (e.response.errors || ['The scripts could not be saved.']).map((err: string) => `The import stopped while ${step}: ${err}`) }
                        : { success: false, errors: [importFailure(e)], info, };
                }
                markTiming('save_scripts_with_items', saveScriptsStartedAt);

                await broadcastActionInProgress(BROADCAST_ACTIONS_IN_PROGRESS.saving_scripts, false);
            }

            if (!response.success || response.errors?.length) {
                return response;
            }

            response.info = { ...response.info, ...libraryInfo, };

            if (warnings.length) response.warnings = Array.from(new Set([...(response.warnings || []), ...warnings]));
            return null;
        };

        const describeImport = () => {
            const titles = scripts.data.map(item => item.title).filter(Boolean);
            const what = titles.length === 1 ? `“${titles[0]}”` : titles.length ? `${titles.length} scripts` : 'scripts';
            const who = session.user?.displayName || session.user?.email || 'someone';
            return `${fromRemoteSiteId ? `an import of ${what} from ${siteName}` : `a copy of ${what}`} by ${who}`;
        };

        const early = dryRun ? await runLocally() : await withContentWriteLock({
            label: describeImport(),
            maxWaitMs: IMPORT_WRITE_WAIT_MS,
            // an import stopped by its watchdog stops waiting too
            signal: currentImportSignal(),
            onWait: () => {
                step = 'waiting for another change on this editor to finish';
                void broadcastActionInProgress(BROADCAST_ACTIONS_IN_PROGRESS.waiting_for_other_changes, true);
            },
        }, async () => {
            void broadcastActionInProgress(BROADCAST_ACTIONS_IN_PROGRESS.waiting_for_other_changes, false);
            return runLocally();
        });
        if (early) return early;

        if (
            fromRemoteSiteId &&
            response.success &&
            !response.errors?.length &&
            response.savedScriptIds?.length
        ) {
            const policyStartedAt = Date.now();
            const editorInfoRes = await _getEditorInfo();
            markTiming('load_integrity_policy', policyStartedAt);
            if (editorInfoRes.errors?.length) {
                response.warnings = [
                    ...(response.warnings || []),
                    ...editorInfoRes.errors.map((error) => `Imported successfully, but integrity review could not be prepared: ${error}`),
                ];
                return response;
            }
            const integrityPolicy = getIntegrityPolicyState(editorInfoRes.data).policy;
            if (integrityPolicy.triggerSources.imports && integrityPolicy.enforcementMode !== "off") {
                const importReviewStartedAt = Date.now();
                const integrityReviewScriptIds = Array.from(new Set([
                    ...(response.savedScriptIds || []),
                    ...importedDataKeyAffectedScriptIds,
                ]));

                const [importedScriptsRes, currentDataKeysRes] = await Promise.all([
                    getScriptsWithItems({
                        scriptsIds: integrityReviewScriptIds,
                        returnDraftsIfExist: true,
                    }),
                    _getDataKeys(),
                ]);

                const importErrors = [
                    ...(importedScriptsRes.errors || []),
                    ...(currentDataKeysRes.errors || []),
                ];

                if (importErrors.length) {
                    response.warnings = [
                        ...(response.warnings || []),
                        ...importErrors.map((error) => `Imported successfully, but integrity review could not be prepared: ${error}`),
                    ];
                    return response;
                }

                const importedScripts = importedScriptsRes.data;
                const directlyImportedScripts = importedScripts.filter((script) => response.savedScriptIds?.includes(script.scriptId));
                const importedDataKeyIds = currentDataKeysRes.data
                    .filter((dataKey) => dataKeysToSave.some((savedKey) => savedKey.uniqueKey === dataKey.uniqueKey))
                    .map((dataKey) => dataKey.uuid)
                    .filter((value): value is string => !!value);

                const importSnapshot = await createIntegrityImportSnapshot({
                    actorUserId: userId || null,
                    policy: integrityPolicy,
                    sourceType: "script_import",
                    sourceLabel: directlyImportedScripts.length === 1
                        ? directlyImportedScripts[0]?.title || directlyImportedScripts[0]?.printTitle || "Imported script"
                        : `${directlyImportedScripts.length || response.savedScriptIds?.length || 0} imported scripts`,
                    importedScriptIds: integrityReviewScriptIds,
                    importedDataKeyIds,
                    metadata: {
                        fromRemoteSiteId,
                        overwriteDataKeys: !!overwriteDataKeys,
                        overwriteDrugsLibraryItems: !!overwriteDrugsLibraryItems,
                        overWriteScriptWithId: overWriteScriptWithId || null,
                    },
                    dataKeys: currentDataKeysRes.data,
                    screens: importedScripts.flatMap((script) => script.screens || []),
                    diagnoses: importedScripts.flatMap((script) => script.diagnoses || []),
                    problems: importedScripts.flatMap((script) => script.problems || []),
                    scripts: importedScripts.map((script) => ({
                        scriptId: script.scriptId,
                        title: script.title,
                        nuidSearchFields: script.nuidSearchFields || [],
                    })),
                });

                response.integrityImportReview = {
                    snapshotId: importSnapshot.snapshotId,
                    totalBlockingIssues: importSnapshot.snapshot.totalBlockingIssues,
                    totalScripts: importSnapshot.snapshot.totalScripts,
                    requiresAcceptance: !!importSnapshot.snapshotId,
                    details: importSnapshot.reviewDetails,
                };
                markTiming('build_integrity_import_review', importReviewStartedAt);
            }
        }

        if (broadcastAction && !response?.errors?.length) socket.emit('data_changed', 'copy_scripts');

        logger.log('copyScripts TIMINGS', JSON.stringify({
            fromRemoteSiteId: !!fromRemoteSiteId,
            overwriteDataKeys: !!overwriteDataKeys,
            overwriteDrugsLibraryItems: !!overwriteDrugsLibraryItems,
            overWriteScriptWithId: !!overWriteScriptWithId,
            mergeImport: isMergeImport,
            scriptsRequested: scriptsIds.length,
            savedScriptIds: response.savedScriptIds?.length || 0,
            totalMs: Date.now() - startedAt,
            timings,
        }));

        return response;
    } catch (e: any) {
        logger.error('copyScripts ERROR', step, e.response?.data?.errors?.join(', ') || e.message, e?.cause?.message || '');
        return { errors: [importFailure(e)], success: false, info, };
    }
}

export async function copyScreens(params?: {
    screensIds?: string[];
    fromScriptsIds?: string[];
    toScriptsIds?: string[];
    confirmCopyAll?: boolean;
    broadcastAction?: boolean;
}): Promise<{ success: boolean; errors?: string[]; copied: number; }> {
    let copied = 0;
    const {
        screensIds = [],
        fromScriptsIds = [],
        toScriptsIds = [],
        confirmCopyAll,
        broadcastAction,
    } = { ...params };

    try {
        const errors: string[] = [];

        const shouldConfirmCopyingAll = !fromScriptsIds.length && !screensIds.length;

        if (shouldConfirmCopyingAll && !confirmCopyAll) throw new Error('You&apos;re about to copy all the screens, please confirm this action!');

        const screens = await queries._getScreens({ scriptsIds: fromScriptsIds, screensIds, returnDraftsIfExist: true, });
        if (screens.errors?.length) throw new Error(screens.errors.join(', '));

        if (!toScriptsIds.length) {
            const screensGroupedByScriptId = screens.data.reduce((acc, s) => ({
                ...acc,
                [s.scriptId]: [...(acc[s.scriptId] || []), s],
            }), {} as { [key: string]: typeof screens.data; })

            for (const scriptId of Object.keys(screensGroupedByScriptId)) {
                const res = await saveScriptScreens({ scriptId, screens: screensGroupedByScriptId[scriptId], });
                res.errors?.forEach(e => errors.push(e));
                if (errors.length) continue;
                copied += res.saved;
            }
        } else {
            for (const scriptId of toScriptsIds) {
                const res = await saveScriptScreens({ scriptId, screens: screens.data, });
                res.errors?.forEach(e => errors.push(e));
                if (errors.length) continue;
                copied++;
            }
        }

        if (broadcastAction && !errors.length) socket.emit('data_changed', 'copy_scripts');

        return {
            copied,
            success: !errors.length,
            errors: errors.length ? errors : undefined,
        };
    } catch (e: any) {
        logger.error('copyScreens ERROR', e.message);
        return { errors: [describeError(e)], success: false, copied, };
    }
}

export async function copyDiagnoses(params?: {
    diagnosesIds?: string[];
    fromScriptsIds?: string[];
    toScriptsIds?: string[];
    confirmCopyAll?: boolean;
    broadcastAction?: boolean;
}): Promise<{ success: boolean; errors?: string[]; copied: number; }> {
    let copied = 0;
    const {
        diagnosesIds = [],
        fromScriptsIds = [],
        toScriptsIds = [],
        confirmCopyAll,
        broadcastAction,
    } = { ...params };

    try {
        const errors: string[] = [];

        const shouldConfirmCopyingAll = !fromScriptsIds.length && !diagnosesIds.length;

        if (shouldConfirmCopyingAll && !confirmCopyAll) throw new Error('You&apos;re about to copy all the diagnoses, please confirm this action!');

        const diagnoses = await queries._getDiagnoses({ scriptsIds: fromScriptsIds, diagnosesIds, returnDraftsIfExist: true, });
        if (diagnoses.errors?.length) throw new Error(diagnoses.errors.join(', '));

        if (!toScriptsIds.length) {
            const diagnosesGroupedByScriptId = diagnoses.data.reduce((acc, s) => ({
                ...acc,
                [s.scriptId]: [...(acc[s.scriptId] || []), s],
            }), {} as { [key: string]: typeof diagnoses.data; })

            for (const scriptId of Object.keys(diagnosesGroupedByScriptId)) {
                const res = await saveScriptDiagnoses({ scriptId, diagnoses: diagnosesGroupedByScriptId[scriptId], });
                res.errors?.forEach(e => errors.push(e));
                if (errors.length) continue;
                copied += res.saved;
            }
        } else {
            for (const scriptId of toScriptsIds) {
                const res = await saveScriptDiagnoses({ scriptId, diagnoses: diagnoses.data, });
                res.errors?.forEach(e => errors.push(e));
                if (errors.length) continue;
                copied++;
            }
        }

        if (broadcastAction && !errors.length) socket.emit('data_changed', 'copy_scripts');

        return {
            copied,
            success: !errors.length,
            errors: errors.length ? errors : undefined,
        };
    } catch (e: any) {
        logger.error('copyDiagnoses ERROR', e.message);
        return { errors: [describeError(e)], success: false, copied, };
    }
}

export async function copyProblems(params?: {
    problemsIds?: string[];
    fromScriptsIds?: string[];
    toScriptsIds?: string[];
    confirmCopyAll?: boolean;
    broadcastAction?: boolean;
}): Promise<{ success: boolean; errors?: string[]; copied: number; }> {
    let copied = 0;
    const {
        problemsIds = [],
        fromScriptsIds = [],
        toScriptsIds = [],
        confirmCopyAll,
        broadcastAction,
    } = { ...params };

    try {
        const errors: string[] = [];

        const shouldConfirmCopyingAll = !fromScriptsIds.length && !problemsIds.length;

        if (shouldConfirmCopyingAll && !confirmCopyAll) throw new Error('You&apos;re about to copy all the problems, please confirm this action!');

        const problems = await queries._getProblems({ scriptsIds: fromScriptsIds, problemsIds, returnDraftsIfExist: true, });
        if (problems.errors?.length) throw new Error(problems.errors.join(', '));

        if (!toScriptsIds.length) {
            const problemsGroupedByScriptId = problems.data.reduce((acc, s) => ({
                ...acc,
                [s.scriptId]: [...(acc[s.scriptId] || []), s],
            }), {} as { [key: string]: typeof problems.data; })

            for (const scriptId of Object.keys(problemsGroupedByScriptId)) {
                const res = await saveScriptProblems({ scriptId, problems: problemsGroupedByScriptId[scriptId], });
                res.errors?.forEach(e => errors.push(e));
                if (errors.length) continue;
                copied += res.saved;
            }
        } else {
            for (const scriptId of toScriptsIds) {
                const res = await saveScriptProblems({ scriptId, problems: problems.data, });
                res.errors?.forEach(e => errors.push(e));
                if (errors.length) continue;
                copied++;
            }
        }

        if (broadcastAction && !errors.length) socket.emit('data_changed', 'copy_scripts');

        return {
            copied,
            success: !errors.length,
            errors: errors.length ? errors : undefined,
        };
    } catch (e: any) {
        logger.error('copyProblems ERROR', e.message);
        return { errors: [describeError(e)], success: false, copied, };
    }
}

/* ------------------------------------------------------------------------------------------------ */
/* Import dialog: choosing the source script                                                       */
/* ------------------------------------------------------------------------------------------------ */

export type ImportSourceScript = {
    scriptId: string;
    title: string;
    printTitle: string;
    description: string;
    type: string;
    hospitalName: string;
    /** Scripts on this editor that were imported from it (a later import into them merges). */
    importedInto: { scriptId: string; title: string; }[];
    /** A script with the same id already exists on this editor. */
    existsHere: boolean;
};

export type ImportSourcesResult = {
    scripts: ImportSourceScript[];
    /** For an import into an existing script: where it was imported from last time. */
    lastImport: {
        sourceScriptId: string;
        sourceSiteId: string | null;
        importedAt: string | null;
        syncedAt: string | null;
        pending: boolean;
    } | null;
    /** The title of the script being imported into, on this editor. */
    targetTitle?: string;
    errors?: string[];
};

/**
 * What the import dialog offers as sources: the other editor's published scripts (lean: no screens), with
 * which of them were imported here before, and, for an import into an existing script, its remembered source.
 */
export async function getImportSources({ siteId, targetScriptId }: { siteId: string; targetScriptId?: string | null; }): Promise<ImportSourcesResult> {
    try {
        await isAllowed('import_scripts');
        if (!siteId) throw new Error('Choose the editor to import from.');

        const requestKey = `import-sources-${v4()}`;
        const [remote, record] = await Promise.all([
            loadRemoteScripts({ remoteSiteId: siteId, requestKey, logTime: false, }),
            targetScriptId ? _getScriptImportSource(targetScriptId) : Promise.resolve(null),
        ]);
        if (globalThis.socketEvents) delete globalThis.socketEvents[requestKey];
        if (remote.errors?.length) throw new Error(remote.errors.join(', '));

        const remoteIds = remote.data.map(s => s.scriptId).filter(Boolean);
        const [records, local] = await Promise.all([
            !remoteIds.length ? [] : db.select({
                sourceScriptId: scriptImportSourcesTable.sourceScriptId,
                targetScriptId: scriptImportSourcesTable.targetScriptId,
            }).from(scriptImportSourcesTable).where(and(
                eq(scriptImportSourcesTable.sourceSiteId, siteId),
                inArray(scriptImportSourcesTable.sourceScriptId, remoteIds),
            )),
            queries._getScripts({ returnDraftsIfExist: true, }),
        ]);
        const localById = new Map((local.data || []).map(s => [s.scriptId, s]));

        const scripts: ImportSourceScript[] = remote.data
            .map(s => ({
                scriptId: s.scriptId,
                title: s.title || '',
                printTitle: s.printTitle || '',
                description: s.description || '',
                type: s.type || '',
                hospitalName: (s as any).hospitalName || '',
                importedInto: records
                    .filter(r => r.sourceScriptId === s.scriptId && localById.has(r.targetScriptId))
                    .map(r => ({ scriptId: r.targetScriptId, title: localById.get(r.targetScriptId)?.title || '' })),
                existsHere: localById.has(s.scriptId),
            }))
            .sort((a, b) => a.title.localeCompare(b.title));

        const base = record?.pendingSnapshot || record?.baseSnapshot || null;
        return {
            targetTitle: targetScriptId ? (localById.get(targetScriptId)?.title || '') : undefined,
            scripts,
            lastImport: !record ? null : {
                sourceScriptId: record.sourceScriptId,
                sourceSiteId: record.sourceSiteId || null,
                importedAt: base?.importedAt || null,
                syncedAt: record.syncedAt ? new Date(record.syncedAt as any).toISOString() : null,
                pending: !!record.pendingSnapshot,
            },
        };
    } catch (e: any) {
        logger.error('getImportSources ERROR', e.message);
        return { scripts: [], lastImport: null, errors: [describeError(e)], };
    }
}
