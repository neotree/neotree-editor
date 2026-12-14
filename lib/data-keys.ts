import { v4 as uuidV4 } from "uuid";

import { _getScreens, _getDiagnoses, _getProblems, _getScripts } from "@/databases/queries/scripts";
import { _getDrugsLibraryItems } from "@/databases/queries/drugs-library";
import { _getDataKeys, DataKey } from "@/databases/queries/data-keys";
import { diagnoses, drugsLibrary } from "@/databases/pg/schema";
import { normalizeDataKeyType } from "@/lib/data-key-types";
import { getNuidFieldTypeForDataKey } from "@/lib/nuid-search/fields";
import { getOutcomeCollectionForScreenType } from "@/lib/conditional-expression/script-outcomes";

type KeyWithoutOptions = {
    name: string;
    label: string;
    dataType: string;
    uuid?: string;
    uniqueKey?: string;
};

type KeyWithOptions = KeyWithoutOptions & {
    options: KeyWithoutOptions[];
};

type Scrapped = {
    key: KeyWithoutOptions & {
        children: (KeyWithoutOptions & {
            children: KeyWithoutOptions[];
        })[];
    };
    type: 'dff' | 'diagnosis' | 'screen' | 'problem' | 'nuidSearchField';
    id: string;
};

export function isDataKeyValid(key: KeyWithoutOptions) {
    // return true;
    return !!(
        key.label && 
        key.name && 
        key.dataType
    );
}

export function getDataKeysQueryFields(keys: KeyWithoutOptions[]) {
    return keys.map(key => ({
        name: (key.name || '').trim(),
        label: (key.label || '').trim(),
        dataType: (key.dataType || '').trim(),
    }));
}

export function dataKeyToJSON(key: KeyWithoutOptions, opts?: {
    lowerCase?: boolean;
}) {
    const lowerCase = opts?.lowerCase !== false;
    let json = JSON.stringify({
        ...getDataKeysQueryFields([key])[0],
        dataType: normalizeDataKeyType(key.dataType),
    });
    if (lowerCase) json = json.toLowerCase();
    return json;
}

/**
 * Drops keys that serialise identically, keeping the first of each.
 *
 * This used to re-serialise the whole list once per element — quadratic, and on
 * a large script the single biggest cost in scrapping it. One pass with a set
 * gives the same result.
 */
export function removeDuplicateDataKeys<T extends KeyWithoutOptions>(keys: T[]): T[] {
    const seen = new Set<string>();
    const unique: T[] = [];
    for (const key of keys) {
        const json = dataKeyToJSON(key);
        if (seen.has(json)) continue;
        seen.add(json);
        unique.push(key);
    }
    return unique;
}

/**
 * JSON -> key index for a candidate list, cached against the array itself.
 *
 * Every lookup used to be a linear scan that re-serialised each candidate, so
 * scrapping one script against a 3000-key library ran into millions of
 * JSON.stringify calls — measured at 2.7s for a 144-screen script, which was
 * the bulk of every CE recompute. Serialising each candidate once turns that
 * into a hash lookup.
 *
 * The cache is keyed on the array reference and invalidated when its length
 * changes, so callers that build a fresh array (or grow one) get a fresh index.
 * First match wins, matching the Array.find it replaces.
 */
const dataKeyJSONIndexCache = new WeakMap<object, { size: number; index: Map<string, any> }>();

export function indexDataKeysByJSON<T extends KeyWithoutOptions>(keys: T[]): Map<string, T> {
    const cached = dataKeyJSONIndexCache.get(keys);
    if (cached && cached.size === keys.length) return cached.index as Map<string, T>;

    const index = new Map<string, T>();
    for (const key of keys) {
        const json = dataKeyToJSON(key);
        if (!index.has(json)) index.set(json, key);
    }
    dataKeyJSONIndexCache.set(keys, { size: keys.length, index });
    return index;
}

export function pickDataKey(keys: (KeyWithoutOptions & { options: string[]; })[], key: KeyWithoutOptions) {
    if (!keys?.length) return undefined;
    return indexDataKeysByJSON(keys).get(dataKeyToJSON(key));
}

