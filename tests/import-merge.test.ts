import assert from "assert";

import {
  assignMergedPositions,
  invertImportSnapshot,
  contentChanged,
  createMergeReport,
  mergeList,
  mergeOptionKeys,
  orderMergedEntities,
  planEntityMerge,
  itemsNotIn,
  dropStaleKeptKeyIds,
  KEPT_TARGET_KEY_ID,
  TARGET_ONLY_OPTION_ID,
  mergeEntity,
  referenceName,
  FIELD_SPEC,
  PROBLEM_SPEC,
  SCREEN_ITEM_SPEC,
} from "../lib/import-merge";

const opt = (value: string, label = value, extra: Record<string, any> = {}) => ({ itemId: `i-${value}`, value, label, ...extra });
const values = (items: any[]) => items.map((i) => i.value ?? i.id);

// ── Options that only exist on the target survive an import ─────────────────────────────────────
// First import (no base): nothing the target has on its own is removed.
{
  const report = createMergeReport();
  const source = [opt("a"), opt("b"), opt("dev-new")];
  const target = [opt("a"), opt("live-only"), opt("b")];
  const merged = mergeList(source, target, null, FIELD_SPEC.children!.items, "field", report);
  assert.deepEqual(values(merged), ["a", "live-only", "b", "dev-new"], "first import keeps target-only options next to their neighbours and adds source options");
  assert.ok(report.events.some((e) => e.kind === "kept_target_only" && e.identity === "i-live-only"));
}

// With a base: an option the source removed since the last import is removed on the target too.
{
  const report = createMergeReport();
  const base = [opt("a"), opt("b"), opt("c")];
  const source = [opt("a"), opt("c")];
  const target = [opt("a"), opt("b"), opt("c"), opt("live-only")];
  const merged = mergeList(source, target, base, FIELD_SPEC.children!.items, "field", report);
  assert.deepEqual(values(merged), ["a", "c", "live-only"], "source removal applied, target addition kept");
  assert.ok(report.events.some((e) => e.kind === "removed_by_source" && e.identity === "i-b"));
}

// The target removed an option since the last import and the source did not change it: keep the removal.
{
  const report = createMergeReport();
  const base = [opt("a"), opt("b")];
  const source = [opt("a"), opt("b")];
  const target = [opt("a")];
  const merged = mergeList(source, target, base, FIELD_SPEC.children!.items, "field", report);
  assert.deepEqual(values(merged), ["a"], "target removal is respected");
}

// The target relabelled an option, the source did not: keep the target's wording.
// Both relabelled: the source wins and a conflict is reported.
{
  const report = createMergeReport();
  const base = [opt("a", "Alert"), opt("b", "Lethargic")];
  const source = [opt("a", "Alert"), opt("b", "Lethargic (DEV)")];
  const target = [opt("a", "Alert (LIVE wording)"), opt("b", "Lethargic (LIVE)")];
  const merged = mergeList(source, target, base, FIELD_SPEC.children!.items, "field", report);
  assert.equal(merged[0].label, "Alert (LIVE wording)", "target-only relabel kept");
  assert.equal(merged[1].label, "Lethargic (DEV)", "both changed: source wins");
  assert.ok(report.events.some((e) => e.kind === "conflict_source_wins"));
}

// Target ids are kept for matched options and selection rules are remapped to them.
{
  const report = createMergeReport();
  const source = [
    { itemId: "dev-1", value: "a", label: "A" },
    { itemId: "dev-2", value: "b", label: "B", forbidWith: ["dev-1"] },
  ];
  const target = [
    { itemId: "live-1", value: "a", label: "A" },
    { itemId: "live-2", value: "b", label: "B" },
  ];
  const merged = mergeList(source, target, null, FIELD_SPEC.children!.items, "field", report);
  assert.deepEqual(merged.map((i) => i.itemId), ["live-1", "live-2"], "target item ids are kept");
  assert.deepEqual(merged[1].forbidWith, ["live-1"], "forbidWith is remapped to the kept id");
}

// Repeated values are matched in order rather than collapsed.
{
  const report = createMergeReport();
  const source = [{ value: "SSS", label: "One" }, { value: "SSS", label: "Two" }];
  const target = [{ value: "SSS", label: "One" }, { value: "SSS", label: "Two" }, { value: "X", label: "X" }];
  const merged = mergeList(source, target, null, FIELD_SPEC.children!.items, "field", report);
  assert.deepEqual(merged.map((i) => i.label), ["One", "Two", "X"]);
}

