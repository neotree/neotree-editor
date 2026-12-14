import { and, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';

import logger from '@/lib/logger';
import socket from '@/lib/socket';
import db from '@/databases/pg/drizzle';
import type { DbOrTransaction } from '@/databases/pg/db-client';
import { dataKeys as dataKeysTable, dataKeysDrafts as dataKeysDraftsTable, diagnoses, diagnosesDrafts, problems, problemsDrafts, screens, screensDrafts, scripts as scriptsTable, scriptsDrafts as scriptsDraftsTable } from '@/databases/pg/schema';
import { _getScreens, _getDiagnoses, _getProblems } from '@/databases/queries/scripts';
import { _saveScreens, _saveDiagnoses, _saveProblems, _saveScripts } from '@/databases/mutations/scripts';
import { DataKey, _getDataKeys } from "@/databases/queries/data-keys";
import { applyLibraryKeyToNuidField, getNuidFieldTypeForDataKey, isNuidFieldUnlinked, relinkNuidSearchFields, type NuidLibraryKeyFull } from "@/lib/nuid-search/fields";
import type { ScriptField } from "@/types";
import {
    shouldSyncFieldOwnedOptions,
    shouldSyncScreenOwnedOptions,
    syncDiagnosisReference,
    dropRelinkCollisions,
    syncFieldReference,
    syncNuidSearchFieldReference,
    syncKeyOnlyReference,
    syncScreenEntityReference,
    syncScreenReference,
} from './_update_data_keys_refs.helpers';
import { escapeLikePattern } from '@/lib/sql-like';
import { ImportCancelledError, throwIfImportCancelled } from '@/lib/server/import-cancellation';

export type UpdateDataKeysRefsParams = {
    broadcastAction?: boolean;
    dataKeys: DataKey[];
    dryRun?: boolean;
    userId?: string;
    draftOrigin?: "data_key_sync" | "import";
    matchUniqueKeysByDataKey?: Record<string, string[]>;
    // Delete-replace uses alias-only matching so existing replacement usages are not rewritten unnecessarily.
    includePrimaryUniqueKeys?: boolean;
    /**
     * Per-script delete granularity: references to these alias uniqueKeys are
     * NOT rewritten inside the listed scripts — the delete flow's strip step
     * removes them there instead.
     */
    excludeScriptIdsByAlias?: Record<string, string[]>;
    /**
     * Include-list counterpart for "selected scripts only": references to these
     * alias uniqueKeys are rewritten ONLY inside the listed scripts (an empty
     * list rewrites nothing). A reference without a known script is skipped.
     */
    onlyScriptIdsByAlias?: Record<string, string[]>;
    forceFullScan?: boolean;
    /**
     * Scripts left exactly as they are, except for confidentiality (which follows the library, so a key made
     * more confidential here protects them too). An import passes the scripts it brings in: they are the
     * source editor's questions as they are there. The source's library often differs from its own
     * questions (a shorter label, a question left optional that its key does not mark, an option code
     * changed on the question only), and the library's values used to be written over them.
     */
    keepAsImportedScriptIds?: string[];
    /**
     * Screens, diagnoses and problems in those scripts that are this editor's own (kept by the import,
     * not taken from the source): they follow the library like any other script.
     */
    followLibraryEntityIds?: string[];
    /** Progress for a long save: finding and loading the scripts, then "done of total" entities updated. */
    onProgress?: (stage: 'finding' | 'loading' | 'updating', done?: number, total?: number) => void;
    client?: DbOrTransaction;
};

type MatchSource = 'uniqueKey';

type UpdateStats = {
    candidateScripts: number;
    fetchedScreens: number;
    fetchedDiagnoses: number;
    fetchedProblems: number;
    fetchedScriptRecords: number;
    updatedScreens: number;
    updatedDiagnoses: number;
    updatedProblems: number;
    updatedScriptRecords: number;
    savedScreens: number;
    savedDiagnoses: number;
    savedProblems: number;
    savedScriptRecords: number;
    chunkRetries: number;
    matchedByUniqueKey: number;
    matchedByLegacyName: number;
    matchedByLegacyLabel: number;
    ambiguousLegacySkips: number;
    /** NUID Search fields with no library key, linked by name on a script this sync rewrites. */
    relinkedNuidFields: number;
};

type AffectedEntity = {
    id: string;
    scriptId: string;
    scriptTitle?: string;
    title: string;
    type: 'screen' | 'diagnosis' | 'problem';
};

type AffectedUsage = {
    id: string;
    kind: 'screen' | 'screen_item' | 'screen_field' | 'screen_field_item' | 'diagnosis' | 'diagnosis_symptom' | 'problem' | 'problem_symptom' | 'script_nuid_search_field';
    title: string;
    location: string;
    scriptId: string;
    scriptTitle?: string;
    screenId?: string;
    diagnosisId?: string;
    problemId?: string;
    screenItemIndex?: number;
    fieldIndex?: number;
    fieldItemIndex?: number;
    diagnosisSymptomIndex?: number;
    problemSymptomIndex?: number;
};

export type UpdateDataKeysRefsResponse = {
    errors?: string[];
    success: boolean;
    info?: UpdateStats;
    preview?: {
        screens: Awaited<ReturnType<typeof _getScreens>>["data"];
        diagnoses: Awaited<ReturnType<typeof _getDiagnoses>>["data"];
        problems: Awaited<ReturnType<typeof _getProblems>>["data"];
        scriptRecords: NuidSearchScriptSource[];
    };
    affected?: {
        scripts: { scriptId: string; scriptTitle?: string; }[];
        screens: AffectedEntity[];
        diagnoses: AffectedEntity[];
        problems: AffectedEntity[];
        usages: AffectedUsage[];
    };
    /**
     * Updated entities whose current version is another user's draft. The sync is written into their
     * draft (so it goes live with their work); the saver is told, because it reaches devices only when
     * that user publishes.
     */
    othersDrafts?: { type: 'screen' | 'diagnosis' | 'problem'; title: string; scriptTitle?: string; ownerId: string | null; }[];
};

// NUID search fields hang off the script record, so they are synced from the scripts
// tables directly rather than through the screen/diagnosis/problem readers.
type NuidSearchScriptSource = {
    scriptId: string;
    scriptTitle?: string;
    nuidSearchFields: ScriptField[];
};

const parsePositiveInt = (value: string | undefined, fallback: number) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    const normalized = Math.floor(parsed);
    return normalized > 0 ? normalized : fallback;
};

const SAVE_CHUNK_SIZE = parsePositiveInt(process.env.DATA_KEYS_REFS_SAVE_CHUNK_SIZE, 50);
// How many keys one candidate query looks for; queries are chunked, never truncated. Every chunk scans the
// tables again, so chunks are large: a pattern is one key, and 1,000 keys cost about a second on a full library.
const LIKE_PATTERN_CHUNK_SIZE = parsePositiveInt(process.env.DATA_KEYS_REFS_LIKE_CHUNK_SIZE, 1000);

/** A chunk whose save reported errors: thrown inside its savepoint so the savepoint is rolled back. */
class ChunkSaveFailed extends Error {
    constructor(public errors: string[]) {
        super(errors.join(', '));
    }
}

function chunkArray<T>(arr: T[], size: number): T[][] {
    if (size <= 0) return [arr];
    const chunks: T[][] = [];
    for (let i = 0; i < arr.length; i += size) {
        chunks.push(arr.slice(i, i + size));
    }
    return chunks;
}

