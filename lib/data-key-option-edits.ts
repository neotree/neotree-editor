import { normalizeDataKeyType } from './data-key-types';

/**
 * The pending option edits of a parent data key in the editor, applied on save:
 * - `options`: the option list that will be saved;
 * - `deletedUniqueKeys`: saved options leaving the list. Every question owned by
 *   the parent (screens, fields, diagnoses and problems keyed by it) loses them;
 * - `optionReplacements`: removed option -> the key that takes its place in
 *   those questions. The replacement is in `options` (where the removed option
 *   was), so the parent keeps offering it.
 *
 * Adding an option never touches questions: only removals and replacements do.
 */
export type DataKeyOptionEdits = {
    options: string[];
    deletedUniqueKeys: string[];
    optionReplacements: Record<string, string>;
};

const clean = (value?: string | null) => `${value || ''}`.trim();

function withoutReplacementsTo(replacements: Record<string, string>, target: string) {
    return Object.fromEntries(Object.entries(replacements).filter(([, to]) => to !== target));
}

/**
 * Unlink `child` from the parent: it leaves the option list and, when it was a saved
 * option, every question owned by the parent (no replacement). A replacement that was
 * pointing at `child` is dropped: the option it replaced is then simply removed.
 */
export function unlinkOptionEdit(
    state: DataKeyOptionEdits,
    { child, savedOptions }: { child: string; savedOptions: string[]; },
): DataKeyOptionEdits {
    const key = clean(child);
    if (!key) return state;

    const optionReplacements = withoutReplacementsTo({ ...state.optionReplacements }, key);
    delete optionReplacements[key];

    return {
        options: state.options.filter((option) => option !== key),
        deletedUniqueKeys: savedOptions.includes(key)
            ? Array.from(new Set([...state.deletedUniqueKeys, key]))
            : state.deletedUniqueKeys.filter((k) => k !== key),
        optionReplacements,
    };
}

/**
 * Replace `child` with `replacement` (any compatible key from the library): the
 * replacement takes the child's place in the option list (or the child is just
 * removed when the replacement is already an option), and, when the child was a
 * saved option, takes its place in every question owned by the parent.
 */
export function replaceOptionEdit(
    state: DataKeyOptionEdits,
    { child, replacement, savedOptions }: { child: string; replacement: string; savedOptions: string[]; },
): DataKeyOptionEdits {
    const from = clean(child);
    const to = clean(replacement);
    if (!from || !to || from === to) return state;

    // The replacement was itself queued for removal: choosing it again keeps it.
    let deletedUniqueKeys = state.deletedUniqueKeys.filter((k) => k !== to);
    const optionReplacements = { ...state.optionReplacements };
    delete optionReplacements[to];

    // An earlier replacement pointing at `from` (an unsaved option) now points at `to`.
    for (const [removed, target] of Object.entries(optionReplacements)) {
        if (target === from) optionReplacements[removed] = to;
    }

    const options = state.options.includes(to)
        ? state.options.filter((option) => option !== from)
        : state.options.map((option) => (option === from ? to : option));
    if (!options.includes(to)) options.push(to);

    if (savedOptions.includes(from)) {
        deletedUniqueKeys = Array.from(new Set([...deletedUniqueKeys, from]));
        optionReplacements[from] = to;
    } else {
        deletedUniqueKeys = deletedUniqueKeys.filter((k) => k !== from);
        delete optionReplacements[from];
    }

    return { options, deletedUniqueKeys, optionReplacements };
}

/**
 * Undo a pending unlink or replacement of `uniqueKey`. A replacement that only
 * came in through this replacement goes back out, and the option returns to its place.
 */
export function undoOptionEdit(
    state: DataKeyOptionEdits,
    { uniqueKey, savedOptions }: { uniqueKey: string; savedOptions: string[]; },
): DataKeyOptionEdits {
    const key = clean(uniqueKey);
    if (!key) return state;

    const optionReplacements = { ...state.optionReplacements };
    const replacement = optionReplacements[key];
    delete optionReplacements[key];

    let options = [...state.options];
    const replacementStillUsed = !!replacement && Object.values(optionReplacements).includes(replacement);
    const replacementIndex = replacement ? options.indexOf(replacement) : -1;

    if (!options.includes(key)) {
        if (replacementIndex >= 0 && !savedOptions.includes(replacement) && !replacementStillUsed) {
            // The replacement only came in to take this option's place: swap back.
            options[replacementIndex] = key;
        } else {
            // Back where it was saved, as far as the current list allows.
            const savedIndex = savedOptions.indexOf(key);
            const before = savedOptions.slice(0, Math.max(savedIndex, 0)).filter((o) => options.includes(o));
            const anchor = before.length ? options.indexOf(before[before.length - 1]) + 1 : 0;
            options = savedIndex < 0
                ? [...options, key]
                : [...options.slice(0, anchor), key, ...options.slice(anchor)];
        }
    }

    return {
        options,
        deletedUniqueKeys: state.deletedUniqueKeys.filter((k) => k !== key),
        optionReplacements,
    };
}

type CandidateKey = {
    uniqueKey: string;
    dataType?: string | null;
    options?: string[] | null;
    isDeleted?: boolean | null;
};

/**
 * Keys from the whole library that can replace `child` as an option of `parentUniqueKey`:
 * same data type, not the parent or the child itself, no circular option reference.
 * Keys already in the option list are included (the child is then merged into them).
 */
export function getOptionReplacementCandidates<T extends CandidateKey>({
    dataKeys,
    parentUniqueKey,
    child,
}: {
    dataKeys: T[];
    parentUniqueKey: string;
    child: CandidateKey;
}): T[] {
    const parent = clean(parentUniqueKey);
    const childKey = clean(child.uniqueKey);
    const childType = normalizeDataKeyType(child.dataType);

    // A key would create a cycle when the parent is among its descendants, i.e. when it is an
    // ancestor of the parent. Found in one walk up the option graph instead of one walk per
    // candidate (the library has thousands of keys of the same type).
    const ancestorsOfParent = new Set<string>();
    if (parent) {
        const parentsOf = new Map<string, string[]>();
        for (const key of dataKeys) {
            const owner = clean(key.uniqueKey);
            for (const option of key.options || []) {
                const optionKey = clean(option);
                if (!optionKey) continue;
                parentsOf.set(optionKey, [...(parentsOf.get(optionKey) || []), owner]);
            }
        }
        const stack = [parent];
        while (stack.length) {
            for (const owner of parentsOf.get(stack.pop()!) || []) {
                if (ancestorsOfParent.has(owner)) continue;
                ancestorsOfParent.add(owner);
                stack.push(owner);
            }
        }
    }

    return dataKeys.filter((key) => {
        const uniqueKey = clean(key.uniqueKey);
        if (!uniqueKey || uniqueKey === childKey || uniqueKey === parent) return false;
        if (key.isDeleted) return false;
        if (normalizeDataKeyType(key.dataType) !== childType) return false;
        if (ancestorsOfParent.has(uniqueKey)) return false;
        return true;
    });
}

/** An option that has options of its own can't be replaced (the server refuses it too). */
export function isReplaceableOption(child: { options?: string[] | null; missing?: boolean; }) {
    return !child.missing && !(child.options || []).length;
}