type ScrapDataKeysParams = {
    scripts?: Awaited<ReturnType<typeof _getScripts>>['data'];
    screens?: Awaited<ReturnType<typeof _getScreens>>['data'];
    diagnoses?: Awaited<ReturnType<typeof _getDiagnoses>>['data'];
    problems?: Awaited<ReturnType<typeof _getProblems>>['data'];
    drugsLibrary?: Awaited<ReturnType<typeof _getDrugsLibraryItems>>['data'];
    importedDataKeys?: Awaited<ReturnType<typeof _getDataKeys>>['data'];
    dataKeys?: Awaited<ReturnType<typeof _getDataKeys>>['data'];
    linkScrappedToDataKeys?: boolean;
};

export async function scrapDataKeys({
    scripts = [],
    screens = [],
    diagnoses = [],
    problems = [],
    dataKeys: dataKeysParam,
    linkScrappedToDataKeys = true,
}: ScrapDataKeysParams) {
    let scriptsKeys: Scrapped[] = scripts.reduce((acc, s) => {
        const nuidSearchFields = s.nuidSearchFields || [];

        nuidSearchFields.forEach(f => {
            acc.push({
                id: f.fieldId,
                type: 'nuidSearchField',
                key: {
                    name: f.key,
                    label: f.label,
                    children: [],
                    dataType: 'field',
                    uniqueKey: f.keyId,
                },
            })
        });

        return acc;
    }, [] as Scrapped[]);

    let diagnosesKeys: Scrapped[] = diagnoses.map(s => {
        const name = s.key || s.name;
        return {
            id: s.diagnosisId,
            type: 'diagnosis',
            key: {
                label: s.name,
                name,
                dataType: 'diagnosis',
                children: (s.symptoms || []).map(f => {
                    const name = f.key || f.name;
                    return {
                        label: f.name,
                        name,
                        dataType: `diagnosis_symptom_${f.type}`,
                        children: [],
                    };
                }),
            },
        };
    });

    let problemsKeys: Scrapped[] = problems.map(s => {
        const name = s.key || s.name;
        return {
            id: s.problemId,
            type: 'problem',
            key: {
                label: s.name,
                name,
                dataType: 'problem',
                children: [],
            },
        };
    });

    let screensKeys: Scrapped[] = screens.map(s => {
        let dataType = s.type;
        const outcomeCollection = getOutcomeCollectionForScreenType(s.type);

        return {
            id: s.screenId,
            type: 'screen',
            key: {
                // The collection itself is virtual and must not be linked to
                // the global data-key registry. Its CDS children remain normal
                // script keys and are collected below.
                name: outcomeCollection ? '' : s.key,
                label: outcomeCollection ? '' : s.label,
                dataType,
                children: [
                    ...(s.fields || []).map(f => {
                        const name = f.key;
                        let dataType = f.type;
                        
                        return {
                            label: f.label,
                            name,
                            dataType,
                            children: (f.items || []).map(s => {
                                const name = s.value as string;
                                return {
                                    label: s.label as string,
                                    name,
                                    dataType: 'option',
                                };
                            }),
                        };
                    }),

                    ...(s.items || []).map(f => {
                        const name = f.key || f.id;

                        let _dataType = 'option';

                        if (s.type === 'diagnosis') _dataType = 'diagnosis';

                        return {
                            label: f.label,
                            name,
                            dataType: _dataType,
                            children: [],
                        };
                    }),
                ],
            },
        };
    });

    const mergedKeys = mergeScrappedKeys(diagnosesKeys, problemsKeys, screensKeys, scriptsKeys);
    let scrappedKeys = removeDuplicateDataKeys(mergedKeys).filter(k => k.name) as typeof mergedKeys;

    const { data: dataKeys, } = dataKeysParam ? { data: dataKeysParam, } : (
        !linkScrappedToDataKeys ? { data: [], } : await _getDataKeys({ keys: scrappedKeys.map(({ options, ...o }) => o), })
    );

    let keys = await linkScrappedKeysToDataKeys({ scrappedKeys, dataKeys, });

    keys = keys.map(k => ({
        ...k,
        options: k.options.filter((o, i) => k.options.indexOf(o) === i),
    }))

    return keys;
}

