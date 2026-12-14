import assert from "assert";

import { dataContractAlert } from "../components/data-contract-alert";
import { toDataContractWarning } from "../lib/data-contract";

const titles = { s1: "Admission" };

// Nothing to warn about: no alert data at all.
assert.strictEqual(
    toDataContractWarning({ breaking: [], rules: [], additive: [{ scriptId: "s1", key: "New", kind: "key_added" }] }),
    undefined,
);

// Breaking changes look like a delete warning: error variant, red section.
const breaking = dataContractAlert({
    breaking: [{ scriptId: "s1", key: "FetalHeart", kind: "option_removed", detail: "P" }],
    rules: [{ scriptId: "s1", key: "HCWID", kind: "rule_changed", detail: "required → optional, max 10 → 8" }],
    scriptTitles: titles,
});
assert.strictEqual(breaking.variant, "error");
assert.strictEqual(breaking.title, "This change breaks existing data");
assert.match(breaking.message!, /Breaking changes \(1\)/);
assert.match(breaking.message!, /<b class="text-red-600[^"]*">FetalHeart<\/b>: <span>option removed: <b>P<\/b>/);
assert.match(breaking.message!, /Collected differently \(1\)/);
assert.match(breaking.message!, /required → optional · max 10 → 8/);
assert.match(breaking.message!, /saved in <b>Admission<\/b>/);

// Rule changes only: warning variant, no breaking section.
const rules = dataContractAlert({
    breaking: [],
    rules: [{ scriptId: "s1", key: "HCWID", kind: "rule_changed", detail: "condition changed" }],
    scriptTitles: titles,
});
assert.strictEqual(rules.variant, "warning");
assert.doesNotMatch(rules.message!, /Breaking changes/);

// User-typed text is escaped; other save warnings are kept.
const escaped = dataContractAlert(
    { breaking: [{ scriptId: "s1", key: "<img>", kind: "key_removed" }], rules: [], scriptTitles: { s1: "A & B" } },
    ["other warning"],
);
assert.match(escaped.message!, /&#60;img&#62;/);
assert.match(escaped.message!, /A &#38; B/);
assert.match(escaped.message!, /other warning/);

console.log("data-contract-alert tests passed");

// No line breaks: the dialog renders with whitespace-pre-line, so they would show as gaps.
assert.doesNotMatch(breaking.message!, /\n/);
console.log("data-contract-alert layout test passed");

// Save on a published screen: Keep changes + Undo; a new screen gets only the plain button.
const w = {
    breaking: [],
    rules: [{ scriptId: "s1", key: "HCWID", kind: "rule_changed" as const, detail: "required → optional" }],
    scriptTitles: titles,
};
const withUndo = dataContractAlert(w, [], { canUndo: true });
assert.strictEqual(withUndo.buttonLabel, "Keep changes");
assert.strictEqual(withUndo.actionLabel, "Undo changes to this screen");
assert.match(withUndo.message!, /not published yet/);
const noUndo = dataContractAlert(w);
assert.strictEqual(noUndo.buttonLabel, "I understand");
assert.strictEqual(noUndo.actionLabel, undefined);

// Publish wording: about sending to devices, no "draft was saved" or save-only footer.
const publishing = dataContractAlert(w, [], { publishing: true });
assert.match(publishing.message!, /^<div class="text-base"> Publishing will send these changes/);
assert.doesNotMatch(publishing.message!, /draft was saved|Nothing reaches devices/);
console.log("data-contract-alert undo/publish tests passed");
