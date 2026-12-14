import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import {
  applyOptionDiffToItems,
  applyOptionListDiff,
  diffOptionLists,
  findLinkedListMismatches,
  isEmptyDiff,
  linkedMemberKey,
  parseLinkedMember,
} from "../lib/linked-option-lists"
import {
  rebuildFieldItemsFromDataKeyOptions,
  rebuildScreenItemsFromDataKeyOptions,
} from "../databases/mutations/data-keys/_update_data_keys_refs.helpers"

// --- diffs ---------------------------------------------------------------------------------------------

assert.deepEqual(diffOptionLists(["a", "b", "c"], ["a", "c", "d"]), { added: ["d"], removed: ["b"] })
assert.ok(isEmptyDiff(diffOptionLists(["a", "b"], ["b", "a"])), "reordering is not a change")

// applying keeps the target's own order, drops removed, appends added
assert.deepEqual(applyOptionListDiff(["c", "a", "b"], { added: ["d"], removed: ["a"] }), ["c", "b", "d"])
assert.deepEqual(applyOptionListDiff(["a"], { added: ["a"], removed: [] }), ["a"], "adding an option it already has changes nothing")
assert.deepEqual(applyOptionListDiff(["a"], { added: [], removed: ["x"] }), ["a"], "removing an option it doesn't have changes nothing")

// --- members -------------------------------------------------------------------------------------------

assert.equal(linkedMemberKey({ kind: "field_items", screenId: "s1", fieldKeyId: "k1" }), "field_items:s1:k1")
assert.deepEqual(parseLinkedMember({ kind: "data_key", dataKeyId: " k " }), { kind: "data_key", dataKeyId: "k" })
assert.deepEqual(parseLinkedMember({ kind: "cds_problems", scriptId: "s" }), { kind: "cds_problems", scriptId: "s" })
for (const bad of [null, "x", { kind: "data_key" }, { kind: "field_items", screenId: "s" }, { kind: "nope", scriptId: "s" }]) {
  assert.equal(parseLinkedMember(bad), null, `${JSON.stringify(bad)} must be rejected`)
}

// --- mismatches ----------------------------------------------------------------------------------------

const cadre = { kind: "data_key" as const, dataKeyId: "Cadre" }
const cadreDis = { kind: "data_key" as const, dataKeyId: "CadreDis" }
const screen = { kind: "screen_items" as const, screenId: "s" }
assert.deepEqual(findLinkedListMismatches([
  { member: cadre, options: ["nurse", "doctor"] },
  { member: cadreDis, options: ["nurse", "doctor"] },
]), [], "identical lists match, whatever their order")
assert.deepEqual(findLinkedListMismatches([
  { member: cadre, options: ["nurse", "doctor", "cho"] },
  { member: cadreDis, options: ["nurse", "doctor"] },
  { member: screen, options: ["doctor", "nurse", "cho"] },
]), [{ member: cadreDis, missingOptions: ["cho"] }], "only the list that is missing an option is reported")
assert.deepEqual(findLinkedListMismatches([
  { member: cadre, options: ["nurse"] },
  { member: cadreDis, missing: true, options: [] },
]), [], "a list that no longer exists is not compared")

// --- applying to screen / field items keeps each list's own settings -----------------------------------

const optionKeys = [
  { uniqueKey: "nurse", name: "Nurse", label: "Nurse" },
  { uniqueKey: "cho", name: "CHO", label: "Clinical officer" },
]
const items = rebuildScreenItemsFromDataKeyOptions({
  currentItems: [{ itemId: "i1", keyId: "nurse", id: "Nurse", key: "Nurse", label: "Nurse", exclusive: true, score: 3 } as any],
  optionDataKeys: optionKeys,
  screenType: "multi_select",
})
assert.equal(items.length, 2)
assert.equal(items[0].itemId, "i1", "an existing item keeps its id")
assert.equal(items[0].exclusive, true, "an existing item keeps its own settings")
assert.equal(items[0].score, 3)
assert.equal(items[1].keyId, "cho")
assert.equal(items[1].label, "Clinical officer", "a new item takes the option's label")

const fieldItems = rebuildFieldItemsFromDataKeyOptions({
  currentItems: [{ itemId: "f1", keyId: "nurse", value: "Nurse", label: "Nurse", condition: "$x = 1" } as any],
  optionDataKeys: optionKeys,
})
assert.equal((fieldItems[0] as any).condition, "$x = 1", "an existing field option keeps its condition")
assert.equal(fieldItems[1].keyId, "cho")

// --- a sync only touches the items it was asked to change ----------------------------------------------

const legacy = { itemId: "old", id: "Other", label: "Other" } // an older item with no option key
const orphan = { itemId: "o", keyId: "gone-key", label: "Unknown" } // its data key can't be found
const patched = applyOptionDiffToItems(
  [legacy, { itemId: "n", keyId: "nurse", label: "Nurse" }, orphan, { itemId: "d", keyId: "doctor", label: "Doctor" }] as any[],
  { added: ["cho", "missing"], removed: ["doctor"] },
  (keyId) => keyId === "cho" ? { itemId: "new", keyId, label: "Clinical officer" } : null,
)
assert.deepEqual(patched.map((item) => item.itemId), ["old", "n", "o", "new"],
  "items with no key or an unknown key are kept, the removed one goes, the added one is appended, an unmakeable one is skipped")