export async function linkScrappedKeysToDataKeys({ scrappedKeys, importedDataKeys = [], dataKeys, }: {
    scrappedKeys: KeyWithOptions[];
    importedDataKeys?: ScrapDataKeysParams['importedDataKeys'];
    dataKeys: DataKey[];
}) {
    scrappedKeys = scrappedKeys.map(k => {
        const { uniqueKey, uuid, } = { ...pickDataKey(dataKeys, k) };
        return {
            ...k,
            uniqueKey,
            uuid: uuid || uuidV4(),
        };
    });

    const scrappedIndex = indexDataKeysByJSON(scrappedKeys);

    return scrappedKeys.map(k => {
        const imported = pickDataKey(importedDataKeys, k) as DataKey;

        const options = imported?.options || k.options
            .map(o => {
                const { uniqueKey, uuid, } = { ...scrappedIndex.get(dataKeyToJSON(o)), };
                return uniqueKey || uuid!;
            })
            .filter(o => o);

        return {
            ...k,
            options,
        };
    });
}

export type ImportedDataKeysMode =
    /** Only add what the target is missing: new keys, and new options on existing keys. Nothing is removed or relabelled. */
    | 'additive'
    /**
     * "Overwrite datakeys": the source's changes are applied. With a base (the source keys as they were at the
     * last import) this is a three-way merge: options the source removed since then are removed, options only
     * the target has are kept. Without a base nothing is removed.
     */
    | 'three_way';

export type ImportedDataKeyBase = {
    name: string;
    label: string;
    dataType: string;
    options: string[];
    confidential?: boolean;
    confidentialLabelOnly?: boolean;
    /**
     * The confidentiality this editor ended up with at that import (three-way imports). Absent in older
     * records: then it can't be told whether a stricter level here was kept then or raised since.
     */
    hereConfidentiality?: ConfidentialityLevel;
};

export type ConfidentialityLevel = 'confidential' | 'label_only' | 'none';

/** A key the source has less confidential than this editor (three-way imports): kept unless chosen. */
export type ImportedDataKeyConfidentiality = {
    here: ConfidentialityLevel;
    source: ConfidentialityLevel;
    /** Lowered to the source's level, because the person importing chose to. */
    lowered: boolean;
    /** The source already had this level at the last import, and this editor kept its own. */
    keptBefore: boolean;
};

const confidentialityRank = (k?: { confidential?: boolean | null; confidentialLabelOnly?: boolean | null } | null) =>
    (k?.confidential ? 2 : k?.confidentialLabelOnly ? 1 : 0);
const CONFIDENTIALITY_LEVELS: ConfidentialityLevel[] = ['none', 'label_only', 'confidential'];

const DATA_KEY_IMPORT_MERGED_PROPS = ['name', 'label', 'dataType', 'refId', 'confidential', 'confidentialLabelOnly', 'metadata'] as const;

/** Key properties an import snapshot records (besides options and confidentiality). */
const DATA_KEY_SNAPSHOT_PROPS = ['name', 'label', 'dataType'] as const;

/** Properties that hold another data key's uniqueKey inside a screen, field or item. */
const KEY_REFERENCE_PROPS = ['keyId', 'refKeyId', 'minDateKeyId', 'maxDateKeyId', 'minTimeKeyId', 'maxTimeKeyId', 'refIdDataKey'] as const;

