import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { PgDialect } from "drizzle-orm/pg-core"

import { addToSelection, collectReferencedKeyIds, countDraftSelection, emptyDraftSelection, parseDraftSelection, selectionWhere } from "../lib/draft-selection"
import { operationWrittenRowIds } from "../databases/mutations/data-keys/_merge-snapshot"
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

// --- review fixes (PR #275) -------------------------------------------------------------------------

// Keys a draft depends on: every keyId, at any depth.
assert.deepEqual(
  Array.from(collectReferencedKeyIds({
    keyId: "screen-key",
    items: [{ keyId: "opt-1" }, { keyId: "" }],
    fields: [{ keyId: "field-key", items: [{ keyId: "opt-2" }] }],
    condition: "$keyId = 1",
  })).sort(),
  ["field-key", "opt-1", "opt-2", "screen-key"],
)
const ids = ["a"]
assert.equal(addToSelection(ids, ["a", "b"]), true)
assert.deepEqual(ids, ["a", "b"])
assert.equal(addToSelection(ids, ["b"]), false)

// An operation's own rows: new or changed by it. Drafts that were already there untouched are not its own.
const empty = { scriptsDrafts: [], screensDrafts: [], diagnosesDrafts: [], problemsDrafts: [], dataKeysDrafts: [], pendingDeletion: [] }
const written = operationWrittenRowIds({
  scope: { scriptIds: ["s"], dataKeyIds: [], dataKeyUniqueKeys: [] },
  before: { ...empty, screensDrafts: [{ id: 1, data: { title: "unrelated" } }, { id: 2, data: { title: "old" } }] },
  after: { ...empty, screensDrafts: [{ id: 1, data: { title: "unrelated" } }, { id: 2, data: { title: "renamed" } }, { id: 3, data: { title: "new" } }] },
})!
assert.deepEqual(Array.from(written.screensDrafts).sort(), [2, 3], "the untouched draft (id 1) is not the operation's")
assert.equal(operationWrittenRowIds({ scope: { scriptIds: [], dataKeyIds: [], dataKeyUniqueKeys: [] } } as any), null, "older records fall back")

// 1. Imports that went out (or were discarded) in part.
const importsSource = readFileSync(resolve(process.cwd(), "databases/mutations/scripts/_script_import_sources.ts"), "utf8")
assert.match(opsSource, /queuedBefore: importQueueBefore,/, "a selective publish tells import settling what was queued before")
assert.match(opsSource, /_settlePendingScriptImports\(\{ outcome: "discarded", queuedBefore: importQueueBefore/, "so does a selective discard")
assert.match(importsSource, /partial: \{ \.\.\.partial, \[mark\]: true \}/, "an import that lost some drafts is marked as partly published / discarded")
assert.match(importsSource, /const published = publishedNow \|\| !!partial\.published/, "an import that went out in part is never forgotten")
assert.match(importsSource, /const recapture = !!partial\.discarded \|\| !publishedNow/, "an import that lost drafts to a discard takes the live copy as its target")

// 2. Operation counts only cover the rows the operation wrote.
assert.match(mergeHistorySource, /operationWrittenRowIds\(/)

// 3. No Undo once part of an operation went out.
const snapshotSource = readFileSync(resolve(process.cwd(), "databases/mutations/data-keys/_merge-snapshot.ts"), "utf8")
assert.match(snapshotSource, /partialReleases\.length\) return false/, "a partly published operation is not revertible")

// 4. The data contract check only counts what this publish sends.
assert.match(publishBody, /selectionWhere\(pendingDeletion\.id, selection\?\.pendingDeletionIds\)\),\s*columns: \{ scriptId: true, screenId: true, screenScriptId: true \}/, "contract deletions are the selected ones")
assert.match(publishBody, /!selectedScreenIds \|\| selectedScreenIds\.has/, "contract drafts are the selected ones")

// 5, 7, 8. What the selection needs is added on the server (and the publisher is told), not refused.
assert.match(publishBody, /_expandPublishSelection\(\{ selection, userId \}\)/)
assert.match(publishBody, /Also published, because the selected changes need them:/)
const expandSource = readFileSync(resolve(process.cwd(), "databases/mutations/ops/_publish-selection.ts"), "utf8")
assert.match(expandSource, /never published, its changes need it/, "a never-published parent script is added")
assert.match(expandSource, /keyNeedsPublishing\(key\)/, "new or renamed keys the selection uses are added")
assert.match(expandSource, /row\.origin !== 'data_key_sync'/, "drafts a selected key cascaded into are added")
assert.match(expandSource, /its deletion is selected/, "a selected script deletion takes the script's other changes")

// 6. The whole-script checks say so when publishing a selection.
assert.match(opsSource, /WHOLE_SCRIPT_CHECK_NOTE/)

// 8. The selection survives paging.
assert.match(workspaceSource, /params\.delete\("page"\)/, "changing page does not clear the selection")


// --- follow-up fixes (PR #275 re-review) -------------------------------------------------------------

// 1. Partial import detection only counts the import's own rows, not other drafts of the script.
const importsSource2 = readFileSync(resolve(process.cwd(), "databases/mutations/scripts/_script_import_sources.ts"), "utf8")
assert.match(importsSource2, /rows: await captureImportRows\(targetScriptId, executor\)/, "a pending import records the rows it wrote")
for (const table of ["scriptsDrafts", "screensDrafts", "diagnosesDrafts", "problemsDrafts", "pendingDeletion"]) {
  assert.ok(importsSource2.includes(`eq(${table}.draftOrigin, 'import')`), `the import's own ${table} rows are the ones with origin "import"`)
}
assert.match(importsSource2, /return countImportRows\(pending, executor\)/, "the count before a selective publish/discard is of the import's rows")
assert.match(importsSource2, /const importLeft = queuedBefore \? await countImportRows\(pending, executor\)/, "and so is the count after")
assert.match(importsSource2, /if \(queuedBefore && tookImportRows\)/, "taking only other drafts of the script does not mark the import")
assert.match(importsSource2, /outcome === 'published' && tookImportRows &&/, "nor does it publish the import")
assert.match(importsSource2, /rows: _rows, \.\.\.snapshot/, "the rows are not kept in the published base")

// 2. A rename that reached a draft edited since blocks instead of going out without it.
const expandSource2 = readFileSync(resolve(process.cwd(), "databases/mutations/ops/_publish-selection.ts"), "utf8")
assert.match(expandSource2, /which is renamed, and has been edited since\): select it as well/)
assert.match(expandSource2, /row\.origin === 'data_key_sync' \|\| !row\.entityId/, "only edited drafts of something already published")

// 3. What the selection needs is worked out again under the lock.
const publishTx2 = publishBody.slice(publishBody.indexOf("runContentTransaction("))
assert.match(publishTx2, /_expandPublishSelection\(\{ selection, userId, client: tx \}\)/, "the expansion is re-checked inside the transaction")
assert.match(publishTx2, /countDraftSelection\(recheck\.selection\) !== countDraftSelection\(selection\)/)

// 4. The browser forgets its local change log for what the server added.
assert.match(publishBody, /results\.addedEntities = addedEntities/)
const publishDraftsSource = readFileSync(resolve(process.cwd(), "app/(dashboard)/components/navigation/publish-drafts.tsx"), "utf8")
assert.match(publishDraftsSource, /clearAddedPendingChanges\(res\.addedEntities\)/)

console.log("draft-selection: ok")
