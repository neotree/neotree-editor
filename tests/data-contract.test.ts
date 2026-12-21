import assert from "assert";

import {
    buildDataContract,
    describeContractChange,
    describeContractDiff,
    diffDataContracts,
} from "../lib/data-contract";

const screens = [
    {
        screenId: "f1",
        scriptId: "s1",
        type: "form",
        fields: [
            { key: "Weight", type: "number", dataType: "number", minValue: "0.3", maxValue: "7" },
            { key: "Sex", type: "dropdown", dataType: "dropdown", values: "M,Male\nF,Female\n" },
            { key: "Mode", type: "dropdown", items: [{ value: "SVD" }, { value: "CS" }], optional: true },
            { key: "Temp", type: "number", condition: "$Fever = true" },
            { key: "", type: "text" },
        ],
    },
    {
        screenId: "o1",
        scriptId: "s1",
        type: "single_select",
        key: "Outcome",
        dataType: "id",
        items: [{ id: "DC" }, { id: "NND" }],
    },
    {
        screenId: "c1",
        scriptId: "s1",
        type: "checklist",
        key: "Signs",
        items: [
            { id: "x1", key: "Fever" },
            { id: "x2", key: "Cough" },
        ],
    },
    { scriptId: null, type: "form", fields: [{ key: "Ignored", type: "text" }] },
];

const before = buildDataContract(screens);

// The contract has no prototype, so compare a plain copy.
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

// Build: every data key, per screen, with its type, options and collection rules; nothing for blank keys or orphans.
assert.deepStrictEqual(plain(before), {
    s1: {
        Weight: { f1: { type: "number", required: true, min: "0.3", max: "7" } },
        Sex: { f1: { type: "dropdown", options: ["M", "F"], required: true } },
        Mode: { f1: { type: "dropdown", options: ["SVD", "CS"], required: false } },
        Temp: { f1: { type: "number", required: true, condition: "$Fever = true" } },
        Outcome: { o1: { type: "id", options: ["DC", "NND"] } },
        Signs: { c1: { type: "checklist", options: ["Fever", "Cough"] } },
    },
});

// No change, no findings.
assert.deepStrictEqual(diffDataContracts(before, before), { breaking: [], rules: [], additive: [] });

// Breaking, rule and additive changes are told apart.
const after = buildDataContract([
    {
        screenId: "f1",
        scriptId: "s1",
        type: "form",
        fields: [
            { key: "Weight", type: "text", dataType: "text", minValue: "0.3", maxValue: "7" }, // type changed
            { key: "Sex", type: "dropdown", values: "M,Male\nU,Unknown", optional: true }, // F removed, U added, required → optional
            { key: "Mode", type: "dropdown", items: [{ value: "SVD" }, { value: "CS" }] }, // optional → required
            { key: "Temp", type: "number", condition: "" }, // condition removed
            { key: "Apgar", type: "number" }, // key added
        ],
    },
    {
        screenId: "o1",
        scriptId: "s1",
        type: "single_select",
        key: "Outcome",
        dataType: "id",
        items: [{ id: "DC" }, { id: "NND" }],
    },
    // Signs screen removed → key removed
]);

const diff = diffDataContracts(before, after);
assert.deepStrictEqual(diff.breaking, [
    { scriptId: "s1", key: "Weight", kind: "type_changed", detail: "number → text" },
    { scriptId: "s1", key: "Sex", kind: "option_removed", detail: "F" },
    { scriptId: "s1", key: "Signs", kind: "key_removed" },
]);
assert.deepStrictEqual(diff.rules, [
    { scriptId: "s1", key: "Sex", kind: "rule_changed", detail: "required → optional" },
    { scriptId: "s1", key: "Mode", kind: "rule_changed", detail: "optional → required" },
    { scriptId: "s1", key: "Temp", kind: "rule_changed", detail: "condition changed" },
]);
assert.deepStrictEqual(diff.additive, [
    { scriptId: "s1", key: "Sex", kind: "option_added", detail: "U" },
    { scriptId: "s1", key: "Apgar", kind: "key_added" },
]);

// Limits are compared, and an unset limit reads as "none".
const limits = diffDataContracts(
    buildDataContract([
        { scriptId: "s1", type: "form", fields: [{ key: "Weight", type: "number", minValue: "0.3", maxValue: "7" }] },
    ]),
    buildDataContract([{ scriptId: "s1", type: "form", fields: [{ key: "Weight", type: "number", minValue: "0" }] }]),
);
assert.deepStrictEqual(limits.rules, [
    { scriptId: "s1", key: "Weight", kind: "rule_changed", detail: "min 0.3 → 0, max 7 → none" },
]);

// A whole script disappearing is one breaking change, not one per key.
assert.deepStrictEqual(diffDataContracts(before, {}).breaking, [{ scriptId: "s1", kind: "script_removed" }]);

// New scripts are additive only.
const fresh = diffDataContracts({}, before);
assert.strictEqual(fresh.breaking.length + fresh.rules.length, 0);

// Warning text: breaking first, then rules; additive changes are not warned about; HTML is escaped.
assert.strictEqual(
    describeContractChange(diff.breaking[0], "Admission"),
    "• Admission › Weight: type changed (number → text)",
);
assert.strictEqual(
    describeContractChange({ scriptId: "s1", key: "<b>", kind: "key_removed" }),
    "• s1 › &#60;b&#62;: key removed",
);