assert.deepEqual(applyOptionDiffToItems([{ keyId: "a" }], { added: ["a"], removed: [] }, () => ({ keyId: "a" })), [{ keyId: "a" }],
  "an option the list already has is not added twice")

// --- the sync engine and its hooks (source checks) -----------------------------------------------------

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8")
const engine = read("databases/mutations/linked-option-lists/index.ts")
assert.match(engine, /const SYNC_ORIGIN = "data_key_sync"/, "synced changes are written as data_key_sync drafts")
assert.match(engine, /if \(draftOrigin !== "editor"\) return run\(\)/, "only editor saves are followed, so syncs never re-trigger")
assert.match(engine, /expression: "",/, "a CDS row added by a sync has no expression")
assert.match(engine, /_saveDiagnoses\(\{ data: newRows,/, "a CDS sync only saves the new rows: existing rows and their expressions are never rewritten")
assert.match(engine, /_saveProblems\(\{ data: newRows as any,/, "same for CDS-suggested problems")

assert.match(engine, /if \(old\.missing \|\| now\.missing\)/, "a list that is gone before or after a save is never synced as 'every option removed'")
assert.match(engine, /isScriptLive\(member\.scriptId/, "a deleted script's CDS lists read as gone")
assert.match(engine, /applyOptionDiffToItems\(\(screen\.items/, "screen items are patched, not rebuilt")
assert.match(engine, /applyOptionDiffToItems\(\(field\.items/, "field items are patched, not rebuilt")
assert.match(engine, /try \{\s+for \(const group of await _getLinkedOptionListGroups[\s\S]*?\} catch \(e: any\) \{\s+logger\.error\("withLinkedOptionListSync before"/,
  "reading the lists before a save is guarded, so a failed read never blocks the save")

const dataKeySave = read("databases/mutations/data-keys/_save.ts")
assert.match(dataKeySave, /member\.kind === 'screen_items'/, "a data key save follows the questions using the key")
assert.match(dataKeySave, /member\.kind === 'field_items'/)

for (const file of ["_diagnoses_save.ts", "_diagnoses_delete.ts", "_problems_save.ts", "_problems_delete.ts"]) {
  assert.match(read(`databases/mutations/scripts/${file}`), /cdsMemberPicker\(/, `${file} only checks the linked lists of the scripts it changes`)
}

for (const [file, kind] of [
  ["databases/mutations/scripts/_screens_save.ts", "screen_items"],
  ["databases/mutations/scripts/_diagnoses_save.ts", "cds_diagnoses"],
  ["databases/mutations/scripts/_diagnoses_delete.ts", "cds_diagnoses"],
  ["databases/mutations/scripts/_problems_save.ts", "cds_problems"],
  ["databases/mutations/scripts/_problems_delete.ts", "cds_problems"],
  ["databases/mutations/data-keys/_save.ts", "data_key"],
] as const) {
  const source = read(file)
  assert.match(source, /withLinkedOptionListSync\(/, `${file} must follow linked lists`)
  assert.ok(source.includes(`'${kind}'`), `${file} must pick ${kind} members`)
}

const ops = read("app/actions/ops.ts")
assert.match(ops, /Linked option lists need attention/, "publish warns about linked lists that don't match")


// --- review fixes ----------------------------------------------------------------------------------------

// A sync never does what the saving user couldn't do by hand: data keys are super users', and Content Sync locks apply.
assert.match(engine, /const denied = await ctx\.mayWrite\(member, details\.scriptId\)/, "every list a sync changes is checked first")
assert.match(engine, /member\.kind === "data_key" && role !== "super_user"/, "only super users' saves change data keys through a sync")
assert.match(engine, /assertContentEditable\(member\.kind === "data_key"/, "Content Sync locks apply to synced lists")
assert.match(engine, /mayWrite: await makeWriteGuard\(userId, client \|\| db\) \}/, "both the sync and the align action use the guard")

// A data key merge is reverted from its own snapshot, so it doesn't spread to linked lists.
assert.match(dataKeySave, /if \(params\.dryRun \|\| params\.syncLinkedLists === false\) return saveDataKeysNow\(params\)/)
const merge = read("databases/mutations/data-keys/_merge.ts")
assert.equal((merge.match(/syncLinkedLists: false/g) || []).length, 2, "both key saves of a merge skip the linked lists")

// Publishing a selection that sends only part of a linked group says so.
assert.match(engine, /export async function _findLinkedListsSplitBySelection\(/)
assert.match(ops, /if \(selection\) \{\s+const split = await findLinkedListsSplitBySelection\(selection\)/)

// A notice only reads the groups it is about; a group needs two lists.
const actions = read("app/actions/linked-option-lists.ts")
assert.match(actions, /_getLinkedOptionListsStatus\(undefined, groups\.map\(\(g\) => g\.groupId\)\)/)
assert.match(actions, /if \(members\.length < 2\) throw new Error\('Link at least two lists'\)/)

console.log("linked-option-lists: ok")