// Screen items (single/multi-select) behave the same way.
{
  const report = createMergeReport();
  const source = [{ itemId: "1", id: "NotBr", label: "Not breathing" }];
  const target = [{ itemId: "1", id: "NotBr", label: "Not breathing" }, { itemId: "9", id: "LiveOnly", label: "LIVE only" }];
  const merged = mergeList(source, target, null, SCREEN_ITEM_SPEC, "screen", report);
  assert.deepEqual(merged.map((i) => i.id), ["NotBr", "LiveOnly"]);
}

// ── Whole screens: stable ids, deletions and target-only screens ─────────────────────────────────
{
  let n = 0;
  const newId = () => `new-${++n}`;
  const report = createMergeReport();
  const source = [
    { screenId: "dev-s1", type: "form", refId: "R1", title: "One", fields: [{ fieldId: "f1", key: "K", type: "dropdown", items: [opt("a"), opt("dev-new")] }] },
    { screenId: "dev-s2", type: "form", refId: "R2", title: "Two", fields: [] },
  ];
  const target = [
    { screenId: "live-s1", position: 1, type: "form", refId: "R1", title: "One", fields: [{ fieldId: "f1", key: "K", type: "dropdown", items: [opt("a"), opt("live-only")] }] },
    { screenId: "live-x", position: 2, type: "form", refId: "RX", title: "LIVE only screen", fields: [] },
  ];

  // First import, keeping target-only screens.
  const plan = planEntityMerge({ kind: "screens", source, target, base: null, storedIdMap: {}, keepTargetOnly: true, newId, report });
  assert.equal(plan.save[0].targetId, "live-s1", "matched by type/ref/title and the LIVE id is reused");
  assert.deepEqual(values(plan.save[0].entity.fields[0].items), ["a", "live-only", "dev-new"], "LIVE-only option kept, DEV option added");
  assert.equal(plan.save[1].isNew, true, "DEV-only screen is created");
  assert.equal(plan.keep[0].targetId, "live-x", "LIVE-only screen kept");
  assert.equal(plan.remove.length, 0);
  const ordered = orderMergedEntities("screens", plan, target);
  assert.deepEqual(ordered.map((o) => o.entity.title), ["One", "LIVE only screen", "Two"], "kept screen stays after its LIVE neighbour");

  // First import without keeping target-only screens (today's behaviour, but shown in the preview).
  const plan2 = planEntityMerge({ kind: "screens", source, target, base: null, storedIdMap: {}, keepTargetOnly: false, newId, report: createMergeReport() });
  assert.deepEqual(plan2.remove.map((r) => r.targetId), ["live-x"]);

  // Second import: the source deleted screen two and the base says it came from the source.
  const base = source;
  const storedIdMap = { "dev-s1": "live-s1", "dev-s2": "live-s2" };
  const target3 = [...target, { screenId: "live-s2", position: 3, type: "form", refId: "R2", title: "Two", fields: [] }];
  const plan3 = planEntityMerge({ kind: "screens", source: [source[0]], target: target3, base, storedIdMap, keepTargetOnly: false, newId, report: createMergeReport() });
  assert.deepEqual(plan3.remove.map((r) => r.targetId), ["live-s2"], "screen removed on the source is removed");
  assert.deepEqual(plan3.keep.map((k) => k.targetId), ["live-x"], "screen created on LIVE is kept on later imports");
}

// ── Data-key option lists ─────────────────────────────────────────────────────────────────────────
{
  const additive = mergeOptionKeys({ source: ["a", "b", "new"], target: ["a", "live", "b"], base: null, additiveOnly: true });
  assert.deepEqual(additive.options, ["a", "live", "b", "new"], "additive merge appends source additions only");
  assert.deepEqual(additive.removed, []);

  const firstApply = mergeOptionKeys({ source: ["c", "a", "new"], target: ["a", "live", "c"], base: null, additiveOnly: false });
  assert.deepEqual(firstApply.options, ["c", "a", "live", "new"], "applying the source's changes without a base: the source's order, nothing removed, LIVE-only option after its LIVE neighbour");
  assert.deepEqual(firstApply.removed, []);
  const firstAdd = mergeOptionKeys({ source: ["c", "a", "new"], target: ["a", "live", "c"], base: null, additiveOnly: true });
  assert.deepEqual(firstAdd.options, ["a", "live", "c", "new"], "adding only keeps this editor's order");

  const threeWay = mergeOptionKeys({ source: ["a", "new"], target: ["a", "b", "live"], base: ["a", "b"], additiveOnly: false });
  assert.deepEqual(threeWay.options, ["a", "live", "new"], "source removal (b) applied, LIVE-only option kept next to its LIVE neighbour");
  assert.deepEqual(threeWay.removed, ["b"]);

  const noBase = mergeOptionKeys({ source: ["a"], target: ["a", "b"], base: null, additiveOnly: false });
  assert.deepEqual(noBase.options, ["a", "b"], "without a base nothing is removed");
}

