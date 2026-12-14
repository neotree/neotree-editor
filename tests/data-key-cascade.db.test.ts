/**
 * Data key save cascade against a real database: what unit tests can't reach because it is SQL.
 *
 * Runs only when TEST_POSTGRES_DB_URL names a database with the editor's schema (a scratch copy, never a
 * shared one): otherwise it says so and passes. It writes rows with fresh random ids, checks them and
 * deletes them again, also when a check fails.
 *
 *   TEST_POSTGRES_DB_URL=postgres://.../scratch npx tsx tests/data-key-cascade.db.test.ts
 */
import assert from "assert"
import { v4 } from "uuid"

const url = process.env.TEST_POSTGRES_DB_URL
if (!url) {
  console.log("data-key-cascade db tests skipped (set TEST_POSTGRES_DB_URL to a scratch database to run them)")
  process.exit(0)
}
process.env.POSTGRES_DB_URL = url

async function main() {
  const { default: db } = await import("../databases/pg/drizzle")
  const { sql } = await import("drizzle-orm")
  const { _saveDataKeys } = await import("../databases/mutations/data-keys/_save")

  const tag = v4().slice(0, 8)
  const ids = {
    option: v4(), parent: v4(), renamed: v4(),
    nuidScript: v4(), keptScript: v4(), importedScreen: v4(), keptScreen: v4(),
  }
  const parentName = `TwinT${tag}`
  const oldName = `Old${tag}`
  const newName = `New${tag}`

  const rows = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as any as any[])
  const cleanUp = async () => {
    const keys = [ids.option, ids.parent, ids.renamed]
    const scripts = [ids.nuidScript, ids.keptScript]
    await db.execute(sql`delete from nt_screens_drafts where script_id in (${sql.join(scripts.map((s) => sql`${s}::uuid`), sql`, `)}) or script_draft_id in (${sql.join(scripts.map((s) => sql`${s}::uuid`), sql`, `)})`)
    await db.execute(sql`delete from nt_scripts_drafts where script_id in (${sql.join(scripts.map((s) => sql`${s}::uuid`), sql`, `)}) or script_draft_id in (${sql.join(scripts.map((s) => sql`${s}::uuid`), sql`, `)})`)
    await db.execute(sql`delete from nt_screens where script_id in (${sql.join(scripts.map((s) => sql`${s}::uuid`), sql`, `)})`)
    await db.execute(sql`delete from nt_scripts where script_id in (${sql.join(scripts.map((s) => sql`${s}::uuid`), sql`, `)})`)
    await db.execute(sql`delete from nt_data_keys_drafts where unique_key in (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})`)
    await db.execute(sql`delete from nt_data_keys where unique_key in (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})`)
  }

  try {
    // ── A library with an option list stored the old way (a JSON string) ──────────────────────────
    await db.execute(sql`insert into nt_data_keys (unique_key, name, label, data_type, version, options)
      values (${ids.option}, 'Y', 'Yes', 'option', 1, '[]'::jsonb),
             (${ids.parent}, ${parentName}, 'Twin', 'dropdown', 1, to_jsonb(${JSON.stringify([ids.option])}::text)),
             (${ids.renamed}, ${oldName}, 'Weight', 'number', 1, '[]'::jsonb)`)

    // A script whose NUID Search fields are stored as a JSON string: a dropdown on the parent, and a
    // field whose condition compares the parent against the option.
    const nuidFields = [
      { fieldId: v4(), key: parentName, keyId: ids.parent, label: "Twin", type: "dropdown", values: "Y,Yes", condition: "" },
      { fieldId: v4(), key: `TwinNUID${tag}`, label: "Twin's NUID", type: "text", values: "", condition: `$${parentName} = 'Y'` },
    ]
    await db.execute(sql`insert into nt_scripts (script_id, title, print_title, version, position, nuid_search_enabled, nuid_search_fields)
      values (${ids.nuidScript}, ${`NUID cascade ${tag}`}, '', 1, 900001, true, to_jsonb(${JSON.stringify(nuidFields)}::text))`)

    // An imported script: one screen came from the source (kept as imported), one is this editor's own
    // (kept by the merge, so it follows the library).
    await db.execute(sql`insert into nt_scripts (script_id, title, print_title, version, position)
      values (${ids.keptScript}, ${`Kept cascade ${tag}`}, '', 1, 900002)`)
    const field = () => [{ fieldId: v4(), key: oldName, keyId: ids.renamed, label: "Weight", type: "number" }]
    await db.execute(sql`insert into nt_screens (screen_id, script_id, type, position, section_title, title, version, fields)
      values (${ids.importedScreen}, ${ids.keptScript}, 'form', 1, '', 'From the source', 1, ${JSON.stringify(field())}::jsonb),
             (${ids.keptScreen}, ${ids.keptScript}, 'form', 2, '', 'Only here', 1, ${JSON.stringify(field())}::jsonb)`)

    // ── Renaming the option rebuilds the NUID dropdown, and the NUID condition follows ─────────────
    const [option] = await rows(sql`select * from nt_data_keys where unique_key = ${ids.option}`)
    let res = await _saveDataKeys({
      data: [{ uuid: option.uuid, uniqueKey: ids.option, name: "Yx", label: "Yes", dataType: "option", options: [] }],
      broadcastAction: false,
    })
    assert.ok(res.success, `rename saved: ${res.errors?.join(", ")}`)
    const [nuidDraft] = await rows(sql`select data from nt_scripts_drafts where script_draft_id = ${ids.nuidScript}::uuid or script_id = ${ids.nuidScript}::uuid`)
    assert.ok(nuidDraft, "the NUID script gets a draft")
    const drafted = (nuidDraft.data.nuidSearchFields || []) as any[]
    assert.ok(Array.isArray(drafted), "the draft holds a real list")
    assert.match(`${drafted[0]?.values}`, /^Yx,/, "the dropdown is rebuilt from a string-stored option list")
    assert.equal(drafted[1]?.condition, `$${parentName} = 'Yx'`, "the NUID field's condition follows the option rename")

    // ── An import's own script keeps the source's wording; this editor's entities in it follow ─────
    const [renamed] = await rows(sql`select * from nt_data_keys where unique_key = ${ids.renamed}`)
    res = await _saveDataKeys({
      data: [{ uuid: renamed.uuid, uniqueKey: ids.renamed, name: newName, label: "Weight", dataType: "number", options: [] }],
      broadcastAction: false,
      keepAsImportedScriptIds: [ids.keptScript],
      followLibraryEntityIds: [ids.keptScreen],
    })
    assert.ok(res.success, `rename saved: ${res.errors?.join(", ")}`)
    const screens = await rows(sql`
      select s.screen_id, coalesce(d.data->'fields', s.fields) as fields
      from nt_screens s left join nt_screens_drafts d on d.screen_draft_id = s.screen_id or d.screen_id = s.screen_id
      where s.script_id = ${ids.keptScript}::uuid`)
    const keyOf = (screenId: string) => screens.find((s) => s.screen_id === screenId)?.fields?.[0]?.key
    assert.equal(keyOf(ids.importedScreen), oldName, "the screen from the source stays as imported")
    assert.equal(keyOf(ids.keptScreen), newName, "this editor's own screen follows the library")

    console.log("data-key-cascade db tests passed")
  } finally {
    await cleanUp()
  }
}

main().then(() => process.exit(0), (e) => {
  console.error(e)
  process.exit(1)
})
