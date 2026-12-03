import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { PgDialect } from "drizzle-orm/pg-core"

import { countDraftSelection, emptyDraftSelection, parseDraftSelection, selectionWhere } from "../lib/draft-selection"
import { pendingDeletion, scriptsDrafts } from "../databases/pg/schema"

// --- parsing pending-draft-queue entry ids ---------------------------------------------------------

const selection = parseDraftSelection([
  "draft:script:sd-1",
  "draft:screen:scr-1",
  "draft:diagnosis:dia-1",
  "draft:problem:pro-1",
  "draft:config_key:ck-1",
  "draft:hospital:h-1",
  "draft:drugs_library:dl-1",
  "draft:data_key:dk-1",
  "delete:data_key:published-key:12",
  "delete:screen:published-screen:7",
  "delete:alias:null:3",
  "draft:script:sd-1", // duplicates are ignored
  "delete:screen:published-screen:7",
])

assert.deepEqual(selection, {
  scriptDraftIds: ["sd-1"],
  screenDraftIds: ["scr-1"],
  diagnosisDraftIds: ["dia-1"],
  problemDraftIds: ["pro-1"],
  configKeyDraftIds: ["ck-1"],
  hospitalDraftIds: ["h-1"],
  drugsLibraryDraftIds: ["dl-1"],
  dataKeyDraftUuids: ["dk-1"],
  pendingDeletionIds: [12, 7, 3],
}, "every queue entry id shape maps to the row id its publish/discard step filters on")
assert.equal(countDraftSelection(selection), 11)

for (const bad of [
  "draft:script:",
  "draft:unknown:x",
  "draft:script:a:b",
  "delete:screen:x:not-a-number",
  "delete:screen:x:0",
  "delete:unknown:x:1",
  "something",
  "",
]) {
  assert.throws(() => parseDraftSelection([bad]), /Unrecognised change/, `"${bad}" must be rejected, not silently skipped`)
}
assert.throws(() => parseDraftSelection([42]), /Unrecognised change/)
assert.throws(() => parseDraftSelection([]), /No changes were selected/, "an empty selection must not mean 'everything'")
assert.throws(() => parseDraftSelection("draft:script:x"), /must be a list/)

// --- selectionWhere ----------------------------------------------------------------------------------

const dialect = new PgDialect()
const render = (condition: ReturnType<typeof selectionWhere>) => (condition ? dialect.sqlToQuery(condition) : undefined)

assert.equal(selectionWhere(scriptsDrafts.scriptDraftId, undefined), undefined, "no selection = no filter (old behaviour)")
assert.equal(render(selectionWhere(scriptsDrafts.scriptDraftId, []))?.sql, "false", "selection without this kind matches nothing")

const inFilter = render(selectionWhere(pendingDeletion.id, [4, 5]))
assert.match(inFilter!.sql, /"id" in \(\$1, \$2\)/)
assert.deepEqual(inFilter!.params, [4, 5])

assert.equal(
  selectionWhere(scriptsDrafts.scriptDraftId, emptyDraftSelection().scriptDraftIds) !== undefined,
  true,
  "an empty list from a selection must still filter",
)

// --- every publish step applies the selection to its cleanup as well as its select ------------------
// Without this the cleanup (which deletes by user) would silently throw away the drafts that were NOT
// selected.

const publishers: Record<string, string[]> = {
  "databases/mutations/config-keys/_config-keys-publish.ts": ["configKeysDrafts.configKeyDraftId"],
  "databases/mutations/hospitals/_publish.ts": ["hospitalsDrafts.hospitalDraftId"],
  "databases/mutations/drugs-library/_drugs-library-publish.ts": ["drugsLibraryDrafts.itemDraftId"],
  "databases/mutations/data-keys/_publish.ts": ["dataKeysDrafts.uuid"],
  "databases/mutations/scripts/_scripts_publish.ts": ["scriptsDrafts.scriptDraftId"],
  "databases/mutations/scripts/_screens_publish.ts": ["screensDrafts.screenDraftId"],
  "databases/mutations/scripts/_diagnoses_publish.ts": ["diagnosesDrafts.diagnosisDraftId"],
  "databases/mutations/scripts/_problems_publish.ts": ["problemsDrafts.problemDraftId"],
}