// ── Positions ────────────────────────────────────────────────────────────────────────────────────
{
  const kept = assignMergedPositions([{ id: "a", currentPosition: 10 }, { id: "new", currentPosition: null }, { id: "b", currentPosition: 20 }], 500);
  assert.equal(kept.renumbered, false);
  assert.deepEqual(kept.positions, { a: 10, new: 11, b: 20 }, "new screen fits in the gap");

  const appended = assignMergedPositions([{ id: "a", currentPosition: 10 }, { id: "new", currentPosition: null }], 500);
  assert.deepEqual(appended.positions, { a: 10, new: 500 }, "appended screens come after every existing position");

  const noGap = assignMergedPositions([{ id: "a", currentPosition: 10 }, { id: "new", currentPosition: null }, { id: "b", currentPosition: 11 }], 500);
  assert.equal(noGap.renumbered, true);
  assert.deepEqual(noGap.positions, { a: 500, new: 501, b: 502 });

  const reordered = assignMergedPositions([{ id: "b", currentPosition: 20 }, { id: "a", currentPosition: 10 }], 500);
  assert.equal(reordered.renumbered, true);
}

// Screen items are renumbered in merged order.
{
  const merged = mergeList(
    [{ itemId: "1", id: "A", position: 1 }, { itemId: "2", id: "B", position: 2 }],
    [{ itemId: "1", id: "A", position: 1 }, { itemId: "9", id: "L", position: 2 }],
    null,
    SCREEN_ITEM_SPEC,
    "screen",
    createMergeReport(),
  );
  assert.deepEqual(merged.map((i) => [i.id, i.position]), [["A", 1], ["L", 2], ["B", 3]]);
}

// The same image is referenced through different URLs on each editor: not a change, and the target's
// reference is kept.
{
  const report = createMergeReport();
  const source = [{ screenId: "s", type: "form", refId: "R", title: "T", image1: { fileId: "file-1", data: "http://dev/files/file-1" }, fields: [] }];
  const target = [{ screenId: "s", position: 1, type: "form", refId: "R", title: "T", image1: { fileId: "file-1", data: "http://live/files/file-1" }, fields: [] }];
  const plan = planEntityMerge({ kind: "screens", source, target, base: null, storedIdMap: {}, keepTargetOnly: true, newId: () => "x", report });
  assert.equal(plan.save[0].entity.image1.data, "http://live/files/file-1");
  assert.equal(contentChanged(plan.save[0].entity, target[0]), false, "same file is not a content change");
}

// A back-port uses the other editor's import record with ids turned around.
{
  const snapshot = {
    sourceScriptId: "dev-script",
    script: { title: "T", printSections: [{ screensIds: ["dev-s1"] }], reviewConfigurations: [{ screen: "dev-s1" }] },
    screens: [{ screenId: "dev-s1", skipToScreenId: "dev-s2" }, { screenId: "dev-s2" }],
    diagnoses: [{ diagnosisId: "dev-d1" }],
    problems: [],
    idMap: { screens: { "dev-s1": "live-s1", "dev-s2": "live-s2" }, diagnoses: { "dev-d1": "live-d1" }, problems: {} },
  };
  const inverted = invertImportSnapshot(snapshot, "live-script");
  assert.equal(inverted.sourceScriptId, "live-script");
  assert.deepEqual(inverted.screens.map((s: any) => [s.screenId, s.skipToScreenId]), [["live-s1", "live-s2"], ["live-s2", undefined]]);
  assert.deepEqual(inverted.script.printSections[0].screensIds, ["live-s1"]);
  assert.equal(inverted.script.reviewConfigurations[0].screen, "live-s1");
  assert.deepEqual(inverted.idMap.screens, { "live-s1": "dev-s1", "live-s2": "dev-s2" });
  assert.deepEqual(inverted.idMap.diagnoses, { "live-d1": "dev-d1" });
}

