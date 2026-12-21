/**
 * Data contract: the shape of the data each script produces, i.e. what the
 * mobile app writes into a session and what the data pipeline reads.
 *
 *   { [scriptId]: { [dataKey]: { [screenId]: { type, options?, required?, min?, max?, condition? } } } }
 *
 * A key can sit on more than one screen of a script, so each screen keeps its own entry:
 * the contract does not depend on screen order.
 *
 * The editor builds it from screens, the app and the pipeline test against it,
 * and diffing two contracts shows which edits change the data downstream.
 */

export type ContractEntry = {
    type: string;
    options?: string[];
    required?: boolean;
    min?: string;
    max?: string;
    condition?: string;
};
export type DataContract = Record<string, Record<string, Record<string, ContractEntry>>>;

export type ContractChange = {
    scriptId: string;
    key?: string;
    kind:
        | "script_removed"
        | "key_removed"
        | "type_changed"
        | "option_removed" // breaking
        | "rule_changed" // rules
        | "key_added"
        | "option_added"; // additive
    detail?: string;
};

type ContractField = {
    key: string;
    type: string;
    dataType?: string;
    values?: string;
    items?: { value: string | number }[] | string;
    optional?: boolean;
    condition?: string;
    minValue?: string;
    maxValue?: string;
    minDate?: string;
    maxDate?: string;
    minTime?: string;
    maxTime?: string;
    minLength?: string;
    maxLength?: string;
};

type ContractScreen = {
    screenId?: string | null;
    scriptId: string | null;
    // Devices know screens and scripts carried over from the old editor by their old ids.
    oldScreenId?: string | null;
    oldScriptId?: string | null;
    type: string;
    key?: string | null;
    dataType?: string | null;
    condition?: string | null;
    fields?: ContractField[] | string;
    items?: { id: string; key?: string; dataType?: string | null }[] | string;
};

const clean = (s: unknown) => `${s ?? ""}`.trim();

// Script ids, keys and screen ids come from user-edited screens: never use one that names an
// Object property, so writing contract[a][b][c] can't reach Object.prototype.
const UNSAFE_KEYS = ["__proto__", "constructor", "prototype"];
const safeKey = (s: unknown) => {
    const key = clean(s);
    return UNSAFE_KEYS.includes(key) ? "" : key;
};

