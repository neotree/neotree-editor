/**
 * What an import from another editor would do, shown before anything is saved.
 * Shared by the server (app/actions/scripts.ts) and the import/export modals, so keep it dependency-free.
 */

export type ScriptImportEntityCounts = {
    added: number;
    updated: number;
    unchanged: number;
    removed: number;
    kept: number;
    /** Content unchanged, but the position changes (to follow the source's order). */
    moved: number;
};

export type ScriptImportChange = {
    kind:
        | 'added_from_source'
        | 'removed_by_source'
        | 'kept_target_only'
        | 'kept_target_removal'
        | 'conflict_source_wins'
        | 'conflict_kept_target'
        | 'replaced_without_history'
        | 'kept_target_value';
    path: string;
    label?: string;
    /** Properties concerned (replaced_without_history, kept_target_value). */
    props?: string[];
};

/**
 * An option a question here has and the source's question does not (and that no earlier import shows the
 * source removing). The person importing decides whether it goes (copyScripts' removeTargetOnlyOptions).
 */
export type ScriptImportTargetOnlyOption = {
    /** Stable between the preview and the import: screen id | field id (or "items") | item id. */
    id: string;
    /** Screen > question */
    path: string;
    label: string;
    value: string;
    /**
     * The source's library has this option's data key: the source knows the option but its question does
     * not offer it, so it was most likely removed there on purpose. These are ticked for removal by default.
     */
    knownOnSource: boolean;
    /**
     * The source's question has an option with the same label (this code): most likely the source
     * replaced this one with it. Also ticked for removal by default.
     */
    sameLabelOnSource?: string;
    /**
     * Conditions of the script (as the import leaves it) that compare the question against this option:
     * removing it would leave them invalid, so it is never suggested for removal.
     */
    usedBy?: string[];
    /** This preview removes it (it was chosen). */
    removed: boolean;
};

export type ConfidentialityLevel = 'confidential' | 'label_only' | 'none';

export type ScriptImportConfidentiality = {
    /** This editor's uniqueKey: what lowerConfidentiality takes. */
    uniqueKey: string;
    label: string;
    name: string;
    here: ConfidentialityLevel;
    source: ConfidentialityLevel;
    /** This preview lowers it (it was chosen). */
    lowered: boolean;
    /** The source already had this level at the last import, and this editor kept its own then. */
    keptBefore: boolean;
    /** Scripts here that use the key (preview only). */
    usedIn?: { scriptId: string; title: string }[];
};