// ── First import: values that differ here take the source's, and are listed ─────────────────────────
{
  const report = createMergeReport();
  const merged = mergeList([opt("a", "Alpha (DEV)")], [opt("a", "Alpha (LIVE)"), opt("live-only")], null, FIELD_SPEC.children!.items, "field", report);
  assert.deepEqual(values(merged), ["a", "live-only"], "nothing is removed");
  assert.equal(merged[0].label, "Alpha (DEV)", "with no history the source's value is used");
  const replaced = report.events.filter((e) => e.kind === "replaced_without_history");
  assert.equal(replaced.length, 1, "and it is reported");
  assert.deepEqual(replaced[0].props, ["label"]);

  // with a base, the same difference is a normal three-way decision (here: only the target changed it)
  const withBase = createMergeReport();
  const merged2 = mergeList([opt("a", "Alpha")], [opt("a", "Alpha (LIVE)")], [opt("a", "Alpha")], FIELD_SPEC.children!.items, "field", withBase);
  assert.equal(merged2[0].label, "Alpha (LIVE)");
  assert.ok(!withBase.events.some((e) => e.kind === "replaced_without_history"));
}

// ── An image copied by the import is not a change ───────────────────────────────────────────────────
{
  const report = createMergeReport();
  const img = (fileId: string, filename: string, size: any) => ({ image1: { fileId, filename, size, data: `/files/${fileId}` } });
  const source = [opt("a", "A", img("22222222-2222-4222-8222-222222222222", "photo.jpg", "100"))];
  const target = [opt("a", "A", img("11111111-1111-4111-8111-111111111111", "11111111-1111-4111-8111-111111111111__photo.jpg?w=1", 100))];
  const merged = mergeList(source, target, source, FIELD_SPEC.children!.items, "field", report);
  assert.equal(merged[0].image1.fileId, "11111111-1111-4111-8111-111111111111", "the target keeps its own copy of the file");
  assert.ok(!contentChanged(merged[0], target[0]), "and nothing counts as changed");
}

// ── NEOAPP-1627: what this editor had after the last import (targetBase) ──────────────────────────────
// Unknown (null): an older import record. The target never took the source's values, so a difference is
// not taken as an edit made here: the source's value is used and listed.
{
  const spec = FIELD_SPEC.children!.items;
  const report = createMergeReport();
  const base = [opt("R", "Reactive"), opt("NR", "Non reactive")];
  const source = [opt("HIVPos", "Positive", { itemId: "i-R" }), opt("NR", "Non reactive")];
  const target = [opt("R", "Reactive"), opt("NR", "Non reactive (old LIVE)")];
  // base == source for NR: without the target history the LIVE wording would look like a LIVE edit
  const merged = mergeList(source, target, base, spec, "field", report, null);
  assert.equal(merged.find((i: any) => i.itemId === "i-R").value, "HIVPos", "source renamed the option: renamed here");
  assert.equal(merged.find((i: any) => i.value === "NR").label, "Non reactive", "unknown history: the source wording is used");
  assert.ok(report.events.some((e) => e.kind === "replaced_without_history" && e.identity === "i-NR"), "and listed");

  // Known history: the same LIVE wording was changed here after the last import, so it is kept and listed.
  const known = createMergeReport();
  const targetBase = [opt("R", "Reactive"), opt("NR", "Non reactive")];
  const merged2 = mergeList(source, target, base, spec, "field", known, targetBase);
  assert.equal(merged2.find((i: any) => i.value === "NR").label, "Non reactive (old LIVE)");
  assert.ok(known.events.some((e) => e.kind === "kept_target_value" && e.identity === "i-NR"));

  // No recorded target base (an import still pending): the target's value stays, as before, without a
  // listing (the difference may be the last import's own doing, e.g. a key id or confidentiality kept here).
  const pendingReport = createMergeReport();
  const merged3 = mergeList(source, target, base, spec, "field", pendingReport);
  assert.equal(merged3.find((i: any) => i.value === "NR").label, "Non reactive (old LIVE)");
  assert.ok(!pendingReport.events.some((e) => e.kind === "kept_target_value" || e.kind === "replaced_without_history"));

  // Known history where this editor still has what the import left: nothing is reported.
  const same = createMergeReport();
  mergeList(source, targetBase, base, spec, "field", same, targetBase);
  assert.ok(!same.events.some((e) => e.kind === "kept_target_value" || e.kind === "conflict_source_wins"));
}