// Older rows store fields/items as a JSON string ("[]" or "[{...}]"): accept both.
function list<T>(v: unknown): T[] {
    if (Array.isArray(v)) return v;
    if (typeof v !== "string") return [];
    try {
        const parsed = JSON.parse(v);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

// Keep only the props that are set, so entries stay small and comparable.
function entry(e: ContractEntry): ContractEntry {
    return Object.fromEntries(
        Object.entries(e).filter(([, v]) => v !== "" && v !== undefined && !(Array.isArray(v) && !v.length)),
    ) as ContractEntry;
}

// Dropdown options: items[] when present, else "value,label" lines.
function fieldOptions(field: ContractField) {
    const fromItems = list<{ value: string | number }>(field.items).map((i) => clean(i.value));
    const fromValues = clean(field.values)
        .split("\n")
        .map((line) => clean(line.split(",")[0]));
    return (fromItems.length ? fromItems : fromValues).filter(Boolean);
}

export function buildDataContract(screens: ContractScreen[]): DataContract {
    const contract: DataContract = Object.create(null);

    const add = (scriptId: string, key: string, screenId: string, value: ContractEntry) => {
        if (!key) return;
        const keys = (contract[scriptId] ||= Object.create(null));
        const byScreen = (keys[key] ||= Object.create(null));
        byScreen[screenId] = entry(value);
    };

    for (const screen of screens) {
        // Keyed by the ids devices store in sessions (see mapNewScreenToOld).
        const scriptId = safeKey(screen.oldScriptId || screen.scriptId);
        if (!scriptId) continue;
        const screenId = safeKey(screen.oldScreenId || screen.screenId);

        // Select screens store one value per item: item.key on checklists, item.id elsewhere.
        add(scriptId, safeKey(screen.key), screenId, {
            type: clean(screen.dataType) || screen.type,
            options: list<{ id: string; key?: string }>(screen.items)
                .map((i) => clean(screen.type === "checklist" ? i.key || i.id : i.id))
                .filter(Boolean),
            condition: clean(screen.condition),
        });

        for (const field of list<ContractField>(screen.fields)) {
            add(scriptId, safeKey(field.key), screenId, {
                type: clean(field.dataType) || field.type,
                options: fieldOptions(field),
                required: !field.optional,
                min: clean(field.minValue || field.minDate || field.minTime || field.minLength),
                max: clean(field.maxValue || field.maxDate || field.maxTime || field.maxLength),
                condition: clean(field.condition),
            });
        }
    }

    return contract;
}

/**
 * The screens devices will have after a publish: the published screens, less the deletions being
 * published, with the drafts being published in their place.
 */
export function screensAfterPublish<T extends { screenId?: string | null; scriptId?: string | null }>(
    published: T[],
    drafts: T[],
    deleted: { scriptIds: string[]; screenIds: string[] },
): T[] {
    const replaced = new Set([...drafts.map((s) => s.screenId), ...deleted.screenIds]);
    const kept = published.filter((s) => !replaced.has(s.screenId) && !deleted.scriptIds.includes(`${s.scriptId}`));
    return [...kept, ...drafts];
}

const show = (v: unknown) => (v === undefined || v === "" ? "none" : `${v}`);

function ruleChanges(was: ContractEntry, now: ContractEntry) {
    const changes: string[] = [];
    if (!!was.required !== !!now.required) changes.push(was.required ? "required → optional" : "optional → required");
    if (was.min !== now.min) changes.push(`min ${show(was.min)} → ${show(now.min)}`);
    if (was.max !== now.max) changes.push(`max ${show(was.max)} → ${show(now.max)}`);
    if (was.condition !== now.condition) changes.push("condition changed");
    return changes;
}

/**
 * breaking: data that already exists loses its meaning (key/type/option gone).
 * rules:    the data is still valid but collected differently (required, limits, conditions).
 * additive: new data only.
 */
export function diffDataContracts(before: DataContract, after: DataContract) {
    const breaking: ContractChange[] = [];
    const rules: ContractChange[] = [];
    const additive: ContractChange[] = [];
    // A key on several screens can give the same change more than once: report it once.
    const seen = new Set<string>();
    const push = (into: ContractChange[], change: ContractChange) => {
        const id = JSON.stringify(change);
        if (seen.has(id)) return;
        seen.add(id);
        into.push(change);
    };

    for (const [scriptId, beforeKeys] of Object.entries(before)) {
        const afterKeys = after[scriptId];
        if (!afterKeys) {
            push(breaking, { scriptId, kind: "script_removed" });
            continue;
        }

        for (const [key, wasByScreen] of Object.entries(beforeKeys)) {
            const nowByScreen = afterKeys[key];
            if (!nowByScreen) {
                push(breaking, { scriptId, key, kind: "key_removed" });
                continue;
            }

            for (const [was, now] of matchingEntries(wasByScreen, nowByScreen)) {
                if (now.type !== was.type)
                    push(breaking, { scriptId, key, kind: "type_changed", detail: `${was.type} → ${now.type}` });

                const removed = (was.options || []).filter((o) => !now.options?.includes(o));
                const added = (now.options || []).filter((o) => !was.options?.includes(o));
                if (removed.length)
                    push(breaking, { scriptId, key, kind: "option_removed", detail: removed.join(", ") });
                if (added.length) push(additive, { scriptId, key, kind: "option_added", detail: added.join(", ") });

                const changedRules = ruleChanges(was, now);
                if (changedRules.length)
                    push(rules, { scriptId, key, kind: "rule_changed", detail: changedRules.join(", ") });
            }
        }
    }

    for (const [scriptId, afterKeys] of Object.entries(after)) {
        for (const key of Object.keys(afterKeys)) {
            if (!before[scriptId]?.[key]) push(additive, { scriptId, key, kind: "key_added" });
        }
    }

    return { breaking, rules, additive };
}

/**
 * Pairs a key's entries before and after by screen. When the key moved to other screens
 * (no screen in common), compares the first entry of each side, by screen id.
 */
function matchingEntries(was: Record<string, ContractEntry>, now: Record<string, ContractEntry>) {
    const common = Object.keys(was).filter((screenId) => now[screenId]);
    if (common.length) return common.map((screenId) => [was[screenId], now[screenId]] as const);
    const first = (byScreen: Record<string, ContractEntry>) => byScreen[Object.keys(byScreen).sort()[0]];
    return [[first(was), first(now)] as const];
}

/** What the editor needs to show a data-change warning: the changes and their script titles. */
export type DataContractWarning = {
    breaking: ContractChange[];
    rules: ContractChange[];
    scriptTitles: Record<string, string>;
};

export function toDataContractWarning(
    diff: ReturnType<typeof diffDataContracts>,
    titleFor: (scriptId: string) => string | undefined = () => undefined,
): DataContractWarning | undefined {
    if (!diff.breaking.length && !diff.rules.length) return undefined;
    const ids = new Set([...diff.breaking, ...diff.rules].map((c) => c.scriptId));
    const scriptTitles = Object.fromEntries([...ids].map((id) => [id, titleFor(id) || id]));
    return { breaking: diff.breaking, rules: diff.rules, scriptTitles };
}

const LABELS: Record<ContractChange["kind"], string> = {
    script_removed: "script removed",
    key_removed: "key removed",
    type_changed: "type changed",
    option_removed: "option removed",
    rule_changed: "rule changed",
    key_added: "key added",
    option_added: "option added",
};

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function describeContractChange(c: ContractChange, scriptTitle = c.scriptId) {
    return escapeHtml(
        `• ${scriptTitle}${c.key ? ` › ${c.key}` : ""}: ${LABELS[c.kind]}${c.detail ? ` (${c.detail})` : ""}`,
    );
}

/** Warning lines for the editor (save and publish): breaking changes first, then rule changes. */
export function describeContractDiff(
    diff: ReturnType<typeof diffDataContracts>,
    titleFor: (scriptId: string) => string | undefined = () => undefined,
    limit = 15,
) {
    const section = (changes: ContractChange[], headline: string) => {
        if (!changes.length) return [];
        const lines = changes.slice(0, limit).map((c) => describeContractChange(c, titleFor(c.scriptId) || c.scriptId));
        if (changes.length > limit) lines.push(`• …and ${changes.length - limit} more`);
        return [headline, ...lines];
    };
    const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

    return [
        ...section(
            diff.breaking,
            `${n(diff.breaking.length, "change alters", "changes alter")} data that devices and the data pipeline already rely on:`,
        ),
        ...section(
            diff.rules,
            `${n(diff.rules.length, "field is", "fields are")} now collected differently from what devices have (required, limits or conditions):`,
        ),
    ];
}
