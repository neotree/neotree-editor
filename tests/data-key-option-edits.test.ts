import assert from "assert"

import {
  getOptionReplacementCandidates,
  isReplaceableOption,
  replaceOptionEdit,
  undoOptionEdit,
  unlinkOptionEdit,
  type DataKeyOptionEdits,
} from "../lib/data-key-option-edits"
import { rebaseDataKeyOptions } from "../lib/data-key-save"
import { buildDataKeyOptionUnlinkImpact } from "../lib/data-key-delete-impact"

const saved = ["a", "b", "c"]
const start = (): DataKeyOptionEdits => ({ options: [...saved], deletedUniqueKeys: [], optionReplacements: {} });

// Unlink: removed from the list and queued for the parent's questions, no replacement required.
{
  const edits = unlinkOptionEdit(start(), { child: "b", savedOptions: saved })
  assert.deepStrictEqual(edits.options, ["a", "c"])
  assert.deepStrictEqual(edits.deletedUniqueKeys, ["b"])
  assert.deepStrictEqual(edits.optionReplacements, {})
}

// Unlinking an unsaved addition only edits the list.
{
  const added = { ...start(), options: [...saved, "x"] }
  const edits = unlinkOptionEdit(added, { child: "x", savedOptions: saved })
  assert.deepStrictEqual(edits.options, saved)
  assert.deepStrictEqual(edits.deletedUniqueKeys, [])
}

// Replace with a key from the library (not an option yet): takes the option's place.
{
  const edits = replaceOptionEdit(start(), { child: "b", replacement: "lib", savedOptions: saved })
  assert.deepStrictEqual(edits.options, ["a", "lib", "c"])
  assert.deepStrictEqual(edits.deletedUniqueKeys, ["b"])
  assert.deepStrictEqual(edits.optionReplacements, { b: "lib" })
}

// Replace with a sibling: the option is merged into it, the sibling keeps its place.
{
  const edits = replaceOptionEdit(start(), { child: "a", replacement: "c", savedOptions: saved })
  assert.deepStrictEqual(edits.options, ["b", "c"])
  assert.deepStrictEqual(edits.optionReplacements, { a: "c" })
}

// Replacing the replacement again: the saved option now maps to the newest key.
{
  let edits = replaceOptionEdit(start(), { child: "b", replacement: "lib", savedOptions: saved })
  edits = replaceOptionEdit(edits, { child: "lib", replacement: "lib2", savedOptions: saved })
  assert.deepStrictEqual(edits.options, ["a", "lib2", "c"])
  assert.deepStrictEqual(edits.deletedUniqueKeys, ["b"])
  assert.deepStrictEqual(edits.optionReplacements, { b: "lib2" })
}

// Unlinking the replacement turns the replacement into a plain unlink.
{
  let edits = replaceOptionEdit(start(), { child: "b", replacement: "lib", savedOptions: saved })
  edits = unlinkOptionEdit(edits, { child: "lib", savedOptions: saved })
  assert.deepStrictEqual(edits.options, ["a", "c"])
  assert.deepStrictEqual(edits.deletedUniqueKeys, ["b"])
  assert.deepStrictEqual(edits.optionReplacements, {})
}

// Choosing a pending-unlinked option as a replacement keeps it.
{
  let edits = unlinkOptionEdit(start(), { child: "c", savedOptions: saved })
  edits = replaceOptionEdit(edits, { child: "a", replacement: "c", savedOptions: saved })
  assert.deepStrictEqual(edits.options, ["c", "b"])
  assert.deepStrictEqual(edits.deletedUniqueKeys, ["a"])
  assert.deepStrictEqual(edits.optionReplacements, { a: "c" })
}

// Undo a replacement: the library key goes back out and the option returns to its place.
{
  let edits = replaceOptionEdit(start(), { child: "b", replacement: "lib", savedOptions: saved })
  edits = undoOptionEdit(edits, { uniqueKey: "b", savedOptions: saved })
  assert.deepStrictEqual(edits, start())
}

// Undo a merge into a sibling: the sibling stays, the option returns where it was saved.
{
  let edits = replaceOptionEdit(start(), { child: "b", replacement: "c", savedOptions: saved })
  edits = undoOptionEdit(edits, { uniqueKey: "b", savedOptions: saved })
  assert.deepStrictEqual(edits, start())
}

// Undo an unlink: back in its saved position.
{
  let edits = unlinkOptionEdit(start(), { child: "a", savedOptions: saved })
  edits = undoOptionEdit(edits, { uniqueKey: "a", savedOptions: saved })
  assert.deepStrictEqual(edits, start())
}

