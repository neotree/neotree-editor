import assert from "assert";
import writeXlsxFile from "write-excel-file/node";

import { rowsToSheetData } from "../lib/excel-export";
import { buildScriptsMetadataWorkbookSheets } from "../lib/scripts/metadata-export";

async function main() {
    assert.deepEqual(rowsToSheetData([]), [[null]], "a sheet with no rows gets one blank cell");
    assert.deepEqual(
        rowsToSheetData([{ a: "1" }, { b: 2 }]),
        [["a", "b"], ["1", null], [null, 2]],
        "headers are the union of row keys in first-seen order",
    );

    // A batch with scripts that have no screens, diagnoses or problems, and titles
    // that differ only in case, must be accepted by the real xlsx writer.
    const empty = { diagnoses: [], problems: [], screens: [] };
    const sheets = buildScriptsMetadataWorkbookSheets(["test", "Test", "TEST", "Quote '"].map((title, i) => ({
        ...empty,
        scriptId: `${i}`,
        title,
        hospitalName: "",
    })) as any);

    const buffer = await writeXlsxFile(sheets.map((s) => ({ sheet: s.name, data: rowsToSheetData(s.rows) }))).toBuffer();
    assert.ok(buffer.length > 0, "the workbook is written");

    console.log("excel export tests passed");
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