export type ScriptImportPreview = {
    mode: 'merge' | 'new_copy';
    sourceScript: { scriptId: string; title: string };
    targetScript?: { scriptId: string; title: string } | null;
    /** No earlier import into this script is known, so nothing that only exists here is removed. */
    firstImport: boolean;
    /** The import would not change anything. */
    upToDate: boolean;
    /** Script-level settings that change (title, print sections, NUID search fields, ...). */
    scriptChanges?: string[];
    screens: ScriptImportEntityCounts;
    diagnoses: ScriptImportEntityCounts;
    problems: ScriptImportEntityCounts;
    options: {
        added: number;
        removedBySource: number;
        keptTargetOnly: number;
        conflicts: number;
    };
    /**
     * First import only: screens, fields and options here whose values differ from the source and take
     * the source's values (with no shared history it can't be told which side changed them).
     */
    replacedWithoutHistory?: number;
    /**
     * An earlier import is known, but not what this editor had once it was published (records made before
     * that was kept). Where this editor differs from the source, the source's version is used and listed.
     */
    targetHistoryUnknown?: boolean;
    /** Options only questions here have (see ScriptImportTargetOnlyOption). */
    targetOnlyOptions?: ScriptImportTargetOnlyOption[];
    /**
     * Conditions of this script the import would leave invalid (checked as the condition report checks them,
     * against the library as the import leaves it), and how many it fixes. Absent when nothing changes.
     */
    conditionImpact?: {
        /** Invalid after the import and not before, capped at 50 (see added). */
        findings: { location: string; message: string; href: string }[];
        added: number;
        fixed: number;
    };
    removedEntities: { kind: 'screen' | 'diagnosis' | 'problem'; title: string; reason: string }[];
    keptEntities: { kind: 'screen' | 'diagnosis' | 'problem'; title: string }[];
    /** Option-level changes, capped (see changesTruncated). */
    changes: ScriptImportChange[];
    changesTruncated: number;
    dataKeys: {
        created: number;
        updated: number;
        optionsAdded: number;
        optionsRemoved: number;
        /** Per key: new, options added/removed, and properties (label, type...) that change. */
        details: {
            label: string;
            isNew: boolean;
            added: number;
            removed: number;
            changed?: string[];
            /** Changed here since the last import and not on the source: this editor's value stays. */
            kept?: string[];
        }[];
        /**
         * Keys the source has less confidential than this editor (three-way imports). Each stays as it is here
         * unless the person importing chose to lower it (copyScripts' lowerConfidentiality).
         */
        confidentiality?: ScriptImportConfidentiality[];
        /**
         * Keys here whose type the import changes. `related` when the two types are kinds of the same thing
         * (dropdown and single select, option and diagnosis, number and timer, date and date-time); otherwise
         * questions here that use the key may stop working as they do. Absent when there are none.
         */
        typeChanges?: { uniqueKey: string; label: string; name: string; from: string; to: string; related: boolean; usedIn?: { scriptId: string; title: string }[] }[];
        /**
         * Keys and options whose name the import changes: the name is what devices record (the field, or
         * the option's value), so in every script using it data recorded from now on is stored under the
         * new name. usedIn (dry runs) lists the scripts here other than the imported one. Capped at
         * RENAMES_SHOWN, see totalRenames. Absent when there are none.
         */
        renames?: { uniqueKey: string; label: string; from: string; to: string; dataType: string; usedIn?: { scriptId: string; title: string }[] }[];
        totalRenames?: number;
        /**
         * Other scripts here that use the updated keys: saving a key updates every script using it (as an
         * edit in the data keys library does), so these become drafts too. Absent when there are none.
         */
        otherScripts?: {
            /** The scripts with the most changes first, capped at 50 (see totalScripts). */
            scripts: { scriptId: string; title: string; screens: number; diagnoses: number; problems: number; settings: boolean }[];
            totalScripts: number;
            screens: number;
            diagnoses: number;
            problems: number;
            /** Of those, items another user has unpublished changes in (the update goes into their draft). */
            othersDrafts: number;
            /**
             * Scripts whose settings the import rewrites (so they get a draft) and whose NUID Search fields
             * would still stop a publish afterwards: a field linked to no key of this library, for example.
             */
            publishBlockers?: { scriptId: string; title: string; errors: string[] }[];
        };
    };
    /**
     * Items here linked to a library key that, after the import, has another name, where the source's item has
     * no link: they are imported unlinked. optionId: an option only this editor has (a
     * ScriptImportTargetOnlyOption id), which isn't imported at all when it is ticked for removal. Only in a
     * preview; an import says it in its warnings.
     */
    unlinkedReferences?: ScriptImportUnlinkedReference[];
    /** NUID Search fields of the imported script itself that would stop a publish after the import (as the publish checks them). */
    publishBlockers?: { scriptId: string; title: string; errors: string[] }[];
    warnings: string[];
    /** The import needs an explicit confirmation before it can run. */
    requiresConfirmation?: {
        sourceMismatch?: string;
    } | null;
};

export const EMPTY_ENTITY_COUNTS: ScriptImportEntityCounts = { added: 0, updated: 0, unchanged: 0, removed: 0, kept: 0, moved: 0 };

export type ScriptImportRename = NonNullable<ScriptImportPreview['dataKeys']['renames']>[number];

/**
 * The keys and options an import renames here: an existing key whose name changes. The name is what
 * devices record, so the comparison is exact (a change of case is a rename too).
 */
export function importedKeyRenames(keys: {
    uniqueKey?: string | null;
    name?: string | null;
    label?: string | null;
    dataType?: string | null;
    previousName?: string | null;
    isNew?: boolean;
}[]): ScriptImportRename[] {
    return keys
        .filter(k => !k.isNew && !!`${k.previousName ?? ''}` && !!`${k.name ?? ''}` && `${k.previousName}` !== `${k.name}`)
        .map(k => ({
            uniqueKey: `${k.uniqueKey ?? ''}`,
            label: `${k.label || k.name || ''}`,
            from: `${k.previousName}`,
            to: `${k.name}`,
            dataType: `${k.dataType || ''}`,
        }));
}

/** Renames other scripts use first (those change data the import isn't about), then by label. */
export function sortImportRenames<T extends ScriptImportRename>(renames: T[]): T[] {
    const elsewhere = (r: ScriptImportRename) => r.usedIn?.length ? 1 : 0;
    return [...renames].sort((a, b) => elsewhere(b) - elsewhere(a) || a.label.localeCompare(b.label));
}

export type ScriptImportUnlinkedReference = { name: string; keyName: string; label: string; optionId?: string };

/** The warning for ScriptImportPreview.unlinkedReferences, without the options ticked for removal (null: none left). */
export function unlinkedReferencesWarning(list: ScriptImportUnlinkedReference[], removedOptionIds: Iterable<string> = []): string | null {
    const removed = new Set(removedOptionIds);
    const left = list.filter(u => !u.optionId || !removed.has(u.optionId));
    if (!left.length) return null;
    const sample = left.slice(0, 5).map(u => `"${u.label}" (${u.name}, key ${u.keyName})`).join('; ');
    const more = left.length > 5 ? ` and ${left.length - 5} more` : '';
    return `${left.length === 1 ? '1 item here is' : `${left.length} items here are`} linked to a library key with another name, and the source has no link for them: they are imported without a link, as on the source: ${sample}${more}.`;
}
