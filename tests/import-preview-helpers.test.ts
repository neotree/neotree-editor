import assert from "assert"

import { findOptionUsageInConditions } from "../lib/conditional-expression/option-usage"
import { relatedDataKeyTypes } from "../lib/data-key-types"
import { importedKeyRenames, sortImportRenames, unlinkedReferencesWarning } from "../lib/script-import-preview"

// --- findOptionUsageInConditions ---
{
  const script = {
    screens: [
      { screenId: "s1", title: "IMAGING RESULTS", key: "ImgRes", condition: "$IMAGING = 'Norm' or $Other = 'Abn'", fields: [], items: [] },
      { screenId: "s2", title: "Feeding", key: "Feed", condition: "$Feeding includes ('Breast', 'Formula')", fields: [
        { key: "Notes", condition: "$IMAGING != 'norm'", items: [] },
      ], items: [] },
      { screenId: "s3", title: "Checklist", key: "Signs", condition: "$Jaundice = true", fields: [], items: [] },
    ],
    diagnoses: [{ diagnosisId: "d1", name: "Hypothermia", expression: "$Temp < 35.5", symptoms: [{ name: "Cold", expression: "$Feeding = 'Formula'" }] }],
    problems: [],
    nuidSearchFields: [{ key: "TwinNUID", condition: "$IMAGING = 'Abn'" }],
  }
  const usage = findOptionUsageInConditions(script, [
    { id: "norm", parent: "IMAGING", value: "Norm" },
    { id: "abn", parent: "IMAGING", value: "Abn" },
    { id: "formula", parent: "Feeding", value: "Formula" },
    { id: "unused", parent: "IMAGING", value: "Unclear" },
    { id: "other-parent", parent: "Elsewhere", value: "Norm" },
    { id: "jaundice", parent: "Signs", value: "J", ownKey: "Jaundice" },
  ])
  assert.deepStrictEqual(usage.get("norm"), ['Screen "IMAGING RESULTS"', 'Screen "Feeding" > field "Notes"'], "compared on any screen, case-insensitively")
  assert.deepStrictEqual(usage.get("abn"), ['NUID search field "TwinNUID"'], "only under its own parent; NUID fields count")
  assert.deepStrictEqual(usage.get("formula"), ['Screen "Feeding"', 'Diagnosis "Hypothermia" > symptom "Cold"'], "membership lists and symptoms")
  assert.deepStrictEqual(usage.get("jaundice"), ['Screen "Checklist"'], "a checklist item used as its own variable")
  assert.ok(!usage.has("unused"))
  assert.ok(!usage.has("other-parent"))
}

// --- relatedDataKeyTypes ---
assert.ok(relatedDataKeyTypes("dropdown", "single_select"))
assert.ok(relatedDataKeyTypes("number", "timer"))
assert.ok(relatedDataKeyTypes("date", "datetime"))
assert.ok(relatedDataKeyTypes("option", "diagnosis"))
assert.ok(relatedDataKeyTypes("problem", "option"))
assert.ok(relatedDataKeyTypes("diagnosis_symptom_sign", "option"))
assert.ok(relatedDataKeyTypes("diagnosis_symptom_risk", "diagnosis"))
assert.ok(!relatedDataKeyTypes("diagnosis_symptom_sign", "number"))
assert.ok(!relatedDataKeyTypes("number", "text"))
assert.ok(!relatedDataKeyTypes("multi_select", "dropdown"))
assert.ok(!relatedDataKeyTypes("option", "dropdown"))


// --- importedKeyRenames / sortImportRenames ---
{
  const renames = importedKeyRenames([
    { uniqueKey: "g-m", name: "Male", previousName: "M", label: "Male", dataType: "option" },
    { uniqueKey: "adm", name: "AdmReason", previousName: "AdmReason", label: "Presenting complaint", dataType: "dropdown" },
    { uniqueKey: "case", name: "Unk", previousName: "UNK", label: "Unknown", dataType: "option" },
    { uniqueKey: "new", name: "Fresh", previousName: undefined, isNew: true },
    { uniqueKey: "no-name", name: "", previousName: "Old", label: "Cleared" },
    { uniqueKey: "never-named", name: "Named", previousName: null, label: "Named" },
  ])
  assert.deepStrictEqual(renames.map(r => r.uniqueKey), ["g-m", "case"], "only existing keys whose name changes; a change of case counts")
  assert.deepStrictEqual(renames[0], { uniqueKey: "g-m", label: "Male", from: "M", to: "Male", dataType: "option" })

  const sorted = sortImportRenames([
    { ...renames[0], usedIn: [] },
    { ...renames[1], usedIn: [{ scriptId: "s1", title: "NeoDischarge" }] },
    { uniqueKey: "a", label: "Abandoned baby", from: "DUM", to: "DU", dataType: "option" },
  ])
  assert.deepStrictEqual(sorted.map(r => r.uniqueKey), ["case", "a", "g-m"], "used by other scripts first, then by label")
}

// --- unlinkedReferencesWarning: leaves out the options ticked for removal ---
{
  const list = [
    { name: "BL", keyName: "Bld", label: "Bleeding" },
    { name: "Hydro", keyName: "HYDR", label: "Hydrocephalus", optionId: "s1|f1|i-hydro" },
    { name: "Y", keyName: "Yes", label: "Given", optionId: "s1|f2|i-y" },
  ]
  assert.equal(unlinkedReferencesWarning([]), null)
  assert.match(unlinkedReferencesWarning(list)!, /^3 items here are linked/)
  const one = unlinkedReferencesWarning(list, ["s1|f1|i-hydro", "s1|f2|i-y"])!
  assert.match(one, /^1 item here is linked/)
  assert.ok(one.includes('"Bleeding" (BL, key Bld)') && !one.includes("Hydro"))
  assert.equal(unlinkedReferencesWarning(list.slice(1), ["s1|f1|i-hydro", "s1|f2|i-y"]), null, "all of them removed: no warning")
  const many = Array.from({ length: 7 }, (_, i) => ({ name: `n${i}`, keyName: `k${i}`, label: `l${i}` }))
  assert.match(unlinkedReferencesWarning(many)!, /and 2 more\.$/)
}

console.log("import preview helper tests passed")
