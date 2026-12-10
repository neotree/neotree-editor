/**
 * Data contract: the shape of the data each script produces, i.e. what the
 * mobile app writes into a session and what the data pipeline reads.
 *
 *   { [scriptId]: { [dataKey]: { type, options?, required?, min?, max?, condition? } } }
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
export type DataContract = Record<string, Record<string, ContractEntry>>;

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
    scriptId: string | null;
    type: string;
    key?: string | null;
    dataType?: string | null;
    condition?: string | null;
    fields?: ContractField[] | string;
    items?: { id: string; key?: string; dataType?: string | null }[] | string;
};

const clean = (s: unknown) => `${s ?? ""}`.trim();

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
    // No prototype: keys come from user-edited screens, so a key like "__proto__" must stay a plain entry.
    const contract: DataContract = Object.create(null);

    for (const screen of screens) {
        if (!screen.scriptId) continue;
        const keys = (contract[screen.scriptId] ||= Object.create(null));

        // Select / checklist screens store one value per item: item.key, else item.id.
        if (clean(screen.key)) {
            keys[clean(screen.key)] = entry({
                type: clean(screen.dataType) || screen.type,
                options: list<{ id: string; key?: string }>(screen.items)
                    .map((i) => clean(i.key || i.id))
                    .filter(Boolean),
                condition: clean(screen.condition),
            });
        }

        for (const field of list<ContractField>(screen.fields)) {
            if (!clean(field.key)) continue;
            keys[clean(field.key)] = entry({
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

    for (const [scriptId, beforeKeys] of Object.entries(before)) {
        const afterKeys = after[scriptId];
        if (!afterKeys) {
            breaking.push({ scriptId, kind: "script_removed" });
            continue;
        }

        for (const [key, was] of Object.entries(beforeKeys)) {
            const now = afterKeys[key];
            if (!now) {
                breaking.push({ scriptId, key, kind: "key_removed" });
                continue;
            }
            if (now.type !== was.type)
                breaking.push({ scriptId, key, kind: "type_changed", detail: `${was.type} → ${now.type}` });

            const removed = (was.options || []).filter((o) => !now.options?.includes(o));
            const added = (now.options || []).filter((o) => !was.options?.includes(o));
            if (removed.length) breaking.push({ scriptId, key, kind: "option_removed", detail: removed.join(", ") });
            if (added.length) additive.push({ scriptId, key, kind: "option_added", detail: added.join(", ") });

            const changedRules = ruleChanges(was, now);
            if (changedRules.length)
                rules.push({ scriptId, key, kind: "rule_changed", detail: changedRules.join(", ") });
        }
    }

    for (const [scriptId, afterKeys] of Object.entries(after)) {
        for (const key of Object.keys(afterKeys)) {
            if (!before[scriptId]?.[key]) additive.push({ scriptId, key, kind: "key_added" });
        }
    }

    return { breaking, rules, additive };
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