/** Rows whose JSON mentions any of the patterns (see buildKeyIdPatterns): one pass over the text per row. */
/**
 * A data key's option list as a jsonb array. Most keys written before Aug 2026 hold it as a JSON string of
 * the array ("[\"id\", ...]"), which jsonb_exists_any never matches: their NUID dropdowns were never
 * rebuilt when an option key changed, and publishing then refused them as out of date with the library.
 */
function optionsArray(options: SQL): SQL {
    return sql`(case jsonb_typeof(${options})
        when 'array' then ${options}
        when 'string' then (case when left(${options} #>> '{}', 1) = '[' then (${options} #>> '{}')::jsonb else '[]'::jsonb end)
        else '[]'::jsonb end)`;
}

/** A script's NUID Search fields: older rows hold the list as a JSON string. */
function nuidFieldsList(value: unknown): ScriptField[] {
    if (Array.isArray(value)) return value as ScriptField[];
    if (typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }
    return [];
}

function buildLikeClauses(column: SQL, patterns: string[]): SQL | undefined {
    if (!patterns.length) return undefined;
    return sql`lower(${column}::text) like any (array[${sql.join(patterns.map(pattern => sql`${pattern}`), sql`, `)}]::text[])`;
}

/**
 * One pattern per key: the rows whose JSON mentions the key's id anywhere. These queries only pick which
 * scripts to load; the references themselves are matched exactly afterwards, so a wider net is harmless.
 *
 * This used to build four case-insensitive patterns for each of the seven reference properties (28 per
 * key), OR-ed together over the whole JSON of every row: about 1.2 s per key on a full library, so an
 * import saving a few hundred keys spent many minutes here alone (all of it holding the editor's write
 * lock). Every one of those patterns contained the key id, so they found nothing this does not.
 */
function buildKeyIdPatterns(uniqueKeys: string[]) {
    return Array.from(new Set(uniqueKeys
        .map((uniqueKey) => `${uniqueKey || ''}`.trim().toLowerCase())
        .filter(Boolean)))
        .map((uniqueKey) => `%${escapeLikePattern(uniqueKey)}%`);
}