// A source option the target does not have: with unknown history it is added (not taken as removed here);
// with a known history it stays removed, whether it was removed here after the last import or that import
// already kept this editor's removal (it is then not in the target base either).
{
  const spec = FIELD_SPEC.children!.items;
  const base = [opt("a"), opt("b")];
  const source = [opt("a"), opt("b")];
  const target = [opt("a")];
  assert.deepEqual(values(mergeList(source, target, base, spec, "field", createMergeReport(), null)), ["a", "b"], "unknown: added");
  assert.deepEqual(values(mergeList(source, target, base, spec, "field", createMergeReport(), [opt("a"), opt("b")])), ["a"], "removed here: kept removed");
  assert.deepEqual(values(mergeList(source, target, base, spec, "field", createMergeReport(), [opt("a")])), ["a"], "removal kept by the last import: still kept");
}

// Entities: same rules for screens, diagnoses and problems.
{
  const dx = (id: string, name: string) => ({ diagnosisId: id, name, key: name, position: 1 });
  const source = [dx("dev-1", "Bronchiolitis")];
  const base = source;
  const storedIdMap = { "dev-1": "live-1" };
  const run = (targetBase: any) => planEntityMerge({ kind: "diagnoses", source, target: [], base, storedIdMap, keepTargetOnly: true, newId: () => "new-1", report: createMergeReport(), targetBase });
  assert.equal(run(undefined).save.length, 0, "no target history: deleted here, deletion kept (as before)");
  assert.equal(run([dx("live-1", "Bronchiolitis")]).save.length, 0, "deleted here after the last import: kept deleted");
  assert.equal(run([]).save.length, 0, "deleted here before the last import, which kept the deletion: kept deleted");
  assert.equal(run(null).save.length, 1, "unknown history: added");
}

// Options here that the source does not have
{
  const spec = FIELD_SPEC.children!.items;
  const left = itemsNotIn([opt("a"), opt("Prem", "Premature"), opt("b")], [opt("a"), opt("b"), opt("Premature")], spec);
  assert.deepEqual(values(left), ["Prem"]);
}

// Empty values at any depth are the same: a copied screen stores null where the source has ''
{
  assert.equal(contentChanged({ title: "A", skipToScreenId: "" }, { title: "A", skipToScreenId: null }), false);
  assert.equal(contentChanged({ fields: [{ key: "HR", calculation: "" }] }, { fields: [{ key: "HR" }] }), false);
  assert.equal(contentChanged({ fields: [{ key: "HR", calculation: "" }] }, { fields: [{ key: "HR", calculation: "$x" }] }), true);
}

// A keyId on one side only (filled in by the import's library match) is not an edit; a different one is
{
  // against this editor's current copy a keyId gained is a change to save
  assert.equal(contentChanged({ items: [{ value: "MYSB", label: "M" }] }, { items: [{ value: "MYSB", label: "M", keyId: "k1" }] }), true);
  // the removal kept on the target stays kept when the source's copy only gained a keyId
  const report = createMergeReport();
  const base = [opt("a"), opt("MYSB")];
  const source = [opt("a"), { ...opt("MYSB"), keyId: "filled-in" }];
  const merged = mergeList(source, [opt("a")], base, FIELD_SPEC.children!.items, "Spine", report, [opt("a")]);
  assert.deepEqual(values(merged), ["a"]);
  assert.ok(report.events.some(e => e.kind === "kept_target_removal"));
  // a different keyId is a change: the source wins over the removal
  const report2 = createMergeReport();
  const relinked = mergeList([opt("a"), { ...opt("MYSB"), keyId: "k2" }], [opt("a")], [opt("a"), { ...opt("MYSB"), keyId: "k1" }], FIELD_SPEC.children!.items, "Spine", report2, [opt("a")]);
  assert.deepEqual(values(relinked), ["a", "MYSB"]);
}