// Candidates: the whole library, same type, never the parent, the option itself or a cycle.
{
  const library = [
    { uniqueKey: "parent", dataType: "dropdown", options: ["opt1", "opt2"] },
    { uniqueKey: "opt1", dataType: "id", options: [] },
    { uniqueKey: "opt2", dataType: "id", options: [] },
    { uniqueKey: "other_id", dataType: "id", options: [] },
    { uniqueKey: "deleted_id", dataType: "id", options: [], isDeleted: true },
    { uniqueKey: "a_number", dataType: "number", options: [] },
    { uniqueKey: "loop", dataType: "id", options: ["parent"] },
  ]
  const candidates = getOptionReplacementCandidates({
    dataKeys: library,
    parentUniqueKey: "parent",
    child: library[1],
  }).map((k) => k.uniqueKey)
  assert.deepStrictEqual(candidates, ["opt2", "other_id"])
}

// A cycle through an intermediate key is caught too (grand -> mid -> parent).
{
  const library = [
    { uniqueKey: "parent", dataType: "dropdown", options: ["opt"] },
    { uniqueKey: "opt", dataType: "option", options: [] },
    { uniqueKey: "mid", dataType: "option", options: ["parent"] },
    { uniqueKey: "grand", dataType: "option", options: ["mid"] },
    { uniqueKey: "free", dataType: "option", options: ["opt"] },
  ]
  const candidates = getOptionReplacementCandidates({
    dataKeys: library,
    parentUniqueKey: "parent",
    child: library[1],
  }).map((k) => k.uniqueKey)
  assert.deepStrictEqual(candidates, ["free"])
}

// Type aliases count as the same type (the server check agrees).
{
  const candidates = getOptionReplacementCandidates({
    dataKeys: [{ uniqueKey: "yn", dataType: "yes_no" }],
    parentUniqueKey: "p",
    child: { uniqueKey: "c", dataType: "yesno" },
  })
  assert.strictEqual(candidates.length, 1)
}

// Saved against a list that changed meanwhile: the replacement still takes the replaced option's place.
{
  assert.deepStrictEqual(
    rebaseDataKeyOptions({
      incoming: ["a", "lib", "c"],
      base: ["a", "b", "c"],
      current: ["a", "b", "c", "imported"],
      replacements: { b: "lib" },
    }),
    ["a", "lib", "c", "imported"],
  )
  // a plain addition still goes to the end
  assert.deepStrictEqual(
    rebaseDataKeyOptions({ incoming: ["a", "c", "x"], base: ["a", "b", "c"], current: ["a", "b", "c", "imported"] }),
    ["a", "c", "imported", "x"],
  )
  // someone else already added the replacement: it keeps their position, no duplicate
  assert.deepStrictEqual(
    rebaseDataKeyOptions({
      incoming: ["a", "lib", "c"],
      base: ["a", "b", "c"],
      current: ["a", "b", "c", "lib"],
      replacements: { b: "lib" },
    }),
    ["a", "c", "lib"],
  )
}

// The usage shown before unlinking/replacing covers what the save rewrites: symptoms of
// diagnoses and problems keyed by the parent too, never those keyed by something else.
{
  const impact = buildDataKeyOptionUnlinkImpact({
    dataKeys: [
      { uuid: "p", uniqueKey: "parent", name: "Parent", dataType: "dropdown", options: ["opt"] },
      { uuid: "o", uniqueKey: "opt", name: "Opt", dataType: "option", options: [] },
    ] as any,
    screens: [],
    diagnoses: [
      { scriptId: "s1", scriptTitle: "Script 1", diagnosisId: "d1", name: "Owned", keyId: "parent", symptoms: [{ keyId: "opt", name: "Opt" }] },
      { scriptId: "s2", scriptTitle: "Script 2", diagnosisId: "d2", name: "Other", keyId: "other", symptoms: [{ keyId: "opt", name: "Opt" }] },
    ] as any,
    problems: [
      { scriptId: "s3", scriptTitle: "Script 3", problemId: "pr1", name: "Owned problem", keyId: "parent", symptoms: [{ keyId: "opt", name: "Opt" }] },
    ] as any,
    parentUniqueKey: "parent",
    childUniqueKeys: ["opt"],
  })
  assert.deepStrictEqual(impact[0].scripts.map((s) => s.scriptId).sort(), ["s1", "s3"])
  assert.strictEqual(impact[0].scripts.find((s) => s.scriptId === "s1")!.usages[0].href, "/script/s1/diagnosis/d1?symptom=0")
}

assert.strictEqual(isReplaceableOption({ options: [] }), true)
assert.strictEqual(isReplaceableOption({ options: ["x"] }), false)
assert.strictEqual(isReplaceableOption({ missing: true }), false)

console.log("data-key-option-edits: ok")