export async function _updateDataKeysRefs({
    dataKeys,
    dryRun = false,
    broadcastAction,
    userId,
    draftOrigin = "data_key_sync",
    matchUniqueKeysByDataKey = {},
    includePrimaryUniqueKeys = true,
    excludeScriptIdsByAlias = {},
    onlyScriptIdsByAlias = {},
    forceFullScan = false,
    keepAsImportedScriptIds = [],
    followLibraryEntityIds = [],
    onProgress,
    client,
}: UpdateDataKeysRefsParams): Promise<UpdateDataKeysRefsResponse> {
    try {
        const executor = client || db;
        const keptAsImported = new Set(keepAsImportedScriptIds.map(id => `${id || ''}`.trim()).filter(Boolean));
        const followingLibrary = new Set(followLibraryEntityIds.map(id => `${id || ''}`.trim()).filter(Boolean));
        /** A screen, diagnosis or problem the import took from the source, in a script kept as imported. */
        const keepsAsImported = (entity?: { scriptId?: string | null; screenId?: string | null; diagnosisId?: string | null; problemId?: string | null } | null) => {
            if (!entity?.scriptId || !keptAsImported.has(`${entity.scriptId}`.trim())) return false;
            const entityId = entity.screenId || entity.diagnosisId || entity.problemId;
            return !(entityId && followingLibrary.has(`${entityId}`.trim()));
        };
        /** In what an import kept as imported (keepAsImportedScriptIds), only confidentiality follows the key. */
        const asImported = <T extends Record<string, any>>(
            synced: { value: T; changed: boolean },
            current: T,
            entity?: Parameters<typeof keepsAsImported>[0],
        ) => {
            if (!keepsAsImported(entity)) return synced;
            const value = { ...current } as Record<string, any>;
            (['confidential', 'confidentialLabelOnly'] as const).forEach(prop => {
                const next = (synced.value as Record<string, any>)[prop];
                if (prop in synced.value && !!next !== !!value[prop]) value[prop] = next;
            });
            return { value: value as T, changed: JSON.stringify(value) !== JSON.stringify(current) };
        };
        /** A key reference followed only outside what is kept as imported. */
        const followed = (dataKey: DataKey | undefined, entity?: Parameters<typeof keepsAsImported>[0]) => (keepsAsImported(entity) ? undefined : dataKey);
        const stats: UpdateStats = {
            candidateScripts: 0,
            fetchedScreens: 0,
            fetchedDiagnoses: 0,
            fetchedProblems: 0,
            fetchedScriptRecords: 0,
            updatedScreens: 0,
            updatedDiagnoses: 0,
            updatedProblems: 0,
            updatedScriptRecords: 0,
            savedScreens: 0,
            savedDiagnoses: 0,
            savedProblems: 0,
            savedScriptRecords: 0,
            chunkRetries: 0,
            matchedByUniqueKey: 0,
            matchedByLegacyName: 0,
            matchedByLegacyLabel: 0,
            ambiguousLegacySkips: 0,
            relinkedNuidFields: 0,
        };

        const byUniqueKey = new Map<string, DataKey>();
        dataKeys.forEach(key => {
            if (key.uniqueKey) byUniqueKey.set(key.uniqueKey, key);
        });

        const changedUniqueKeys = Array.from(new Set(
            dataKeys.flatMap((key) => {
                const currentUniqueKey = `${key.uniqueKey || ''}`.trim();
                const aliases = currentUniqueKey ? (matchUniqueKeysByDataKey[currentUniqueKey] || []) : [];
                return [
                    ...(includePrimaryUniqueKeys ? [currentUniqueKey] : []),
                    ...aliases,
                ].filter(Boolean);
            }),
        ));

        const excludedScriptsByAlias = new Map(Object.entries(excludeScriptIdsByAlias)
            .map(([alias, scriptIds]) => [
                `${alias || ''}`.trim(),
                new Set((scriptIds || []).map((scriptId) => `${scriptId || ''}`.trim()).filter(Boolean)),
            ] as const)
            .filter(([alias, scriptIds]) => !!alias && !!scriptIds.size));

        const onlyScriptsByAlias = new Map(Object.entries(onlyScriptIdsByAlias)
            .map(([alias, scriptIds]) => [
                `${alias || ''}`.trim(),
                new Set((scriptIds || []).map((scriptId) => `${scriptId || ''}`.trim()).filter(Boolean)),
            ] as const)
            .filter(([alias]) => !!alias));

        const getUpdatedDataKey = ({
            uniqueKey,
            scriptId,
        }: {
            uniqueKey?: string | null;
            scriptId?: string | null;
        }): { dataKey?: DataKey; source?: MatchSource } => {
            if (uniqueKey) {
                // Per-script exception: this reference is removed by the strip
                // step instead of being rewritten to the replacement.
                const normalizedScriptId = `${scriptId || ''}`.trim();
                if (normalizedScriptId && excludedScriptsByAlias.get(`${uniqueKey}`.trim())?.has(normalizedScriptId)) {
                    return {};
                }

                const onlyScripts = onlyScriptsByAlias.get(`${uniqueKey}`.trim());
                if (onlyScripts && !onlyScripts.has(normalizedScriptId)) return {};

                if (includePrimaryUniqueKeys) {
                    const keyById = byUniqueKey.get(uniqueKey);
                    if (keyById) return { dataKey: keyById, source: 'uniqueKey' };
                }

                for (const [currentUniqueKey, aliases] of Object.entries(matchUniqueKeysByDataKey)) {
                    if (!aliases.includes(uniqueKey)) continue;
                    const aliasedDataKey = byUniqueKey.get(currentUniqueKey);
                    if (aliasedDataKey) return { dataKey: aliasedDataKey, source: 'uniqueKey' };
                }
            }

            return {};
        };

        const trackMatchSource = (source?: MatchSource) => {
            if (source === 'uniqueKey') stats.matchedByUniqueKey++;
        };

        const usagesMap = new Map<string, AffectedUsage>();
        const warningOnlyScreensMap = new Map<string, AffectedEntity>();
        const addUsage = (usage: AffectedUsage) => {
            const dedupeKey = [
                usage.kind,
                usage.scriptId,
                usage.screenId || '',
                usage.diagnosisId || '',
                usage.id,
                usage.title,
            ].join('|');
            usagesMap.set(dedupeKey, usage);
        };
        const addWarningOnlyScreen = (screen: {
            screenId: string;
            scriptId: string;
            scriptTitle?: string | null;
            title?: string | null;
            label?: string | null;
            refId?: string | null;
        }) => {
            if (!screen.screenId || !screen.scriptId) return;
            warningOnlyScreensMap.set(screen.screenId, {
                id: screen.screenId,
                scriptId: screen.scriptId,
                scriptTitle: screen.scriptTitle || undefined,
                title: screen.title || screen.label || screen.refId || screen.screenId,
                type: 'screen',
            });
        };

        // NUID Search dropdowns hold their options as text ("value,label" per line),
        // not as references to the option keys, so nothing below would notice an
        // option key changing. Their parent keys are found here, and every NUID
        // dropdown on one of them has its options rebuilt from the library.
        const changedKeyIds = Array.from(new Set(
            dataKeys.flatMap((key) => [key.uniqueKey, key.uuid]).map((id) => `${id || ''}`.trim()).filter(Boolean),
        ));
        const nuidParentUniqueKeys = new Set<string>(changedUniqueKeys);
        if (changedKeyIds.length) {
            const idList = sql.join(changedKeyIds.map((id) => sql`${id}`), sql`, `);
            const [publishedParents, draftParents] = await Promise.all([
                executor
                    .select({ uniqueKey: dataKeysTable.uniqueKey })
                    .from(dataKeysTable)
                    .where(and(
                        isNull(dataKeysTable.deletedAt),
                        sql`jsonb_exists_any(${optionsArray(sql`${dataKeysTable.options}`)}, array[${idList}]::text[])`,
                    )),
                executor
                    .select({ uniqueKey: dataKeysDraftsTable.uniqueKey })
                    .from(dataKeysDraftsTable)
                    .where(sql`jsonb_exists_any(${optionsArray(sql`${dataKeysDraftsTable.data}->'options'`)}, array[${idList}]::text[])`),
            ]);
            [...publishedParents, ...draftParents].forEach((row) => {
                if (row.uniqueKey) nuidParentUniqueKeys.add(`${row.uniqueKey}`);
            });
        }
        const nuidScriptLikePatterns = buildKeyIdPatterns(Array.from(nuidParentUniqueKeys));

        // Any reference property (keyId, refKeyId, min/max date and time keys, refIdDataKey) holds the key's
        // id, so looking for the id finds them all.
        const likePatterns = buildKeyIdPatterns(changedUniqueKeys);
        // Chunked so every key is covered no matter how many are updated at once;
        // truncating the pattern list would silently skip references.
        const likePatternChunks = chunkArray(likePatterns, LIKE_PATTERN_CHUNK_SIZE);
        onProgress?.('finding');

        const candidateScripts = new Set<string>();
        const addCandidate = (row: { scriptId?: string | null; scriptDraftId?: string | null }) => {
            if (row.scriptId) candidateScripts.add(row.scriptId);
            if (row.scriptDraftId) candidateScripts.add(row.scriptDraftId);
        };

        // These queries are all independent (they're merged into the same Set
        // afterward, and Set merge order doesn't matter), so run them
        // concurrently instead of one at a time.
        if (changedUniqueKeys.length) {
            const publishedCandidates = await Promise.all([
                executor
                    .select({ scriptId: screens.scriptId })
                    .from(screens)
                    .where(and(
                        isNull(screens.deletedAt),
                        or(
                            inArray(screens.keyId, changedUniqueKeys),
                            inArray(screens.refIdDataKey, changedUniqueKeys),
                        ),
                    )),
                executor
                    .select({ scriptId: diagnoses.scriptId })
                    .from(diagnoses)
                    .where(and(
                        isNull(diagnoses.deletedAt),
                        inArray(diagnoses.keyId, changedUniqueKeys),
                    )),
                executor
                    .select({ scriptId: problems.scriptId })
                    .from(problems)
                    .where(and(
                        isNull(problems.deletedAt),
                        inArray(problems.keyId, changedUniqueKeys),
                    )),
            ]);

            publishedCandidates.forEach(rows => rows.forEach(addCandidate));
        }

        for (const patternChunk of likePatternChunks) {
            throwIfImportCancelled();
            const chunkCandidates = await Promise.all([
                executor
                    .select({ scriptId: screens.scriptId })
                    .from(screens)
                    .where(and(
                        isNull(screens.deletedAt),
                        or(
                            buildLikeClauses(sql`${screens.fields}`, patternChunk),
                            buildLikeClauses(sql`${screens.items}`, patternChunk),
                        ),
                    )),
                executor
                    .select({ scriptId: diagnoses.scriptId })
                    .from(diagnoses)
                    .where(and(
                        isNull(diagnoses.deletedAt),
                        buildLikeClauses(sql`${diagnoses.symptoms}`, patternChunk),
                    )),
                executor
                    .select({ scriptId: problems.scriptId })
                    .from(problems)
                    .where(and(
                        isNull(problems.deletedAt),
                        buildLikeClauses(sql`${problems.symptoms}`, patternChunk),
                    )),
                executor
                    .select({ scriptId: scriptsTable.scriptId })
                    .from(scriptsTable)
                    .where(and(
                        isNull(scriptsTable.deletedAt),
                        buildLikeClauses(sql`${scriptsTable.nuidSearchFields}`, patternChunk),
                    )),
                executor
                    .select({
                        scriptDraftId: scriptsDraftsTable.scriptDraftId,
                        scriptId: scriptsDraftsTable.scriptId,
                    })
                    .from(scriptsDraftsTable)
                    .where(buildLikeClauses(sql`${scriptsDraftsTable.data}`, patternChunk)),
                executor
                    .select({
                        scriptId: screensDrafts.scriptId,
                        scriptDraftId: screensDrafts.scriptDraftId,
                    })
                    .from(screensDrafts)
                    .where(buildLikeClauses(sql`${screensDrafts.data}`, patternChunk)),
                executor
                    .select({
                        scriptId: diagnosesDrafts.scriptId,
                        scriptDraftId: diagnosesDrafts.scriptDraftId,
                    })
                    .from(diagnosesDrafts)
                    .where(buildLikeClauses(sql`${diagnosesDrafts.data}`, patternChunk)),
                executor
                    .select({
                        scriptId: problemsDrafts.scriptId,
                        scriptDraftId: problemsDrafts.scriptDraftId,
                    })
                    .from(problemsDrafts)
                    .where(buildLikeClauses(sql`${problemsDrafts.data}`, patternChunk)),
            ]);

            chunkCandidates.forEach(rows => rows.forEach(addCandidate));
        }

        // Scripts whose NUID dropdowns sit on a parent of a changed key (their options are rebuilt below).
        const searchedPatterns = new Set(likePatterns);
        const nuidOnlyPatterns = nuidScriptLikePatterns.filter((pattern) => !searchedPatterns.has(pattern));
        for (const patternChunk of chunkArray(nuidOnlyPatterns, LIKE_PATTERN_CHUNK_SIZE)) {
            const chunkCandidates = await Promise.all([
                executor
                    .select({ scriptId: scriptsTable.scriptId })
                    .from(scriptsTable)
                    .where(and(
                        isNull(scriptsTable.deletedAt),
                        buildLikeClauses(sql`${scriptsTable.nuidSearchFields}`, patternChunk),
                    )),
                executor
                    .select({
                        scriptDraftId: scriptsDraftsTable.scriptDraftId,
                        scriptId: scriptsDraftsTable.scriptId,
                    })
                    .from(scriptsDraftsTable)
                    .where(buildLikeClauses(sql`${scriptsDraftsTable.data}`, patternChunk)),
            ]);

            chunkCandidates.forEach(rows => rows.forEach(addCandidate));
        }

        stats.candidateScripts = candidateScripts.size;

        const useFullScan = forceFullScan;

        if (!candidateScripts.size && !useFullScan) {
            return {
                success: true,
                info: stats,
                affected: {
                    scripts: [],
                    screens: [],
                    diagnoses: [],
                    problems: [],
                    usages: [],
                },
            };
        }

        const scriptsIds = useFullScan ? undefined : Array.from(candidateScripts);
        onProgress?.('loading', 0, candidateScripts.size);
        const [
            { data: screensArr, errors: screensGetErrors },
            { data: diagnosesArr, errors: diagnosesGetErrors },
            { data: problemsArr, errors: problemsGetErrors },
        ] = await Promise.all([
            _getScreens({ ...(scriptsIds?.length ? { scriptsIds } : {}), client: executor }),
            _getDiagnoses({ ...(scriptsIds?.length ? { scriptsIds } : {}), client: executor }),
            _getProblems({ ...(scriptsIds?.length ? { scriptsIds } : {}), client: executor }),
        ]);

        const prefetchErrors = [
            ...(screensGetErrors || []),
            ...(diagnosesGetErrors || []),
            ...(problemsGetErrors || []),
        ];
        if (prefetchErrors.length) {
            return { success: false, errors: prefetchErrors, info: stats };
        }

        const [scriptDraftRows, publishedScriptRows] = await Promise.all([
            executor.query.scriptsDrafts.findMany({
                where: scriptsIds?.length
                    ? or(
                        inArray(scriptsDraftsTable.scriptDraftId, scriptsIds),
                        inArray(scriptsDraftsTable.scriptId, scriptsIds),
                    )
                    : undefined,
            }),
            executor.query.scripts.findMany({
                where: and(
                    isNull(scriptsTable.deletedAt),
                    scriptsIds?.length ? inArray(scriptsTable.scriptId, scriptsIds) : undefined,
                ),
            }),
        ]);
        const scriptDraftIds = new Set(scriptDraftRows.map(row => row.scriptDraftId).filter(Boolean));

        const scriptRecords: NuidSearchScriptSource[] = [
            ...scriptDraftRows.map(row => ({
                scriptId: row.scriptDraftId,
                scriptTitle: row.data?.title || undefined,
                nuidSearchFields: nuidFieldsList(row.data?.nuidSearchFields),
            })),
            ...publishedScriptRows
                .filter(row => !scriptDraftIds.has(row.scriptId))
                .map(row => ({
                    scriptId: row.scriptId,
                    scriptTitle: row.title || undefined,
                    nuidSearchFields: nuidFieldsList(row.nuidSearchFields),
                })),
        ].filter(record => record.scriptId && record.nuidSearchFields.length);

        // The current library (drafts included) for the NUID dropdowns being rebuilt,
        // indexed by both ids an option list may use.
        const nuidLibraryIndex = new Map<string, DataKey>();
        // Every NUID field on a changed key follows it: type, options and the rest.
        const nuidDropdownsToRebuild = scriptRecords
            .flatMap((record) => record.nuidSearchFields)
            .filter((f) => f?.keyId && nuidParentUniqueKeys.has(`${f.keyId}`));
        const nuidParentKeyIds = Array.from(new Set([
            ...nuidDropdownsToRebuild.map((f) => `${f.keyId}`),
            // A dropdown re-pointed at one of these keys (a merge: matched by alias)
            // takes that key's options, so these keys are loaded too.
            ...(nuidDropdownsToRebuild.length
                ? dataKeys.map((key) => `${key.uniqueKey || ''}`.trim()).filter(Boolean)
                : []),
        ]));
        if (nuidParentKeyIds.length) {
            const parentsRes = await _getDataKeys({ uniqueKeys: nuidParentKeyIds, client: executor });
            const optionIds = Array.from(new Set((parentsRes.data || []).flatMap((k) => k.options || []).map((id) => `${id}`)));
            const [optionsByUniqueKey, optionsByUuid] = optionIds.length
                ? await Promise.all([
                    _getDataKeys({ uniqueKeys: optionIds, client: executor }),
                    _getDataKeys({ dataKeysIds: optionIds, client: executor }),
                ])
                : [{ data: [] as DataKey[] }, { data: [] as DataKey[] }];
            const libraryErrors = [
                ...(parentsRes.errors || []),
                ...((optionsByUniqueKey as { errors?: string[] }).errors || []),
                ...((optionsByUuid as { errors?: string[] }).errors || []),
            ];
            if (libraryErrors.length) return { success: false, errors: libraryErrors, info: stats };
            [...(parentsRes.data || []), ...(optionsByUniqueKey.data || []), ...(optionsByUuid.data || [])].forEach((k) => {
                if (k.uniqueKey) nuidLibraryIndex.set(`${k.uniqueKey}`, k);
                if (k.uuid) nuidLibraryIndex.set(`${k.uuid}`, k);
            });
        }
        // A dry run has not saved the keys yet: they are the library as it will be (a new key included).
        if (dryRun) {
            dataKeys.forEach((k) => {
                if (k?.uniqueKey) nuidLibraryIndex.set(`${k.uniqueKey}`, k as DataKey);
                if (k?.uuid) nuidLibraryIndex.set(`${k.uuid}`, k as DataKey);
            });
        }
        const getNuidLibraryKey = (id: string) => nuidLibraryIndex.get(id) as NuidLibraryKeyFull | undefined;

        onProgress?.('loading', candidateScripts.size, candidateScripts.size);
        stats.fetchedScreens = screensArr.length;
        stats.fetchedDiagnoses = diagnosesArr.length;
        stats.fetchedProblems = problemsArr.length;
        stats.fetchedScriptRecords = scriptRecords.length;

        let screensUpdatedData: typeof screensArr = screensArr.map(s => {
            const { dataKey: refIdDataKey, source: refMatchSource } = getUpdatedDataKey({
                uniqueKey: s.refIdDataKey || s.refId,
                scriptId: s.scriptId,
            });
            trackMatchSource(refMatchSource);
            const { dataKey: screenDataKey, source: screenMatchSource } = getUpdatedDataKey({
                uniqueKey: s.keyId,
                scriptId: s.scriptId,
            });
            trackMatchSource(screenMatchSource);

            if (screenDataKey) {
                addUsage({
                    id: s.screenId,
                    kind: 'screen',
                    title: s.title || s.label || s.refId || s.screenId,
                    location: 'Screen',
                    scriptId: s.scriptId,
                    scriptTitle: s.scriptTitle || undefined,
                    screenId: s.screenId,
                });
            }

            // Only entities that actually change are saved. Saving every entity that merely references a
            // changed key created a draft (owned by whoever saved the key) in every script that uses it.
            let updated = false;
            const screenOptionUniqueKeys = new Set((screenDataKey?.options || []).filter(Boolean));
            const shouldSyncScreenOptions = shouldSyncScreenOwnedOptions({
                screenType: s.type,
                dataKey: screenDataKey,
                currentItemsCount: (s.items || []).length,
            });

            const relinkedItems = new Set<number>();
            const items = dropRelinkCollisions(`${s.type || ''}`.trim().toLowerCase() === 'progress'
                ? (s.items || [])
                : (s.items || []).map((item, itemIndex) => {
                    const { dataKey: itemDataKey, source: itemMatchSource } = getUpdatedDataKey({
                        uniqueKey: item.keyId,
                        scriptId: s.scriptId,
                    });
                    trackMatchSource(itemMatchSource);

                    if (itemDataKey) {
                        if (!keepsAsImported(s)) relinkedItems.add(itemIndex);
                        addUsage({
                            id: item.itemId || `${s.screenId}:item:${itemIndex}`,
                            kind: 'screen_item',
                            title: item.label || item.key || item.id || `${itemIndex + 1}`,
                            location: s.title || s.label || s.refId || s.screenId,
                            scriptId: s.scriptId,
                            scriptTitle: s.scriptTitle || undefined,
                            screenId: s.screenId,
                            screenItemIndex: itemIndex,
                        });
                    }
                    if (shouldSyncScreenOptions) {
                        const keyId = `${item.keyId || ''}`.trim();
                        if (keyId && !screenOptionUniqueKeys.has(keyId)) {
                            addUsage({
                                id: item.itemId || `${s.screenId}:item:${itemIndex}`,
                                kind: 'screen_item',
                                title: item.label || item.key || item.id || `${itemIndex + 1}`,
                                location: s.title || s.label || s.refId || s.screenId,
                                scriptId: s.scriptId,
                                scriptTitle: s.scriptTitle || undefined,
                                screenId: s.screenId,
                                screenItemIndex: itemIndex,
                            });
                        }
                    }
                    const syncedItem = asImported(syncScreenReference(item, itemDataKey), item, s);
                    if (syncedItem.changed) {
                        updated = true;
                    }
                    return {
                        ...item,
                        ...syncedItem.value,
                    };
                }), relinkedItems);
            // relinked items that collided with a sibling were dropped
            if (items.length !== (s.items || []).length) updated = true;
            if (shouldSyncScreenOptions && (items || []).some((item) => {
                const keyId = `${item.keyId || ''}`.trim();
                return !!keyId && !screenOptionUniqueKeys.has(keyId);
            })) {
                addWarningOnlyScreen(s);
            }

            const fields = (s.fields || []).map((field, fieldIndex) => {
                const { dataKey: fieldDataKey, source: fieldMatchSource } = getUpdatedDataKey({
                    uniqueKey: field.keyId,
                    scriptId: s.scriptId,
                });
                trackMatchSource(fieldMatchSource);

                const { dataKey: refKeyDataKey, source: refKeyMatchSource } = getUpdatedDataKey({
                    uniqueKey: field.refKeyId,
                    scriptId: s.scriptId,
                });
                trackMatchSource(refKeyMatchSource);

                const { dataKey: minDateKeyDataKey, source: minDateMatchSource } = getUpdatedDataKey({
                    uniqueKey: field.minDateKeyId,
                    scriptId: s.scriptId,
                });
                trackMatchSource(minDateMatchSource);

                const { dataKey: maxDateKeyDataKey, source: maxDateMatchSource } = getUpdatedDataKey({
                    uniqueKey: field.maxDateKeyId,
                    scriptId: s.scriptId,
                });
                trackMatchSource(maxDateMatchSource);

                const { dataKey: minTimeKeyDataKey, source: minTimeMatchSource } = getUpdatedDataKey({
                    uniqueKey: field.minTimeKeyId,
                    scriptId: s.scriptId,
                });
                trackMatchSource(minTimeMatchSource);

                const { dataKey: maxTimeKeyDataKey, source: maxTimeMatchSource } = getUpdatedDataKey({
                    uniqueKey: field.maxTimeKeyId,
                    scriptId: s.scriptId,
                });
                trackMatchSource(maxTimeMatchSource);

                if (fieldDataKey) {
                    addUsage({
                        id: field.fieldId || `${s.screenId}:field:${fieldIndex}`,
                        kind: 'screen_field',
                        title: field.label || field.key || `${fieldIndex + 1}`,
                        location: s.title || s.label || s.refId || s.screenId,
                        scriptId: s.scriptId,
                        scriptTitle: s.scriptTitle || undefined,
                        screenId: s.screenId,
                        fieldIndex,
                    });
                }

                const fieldOptionUniqueKeys = new Set((fieldDataKey?.options || []).filter(Boolean));
                const relinkedFieldItems = new Set<number>();
                const fieldItems = dropRelinkCollisions((field.items || []).map((item, fieldItemIndex) => {
                    const { dataKey: fieldItemDataKey, source: fieldItemMatchSource } = getUpdatedDataKey({
                        uniqueKey: item.keyId,
                        scriptId: s.scriptId,
                    });
                    trackMatchSource(fieldItemMatchSource);

                    if (fieldItemDataKey) {
                        if (!keepsAsImported(s)) relinkedFieldItems.add(fieldItemIndex);
                        addUsage({
                            id: item.itemId || `${s.screenId}:field:${field.fieldId || fieldIndex}:item:${fieldItemIndex}`,
                            kind: 'screen_field_item',
                            title: `${item.label || item.value || (fieldItemIndex + 1)}`,
                            location: `${s.title || s.label || s.refId || s.screenId} > ${field.label || field.key || field.fieldId || fieldIndex}`,
                            scriptId: s.scriptId,
                            scriptTitle: s.scriptTitle || undefined,
                            screenId: s.screenId,
                            fieldIndex,
                            fieldItemIndex,
                        });
                    }
                    if (
                        shouldSyncFieldOwnedOptions({
                            fieldType: field.type,
                            dataKey: fieldDataKey,
                            currentItemsCount: (field.items || []).length,
                        })
                    ) {
                        const keyId = `${item.keyId || ''}`.trim();
                        if (keyId && !fieldOptionUniqueKeys.has(keyId)) {
                            addWarningOnlyScreen(s);
                            addUsage({
                                id: item.itemId || `${s.screenId}:field:${field.fieldId || fieldIndex}:item:${fieldItemIndex}`,
                                kind: 'screen_field_item',
                                title: `${item.label || item.value || (fieldItemIndex + 1)}`,
                                location: `${s.title || s.label || s.refId || s.screenId} > ${field.label || field.key || field.fieldId || fieldIndex}`,
                                scriptId: s.scriptId,
                                scriptTitle: s.scriptTitle || undefined,
                                screenId: s.screenId,
                                fieldIndex,
                                fieldItemIndex,
                            });
                        }
                    }
                    const syncedFieldItem = syncKeyOnlyReference(item, fieldItemDataKey, {
                        id: "keyId",
                        name: "value",
                    });
                    const fieldItemValue = (fieldItemDataKey && !keepsAsImported(s)) ? {
                        ...syncedFieldItem.value,
                        label: fieldItemDataKey.label,
                    } : item;
                    if (JSON.stringify(fieldItemValue) !== JSON.stringify(item)) {
                        updated = true;
                    }
                    return {
                        ...item,
                        ...fieldItemValue,
                    };
                }), relinkedFieldItems);
                if (fieldItems.length !== (field.items || []).length) updated = true;
                const syncedField = asImported(syncFieldReference(field, fieldDataKey), field, s);
                const syncedRefField = syncKeyOnlyReference(syncedField.value, followed(refKeyDataKey, s), {
                    id: "refKeyId",
                    name: "refKey",
                });
                const syncedMinDateField = syncKeyOnlyReference(syncedRefField.value, followed(minDateKeyDataKey, s), {
                    id: "minDateKeyId",
                    name: "minDateKey",
                });
                const syncedMaxDateField = syncKeyOnlyReference(syncedMinDateField.value, followed(maxDateKeyDataKey, s), {
                    id: "maxDateKeyId",
                    name: "maxDateKey",
                });
                const syncedMinTimeField = syncKeyOnlyReference(syncedMaxDateField.value, followed(minTimeKeyDataKey, s), {
                    id: "minTimeKeyId",
                    name: "minTimeKey",
                });
                const syncedMaxTimeField = syncKeyOnlyReference(syncedMinTimeField.value, followed(maxTimeKeyDataKey, s), {
                    id: "maxTimeKeyId",
                    name: "maxTimeKey",
                });
                if (
                    syncedField.changed ||
                    syncedRefField.changed ||
                    syncedMinDateField.changed ||
                    syncedMaxDateField.changed ||
                    syncedMinTimeField.changed ||
                    syncedMaxTimeField.changed
                ) {
                    updated = true;
                }

                return {
                    ...syncedMaxTimeField.value,
                    items: fieldItems,
                };
            });

            const syncedScreen = asImported(syncScreenEntityReference(s, screenDataKey), s, s);
            if (syncedScreen.changed) {
                updated = true;
            }
            const syncedRefScreen = syncKeyOnlyReference(syncedScreen.value, followed(refIdDataKey, s), {
                id: "refIdDataKey",
                name: "refId",
            });
            if (syncedRefScreen.changed) {
                updated = true;
            }

            return {
                ...syncedRefScreen.value,
                updated,
                items,
                fields,
            };
        }).filter(s => !!s.updated).map(({ updated, ...s }) => s);

        let diagnosesUpdatedData: typeof diagnosesArr = diagnosesArr.map(d => {
            const name = d.key || d.name || '';
            const { dataKey: diagnosisDataKey, source: diagnosisMatchSource } = getUpdatedDataKey({
                uniqueKey: d.keyId,
                scriptId: d.scriptId,
            });
            trackMatchSource(diagnosisMatchSource);

            if (diagnosisDataKey) {
                addUsage({
                    id: d.diagnosisId,
                    kind: 'diagnosis',
                    title: d.name || d.key || d.diagnosisId,
                    location: 'Diagnosis',
                    scriptId: d.scriptId,
                    scriptTitle: d.scriptTitle || undefined,
                    diagnosisId: d.diagnosisId,
                });
            }

            let updated = false;

            const relinkedSymptoms = new Set<number>();
            const symptoms = dropRelinkCollisions((d.symptoms || []).map((item, symptomIndex) => {
                const { dataKey: symptomDataKey, source: symptomMatchSource } = getUpdatedDataKey({
                    uniqueKey: item.keyId,
                    scriptId: d.scriptId,
                });
                trackMatchSource(symptomMatchSource);

                if (symptomDataKey) {
                    if (!keepsAsImported(d)) relinkedSymptoms.add(symptomIndex);
                    addUsage({
                        id: item?.symptomId || `${d.diagnosisId}:symptom:${symptomIndex}`,
                        kind: 'diagnosis_symptom',
                        title: item.name || item.key || `${symptomIndex + 1}`,
                        location: d.name || d.key || d.diagnosisId,
                        scriptId: d.scriptId,
                        scriptTitle: d.scriptTitle || undefined,
                        diagnosisId: d.diagnosisId,
                        diagnosisSymptomIndex: symptomIndex,
                    });
                }
                const syncedSymptom = syncDiagnosisReference(item, followed(symptomDataKey, d));
                if (syncedSymptom.changed) {
                    updated = true;
                }
                return {
                    ...item,
                    ...syncedSymptom.value,
                };
            }), relinkedSymptoms);
            if (symptoms.length !== (d.symptoms || []).length) updated = true;
            const syncedDiagnosis = syncDiagnosisReference({
                ...d,
                key: name,
            }, followed(diagnosisDataKey, d));
            if (syncedDiagnosis.changed) {
                updated = true;
            }

            return {
                ...syncedDiagnosis.value,
                symptoms,
                updated,
            };
        }).filter(d => !!d.updated).map(({ updated, ...d }) => d);

        let problemsUpdatedData: typeof problemsArr = problemsArr.map(d => {
            const name = d.key || d.name || '';
            const { dataKey: problemDataKey, source: problemMatchSource } = getUpdatedDataKey({
                uniqueKey: d.keyId,
                scriptId: d.scriptId,
            });
            trackMatchSource(problemMatchSource);

            if (problemDataKey) {
                addUsage({
                    id: d.problemId,
                    kind: 'problem',
                    title: d.name || d.key || d.problemId,
                    location: 'Problem',
                    scriptId: d.scriptId,
                    scriptTitle: d.scriptTitle || undefined,
                    problemId: d.problemId,
                });
            }

            // Problem symptoms reference keys directly, exactly like diagnosis symptoms (and, in a script kept
            // as imported, are left as they are).
            let symptomsUpdated = false;
            const relinkedSymptoms = new Set<number>();
            const symptoms = dropRelinkCollisions((d.symptoms || []).map((item, symptomIndex) => {
                const { dataKey: symptomDataKey, source: symptomMatchSource } = getUpdatedDataKey({
                    uniqueKey: item.keyId,
                    scriptId: d.scriptId,
                });
                trackMatchSource(symptomMatchSource);

                if (symptomDataKey) {
                    if (!keepsAsImported(d)) relinkedSymptoms.add(symptomIndex);
                    addUsage({
                        id: item?.symptomId || `${d.problemId}:symptom:${symptomIndex}`,
                        kind: 'problem_symptom',
                        title: item.name || item.key || `${symptomIndex + 1}`,
                        location: d.name || d.key || d.problemId,
                        scriptId: d.scriptId,
                        scriptTitle: d.scriptTitle || undefined,
                        problemId: d.problemId,
                        problemSymptomIndex: symptomIndex,
                    });
                }
                const syncedSymptom = syncDiagnosisReference(item, followed(symptomDataKey, d));
                if (syncedSymptom.changed) symptomsUpdated = true;
                return {
                    ...item,
                    ...syncedSymptom.value,
                };
            }), relinkedSymptoms);
            if (symptoms.length !== (d.symptoms || []).length) symptomsUpdated = true;

            // Only a problem whose own key changed is re-keyed; a symptom change leaves its key as it is.
            const problemKey = followed(problemDataKey, d);
            const synced = {
                ...d,
                ...(!problemKey ? {} : { key: name }),
                ...(!problemKey ? {} : {
                    keyId: problemKey.uniqueKey,
                    key: problemKey.name,
                    name: problemKey.label,
                }),
                symptoms,
            };
            const updated = symptomsUpdated || (!!problemKey && (
                `${synced.keyId || ''}` !== `${d.keyId || ''}` ||
                `${synced.key || ''}` !== `${d.key || ''}` ||
                `${synced.name || ''}` !== `${d.name || ''}`
            ));

            return {
                ...synced,
                updated,
            };
        }).filter(d => !!d.updated).map(({ updated, ...d }) => d);

        let scriptRecordsUpdatedData: NuidSearchScriptSource[] = scriptRecords.map(script => {
            let updated = false;

            const nuidSearchFields = script.nuidSearchFields.map((field, fieldIndex) => {
                const { dataKey: fieldDataKey, source: fieldMatchSource } = getUpdatedDataKey({
                    uniqueKey: field.keyId,
                    scriptId: script.scriptId,
                });
                trackMatchSource(fieldMatchSource);

                const syncedField = syncNuidSearchFieldReference(field, fieldDataKey);
                let value = syncedField.value;

                // A dropdown on a changed key, or on a key whose options changed:
                // everything the key owns, options included, comes from the library.
                // A field on a changed key, or re-pointed at another key (fieldDataKey), takes
                // everything that key owns: its type (choice or search), options, label…
                const libraryKey = value.keyId
                    && (nuidParentUniqueKeys.has(`${value.keyId}`) || !!fieldDataKey)
                    ? getNuidLibraryKey(`${value.keyId}`)
                    : undefined;
                if (libraryKey && getNuidFieldTypeForDataKey(libraryKey)) {
                    value = applyLibraryKeyToNuidField(value, libraryKey, getNuidLibraryKey);
                }

                const changed = JSON.stringify(value) !== JSON.stringify(field);
                if (fieldDataKey || changed) {
                    addUsage({
                        id: field.fieldId || `${script.scriptId}:nuidSearchField:${fieldIndex}`,
                        kind: 'script_nuid_search_field',
                        // label and key, e.g. Does the baby have a twin? (BabyTwin)
                        title: value.label && value.key && value.label !== value.key
                            ? `${value.label} (${value.key})`
                            : (value.label || value.key || `${fieldIndex + 1}`),
                        location: 'NUID search',
                        scriptId: script.scriptId,
                        scriptTitle: script.scriptTitle,
                        fieldIndex,
                    });
                }

                if (changed) updated = true;
                return value;
            });

            return {
                ...script,
                nuidSearchFields,
                updated,
            };
        }).filter(s => !!s.updated).map(({ updated, ...s }) => s);

        // A script this sync rewrites gets a draft, and a publish checks every NUID Search field on a
        // drafted script. Fields with no library key (no id, or an id another editor's import left behind)
        // would then block the publish though this sync never touched them: link each to the one library key
        // with its name and kind, as the NUID Search page's own fix does. Anything ambiguous is left alone.
        if (scriptRecordsUpdatedData.length) {
            const fieldsOf = scriptRecordsUpdatedData.flatMap(script => script.nuidSearchFields);
            // keys being saved count as in the library (a dry run has not written them yet)
            const incoming = dataKeys.filter(k => k?.uniqueKey) as DataKey[];
            const relinkIndex = new Map<string, DataKey>();
            const indexKey = (k: DataKey) => {
                if (k.uniqueKey) relinkIndex.set(`${k.uniqueKey}`, k);
                if (k.uuid) relinkIndex.set(`${k.uuid}`, k);
            };
            const linkedIds = Array.from(new Set(fieldsOf.map(f => `${f?.keyId || ''}`.trim()).filter(Boolean)));
            if (linkedIds.length) {
                const linkedRes = await _getDataKeys({ uniqueKeys: linkedIds, client: executor });
                if (linkedRes.errors?.length) return { success: false, errors: linkedRes.errors, info: stats };
                (linkedRes.data || []).forEach(indexKey);
            }
            nuidLibraryIndex.forEach(k => indexKey(k));
            incoming.forEach(indexKey);

            const isLinked = (keyId: string) => relinkIndex.get(keyId) as NuidLibraryKeyFull | undefined;
            const unlinkedNames = Array.from(new Set(fieldsOf
                .filter(f => f && isNuidFieldUnlinked(f, isLinked))
                .map(f => `${f.key || ''}`.trim())
                .filter(Boolean)));

            if (unlinkedNames.length) {
                const namedRes = await _getDataKeys({ names: unlinkedNames, client: executor });
                if (namedRes.errors?.length) return { success: false, errors: namedRes.errors, info: stats };
                const incomingByKey = new Map(incoming.map(k => [`${k.uniqueKey}`, k]));
                // the library as it will be: a key being saved replaces its stored version
                const candidates = [
                    ...(namedRes.data || []).filter(k => !incomingByKey.has(`${k.uniqueKey}`)),
                    ...incoming,
                ] as DataKey[];
                // a choice takes its key's options, so they are loaded too
                const optionIds = Array.from(new Set(candidates.flatMap(k => k.options || []).map(id => `${id}`)))
                    .filter(id => !relinkIndex.has(id));
                if (optionIds.length) {
                    const [byUniqueKey, byUuid] = await Promise.all([
                        _getDataKeys({ uniqueKeys: optionIds, client: executor }),
                        _getDataKeys({ dataKeysIds: optionIds, client: executor }),
                    ]);
                    const optionErrors = [...(byUniqueKey.errors || []), ...(byUuid.errors || [])];
                    if (optionErrors.length) return { success: false, errors: optionErrors, info: stats };
                    [...(byUniqueKey.data || []), ...(byUuid.data || [])].forEach(k => { if (!relinkIndex.has(`${k.uniqueKey}`)) indexKey(k); });
                }
                candidates.forEach(indexKey);
                const getKey = (id: string) => relinkIndex.get(id) as NuidLibraryKeyFull | undefined;

                scriptRecordsUpdatedData = scriptRecordsUpdatedData.map(script => {
                    const res = relinkNuidSearchFields(script.nuidSearchFields, {
                        getLibraryKey: getKey,
                        candidates: candidates as NuidLibraryKeyFull[],
                    });
                    if (!res.relinked.length) return script;
                    stats.relinkedNuidFields += res.relinked.length;
                    res.relinked.forEach(change => {
                        const value = res.fields[change.fieldIndex];
                        addUsage({
                            id: change.fieldId || `${script.scriptId}:nuidSearchField:${change.fieldIndex}`,
                            kind: 'script_nuid_search_field',
                            title: value.label && value.key && value.label !== value.key
                                ? `${value.label} (${value.key})`
                                : (value.label || value.key || `${change.fieldIndex + 1}`),
                            location: 'NUID search',
                            scriptId: script.scriptId,
                            scriptTitle: script.scriptTitle,
                            fieldIndex: change.fieldIndex,
                        });
                    });
                    return { ...script, nuidSearchFields: res.fields };
                });
            }
        }

        stats.updatedScreens = screensUpdatedData.length;
        stats.updatedDiagnoses = diagnosesUpdatedData.length;
        stats.updatedProblems = problemsUpdatedData.length;
        stats.updatedScriptRecords = scriptRecordsUpdatedData.length;

        const affectedScreensMap = new Map<string, AffectedEntity>();
        screensUpdatedData.forEach((s) => {
            affectedScreensMap.set(s.screenId, {
                id: s.screenId,
                scriptId: s.scriptId,
                scriptTitle: s.scriptTitle || undefined,
                title: s.title || s.label || s.refId || s.screenId,
                type: 'screen',
            });
        });
        warningOnlyScreensMap.forEach((screen) => {
            affectedScreensMap.set(screen.id, screen);
        });
        const affectedScreens: AffectedEntity[] = Array.from(affectedScreensMap.values());
        const affectedDiagnoses: AffectedEntity[] = diagnosesUpdatedData.map(d => ({
            id: d.diagnosisId,
            scriptId: d.scriptId,
            scriptTitle: d.scriptTitle || undefined,
            title: d.name || d.key || d.diagnosisId,
            type: 'diagnosis',
        }));
        const affectedProblems: AffectedEntity[] = problemsUpdatedData.map(d => ({
            id: d.problemId,
            scriptId: d.scriptId,
            scriptTitle: d.scriptTitle || undefined,
            title: d.name || d.key || d.problemId,
            type: 'problem',
        }));
        const affectedScriptsMap: { [key: string]: { scriptId: string; scriptTitle?: string; }; } = {};
        [...affectedScreens, ...affectedDiagnoses, ...affectedProblems].forEach(entity => {
            if (!entity.scriptId) return;
            if (!affectedScriptsMap[entity.scriptId]) {
                affectedScriptsMap[entity.scriptId] = {
                    scriptId: entity.scriptId,
                    scriptTitle: entity.scriptTitle,
                };
            }
        });
        scriptRecordsUpdatedData.forEach(script => {
            if (!script.scriptId) return;
            if (!affectedScriptsMap[script.scriptId]) {
                affectedScriptsMap[script.scriptId] = {
                    scriptId: script.scriptId,
                    scriptTitle: script.scriptTitle,
                };
            }
        });
        const affected = {
            scripts: Object.values(affectedScriptsMap),
            screens: affectedScreens,
            diagnoses: affectedDiagnoses,
            problems: affectedProblems,
            usages: Array.from(usagesMap.values()),
        };

        const isOthersDraft = (e: { isDraft?: boolean; draftCreatedByUserId?: string | null; }) =>
            !!e.isDraft && (e.draftCreatedByUserId || null) !== (userId || null);
        const othersDrafts: NonNullable<UpdateDataKeysRefsResponse['othersDrafts']> = [
            ...screensUpdatedData.filter(isOthersDraft).map(s => ({ type: 'screen' as const, title: s.title || s.label || s.screenId, scriptTitle: s.scriptTitle || undefined, ownerId: s.draftCreatedByUserId || null })),
            ...diagnosesUpdatedData.filter(isOthersDraft).map(d => ({ type: 'diagnosis' as const, title: d.name || d.diagnosisId, scriptTitle: d.scriptTitle || undefined, ownerId: d.draftCreatedByUserId || null })),
            ...problemsUpdatedData.filter(isOthersDraft).map(p => ({ type: 'problem' as const, title: p.name || p.problemId, scriptTitle: p.scriptTitle || undefined, ownerId: p.draftCreatedByUserId || null })),
        ];

        if (dryRun) {
            return {
                success: true,
                othersDrafts,
                info: stats,
                preview: {
                    screens: screensUpdatedData,
                    diagnoses: diagnosesUpdatedData,
                    problems: problemsUpdatedData,
                    scriptRecords: scriptRecordsUpdatedData,
                },
                affected,
            };
        }

        const saveErrors: string[] = [];

        // Entities written so far, for "updated 12 of 40".
        const totalToSave = diagnosesUpdatedData.length + problemsUpdatedData.length + screensUpdatedData.length + scriptRecordsUpdatedData.length;
        let savedSoFar = 0;
        const reportSaved = (count: number) => {
            savedSoFar += count;
            onProgress?.('updating', savedSoFar, totalToSave);
        };
        onProgress?.('updating', 0, totalToSave);

        // Each chunk is saved in its own savepoint. When one fails, only that chunk is rolled back and it is
        // saved again one entity at a time (each in its own savepoint), so the failure is reported against
        // the entity that caused it and the rest still go in.
        //
        // This used to retry straight away on the same transaction. After a database error Postgres refuses
        // every further statement in that transaction ("current transaction is aborted"), so every retry
        // failed with that message and the real error was thrown away. Chunks also ran concurrently on the
        // one connection a transaction has (so nothing actually ran in parallel); savepoints cannot
        // interleave, so they now run one after the other.
        const saveInSavepoint = async (save: (tx: DbOrTransaction) => Promise<{ errors?: string[] }>): Promise<string[] | null> => {
            try {
                await executor.transaction(async (savepoint) => {
                    const res = await save(savepoint);
                    if (res.errors?.length) throw new ChunkSaveFailed(res.errors);
                });
                return null;
            } catch (e: any) {
                if (e instanceof ImportCancelledError) throw e;
                // Stopped mid-save: the save helpers report that (and a cancelled statement) as ordinary
                // errors. Do not retry item by item: end the whole save here, so it rolls back.
                throwIfImportCancelled();
                return e instanceof ChunkSaveFailed ? e.errors : [e?.message || 'The save failed'];
            }
        };

        const saveEntities = async <T,>({ items, kind, idOf, save, onSaved }: {
            items: T[];
            kind: string;
            idOf: (item: T) => string;
            save: (data: T[], tx: DbOrTransaction) => Promise<{ errors?: string[] }>;
            onSaved: (count: number) => void;
        }) => {
            for (const chunk of chunkArray(items, SAVE_CHUNK_SIZE)) {
                // an import stopped by its watchdog: not caught below, so the whole save fails and rolls back
                throwIfImportCancelled();
                const chunkErrors = await saveInSavepoint((tx) => save(chunk, tx));
                if (!chunkErrors) {
                    onSaved(chunk.length);
                } else {
                    stats.chunkRetries++;
                    for (const item of chunk) {
                        const itemErrors = await saveInSavepoint((tx) => save([item], tx));
                        if (itemErrors) saveErrors.push(...itemErrors.map(e => `[${kind}:${idOf(item)}] ${e}`));
                        else onSaved(1);
                    }
                }
                reportSaved(chunk.length);
            }
        };

        const toScriptPayload = (script: NuidSearchScriptSource) => ({
            scriptId: script.scriptId,
            nuidSearchFields: script.nuidSearchFields,
        });

        await saveEntities({
            items: diagnosesUpdatedData,
            kind: 'diagnosis',
            idOf: (diagnosis) => diagnosis.diagnosisId,
            save: (data, tx) => _saveDiagnoses({ data, userId, draftOrigin, client: tx }),
            onSaved: (count) => { stats.savedDiagnoses += count; },
        });
        await saveEntities({
            items: problemsUpdatedData,
            kind: 'problem',
            idOf: (problem) => problem.problemId,
            save: (data, tx) => _saveProblems({ data, userId, draftOrigin, client: tx }),
            onSaved: (count) => { stats.savedProblems += count; },
        });
        await saveEntities({
            items: screensUpdatedData,
            kind: 'screen',
            idOf: (screen) => screen.screenId,
            save: (data, tx) => _saveScreens({ data, userId, draftOrigin, client: tx }),
            onSaved: (count) => { stats.savedScreens += count; },
        });
        await saveEntities({
            items: scriptRecordsUpdatedData,
            kind: 'script',
            idOf: (script) => script.scriptId,
            save: (data, tx) => _saveScripts({ data: data.map(toScriptPayload), userId, draftOrigin, client: tx }),
            onSaved: (count) => { stats.savedScriptRecords += count; },
        });

        if (saveErrors.length) {
            return {
                success: false,
                errors: saveErrors,
                info: stats,
                affected,
            };
        }

        const saved = stats.savedDiagnoses + stats.savedProblems + stats.savedScreens + stats.savedScriptRecords;
        if (broadcastAction && saved) socket.emit('data_changed', 'save_scripts');

        return { success: true, info: stats, affected, othersDrafts };
    } catch(e: any) {
        logger.error('_updateDataKeysRefs ERROR', e.message);
        return {
            success: false,
            errors: [e.message,]
        };
    }
}