const lines = describeContractDiff(diff, () => "Admission");
assert.strictEqual(lines.length, 1 + 3 + 1 + 3);
assert.match(lines[0], /^3 changes alter data/);
assert.match(lines[4], /^3 fields are now collected differently/);
assert.strictEqual(lines[5], "• Admission › Sex: rule changed (required → optional)");
assert.deepStrictEqual(describeContractDiff({ breaking: [], rules: [], additive: diff.additive }), []);

console.log("data-contract tests passed");

// Older rows store fields/items as JSON strings; both forms give the same contract.
assert.deepStrictEqual(
    plain(
        buildDataContract([
            { scriptId: "s2", type: "single_select", key: "Heart", items: JSON.stringify([{ id: "N" }, { id: "S" }]) },
            { scriptId: "s2", type: "form", fields: JSON.stringify([{ key: "Age", type: "number" }]) },
            { scriptId: "s2", type: "yesno", key: "Yes", fields: "[]", items: "not json" },
        ]),
    ),
    {
        s2: {
            Heart: { "": { type: "single_select", options: ["N", "S"] } },
            Age: { "": { type: "number", required: true } },
            Yes: { "": { type: "yesno" } },
        },
    },
);
console.log("data-contract string-storage tests passed");

// Text fields limit length with minLength/maxLength (Min/Max characters).
assert.deepStrictEqual(
    diffDataContracts(
        buildDataContract([
            { scriptId: "s3", type: "form", fields: [{ key: "ID", type: "text", minLength: "4", maxLength: "10" }] },
        ]),
        buildDataContract([
            { scriptId: "s3", type: "form", fields: [{ key: "ID", type: "text", minLength: "4", maxLength: "8" }] },
        ]),
    ).rules,
    [{ scriptId: "s3", key: "ID", kind: "rule_changed", detail: "max 10 → 8" }],
);
console.log("data-contract text-length tests passed");

// Script ids, keys and screen ids come from user-edited screens: names of Object properties are
// left out, so nothing can reach Object.prototype.
const unsafe = buildDataContract([
    { screenId: "u1", scriptId: "__proto__", type: "form", fields: [{ key: "Polluted", type: "text" }] },
    {
        screenId: "constructor",
        scriptId: "s4",
        type: "form",
        fields: [
            { key: "__proto__", type: "text" },
            { key: "prototype", type: "text" },
            { key: "Safe", type: "text" },
        ],
    },
]);
assert.strictEqual(({} as Record<string, unknown>).Polluted, undefined);
assert.strictEqual(({} as Record<string, unknown>).type, undefined);
assert.deepStrictEqual(plain(unsafe), { s4: { Safe: { "": { type: "text", required: true } } } });
console.log("data-contract prototype-safety tests passed");

// A key on more than one screen keeps an entry per screen, so moving screens changes nothing.
const resus = (screenId: string, type: string, items: string[]) => ({
    screenId,
    scriptId: "s5",
    type,
    key: "RESUSTYPE",
    items: items.map((id) => ({ id })),
});
const a = resus("a", "multi_select", ["suc", "bmv"]);
const b = resus("b", "single_select", ["bmv"]);
const none = { breaking: [], rules: [], additive: [] };
assert.deepStrictEqual(diffDataContracts(buildDataContract([a, b]), buildDataContract([b, a])), none);

// A change on one of those screens is still found, once.
assert.deepStrictEqual(
    diffDataContracts(buildDataContract([a, b]), buildDataContract([b, resus("a", "multi_select", ["bmv"])])).breaking,
    [{ scriptId: "s5", key: "RESUSTYPE", kind: "option_removed", detail: "suc" }],
);

// Removing one screen while the key stays on another is not a removed key.
assert.deepStrictEqual(diffDataContracts(buildDataContract([a, b]), buildDataContract([b])), none);

// A key moved to a new screen is compared with where it was.
assert.deepStrictEqual(
    diffDataContracts(buildDataContract([a]), buildDataContract([resus("c", "single_select", ["suc", "bmv"])]))
        .breaking,
    [{ scriptId: "s5", key: "RESUSTYPE", kind: "type_changed", detail: "multi_select → single_select" }],
);

// The same change on two screens is reported once.
assert.deepStrictEqual(
    diffDataContracts(
        buildDataContract([a, resus("b", "multi_select", ["suc", "bmv"])]),
        buildDataContract([resus("a", "multi_select", ["bmv"]), resus("b", "multi_select", ["bmv"])]),
    ).breaking,
    [{ scriptId: "s5", key: "RESUSTYPE", kind: "option_removed", detail: "suc" }],
);
console.log("data-contract screen-order tests passed");

// Device ids: screens and scripts carried over from the old editor are keyed by their old ids,
// and select options are the values devices store (item.key on checklists, item.id elsewhere).
assert.deepStrictEqual(
    plain(
        buildDataContract([
            {
                screenId: "new-screen",
                scriptId: "new-script",
                oldScreenId: "-OLDSCREEN",
                oldScriptId: "-OLDSCRIPT",
                type: "single_select",
                key: "Outcome",
                items: [{ id: "DC", key: "Discharged" }],
            },
            {
                screenId: "c2",
                scriptId: "new-script",
                oldScriptId: "-OLDSCRIPT",
                type: "checklist",
                key: "Signs",
                items: [{ id: "x1", key: "Fever" }],
            },
        ]),
    ),
    {
        "-OLDSCRIPT": {
            Outcome: { "-OLDSCREEN": { type: "single_select", options: ["DC"] } },
            Signs: { c2: { type: "checklist", options: ["Fever"] } },
        },
    },
);
console.log("data-contract device-id tests passed");
