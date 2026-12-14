/**
 * Pending imports and selective publish / discard (NEOAPP-1608) against a real database.
 *
 * An import is only taken "in part" when some of ITS drafts go: publishing or discarding other drafts of the
 * same script must not mark it, publish it or forget it.
 *
 * Runs only when TEST_POSTGRES_DB_URL names a database with the editor's schema (a scratch copy, never a
 * shared one): otherwise it says so and passes. It uses a published script with no drafts and no import
 * record, writes drafts and an import record with fresh ids, and deletes them again, also when a check fails.
 *
 *   TEST_POSTGRES_DB_URL=postgres://.../scratch npx tsx tests/selective-publish-imports.db.test.ts
 */
import assert from "assert"
import { v4 } from "uuid"

const url = process.env.TEST_POSTGRES_DB_URL
if (!url) {
  console.log("selective-publish-imports db tests skipped (set TEST_POSTGRES_DB_URL to a scratch database to run them)")
  process.exit(0)
}
process.env.POSTGRES_DB_URL = url

async function main() {
  const { default: db } = await import("../databases/pg/drizzle")
  const { sql, eq, inArray } = await import("drizzle-orm")
  const { screensDrafts, scriptImportSources } = await import("../databases/pg/schema")
  const {
    captureImportRows,
    _countPendingImportDrafts,
    _settlePendingScriptImports,
  } = await import("../databases/mutations/scripts/_script_import_sources")

  const rows = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as any as any[])
  const [script] = await rows(sql`
    select s.script_id as "scriptId" from nt_scripts s
    where s.deleted_at is null
      and not exists (select 1 from nt_script_import_sources i where i.target_script_id = s.script_id)
      and not exists (select 1 from nt_scripts_drafts d where d.script_id = s.script_id)
      and not exists (select 1 from nt_screens_drafts d where d.script_id = s.script_id)
      and not exists (select 1 from nt_diagnoses_drafts d where d.script_id = s.script_id)
      and not exists (select 1 from nt_problems_drafts d where d.script_id = s.script_id)
      and not exists (select 1 from nt_pending_deletion p where p.script_id = s.script_id or p.screen_script_id = s.script_id
        or p.diagnosis_script_id = s.script_id or p.problem_script_id = s.script_id)
    limit 1`)
  assert.ok(script?.scriptId, "the scratch database needs a published script without drafts or an import record")
  const scriptId: string = script.scriptId

  const created: string[] = []
  const addScreenDraft = async (draftOrigin: "import" | "editor", title: string) => {
    const screenDraftId = v4()
    const screenId = v4()
    await db.insert(screensDrafts).values({
      screenDraftId,
      scriptId,
      type: "form",
      position: 9000 + created.length,
      draftOrigin,
      data: { screenId, scriptId, title, type: "form", position: 9000 + created.length } as any,
    })
    created.push(screenDraftId)
    return screenDraftId
  }
  const drop = async (...ids: string[]) => {
    await db.delete(screensDrafts).where(inArray(screensDrafts.screenDraftId, ids))
  }
  const snapshot = (extra: Record<string, unknown> = {}) => ({
    sourceScriptId: v4(),
    importedAt: new Date().toISOString(),
    script: {},
    screens: [],
    diagnoses: [],
    problems: [],
    dataKeys: {},
    idMap: { screens: {}, diagnoses: {}, problems: {} },
    version: 2 as const,
    target: { capturedAt: new Date().toISOString(), script: {}, screens: [], diagnoses: [], problems: [] },
    ...extra,
  })
  const record = async () => (await db.query.scriptImportSources.findFirst({ where: eq(scriptImportSources.targetScriptId, scriptId) }))!
  const startImport = async (pending: Record<string, unknown>) => {
    await db.delete(scriptImportSources).where(eq(scriptImportSources.targetScriptId, scriptId))
    await db.insert(scriptImportSources).values({ targetScriptId: scriptId, sourceScriptId: v4(), pendingSnapshot: pending as any })
  }
  // One selective publish or discard of `ids`, settled the way publishData / discardDrafts settle it.
  const take = async (outcome: "published" | "discarded", ...ids: string[]) => {
    const queuedBefore = await _countPendingImportDrafts()
    await drop(...ids)
    const res = await _settlePendingScriptImports({
      outcome,
      withDraftsBeforePublish: outcome === "published" ? new Set([scriptId]) : undefined,
      queuedBefore,
    })
    assert.ok(res.success, res.errors?.join(", "))
  }

  try {
    // The import's own rows are its "import" drafts, not the editor's other drafts of the script.
    let a = await addScreenDraft("import", "imported A")
    let b = await addScreenDraft("import", "imported B")
    let c = await addScreenDraft("editor", "own edit C")
    const captured = await captureImportRows(scriptId)
    assert.deepEqual([...captured.screenDraftIds].sort(), [a, b].sort(), "only the import's drafts are its rows")

    // 1. Publishing only another draft of the script does not touch the import.
    await startImport(snapshot({ rows: captured }))
    await take("published", c)
    assert.equal((await record()).pendingSnapshot?.partial, undefined, "publishing an unrelated draft does not mark the import")

    // Publishing one of its drafts marks it as gone out in part ...
    await take("published", a)
    assert.equal((await record()).pendingSnapshot?.partial?.published, true, "publishing one of its drafts marks it")
    // ... so discarding the rest settles it as published, never forgets it.
    await take("discarded", b)
    let settled = await record()
    assert.equal(settled.pendingSnapshot, null)
    assert.ok(settled.baseSnapshot, "an import that went out in part becomes the base")
    assert.equal((settled.baseSnapshot as any).rows, undefined, "the rows are not kept in the base")

    // 2. Publish only the editor's own draft, then discard the import's: the import is forgotten.
    a = await addScreenDraft("import", "imported A")
    b = await addScreenDraft("import", "imported B")
    c = await addScreenDraft("editor", "own edit C")
    await startImport(snapshot({ rows: await captureImportRows(scriptId) }))
    await take("published", c)
    await take("discarded", a, b)
    settled = await record()
    assert.equal(settled.pendingSnapshot, null)
    assert.equal(settled.baseSnapshot, null, "a discarded import is forgotten even if other drafts of its script were published")

    // 3. A selective publish of only the editor's own draft after the import's drafts were discarded does not
    //    publish the import either.
    a = await addScreenDraft("import", "imported A")
    c = await addScreenDraft("editor", "own edit C")
    await startImport(snapshot({ rows: await captureImportRows(scriptId) }))
    await take("discarded", a)
    assert.equal((await record()).pendingSnapshot?.partial?.discarded, true)
    await take("published", c)
    settled = await record()
    assert.equal(settled.pendingSnapshot, null)
    assert.equal(settled.baseSnapshot, null, "an import whose drafts were all discarded is not published by another draft")

    // 4. Records from before the rows were kept: every draft of the script counts (the previous behaviour).
    a = await addScreenDraft("import", "imported A")
    c = await addScreenDraft("editor", "own edit C")
    await startImport(snapshot())
    await take("published", c)
    assert.equal((await record()).pendingSnapshot?.partial?.published, true, "older records fall back to the script's drafts")
    await drop(a)

    // 5. An import that recorded no rows of its own (its drafts came from the cascade it ran) counts every
    //    draft of the script too: publishing them publishes the import instead of forgetting it.
    c = await addScreenDraft("editor", "cascade-made C")
    await startImport(snapshot({ rows: await captureImportRows(scriptId) }))
    assert.equal((await record()).pendingSnapshot?.rows?.screenDraftIds.length, 0)
    await take("published", c)
    settled = await record()
    assert.equal(settled.pendingSnapshot, null)
    assert.ok(settled.baseSnapshot, "an import without rows of its own is published with its script's drafts")

    console.log("selective-publish-imports db: ok")
  } finally {
    await drop(...created)
    await db.delete(scriptImportSources).where(eq(scriptImportSources.targetScriptId, scriptId))
  }
}

main().then(() => process.exit(0), (e) => {
  console.error(e)
  process.exit(1)
})
