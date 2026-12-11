import assert from "assert";

import { buildScriptScreenMetadataRows, buildScriptsMetadataWorkbookSheets, orderScriptsMetadataBySite } from "../lib/scripts/metadata-export";

const script = {
    scriptId: "script-1",
    title: "Admission",
    hospitalName: "Test Hospital",
    diagnoses: [],
    problems: [],
    screens: [
        {
            screenId: "screen-1",
            type: "form",
            title: "Patient details",
            ref: "patient-details",
            fields: [
                {
                    key: "Sex",
                    label: "Sex",
                    type: "dropdown",
                    dataType: "dropdown",
                    optional: false,
                    confidential: false,
                    options: [
                        { value: "M", valueLabel: "Male" },
                        {
                            value: "F",
                            valueLabel: "Female",
                            disabledOtherOptionsIfSelected: true,
                            forbidWIth: ["U"],
                        },
                    ],
                },
                {
                    key: "BirthWeight",
                    label: "Birth weight",
                    type: "number",
                    dataType: "number",
                    value: 0,
                    valueLabel: "Zero",
                    optional: true,
                    confidential: false,
                },
            ],
        },
    ],
} as any;

const rows = buildScriptScreenMetadataRows(script);

assert.equal(rows.length, 3, "each selectable option gets its own row");
assert.deepEqual(
    rows.slice(0, 2).map((row) => [row.Value, row["Value Label"]]),
    [["M", "Male"], ["F", "Female"]],
    "option values and labels populate their dedicated columns",
);
assert.ok(rows[0]["Field Options"].includes('"value":"M"'), "the full options JSON remains available");
assert.equal(rows[1]["Disable other options if selected"], "Yes", "option exclusivity is exported");
assert.equal(rows[1]["Forbid With"], "U", "option incompatibilities are exported");
assert.equal(rows[2].Value, "0", "valid falsy scalar values are not blanked");
assert.equal(rows[2]["Value Label"], "Zero");

const singleSheets = buildScriptsMetadataWorkbookSheets([script]);
assert.deepEqual(
    singleSheets.map((sheet) => sheet.name),
    ["Screens - Admission", "Diagnoses - Admission", "Problems - Admission"],
    "a single script keeps the per-script sheet layout",
);

const longTitle = "Neonatal admission / discharge script";
const batch = [
    { ...script, scriptId: "a", title: longTitle },
    { ...script, scriptId: "b", title: longTitle },
    { ...script, scriptId: "c", title: "Discharge" },
];
const names = buildScriptsMetadataWorkbookSheets(batch).map((sheet) => sheet.name);

assert.deepEqual(
    names,
    [
        "Screens - Neonatal admission   ",
        "Diagnoses - Neonatal admission ",
        "Problems - Neonatal admission  ",
        "Screens - Neonatal admissio (2)",
        "Diagnoses - Neonatal admiss (2)",
        "Problems - Neonatal admissi (2)",
        "Screens - Discharge",
        "Diagnoses - Discharge",
        "Problems - Discharge",
    ],
    "batch exports keep each script's sheets together and only adjust names the xlsx writer would reject",
);

// Scripts from different sites, interleaved in the scripts list order.
const mixedSites = [
    { ...script, scriptId: "smch-adm", title: "SMCH Admission", hospitalName: "SMCH" },
    { ...script, scriptId: "paeds-adm", title: "Paeds Admission", hospitalName: "Paeds" },
    { ...script, scriptId: "no-site", title: "Unassigned", hospitalName: "" },
    { ...script, scriptId: "smch-dis", title: "SMCH Discharge", hospitalName: "SMCH" },
    { ...script, scriptId: "paeds-dis", title: "Paeds Discharge", hospitalName: "Paeds" },
];

assert.deepEqual(
    orderScriptsMetadataBySite(mixedSites).map((s) => s.scriptId),
    ["smch-adm", "smch-dis", "paeds-adm", "paeds-dis", "no-site"],
    "scripts are grouped by site in first-seen order, keeping list order within a site, with no-site scripts last",
);

assert.deepEqual(
    buildScriptsMetadataWorkbookSheets(mixedSites).map((sheet) => sheet.name),
    [
        "Screens - SMCH Admission",
        "Diagnoses - SMCH Admission",
        "Problems - SMCH Admission",
        "Screens - SMCH Discharge",
        "Diagnoses - SMCH Discharge",
        "Problems - SMCH Discharge",
        "Screens - Paeds Admission",
        "Diagnoses - Paeds Admission",
        "Problems - Paeds Admission",
        "Screens - Paeds Discharge",
        "Diagnoses - Paeds Discharge",
        "Problems - Paeds Discharge",
        "Screens - Unassigned",
        "Diagnoses - Unassigned",
        "Problems - Unassigned",
    ],
    "each site's sheets stay together in the workbook",
);

assert.deepEqual(
    orderScriptsMetadataBySite(orderScriptsMetadataBySite(mixedSites)).map((s) => s.scriptId),
    ["smch-adm", "smch-dis", "paeds-adm", "paeds-dis", "no-site"],
    "ordering by site is stable when applied twice",
);
assert.equal(mixedSites[1].scriptId, "paeds-adm", "ordering does not mutate the input");

assert.deepEqual(
    orderScriptsMetadataBySite([
        { scriptId: "a", hospitalName: "SMCH" },
        { scriptId: "b", hospitalName: "smch" },
        { scriptId: "c", hospitalName: "SMCH" },
    ]).map((s) => s.scriptId),
    ["a", "c", "b"],
    "sites are matched on the exact hospital name, which is unique as stored",
);

console.log("script metadata export tests passed");
