import assert from "assert"

import {
  applyLibraryKeyToNuidField,
  collectNuidSearchPublishErrors,
  findNuidRelinkMatch,
  getNuidFieldLabel,
  isNuidFieldUnlinked,
  relinkNuidSearchFields,
  validateNuidSearchFields,
} from "../lib/nuid-search/fields"
import { syncNuidSearchFieldReference } from "../databases/mutations/data-keys/_update_data_keys_refs.helpers"

/**
 * NUID Search fields an older import left linked to another editor's key ids (or to none) are linked
 * to the one library key of their name and kind, never guessed; and a key whose label only repeats its
 * name no longer replaces a field's own wording.
 */

const library: Record<string, any> = {
  "lib-transfer": { uniqueKey: "lib-transfer", name: "BabyTransfered", label: "Has the baby been transfered from another facility", dataType: "dropdown", options: ["lib-y", "lib-n"] },
  "lib-transfer-nuid": { uniqueKey: "lib-transfer-nuid", name: "BabyTransferedNUID", label: "Search patient's NUID", dataType: "text" },
  "lib-twin": { uniqueKey: "lib-twin", name: "BabyTwin", label: "Does the baby have a twin?", dataType: "single_select", options: ["lib-y", "lib-n"], confidential: true },
  "lib-readmission-nuid": { uniqueKey: "lib-readmission-nuid", name: "ReadmissionNUID", label: "ReadmissionNUID", dataType: "text" },
  "lib-nolabel": { uniqueKey: "lib-nolabel", name: "NoLabel", label: "", dataType: "text" },
  "lib-dup-a": { uniqueKey: "lib-dup-a", name: "Dup", label: "Dup A", dataType: "text" },
  "lib-dup-b": { uniqueKey: "lib-dup-b", name: "Dup", label: "Dup B", dataType: "text" },
  "lib-kind-text": { uniqueKey: "lib-kind-text", name: "Kind", label: "Kind (text)", dataType: "text" },
  "lib-y": { uniqueKey: "lib-y", name: "Y", label: "Yes", dataType: "option" },
  "lib-n": { uniqueKey: "lib-n", name: "N", label: "No", dataType: "option" },
}
const getLibraryKey = (id: string) => library[id] || null
const candidates = Object.values(library)

// ---- the label rule ---------------------------------------------------------------------------

{
  const key = library["lib-readmission-nuid"]
  const field = { key: "ReadmissionNUID", keyId: "lib-readmission-nuid", label: "Search Readmission NUID", type: "text", confidential: false, confidentialLabelOnly: false }
  assert.equal(getNuidFieldLabel(field, key), "Search Readmission NUID", "a key whose label is its name keeps the field's wording")
  assert.equal(getNuidFieldLabel({ ...field, label: "" }, key), "ReadmissionNUID", "no wording of its own: the key's")
  assert.equal(getNuidFieldLabel({ ...field, label: "Search Readmission NUID" }, library["lib-nolabel"]), "NoLabel", "a different key: never the old wording, the new key's name")
  assert.equal(getNuidFieldLabel({ key: "NoLabel", label: "Search it" }, library["lib-nolabel"]), "Search it", "a key with no label keeps the field's")
  assert.equal(getNuidFieldLabel({ key: "NoLabel", label: "" }, library["lib-nolabel"]), "NoLabel", "and falls back to the name")
  assert.equal(
    getNuidFieldLabel({ key: "BabyTwin", label: "Twin?" }, library["lib-twin"]),
    "Does the baby have a twin?",
    "a real label on the key still wins",
  )
  assert.equal(
    getNuidFieldLabel({ key: "OtherKey", label: "Something else" }, key),
    "ReadmissionNUID",
    "a field re-pointed at another key takes that key's label",
  )

  // every path agrees, so a kept label is never "out of date" at publish
  const applied = applyLibraryKeyToNuidField(field, key, getLibraryKey)
  assert.equal(applied.label, "Search Readmission NUID")
  assert.deepEqual(
    validateNuidSearchFields([field], { getLibraryKey })[0].errors.filter((e) => /out of date/.test(e)),
    [],
    "the publish check accepts the kept wording",
  )
  const synced = syncNuidSearchFieldReference(field as any, key)
  assert.equal(synced.value.label, "Search Readmission NUID", "the data key update keeps it too")
  assert.equal(synced.changed, false, "nothing changes, so the script is not drafted for it")
  // the key gets a real label later: it reaches the field
  const relabelled = syncNuidSearchFieldReference(field as any, { ...key, label: "Search the readmitted baby" })
  assert.equal(relabelled.value.label, "Search the readmitted baby")
}

// ---- finding the key to link ------------------------------------------------------------------