for (const [file, draftColumns] of Object.entries(publishers)) {
  const source = readFileSync(resolve(process.cwd(), file), "utf8")
  assert.match(source, /selection\?: DraftSelection/, `${file} must accept a selection`)
  assert.match(source, /selectionWhere\(pendingDeletion\.id/, `${file} must only apply/clear the selected queued deletions`)
  for (const column of draftColumns) {
    assert.ok(source.includes(`selectionWhere(${column}`), `${file} must filter its drafts by ${column}`)
  }
}

const opsSource = readFileSync(resolve(process.cwd(), "app/actions/ops.ts"), "utf8")
for (const fn of [
  "_publishConfigKeys",
  "_publishHospitals",
  "_publishDrugsLibraryItems",
  "_publishDataKeys",
  "_publishScripts",
  "_publishScreens",
  "_publishDiagnoses",
  "_publishProblems",
]) {
  const call = opsSource.slice(opsSource.indexOf(`.${fn}({`), opsSource.indexOf("})", opsSource.indexOf(`.${fn}({`)))
  assert.match(call, /selection,/, `publishData must pass the selection to ${fn}`)
}
assert.match(opsSource, /pendingDeletionIds: selection\?\.pendingDeletionIds/, "queued deletions must be limited to the selection")
assert.match(opsSource, /onlyIfCleared: !!selection/, "a partial publish/discard must not settle data key operations that still have drafts")

// --- review fixes ------------------------------------------------------------------------------------

const fnBody = (source: string, signature: string) => {
  const start = source.indexOf(signature)
  assert.ok(start >= 0, `${signature} not found`)
  const next = source.indexOf("\nexport async function ", start + signature.length)
  return source.slice(start, next < 0 ? undefined : next)
}

// 1. Discarding a selected draft of a published script must not cascade to unselected screen/diagnosis/problem
//    changes or queued deletions linked to it.
const discardBody = fnBody(opsSource, "export async function discardDrafts(")
const detachAt = discardBody.indexOf("detachUnselectedChildrenOfPublishedScripts(selection, tx)")
assert.ok(detachAt >= 0, "a selective discard must detach unselected children of published scripts")
assert.ok(detachAt < discardBody.indexOf("tx.delete(scriptsDrafts)"), "children must be detached before the script draft is deleted")
const detachBody = opsSource.slice(
  opsSource.indexOf("async function detachUnselectedChildrenOfPublishedScripts"),
  opsSource.indexOf("export async function publishData("),
)
for (const table of ["screensDrafts", "diagnosesDrafts", "problemsDrafts", "pendingDeletion"]) {
  assert.ok(detachBody.includes(`client.update(${table}).set({ scriptDraftId: null })`), `${table} must be unlinked from the discarded script draft`)
}
for (const table of ["screensDrafts", "diagnosesDrafts", "problemsDrafts"]) {
  assert.ok(detachBody.includes(`isNotNull(${table}.scriptId)`), `only ${table} of published scripts may be unlinked; a new script's go with it`)
}

// 2. Discard acts on exactly what was ticked; only publishing adds a never-published parent script.
const workspaceSource = readFileSync(resolve(process.cwd(), "app/(dashboard)/changelogs/components/draft-review-workspace.tsx"), "utf8")
const toggleBody = workspaceSource.slice(workspaceSource.indexOf("const toggleEntries = useCallback("), workspaceSource.indexOf("const selection: DraftSelectionControls"))
assert.ok(!toggleBody.includes("getNewParentScriptEntryId"), "ticking a change must not tick its script (discard would take the whole script)")
assert.match(workspaceSource, /variant="discard"\s+selectedEntries=\{selectedEntries\}/, "discard sends exactly the ticked changes")
assert.match(workspaceSource, /variant="publish"\s+selectedEntries=\{publishEntries\}/, "publish sends the ticked changes plus their new scripts")

// 3. An operation that went out in part is never settled as discarded.
const mergeHistorySource = readFileSync(resolve(process.cwd(), "databases/mutations/data-keys/_merge-history.ts"), "utf8")
assert.match(opsSource, /queuedBefore: dataKeyOperationsQueuedBefore/, "a selective publish must tell the settle step what was queued before it")
assert.match(mergeHistorySource, /recordPartialRelease\(/, "a partly published operation must record the release")
assert.match(mergeHistorySource, /partialReleasesOf\(operation\.snapshot\)/, "discarding the rest of a partly published operation must settle it as published")

// 4. The selection checks run again inside the transaction, under the content write lock.
const publishBody = fnBody(opsSource, "export async function publishData(")
const publishTx = publishBody.slice(publishBody.indexOf("runContentTransaction("))
assert.ok(publishTx.indexOf(`assertSelectionInScope(selection, userId, "published", tx)`) > publishTx.indexOf("for update"), "publish re-checks the selection after locking")
assert.ok(publishTx.includes("assertSelectedChildrenHaveScripts(selection, tx)"), "publish re-checks new scripts inside the transaction")
const discardTx = discardBody.slice(discardBody.indexOf("runContentTransaction("))
assert.ok(discardTx.includes(`assertSelectionInScope(selection, userId, "discarded", tx)`), "discard re-checks the selection inside the transaction")

console.log("draft-selection: ok")