function sameImportValue(a: unknown, b: unknown) {
    const norm = (v: unknown) => (v === undefined || v === null || v === '' ? null : v);
    return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/**
 * Prepare data keys and script items from another editor for saving on this one.
 *
 * Keys are matched to this editor's keys by uniqueKey first (keys keep their uniqueKey when they travel
 * between editors), then by an exact, unambiguous name + label + type match. Every key reference in the
 * imported screens, diagnoses and problems is rewritten through that map. A reference is never cleared
 * because a label differs: that used to drop the link (keyId undefined) whenever the two editors had
 * worded a key differently.
 *
 * Option lists are merged, never replaced (see ImportedDataKeysMode). Only keys the imported scripts
 * actually use are saved.
 */
export async function parseImportedDataKeys({ 
    localDataKeys = [],
    importedScrappedKeys = [], 
    importedDataKeys = [], 
    importedScreens = [],
    importedDiagnoses = [],
    importedProblems = [],
    importedDrugsLibraryItems = [],
    importedNuidSearchFields = [],
    mode = 'additive',
    baseDataKeys = null,
    basePropsTrusted = true,
    takenUniqueKeys = new Set<string>(),
    isOptionUsedOutsideImport,
    lowerConfidentiality = [],
}: {
    localDataKeys: Awaited<ReturnType<typeof _getDataKeys>>['data'];
    importedDataKeys: DataKey[];
    importedScrappedKeys: Awaited<ReturnType<typeof scrapDataKeys>>;
    importedScreens?: Awaited<ReturnType<typeof _getScreens>>['data'];
    importedDiagnoses?: Awaited<ReturnType<typeof _getDiagnoses>>['data'];
    importedProblems?: Awaited<ReturnType<typeof _getProblems>>['data'];
    importedDrugsLibraryItems?: Awaited<ReturnType<typeof _getDrugsLibraryItems>>['data'];
    importedNuidSearchFields?: { keyId?: string; key?: string; label?: string; [key: string]: any }[];
    mode?: ImportedDataKeysMode;
    /** This editor's uniqueKey -> the source key as it was at the last import (three-way mode). */
    baseDataKeys?: Record<string, ImportedDataKeyBase> | null;
    /**
     * The base's names, labels and types are the ones this editor took. False for older records, which
     * stored the source's even where this editor kept its own (an import that only added options): then
     * a difference can't be read as a change made here, and the source's value is applied (three-way).
     * Their option lists are still used (those imports did add the source's options).
     */
    basePropsTrusted?: boolean;
    /** uniqueKeys that exist on this editor but are not in localDataKeys (e.g. deleted keys). */
    takenUniqueKeys?: Set<string>;
    /** True when screens outside the imported scripts still use this option under this parent key. */
    isOptionUsedOutsideImport?: (parentUniqueKey: string, optionUniqueKey: string) => boolean;
    /**
     * This editor's uniqueKeys of keys to lower to the source's confidentiality (three-way mode). An import
     * never lowers confidentiality on its own: only for the keys the person importing chose.
     */
    lowerConfidentiality?: string[];
}) {
    const lowerConfidentialityKeys = new Set(lowerConfidentiality);
    const warnings: string[] = [];

    const localByUniqueKey = new Map(localDataKeys.map(k => [k.uniqueKey, k]));
    const localByJSON = new Map<string, DataKey[]>();
    localDataKeys.forEach(k => {
        const json = dataKeyToJSON(k);
        localByJSON.set(json, [...(localByJSON.get(json) || []), k]);
    });

    const importedByUniqueKey = new Map(importedDataKeys.map(k => [k.uniqueKey, k]));

    // source uniqueKey -> this editor's uniqueKey (and the local key when there is one)
    const identity = new Map<string, { uniqueKey: string; local?: DataKey }>();
    const usedLocal = new Set<string>();
    importedDataKeys.forEach(k => {
        const sameUniqueKey = localByUniqueKey.get(k.uniqueKey);
        if (sameUniqueKey) {
            identity.set(k.uniqueKey, { uniqueKey: sameUniqueKey.uniqueKey, local: sameUniqueKey });
            usedLocal.add(sameUniqueKey.uniqueKey);
        }
    });
    importedDataKeys.forEach(k => {
        if (identity.has(k.uniqueKey)) return;
        const candidates = (localByJSON.get(dataKeyToJSON(k)) || []).filter(l => !usedLocal.has(l.uniqueKey) && !importedByUniqueKey.has(l.uniqueKey));
        if (candidates.length === 1) {
            identity.set(k.uniqueKey, { uniqueKey: candidates[0].uniqueKey, local: candidates[0] });
            usedLocal.add(candidates[0].uniqueKey);
            return;
        }
        // New on this editor. Keep the source uniqueKey so the two editors stay linked, unless this editor
        // already used it for a key that was deleted here (the unique constraint would reject it).
        const uniqueKey = takenUniqueKeys.has(k.uniqueKey) ? uuidV4() : (k.uniqueKey || uuidV4());
        identity.set(k.uniqueKey, { uniqueKey });
    });

    const mapUniqueKey = (sourceUniqueKey?: string | null) => {
        if (!sourceUniqueKey) return undefined;
        return identity.get(sourceUniqueKey)?.uniqueKey;
    };

    // Keys the imported items refer to, directly or as options of a referenced key.
    const referenced = new Set<string>();
    const reference = (uk?: string | null) => { if (uk && importedByUniqueKey.has(uk)) referenced.add(uk); };
    const collectRefs = (obj: Record<string, any> | null | undefined) => {
        if (!obj) return;
        KEY_REFERENCE_PROPS.forEach(p => reference(obj[p]));
    };
    importedScreens.forEach(s => {
        collectRefs(s as any);
        (s.items || []).forEach(i => collectRefs(i as any));
        (s.fields || []).forEach(f => {
            collectRefs(f as any);
            (f.items || []).forEach(i => collectRefs(i as any));
        });
    });
    importedDiagnoses.forEach(d => {
        collectRefs(d as any);
        (d.symptoms || []).forEach(sy => collectRefs(sy as any));
    });
    importedProblems.forEach(p => collectRefs(p as any));
    importedNuidSearchFields.forEach(f => collectRefs(f));
    // Items without a keyId are still matched the old way (by name + label + type).
    importedScrappedKeys.forEach(sk => {
        if (sk.uniqueKey && importedByUniqueKey.has(sk.uniqueKey)) referenced.add(sk.uniqueKey);
    });
    Array.from(referenced).forEach(uk => (importedByUniqueKey.get(uk)?.options || []).forEach(o => reference(o)));

    let parsed = importedDataKeys.map(k => {
        const { uniqueKey, local } = identity.get(k.uniqueKey)!;
        const sourceOptions = (k.options || [])
            .filter(o => importedByUniqueKey.has(o))
            .map(o => mapUniqueKey(o)!)
            .filter(Boolean);

        const {
            id: _sourceId,
            uuid: _sourceUuid,
            createdAt: _createdAt,
            updatedAt: _updatedAt,
            publishDate: _publishDate,
            deletedAt: _deletedAt,
            version: _version,
            isDraft: _isDraft,
            isDeleted: _isDeleted,
            draftCreatedByUserId: _draftCreatedByUserId,
            ...sourceProps
        } = k as DataKey & Record<string, any>;

        // What the source has, in this editor's ids: stored as the base for the next import.
        const sourceSnapshot: ImportedDataKeyBase = {
            name: k.name,
            label: k.label,
            dataType: k.dataType,
            options: sourceOptions,
            confidential: k.confidential,
            confidentialLabelOnly: k.confidentialLabelOnly,
        };

        let addedOptions: string[] = [];
        let removedOptions: string[] = [];
        let keptRemovals: string[] = [];
        // Properties this editor changed since the last import, kept (three-way).
        const keptProps: string[] = [];
        let confidentiality: ImportedDataKeyConfidentiality | undefined;
        let next: Record<string, any>;

        if (!local) {
            next = { ...sourceProps, uniqueKey, options: sourceOptions };
            addedOptions = sourceOptions;
        } else {
            const base = baseDataKeys?.[uniqueKey] || null;
            const mergeOptions = (baseOptions: string[] | null) => mergeImportedOptionKeys({
                source: sourceOptions,
                target: local.options || [],
                base: baseOptions,
                additiveOnly: mode === 'additive',
            });
            let merged = mergeOptions(base?.options || null);
            // An option the source removed stays when screens outside this import still use it.
            keptRemovals = merged.removed.filter(o => !!isOptionUsedOutsideImport?.(uniqueKey, o));
            if (keptRemovals.length) merged = mergeOptions((base?.options || []).filter(o => !keptRemovals.includes(o)));
            addedOptions = merged.added;
            removedOptions = merged.removed;

            next = { ...local, options: merged.options };
            if (mode === 'three_way') {
                DATA_KEY_IMPORT_MERGED_PROPS.forEach(prop => {
                    // confidentiality is handled below: an import never lowers it
                    if (prop === 'confidential' || prop === 'confidentialLabelOnly') return;
                    const s = (k as any)[prop];
                    const t = (local as any)[prop];
                    const b = basePropsTrusted ? (base as any)?.[prop] : undefined;
                    if (sameImportValue(s, t)) return;
                    if (s === undefined) return;
                    // Only the target changed it since the last import: keep the target's value.
                    if (base && b !== undefined && sameImportValue(s, b) && !sameImportValue(t, b)) {
                        keptProps.push(prop);
                        return;
                    }
                    next[prop] = s;
                });
            } else {
                // Nothing but options is applied: remember this editor's values as the agreed ones, so that a
                // later import that applies the source's changes sees the source's (different) values as
                // changes to apply, not as changes made here.
                DATA_KEY_SNAPSHOT_PROPS.forEach(prop => { (sourceSnapshot as any)[prop] = (local as any)[prop]; });
            }
            if (mode === 'three_way') {
                // An import can make a key more confidential. It makes one less confidential only when the
                // person importing chose that key (it exposes data; publishing asks again before it goes live).
                const sourceRank = confidentialityRank(k);
                const localRank = confidentialityRank(local);
                const lowered = sourceRank < localRank && lowerConfidentialityKeys.has(uniqueKey);
                const finalRank = lowered ? sourceRank : Math.max(sourceRank, localRank);
                next.confidential = finalRank === 2;
                next.confidentialLabelOnly = finalRank === 1;
                sourceSnapshot.hereConfidentiality = CONFIDENTIALITY_LEVELS[finalRank];
                if (sourceRank < localRank) {
                    // undefined in snapshots older than confidentiality in them: then it was never decided
                    const baseRank = base && (base.confidential !== undefined || base.confidentialLabelOnly !== undefined)
                        ? confidentialityRank(base) : null;
                    confidentiality = {
                        here: CONFIDENTIALITY_LEVELS[localRank],
                        source: CONFIDENTIALITY_LEVELS[sourceRank],
                        lowered,
                        // Decided at the last import: the source had this level then, and this editor kept the
                        // level it has now. A level raised here since (or not recorded) is a new decision.
                        keptBefore: baseRank === sourceRank && base?.hereConfidentiality === CONFIDENTIALITY_LEVELS[localRank],
                    };
                }
            }
            if (keptRemovals.length) {
                warnings.push(`Data key "${local.label || local.name}": kept ${keptRemovals.length} option${keptRemovals.length === 1 ? '' : 's'} the source removed, because other scripts still use them.`);
            }
        }

        const changedProps = !local ? [] : DATA_KEY_IMPORT_MERGED_PROPS.filter(prop => !sameImportValue((local as any)[prop], next[prop]));

        const isDifferentFromLocal = !local || (
            dataKeyToJSON(local) !== dataKeyToJSON(next as KeyWithoutOptions) ||
            !sameImportValue(local.options || [], next.options || []) ||
            DATA_KEY_IMPORT_MERGED_PROPS.some(prop => !sameImportValue((local as any)[prop], next[prop]))
        );

        return {
            ...(next as DataKey),
            id: local?.id,
            uuid: local?.uuid || uuidV4(),
            uniqueKey,
            sourceUniqueKey: k.uniqueKey,
            sourceSnapshot,
            addedOptions,
            removedOptions,
            changedProps: changedProps as string[],
            /** This editor's type before the import (absent for a new key). */
            previousDataType: local?.dataType,
            /** This editor's name before the import (absent for a new key). */
            previousName: local?.name,
            keptProps,
            isNew: !local,
            confidentiality,
            isDifferentFromLocal,
            isReferenced: referenced.has(k.uniqueKey),
            canSave: false,
        };
    });

    parsed = parsed.map(k => ({ ...k, canSave: k.isReferenced && k.isDifferentFromLocal }));

    const parsedByLocalUniqueKey = new Map(parsed.map(k => [k.uniqueKey, k]));

    // Resolve one reference: through the key map, then (for items without a usable keyId) by name +
    // label + type, then keep a keyId this editor already knows. Never invent a dangling id.
    const resolveKeyId = (keyId: string | undefined | null, k?: KeyWithoutOptions) => {
        const mapped = mapUniqueKey(keyId);
        if (mapped) return mapped;
        const byJSON = k ? pickDataKey(parsed, k)?.uniqueKey : undefined;
        if (byJSON) return byJSON;
        if (keyId && (localByUniqueKey.has(keyId) || parsedByLocalUniqueKey.has(keyId))) return keyId;
        if (keyId) warnings.push(`Reference "${k?.label || k?.name || keyId}" points to a data key the source editor does not have; it was imported without a link.`);
        return undefined;
    };
    // NUID Search fields: the source key through the key map, a key this editor already has, then
    // the one key here (or being imported) with the field's name and a type the field can use.
    const resolveNuidFieldKeyId = (f: { keyId?: string | null; key?: string | null; type?: string | null }) => {
        const mapped = mapUniqueKey(f.keyId);
        if (mapped) return mapped;
        if (f.keyId && (localByUniqueKey.has(f.keyId) || parsedByLocalUniqueKey.has(f.keyId))) return f.keyId;
        const name = `${f.key || ''}`.trim();
        if (!name) return undefined;
        const fits = (k: { name?: string | null; dataType?: string | null; uniqueKey?: string | null }) => (
            `${k.name || ''}`.trim() === name
            // a key the NUID Search page can use, of the kind this field is (choice or search)
            && getNuidFieldTypeForDataKey(k) === f.type
        );
        const candidates = Array.from(new Set([
            ...localDataKeys.filter(fits).map(k => k.uniqueKey),
            // An imported key only counts when this import saves it (or it is already here).
            ...parsed.filter(k => fits(k) && (!k.isNew || k.canSave)).map(k => k.uniqueKey),
        ].filter(Boolean)));
        return candidates.length === 1 ? candidates[0] : undefined;
    };

    const remapRefs = <T extends Record<string, any>>(obj: T): T => {
        const out: Record<string, any> = { ...obj };
        KEY_REFERENCE_PROPS.forEach(p => {
            if (p === 'keyId') return;
            if (out[p]) out[p] = mapUniqueKey(out[p]) || out[p];
        });
        return out as T;
    };

    return {
        dataKeys: parsed,

        drugsLibrary: importedDrugsLibraryItems,

        // A NUID Search field is its library key, matched by id, then by name and type. It never
        // keeps the source's id when that id means nothing here: that left fields pointing at
        // keys this library doesn't have. Unresolved, it comes in unlinked and the NUID Search
        // page links it (or offers to create the key).
        nuidSearchFields: importedNuidSearchFields.map(f => {
            const keyId = resolveNuidFieldKeyId(f);
            if (!keyId && f.keyId) {
                const name = f.label && f.key && f.label !== f.key ? `"${f.label}" (${f.key})` : `"${f.label || f.key || f.keyId}"`;
                warnings.push(`NUID Search field ${name}: its data key could not be matched in this library, so it was imported without a link. Link it on the script's NUID Search page.`);
            }
            return remapRefs({ ...f, keyId });
        }),

        diagnoses: importedDiagnoses.map(s => {
            const name = s.key || s.name;
            const keyId = resolveKeyId(s.keyId, { label: s.name, name, dataType: 'diagnosis' });
            return {
                ...s,
                keyId,
                symptoms: (s.symptoms || []).map(f => {
                    const name = f.key || f.name;
                    const keyId = resolveKeyId((f as any).keyId, { label: f.name, name, dataType: `diagnosis_symptom_${f.type}` });
                    return {
                        ...f,
                        keyId,
                    }
                }),
            };
        }),

        problems: importedProblems.map(s => {
            const name = s.key || s.name;
            const keyId = resolveKeyId(s.keyId, { label: s.name, name, dataType: 'problem' });
            return {
                ...s,
                keyId,
            };
        }),

        screens: importedScreens.map(s => {
            const keyId = resolveKeyId(s.keyId, { label: s.label, name: s.key, dataType: s.type }) || '';
            return remapRefs({
                ...s,
                keyId,
                fields: (s.fields || []).map(f => {
                    const keyId = resolveKeyId(f.keyId, { label: f.label, name: f.key, dataType: f.type });
                    return remapRefs({
                        ...f,
                        keyId,
                        items: (f.items || []).map(item => {
                            const keyId = resolveKeyId(item.keyId, {
                                label: item.label as string,
                                name: item.value as string,
                                dataType: 'option',
                            });
                            return {
                                ...item,
                                keyId,
                            };
                        }),
                    });
                }),
                items: (s.items || []).map(f => {
                    const name = f.key || f.id;
                    let dataType = 'option';
                    if (s.type === 'diagnosis') dataType = 'diagnosis';
                    const keyId = resolveKeyId(f.keyId, { label: f.label, name, dataType });
                    return remapRefs({
                        ...f,
                        keyId,
                    });
                }),
            });
        }),

        // Last: the mappings above add warnings while they run (properties are evaluated in order).
        warnings: Array.from(new Set(warnings)),
    };
}

/** Same rules as mergeOptionKeys in lib/import-merge.ts (kept here to avoid a dependency cycle). */
function mergeImportedOptionKeys({
    source,
    target,
    base,
    additiveOnly,
}: {
    source: string[];
    target: string[];
    base: string[] | null;
    additiveOnly: boolean;
}): { options: string[]; added: string[]; removed: string[] } {
    const unique = (list: string[]) => list.filter((o, i) => !!o && list.indexOf(o) === i);
    source = unique(source);
    target = unique(target);
    const targetSet = new Set(target);
    const sourceSet = new Set(source);
    const added = source.filter(o => !targetSet.has(o));
    if (additiveOnly) return { options: [...target, ...added], added, removed: [] };
    // without a base nothing is removed, but the order is the source's (see mergeOptionKeys)
    const baseSet = new Set(base || []);
    const removed = !base ? [] : target.filter(o => baseSet.has(o) && !sourceSet.has(o));
    const removedSet = new Set(removed);
    const result = [...source];
    target.forEach((o, index) => {
        if (sourceSet.has(o) || removedSet.has(o)) return;
        let insertAt = 0;
        for (let i = index - 1; i >= 0; i--) {
            const pos = result.indexOf(target[i]);
            if (pos >= 0) { insertAt = pos + 1; break; }
        }
        result.splice(insertAt, 0, o);
    });
    return { options: result, added, removed };
}

export function mergeScrappedKeys(...scrappedKeys: Scrapped[][]): KeyWithOptions[] {
    // Flat pushes rather than spread-accumulating reduces: the same three
    // levels, without copying the whole accumulator once per element.
    const _scrapped: Scrapped[] = [];
    for (const keys of scrappedKeys) for (const key of keys) _scrapped.push(key);

    const parents: any[] = [];
    const children: any[] = [];
    const grandChildren: any[] = [];
    for (const entry of _scrapped) {
        if (isDataKeyValid(entry.key)) parents.push(entry.key);
        for (const child of entry.key.children || []) {
            if (isDataKeyValid(child)) children.push(child);
            for (const grandChild of child.children || []) {
                if (isDataKeyValid(grandChild)) grandChildren.push(grandChild);
            }
        }
    }

    let scrapped = [...parents, ...children, ...grandChildren] as unknown as (KeyWithoutOptions & {
        children: KeyWithoutOptions[];
    })[];

    // Every entry's options are the children of every entry that serialises the
    // same way. Grouping once replaces a full scan (with a serialisation on both
    // sides) per entry — the second-largest cost in scrapping a script.
    const childrenByJSON = new Map<string, KeyWithoutOptions[]>();
    const jsonByIndex: string[] = [];
    scrapped.forEach((k, index) => {
        const json = dataKeyToJSON(k);
        jsonByIndex[index] = json;
        const list = childrenByJSON.get(json);
        if (list) list.push(...(k.children || []));
        else childrenByJSON.set(json, [...(k.children || [])]);
    });

    const merged: (KeyWithoutOptions & {
        options: KeyWithoutOptions[];
    })[] = scrapped.map((k, index) => ({
        ...k,
        options: removeDuplicateDataKeys(childrenByJSON.get(jsonByIndex[index]) || []),
    }));

    return merged;
}