// ── A link kept from this editor where the source's item has none must still name the item's key ─────────
{
  const report = createMergeReport();
  const problem = (key: string, keyId?: string) => ({ problemId: "p1", name: "Bleeding", key, ...(keyId === undefined ? {} : { keyId }) });
  // the source renamed the key (BL) and has no link (unresolved: undefined); this editor's link names the old key (Bld)
  let renamed = mergeEntity(problem("BL"), problem("Bld", "k-bld"), null, PROBLEM_SPEC, "problems", report);
  // same name on both sides, no link on the source: the link is kept, unless the import renames that key
  let same = mergeEntity({ ...problem("Rsh"), problemId: "p2" }, { ...problem("Rsh", "k-rash"), problemId: "p2" }, null, PROBLEM_SPEC, "problems", report);
  let fine = mergeEntity({ ...problem("NPS"), problemId: "p3" }, { ...problem("NPS", "k-nps"), problemId: "p3" }, null, PROBLEM_SPEC, "problems", report);
  // an empty link on the source is a value: it already wins
  assert.equal(mergeEntity({ ...problem("BL", ""), problemId: "p5" }, { ...problem("Bld", "k-bld"), problemId: "p5" }, null, PROBLEM_SPEC, "problems", createMergeReport()).keyId, "");
  // the source's own link always wins and is never checked here
  let sourceLinked = mergeEntity({ ...problem("X", "k-src"), problemId: "p4" }, { ...problem("X", "k-old"), problemId: "p4" }, null, PROBLEM_SPEC, "problems", report);
  assert.equal(renamed.keyId, "k-bld");
  assert.equal(sourceLinked.keyId, "k-src");
  assert.equal([renamed, same, fine, sourceLinked].filter((e: any) => e[KEPT_TARGET_KEY_ID]).length, 3);
  // the mark survives copies made with a spread, and is not part of the saved JSON
  const copies = [renamed, same, fine, sourceLinked].map(e => ({ ...e }));
  assert.ok(!JSON.stringify(copies).includes("kept"));
  const names: Record<string, string> = { "k-bld": "Bld", "k-rash": "Rash", "k-nps": "NPS", "k-src": "Other" };
  const unlinked = dropStaleKeptKeyIds([{ wrapper: copies }], (id) => names[id]);
  [renamed, same, fine, sourceLinked] = copies as any;
  assert.deepEqual(unlinked.map(u => u.name).sort(), ["BL", "Rsh"]);
  assert.equal(renamed.keyId, "", "renamed on the source without a link: unlinked");
  assert.equal(same.keyId, "", "the import renames the linked key: unlinked");
  assert.equal(fine.keyId, "k-nps", "the key still has the item's name: kept");
  assert.equal(sourceLinked.keyId, "k-src");
  // a key this library doesn't know is left alone (nothing to compare)
  const r2 = createMergeReport();
  const unknown = mergeEntity(problem("BL"), problem("Bld", "k-gone"), null, PROBLEM_SPEC, "problems", r2);
  assert.deepEqual(dropStaleKeptKeyIds([unknown], () => undefined), []);
  assert.equal(unknown.keyId, "k-gone");
  // option items: kept in nested lists, named by value
  const r3 = createMergeReport();
  const merged = mergeList([opt("Y", "Yes")], [opt("Y", "Yes", { keyId: "k-yes" })], null, FIELD_SPEC.children!.items, "field", r3);
  const nested = [{ fields: [{ items: merged.map(i => ({ ...i, forbidWith: [] })) }] }];
  assert.deepEqual(dropStaleKeptKeyIds(nested, () => "Yes").map(u => u.name), ["Y"]);
  assert.equal(nested[0].fields[0].items[0].keyId, "");
  // an option only this editor has: its key is renamed by the import -> unlinked; the target's own copy is untouched
  const r4 = createMergeReport();
  const mine: Record<string, any> = opt("Hydro", "Hydrocephalus", { keyId: "k-hydro" });
  const withMine = mergeList([opt("Y", "Yes", { keyId: "k-yes" })], [opt("Y", "Yes", { keyId: "k-yes" }), mine], null, FIELD_SPEC.children!.items, "field", r4);
  const keyNames: Record<string, string> = { "k-yes": "Y", "k-hydro": "HYDR" };
  (withMine[1] as any)[TARGET_ONLY_OPTION_ID] = "s1|f1|i-Hydro";
  assert.deepEqual(dropStaleKeptKeyIds([withMine], (id) => keyNames[id]).map(u => [u.name, u.optionId]), [["Hydro", "s1|f1|i-Hydro"]]);
  assert.equal(withMine[1].keyId, "");
  assert.equal(mine.keyId, "k-hydro", "this editor's current item (compared with the result) is not changed");
  assert.equal(contentChanged({ items: withMine }, { items: [opt("Y", "Yes", { keyId: "k-yes" }), mine] }), true, "the unlink is a change to save");
  assert.equal(referenceName({ value: "Y", key: "ignored" }), "Y");
  assert.equal(referenceName({ id: "SI", label: "Screen item", key: "" }), "SI");
  assert.equal(referenceName({ name: "Symptom", key: "" }), "Symptom");
}

console.log("import-merge tests passed");