assert.equal(findNuidRelinkMatch({ key: "BabyTwin", type: "dropdown" }, candidates).match?.uniqueKey, "lib-twin", "single select keys give a choice")
assert.equal(findNuidRelinkMatch({ key: " BabyTwinNUID ", type: "text" }, candidates).match, null, "no such key")
assert.deepEqual(findNuidRelinkMatch({ key: "Dup", type: "text" }, candidates), { match: null, ambiguous: true }, "two keys of the name: never a guess")
assert.equal(findNuidRelinkMatch({ key: "Kind", type: "dropdown" }, candidates).match, null, "never a type change")
assert.equal(findNuidRelinkMatch({ key: "babytwin", type: "dropdown" }, candidates).match, null, "names match exactly, as the app's keys do")
assert.equal(findNuidRelinkMatch({ key: "", type: "text" }, candidates).match, null)
assert.equal(
  findNuidRelinkMatch({ key: "BabyTwin", type: "dropdown" }, [library["lib-twin"], { ...library["lib-twin"] }]).match?.uniqueKey,
  "lib-twin",
  "the same key twice (published and draft lists) is one key",
)
assert.equal(isNuidFieldUnlinked({ keyId: "gone" }, getLibraryKey), true)
assert.equal(isNuidFieldUnlinked({ keyId: "" }, getLibraryKey), true)
assert.equal(isNuidFieldUnlinked({ keyId: "lib-twin" }, getLibraryKey), false)

// ---- the Sally Mugabe case: ids another editor's import left behind -------------------------------

{
  const fields = [
    { fieldId: "f1", key: "BabyTransfered", keyId: "f8dcc555-foreign", label: "Has the baby been transfered from another facility", type: "dropdown", values: "Y,Yes\nN,No", condition: "" },
    { fieldId: "f2", key: "BabyTransferedNUID", keyId: "e404542d-foreign", label: "Search patient's NUID", type: "text", searchRole: "transfer", condition: "$BabyTransfered = 'Y'" },
    { fieldId: "f3", key: "BabyTwin", keyId: "4298a074-foreign", label: "Does the baby have a twin?", type: "dropdown", values: "Y,Yes" },
    { fieldId: "f4", key: "ReadmissionNUID", keyId: "lib-readmission-nuid", label: "Search Readmission NUID", type: "text" },
    { fieldId: "f5", key: "Dup", keyId: "old-dup", label: "Dup", type: "text" },
    { fieldId: "f6", key: "Missing", keyId: "", label: "Missing", type: "text" },
    { fieldId: "f7", key: "", keyId: "zzz", label: "", type: "text" },
  ]
  const res = relinkNuidSearchFields(fields, { getLibraryKey, candidates })

  assert.deepEqual(res.relinked.map((r) => [r.fieldId, r.fromKeyId, r.toKeyId]), [
    ["f1", "f8dcc555-foreign", "lib-transfer"],
    ["f2", "e404542d-foreign", "lib-transfer-nuid"],
    ["f3", "4298a074-foreign", "lib-twin"],
  ])
  assert.deepEqual(res.unresolved.map((u) => [u.fieldId, u.reason]), [["f5", "ambiguous"], ["f6", "no_match"], ["f7", "no_name"]])

  const [transfer, transferNuid, twin, readmission] = res.fields as any[]
  assert.equal(transfer.keyId, "lib-transfer")
  assert.equal(transfer.values, "Y,Yes\nN,No", "a choice takes its key's options")
  assert.equal(transferNuid.searchRole, "transfer", "what the page owns is kept: role")
  assert.equal(transferNuid.condition, "$BabyTransfered = 'Y'", "and condition")
  assert.equal(twin.confidential, true, "confidentiality comes from the key")
  assert.equal(twin.values, "Y,Yes\nN,No", "a stale option list is brought in line")
  assert.strictEqual(readmission, fields[3], "a linked field is left exactly as it is")
  assert.strictEqual(res.fields[4], fields[4], "an unresolved field is left exactly as it is")

  // what the publish then says: only what nobody could match
  const before = collectNuidSearchPublishErrors([{ title: "Sally", nuidSearchEnabled: true, nuidSearchFields: fields as any }], { getLibraryKey })
  const after = collectNuidSearchPublishErrors([{ title: "Sally", nuidSearchEnabled: true, nuidSearchFields: res.fields as any }], { getLibraryKey })
  assert.ok(before.filter((e) => /isn't in this library/.test(e)).length === 5)
  assert.equal(after.filter((e) => /isn't in this library/.test(e)).length, 2, "the two that can't be matched")
  assert.ok(!after.some((e) => /BabyTransfered|BabyTwin/.test(e)), "the relinked fields are clean")

  // idempotent: a second run finds nothing more to do
  const again = relinkNuidSearchFields(res.fields, { getLibraryKey, candidates })
  assert.equal(again.relinked.length, 0)
  assert.deepEqual(again.fields, res.fields)
}

assert.deepEqual(relinkNuidSearchFields(null, { getLibraryKey, candidates }), { fields: [], relinked: [], unresolved: [] })

console.log("nuid-search-relink: all assertions passed")
