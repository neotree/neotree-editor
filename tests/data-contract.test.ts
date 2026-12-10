import assert from "assert";

import {
    buildDataContract,
    describeContractChange,
    describeContractDiff,
    diffDataContracts,
} from "../lib/data-contract";

const screens = [
    {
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
    { scriptId: "s1", type: "single_select", key: "Outcome", dataType: "id", items: [{ id: "DC" }, { id: "NND" }] },
    {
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

// Build: every data key with its type, options and collection rules; nothing for blank keys or orphans.
assert.deepStrictEqual(plain(before), {
    s1: {
        Weight: { type: "number", required: true, min: "0.3", max: "7" },
        Sex: { type: "dropdown", options: ["M", "F"], required: true },
        Mode: { type: "dropdown", options: ["SVD", "CS"], required: false },
        Temp: { type: "number", required: true, condition: "$Fever = true" },
        Outcome: { type: "id", options: ["DC", "NND"] },
        Signs: { type: "checklist", options: ["Fever", "Cough"] },
    },
});

// No change, no findings.
assert.deepStrictEqual(diffDataContracts(before, before), { breaking: [], rules: [], additive: [] });

// Breaking, rule and additive changes are told apart.
const after = buildDataContract([
    {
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
    { scriptId: "s1", type: "single_select", key: "Outcome", dataType: "id", items: [{ id: "DC" }, { id: "NND" }] },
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
            Heart: { type: "single_select", options: ["N", "S"] },
            Age: { type: "number", required: true },
            Yes: { type: "yesno" },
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

// Keys come from user-edited screens: "__proto__" or "constructor" must stay plain entries, not touch Object.prototype.
const unsafe = buildDataContract([
    {
        scriptId: "__proto__",
        type: "form",
        fields: [
            { key: "__proto__", type: "text" },
            { key: "constructor", type: "text" },
        ],
    },
]);
assert.strictEqual(({} as Record<string, unknown>).type, undefined);
assert.deepStrictEqual(plain(unsafe["__proto__"]["__proto__"]), { type: "text", required: true });
assert.deepStrictEqual(Object.keys(unsafe["__proto__"]), ["__proto__", "constructor"]);
assert.deepStrictEqual(diffDataContracts(unsafe, buildDataContract([])).breaking, [
    { scriptId: "__proto__", kind: "script_removed" },
]);
console.log("data-contract prototype-safety tests passed");
