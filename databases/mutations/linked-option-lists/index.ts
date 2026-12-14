// NEOAPP-1606: keeps linked option lists identical. When an editor saves a change to one list (a data key's
// options, a screen's or form field's items, a script's CDS-suggested diagnoses or problems), the same options
// are added to / removed from every other list in its group, as drafts (draftOrigin "data_key_sync"), so they
// show on Pending changes and are published as usual.
//
// The save functions this module calls also call back into it (see withLinkedOptionListSync), but only for
// draftOrigin "editor": the drafts written here use "data_key_sync" and never trigger another round.
import { and, eq, isNull, or, sql } from "drizzle-orm"

import db from "@/databases/pg/drizzle"
import type { DbOrTransaction } from "@/databases/pg/db-client"
import {
  dataKeysDrafts,
  diagnosesDrafts,
  linkedOptionLists,
  pendingDeletion,
  problemsDrafts,
  screensDrafts,
  scripts,
  scriptsDrafts,
  users,
  type LinkedOptionListMember,
} from "@/databases/pg/schema"
import logger from "@/lib/logger"
import type { DraftSelection } from "@/lib/draft-selection"
import {
  applyOptionDiffToItems,
  applyOptionListDiff,
  diffOptionLists,
  isEmptyDiff,
  findLinkedListMismatches,
  linkedMemberKey,
  type LinkedListMismatch,
  type LinkedListState,
  type OptionListDiff,
} from "@/lib/linked-option-lists"
import { _getDataKeys } from "@/databases/queries/data-keys"
import { _getScreens } from "@/databases/queries/scripts/_screens_get"
import { _getDiagnoses } from "@/databases/queries/scripts/_diagnoses_get"
import { _getProblems } from "@/databases/queries/scripts/_problems_get"
import { _saveScreens } from "@/databases/mutations/scripts/_screens_save"
import { _saveDiagnoses } from "@/databases/mutations/scripts/_diagnoses_save"
import { _saveProblems } from "@/databases/mutations/scripts/_problems_save"
import { _deleteDiagnoses } from "@/databases/mutations/scripts/_diagnoses_delete"
import { _deleteProblems } from "@/databases/mutations/scripts/_problems_delete"
import { _saveDataKeys } from "@/databases/mutations/data-keys/_save"
import {
  rebuildFieldItemsFromDataKeyOptions,
  rebuildScreenItemsFromDataKeyOptions,
} from "@/databases/mutations/data-keys/_update_data_keys_refs.helpers"
import type { ScriptField, ScriptItem } from "@/types"

export type LinkedOptionListGroup = typeof linkedOptionLists.$inferSelect

const SYNC_ORIGIN = "data_key_sync" as const
/** Screens whose items are the virtual $Diagnoses / $Problems lists: their own key is not a parent key. */
const OUTCOME_SCREEN_TYPES = ["diagnosis", "problems"]

let tableReady = false
/** The table comes from manual_migrations/2026-12-04_add_linked_option_lists.sql; until it is run nothing links. */
export async function hasLinkedOptionListsTable(client: DbOrTransaction = db) {
  if (tableReady) return true
  try {
    const rows = await client.execute<{ ready: boolean }>(sql`select to_regclass('nt_linked_option_lists') is not null as ready`)
    tableReady = !!(rows as unknown as { ready: boolean }[])[0]?.ready
  } catch {
    tableReady = false
  }
  return tableReady
}

export async function _getLinkedOptionListGroups(client: DbOrTransaction = db): Promise<LinkedOptionListGroup[]> {
  if (!(await hasLinkedOptionListsTable(client))) return []
  return client.select().from(linkedOptionLists).orderBy(linkedOptionLists.name)
}

export async function _getLinkedOptionListGroup(groupId: string, client: DbOrTransaction = db) {
  if (!(await hasLinkedOptionListsTable(client))) return null
  const [group] = await client.select().from(linkedOptionLists).where(eq(linkedOptionLists.groupId, groupId))
  return group || null
}

// --- reading a list -----------------------------------------------------------------------------------

export type LinkedListDetails = LinkedListState & {
  /** What editors call it: "Cadre (data key)", "Discharge diagnosis — Discharge script", … */
  title: string
  scriptId?: string | null
  /** Owner of the unpublished draft the list currently comes from, if any. */
  draftOwnerUserId?: string | null
  /** CDS lists only: options whose row has no conditional expression yet (never suggested). */
  emptyExpressionOptions?: string[]
}

type Screen = Awaited<ReturnType<typeof _getScreens>>["data"][number]

async function getScreen(screenId: string, client: DbOrTransaction): Promise<Screen | null> {
  const res = await _getScreens({ screensIds: [screenId], client })
  return res.data.find((screen) => screen.screenId === screenId && !screen.isDeleted) || null
}

/** A script that was deleted (or is queued for deletion) has no CDS lists left to sync. */
async function isScriptLive(scriptId: string, client: DbOrTransaction) {
  const [draft] = await client
    .select({ id: scriptsDrafts.scriptDraftId })
    .from(scriptsDrafts)
    .where(or(eq(scriptsDrafts.scriptDraftId, scriptId), eq(scriptsDrafts.scriptId, scriptId)))
    .limit(1)
  if (draft) return true
  const [published] = await client
    .select({ id: scripts.scriptId, pending: pendingDeletion.id })
    .from(scripts)
    .leftJoin(pendingDeletion, eq(pendingDeletion.scriptId, scripts.scriptId))
    .where(and(eq(scripts.scriptId, scriptId), isNull(scripts.deletedAt)))
    .limit(1)
  return !!published && !published.pending
}

/** The data key a screen's own items come from (none for diagnosis / problems screens). */
export async function getScreenKeyId(screenId: string, client: DbOrTransaction = db) {
  const screen = await getScreen(screenId, client)
  if (!screen || OUTCOME_SCREEN_TYPES.includes(`${screen.type}`)) return null
  return screen.keyId ? `${screen.keyId}` : null
}

const keyIds = (list: { keyId?: string | null }[] | null | undefined) =>
  (list || []).map((item) => `${item?.keyId || ""}`).filter(Boolean)

export async function _readLinkedList(member: LinkedOptionListMember, client: DbOrTransaction = db): Promise<LinkedListDetails> {
  switch (member.kind) {
    case "data_key": {
      const res = await _getDataKeys({ uniqueKeys: [member.dataKeyId], returnDraftsIfExist: true, client })
      const key = res.data.find((k) => k.uniqueKey === member.dataKeyId)
      if (!key) return { member, missing: true, options: [], title: `Data key ${member.dataKeyId}` }
      return {
        member,
        options: ((key.options || []) as string[]).filter(Boolean),
        title: `${key.name}${key.label && key.label !== key.name ? ` (${key.label})` : ""}`,
        draftOwnerUserId: key.isDraft ? key.draftCreatedByUserId : null,
      }
    }
    case "screen_items":
    case "field_items": {
      const screen = await getScreen(member.screenId, client)
      if (!screen) return { member, missing: true, options: [], title: `Screen ${member.screenId}` }
      const screenTitle = screen.title || screen.sectionTitle || screen.label || "Untitled screen"
      const common = { scriptId: screen.scriptId, draftOwnerUserId: screen.isDraft ? screen.draftCreatedByUserId : null }
      if (member.kind === "screen_items") {
        return { member, ...common, options: keyIds(screen.items as ScriptItem[]), title: screenTitle }
      }
      const field = ((screen.fields || []) as ScriptField[]).find((f) => f.keyId === member.fieldKeyId)
      if (!field) return { member, ...common, missing: true, options: [], title: `${screenTitle}: field no longer on this screen` }
      return {
        member,
        ...common,
        options: keyIds(field.items as { keyId?: string }[]),
        title: `${screenTitle}: ${field.label || field.key || "field"}`,
      }
    }
    case "cds_diagnoses":
    case "cds_problems": {
      const title = member.kind === "cds_diagnoses" ? "CDS-suggested diagnoses" : "CDS-suggested problems"
      if (!(await isScriptLive(member.scriptId, client))) return { member, scriptId: member.scriptId, missing: true, options: [], title: `${title}: script deleted` }
      const rows = member.kind === "cds_diagnoses"
        ? (await _getDiagnoses({ scriptsIds: [member.scriptId], client })).data
        : (await _getProblems({ scriptsIds: [member.scriptId], client })).data
      const live = rows.filter((row) => !row.isDeleted)
      return {
        member,
        scriptId: member.scriptId,
        options: keyIds(live),
        emptyExpressionOptions: keyIds(live.filter((row) => !`${row.expression || ""}`.trim())),
        title,
      }
    }
  }
}

// --- writing a list -----------------------------------------------------------------------------------

type OptionKey = { uniqueKey: string; name: string; label: string; confidential?: boolean | null; confidentialLabelOnly?: boolean | null; dataType?: string | null }

async function getOptionKeys(uniqueKeys: string[], client: DbOrTransaction): Promise<Map<string, OptionKey>> {
  if (!uniqueKeys.length) return new Map()
  const res = await _getDataKeys({ uniqueKeys, returnDraftsIfExist: true, client })
  return new Map(res.data.map((k) => [k.uniqueKey, k as unknown as OptionKey]))
}

const orderedOptionKeys = (uniqueKeys: string[], byKey: Map<string, OptionKey>) =>
  uniqueKeys.map((key) => byKey.get(key)).filter(Boolean) as OptionKey[]

type ApplyContext = {
  userId?: string
  client?: DbOrTransaction
  warnings: string[]
  /** Why the user may not change this list themselves (null when they may): a sync never does more than they could. */
  mayWrite: (member: LinkedOptionListMember, scriptId?: string | null) => Promise<string | null>
  /** Parent data keys of the questions changed, with options they must gain so the question stays valid. */
  parentAdditions: Map<string, Set<string>>
}

/**
 * A sync changes other lists on behalf of the user who saved: it must not do what they couldn't do by hand.
 * A data key's options are super users' to change, and Content Sync can lock data keys or scripts on this
 * editor (lib/server/content-sync.ts). Without a user (API key, server jobs) nothing extra is checked.
 */
async function makeWriteGuard(userId: string | undefined, client: DbOrTransaction): Promise<ApplyContext["mayWrite"]> {
  if (!userId) return async () => null
  const [user] = await client.select({ role: users.role }).from(users).where(eq(users.userId, userId)).limit(1)
  const role = user?.role ? `${user.role}` : null
  const { assertContentEditable } = await import("@/lib/server/content-sync")
  return async (member, scriptId) => {
    if (member.kind === "data_key" && role !== "super_user") return "only super users can change a data key's options"
    try {
      await assertContentEditable(member.kind === "data_key"
        ? { area: "dataKeys", userRole: role, draftOrigin: "editor" }
        : { area: "scripts", scriptIds: [scriptId], userRole: role, draftOrigin: "editor" })
      return null
    } catch (e: any) {
      return `${e?.message || "it is locked on this editor"}`
    }
  }
}

const ownedByOther = (details: LinkedListDetails, userId?: string) =>
  !!details.draftOwnerUserId && !!userId && details.draftOwnerUserId !== userId

/** Applies a change to one list. Returns false when it was left alone (and says why in ctx.warnings). */
async function applyToList(details: LinkedListDetails, diff: OptionListDiff, ctx: ApplyContext): Promise<boolean> {
  const { member } = details
  const client = ctx.client || db
  if (details.missing) return false

  const next = applyOptionListDiff(details.options, diff)
  const changes = diffOptionLists(details.options, next)
  if (isEmptyDiff(changes)) return true

  if (ownedByOther(details, ctx.userId)) {
    ctx.warnings.push(`Linked list "${details.title}" was not updated: someone else has unpublished changes to it. Update it once they publish or discard them.`)
    return false
  }

  const denied = await ctx.mayWrite(member, details.scriptId)
  if (denied) {
    ctx.warnings.push(`Linked list "${details.title}" was not updated (${denied}). It stays flagged until someone who may change it makes the lists match.`)
    return false
  }

  const fail = (errors?: string[]) => {
    ctx.warnings.push(`Linked list "${details.title}" could not be updated: ${(errors || ["unknown error"]).join(", ")}`)
    return false
  }

  switch (member.kind) {
    case "data_key": {
      const [key] = (await _getDataKeys({ uniqueKeys: [member.dataKeyId], returnDraftsIfExist: true, client })).data
      const res = await _saveDataKeys({
        data: [{ uuid: key?.uuid, uniqueKey: member.dataKeyId, options: next, baseOptions: details.options }],
        userId: ctx.userId,
        draftOrigin: SYNC_ORIGIN,
        client: ctx.client,
      })
      return res.success ? true : fail(res.errors)
    }
    case "screen_items":
    case "field_items": {
      const screen = await getScreen(member.screenId, client)
      if (!screen) return false
      const byKey = await getOptionKeys(changes.added, client)
      const notFound = changes.added.filter((key) => !byKey.has(key))
      if (notFound.length) ctx.warnings.push(`Linked list "${details.title}": option ${notFound.join(", ")} not added, its data key could not be found.`)
      const isOutcomeScreen = OUTCOME_SCREEN_TYPES.includes(`${screen.type}`)
      let patch: Record<string, unknown>
      let parentKeyId: string | null | undefined
      if (member.kind === "screen_items") {
        const items = applyOptionDiffToItems((screen.items || []) as ScriptItem[], changes, (key) => {
          const optionKey = byKey.get(key)
          return optionKey ? rebuildScreenItemsFromDataKeyOptions({ optionDataKeys: [optionKey], screenType: screen.type })[0] as ScriptItem : null
        })
        patch = { items: items.map((item, index) => ({ ...item, position: index + 1 })) }
        parentKeyId = isOutcomeScreen ? null : screen.keyId
      } else {
        const fields = ((screen.fields || []) as ScriptField[]).map((field) => field.keyId !== member.fieldKeyId ? field : {
          ...field,
          items: applyOptionDiffToItems((field.items || []) as NonNullable<ScriptField["items"]>, changes, (key) => {
            const optionKey = byKey.get(key)
            return optionKey ? rebuildFieldItemsFromDataKeyOptions({ optionDataKeys: [optionKey] })[0] : null
          }),
        })
        patch = { fields }
        parentKeyId = member.fieldKeyId
      }
      const res = await _saveScreens({ data: [{ screenId: member.screenId, ...patch } as any], userId: ctx.userId, draftOrigin: SYNC_ORIGIN, client: ctx.client })
      if (!res.success) return fail(res.errors)
      if (parentKeyId && changes.added.length) {
        const set = ctx.parentAdditions.get(parentKeyId) || new Set<string>()
        changes.added.forEach((key) => set.add(key))
        ctx.parentAdditions.set(parentKeyId, set)
      }
      return true
    }
    case "cds_diagnoses":
    case "cds_problems": {
      const isDiagnoses = member.kind === "cds_diagnoses"
      const rows = (isDiagnoses
        ? (await _getDiagnoses({ scriptsIds: [member.scriptId], client })).data
        : (await _getProblems({ scriptsIds: [member.scriptId], client })).data
      ).filter((row) => !row.isDeleted)

      // Removed options: their rows go. Rows someone else is editing are left (reported).
      const removed = new Set(changes.removed)
      const toRemove = rows.filter((row) => removed.has(`${row.keyId}`))
      const blocked = toRemove.filter((row) => row.isDraft && row.draftCreatedByUserId && ctx.userId && row.draftCreatedByUserId !== ctx.userId)
      if (blocked.length) {
        ctx.warnings.push(`Linked list "${details.title}": ${blocked.map((row) => `"${row.name}"`).join(", ")} not removed, someone else has unpublished changes to ${blocked.length === 1 ? "it" : "them"}.`)
      }
      const removeIds = toRemove.filter((row) => !blocked.includes(row)).map((row) => (isDiagnoses ? (row as any).diagnosisId : (row as any).problemId) as string)
      if (removeIds.length) {
        const res = isDiagnoses
          ? await _deleteDiagnoses({ diagnosesIds: removeIds, userId: ctx.userId, draftOrigin: SYNC_ORIGIN, client: ctx.client })
          : await _deleteProblems({ problemsIds: removeIds, userId: ctx.userId, draftOrigin: SYNC_ORIGIN, client: ctx.client } as any)
        if (!res.success) return fail(res.errors)
      }

      // Added options: a new row each, with no expression, so it is never suggested until someone writes one.
      // Existing rows (and their expressions) are not touched.
      const byKey = await getOptionKeys(changes.added, client)
      const newRows = orderedOptionKeys(changes.added, byKey).map((key) => ({
        scriptId: member.scriptId,
        keyId: key.uniqueKey,
        key: key.name,
        name: key.label || key.name,
        expression: "",
      }))
      if (newRows.length) {
        const res = isDiagnoses
          ? await _saveDiagnoses({ data: newRows, userId: ctx.userId, draftOrigin: SYNC_ORIGIN, client: ctx.client })
          : await _saveProblems({ data: newRows as any, userId: ctx.userId, draftOrigin: SYNC_ORIGIN, client: ctx.client })
        if (!res.success) return fail(res.errors)
      }
      return true
    }
  }
}

/** A question's parent key must offer every option the question uses; added options are added to it too. */
async function addOptionsToParentKeys(ctx: ApplyContext, skip: Set<string>) {
  for (const [parentKeyId, added] of Array.from(ctx.parentAdditions.entries())) {
    if (skip.has(parentKeyId)) continue
    const details = await _readLinkedList({ kind: "data_key", dataKeyId: parentKeyId }, ctx.client || db)
    await applyToList(details, { added: Array.from(added), removed: [] }, ctx)
  }
}

/**
 * Applies `diff` (made in `source`) to every other list linked with it. Returns warnings for lists that
 * could not be updated; those then show up as mismatches.
 */
export async function _syncLinkedOptionLists({
  source,
  diff,
  userId,
  client,
}: {
  source: LinkedOptionListMember
  diff: OptionListDiff
  userId?: string
  client?: DbOrTransaction
}): Promise<{ warnings: string[]; updated: number }> {
  if (isEmptyDiff(diff)) return { warnings: [], updated: 0 }
  const ctx: ApplyContext = { userId, client, warnings: [], parentAdditions: new Map(), mayWrite: await makeWriteGuard(userId, client || db) }
  const groups = await _getLinkedOptionListGroups(client || db)
  const sourceKey = linkedMemberKey(source)
  const group = groups.find((g) => g.members.some((m) => linkedMemberKey(m) === sourceKey))
  if (!group) return { warnings: [], updated: 0 }

  let updated = 0
  for (const member of group.members) {
    if (linkedMemberKey(member) === sourceKey) continue
    const details = await _readLinkedList(member, client || db)
    if (await applyToList(details, diff, ctx)) updated++
  }
  await addOptionsToParentKeys(ctx, new Set(group.members.filter((m) => m.kind === "data_key").map((m) => (m as any).dataKeyId)))
  return { warnings: ctx.warnings, updated }
}

/** Makes every list in a group hold exactly the options of one of them (used when lists already differ). */
export async function _alignLinkedOptionListGroup({
  groupId,
  source,
  userId,
  client,
}: {
  groupId: string
  source: LinkedOptionListMember
  userId?: string
  client?: DbOrTransaction
}): Promise<{ warnings: string[]; updated: number }> {
  const ctx: ApplyContext = { userId, client, warnings: [], parentAdditions: new Map(), mayWrite: await makeWriteGuard(userId, client || db) }
  const group = await _getLinkedOptionListGroup(groupId, client || db)
  if (!group) throw new Error("This group of linked lists no longer exists")
  const sourceKey = linkedMemberKey(source)
  if (!group.members.some((m) => linkedMemberKey(m) === sourceKey)) throw new Error("That list is not in this group")
  const target = (await _readLinkedList(source, client || db)).options

  let updated = 0
  for (const member of group.members) {
    if (linkedMemberKey(member) === sourceKey) continue
    const details = await _readLinkedList(member, client || db)
    if (await applyToList(details, diffOptionLists(details.options, target), ctx)) updated++
  }
  await addOptionsToParentKeys(ctx, new Set(group.members.filter((m) => m.kind === "data_key").map((m) => (m as any).dataKeyId)))
  return { warnings: ctx.warnings, updated }
}

// --- hook used by the save functions ------------------------------------------------------------------

/**
 * Wraps an editor save of lists that may be linked. `pick` chooses which linked members the save can change;
 * their options are read before and after, and each change is applied to the rest of its group. Saves made
 * by syncs, imports and other automated writers are not followed (draftOrigin other than "editor").
 */
export async function withLinkedOptionListSync<T extends { success: boolean; warnings?: string[] }>(
  {
    draftOrigin = "editor",
    userId,
    client,
    pick,
  }: {
    draftOrigin?: string
    userId?: string | null
    client?: DbOrTransaction
    pick: (member: LinkedOptionListMember) => boolean | Promise<boolean>
  },
  run: () => Promise<T>,
): Promise<T> {
  if (draftOrigin !== "editor") return run()

  // Anything that goes wrong while reading the lists only turns the sync off: the editor's own save still runs.
  const before = new Map<string, LinkedListDetails>()
  const syncErrors: string[] = []
  try {
    for (const group of await _getLinkedOptionListGroups(client || db)) {
      for (const member of group.members) {
        if (await pick(member)) before.set(linkedMemberKey(member), await _readLinkedList(member, client || db))
      }
    }
  } catch (e: any) {
    logger.error("withLinkedOptionListSync before", e.message)
    if (before.size) syncErrors.push(`The linked lists were not updated: ${e.message}`)
    before.clear()
  }
  if (!before.size && !syncErrors.length) return run()

  const result = await run()
  if (!result.success) return result

  const warnings = new Set(syncErrors)
  for (const old of Array.from(before.values())) {
    try {
      const now = await _readLinkedList(old.member, client || db)
      // A list that is gone (deleted screen, field taken off its screen, deleted script…) or was gone before is
      // not a change of options: syncing it would empty every list it is linked with.
      if (old.missing || now.missing) {
        if (!old.missing) warnings.add(`"${old.title}" is linked with other lists but no longer exists, so they were left as they are. Remove it from its group on Data keys → Linked lists.`)
        continue
      }
      const diff = diffOptionLists(old.options, now.options)
      if (isEmptyDiff(diff)) continue
      const synced = await _syncLinkedOptionLists({ source: old.member, diff, userId: userId || undefined, client })
      synced.warnings.forEach((w) => warnings.add(w))
    } catch (e: any) {
      logger.error("withLinkedOptionListSync", e.message)
      warnings.add(`The linked lists could not be updated: ${e.message}`)
    }
  }
  if (warnings.size) result.warnings = [...(result.warnings || []), ...Array.from(warnings)]
  return result
}

/**
 * Which linked CDS lists a diagnoses/problems save or delete can change: those of the scripts the rows belong
 * to. Rows are looked up only once a linked CDS list is found, and when a row can't be placed every linked
 * list of that kind is checked.
 */
export function cdsMemberPicker(
  kind: "cds_diagnoses" | "cds_problems",
  { scriptIds = [], rowIds = [], unknownRows = false, client }: { scriptIds?: (string | null | undefined)[]; rowIds?: string[]; unknownRows?: boolean; client?: DbOrTransaction },
) {
  let resolved: Promise<Set<string> | null> | null = null
  const resolve = async () => {
    if (unknownRows) return null
    const ids = new Set(scriptIds.filter(Boolean) as string[])
    if (rowIds.length) {
      const rows = kind === "cds_diagnoses"
        ? (await _getDiagnoses({ diagnosesIds: rowIds, client })).data
        : (await _getProblems({ problemsIds: rowIds, client })).data
      if (rows.length < new Set(rowIds).size) return null
      for (const row of rows as any[]) [row.scriptId, row.scriptDraftId].filter(Boolean).forEach((id) => ids.add(id))
    }
    return ids
  }
  return async (member: LinkedOptionListMember) => {
    if (member.kind !== kind) return false
    const ids = await (resolved ||= resolve())
    return !ids || ids.has(member.scriptId)
  }
}

// --- status -------------------------------------------------------------------------------------------

export type LinkedOptionListGroupStatus = {
  group: LinkedOptionListGroup
  lists: LinkedListDetails[]
  mismatches: LinkedListMismatch[]
}

/** Every group (or only `groupIds`) with its lists as they are now (drafts included) and the lists that don't match. */
export async function _getLinkedOptionListsStatus(client: DbOrTransaction = db, groupIds?: string[]): Promise<LinkedOptionListGroupStatus[]> {
  const groups = (await _getLinkedOptionListGroups(client)).filter((group) => !groupIds || groupIds.includes(group.groupId))
  const result: LinkedOptionListGroupStatus[] = []
  for (const group of groups) {
    const lists: LinkedListDetails[] = []
    for (const member of group.members) lists.push(await _readLinkedList(member, client))
    result.push({ group, lists, mismatches: findLinkedListMismatches(lists) })
  }
  return result
}

/**
 * Publishing a selection (NEOAPP-1608) can take the queued changes of one linked list and leave those of the
 * lists it is linked with: the app then gets lists that don't match, while the editor (drafts included) shows
 * them matching. One line per group where that happens; empty when nothing is split.
 */
export async function _findLinkedListsSplitBySelection(selection: DraftSelection, client: DbOrTransaction = db): Promise<string[]> {
  const groups = (await _getLinkedOptionListGroups(client)).filter((group) => group.members.length > 1)
  if (!groups.length) return []

  // For each list: whether it has queued changes, and whether any of them are in the selection.
  const queuedFor = async (member: LinkedOptionListMember): Promise<{ queued: boolean; selected: boolean }> => {
    const result = (ids: (string | number)[], selectedIds: (string | number)[]) => ({
      queued: ids.length > 0,
      selected: ids.some((id) => selectedIds.includes(id)),
    })
    switch (member.kind) {
      case "data_key": {
        const rows = await client.select({ id: dataKeysDrafts.uuid }).from(dataKeysDrafts).where(eq(dataKeysDrafts.uniqueKey, member.dataKeyId))
        return result(rows.map((r) => r.id), selection.dataKeyDraftUuids)
      }
      case "screen_items":
      case "field_items": {
        const rows = await client.select({ id: screensDrafts.screenDraftId }).from(screensDrafts)
          .where(or(eq(screensDrafts.screenId, member.screenId), eq(screensDrafts.screenDraftId, member.screenId)))
        return result(rows.map((r) => r.id), selection.screenDraftIds)
      }
      case "cds_diagnoses":
      case "cds_problems": {
        const diagnoses = member.kind === "cds_diagnoses"
        const drafts = diagnoses
          ? await client.select({ id: diagnosesDrafts.diagnosisDraftId }).from(diagnosesDrafts)
            .where(or(eq(diagnosesDrafts.scriptId, member.scriptId), eq(diagnosesDrafts.scriptDraftId, member.scriptId)))
          : await client.select({ id: problemsDrafts.problemDraftId }).from(problemsDrafts)
            .where(or(eq(problemsDrafts.scriptId, member.scriptId), eq(problemsDrafts.scriptDraftId, member.scriptId)))
        const deletions = await client.select({ id: pendingDeletion.id }).from(pendingDeletion)
          .where(diagnoses ? eq(pendingDeletion.diagnosisScriptId, member.scriptId) : eq(pendingDeletion.problemScriptId, member.scriptId))
        const fromDrafts = result(drafts.map((r) => r.id), diagnoses ? selection.diagnosisDraftIds : selection.problemDraftIds)
        const fromDeletions = result(deletions.map((r) => r.id), selection.pendingDeletionIds)
        return { queued: fromDrafts.queued || fromDeletions.queued, selected: fromDrafts.selected || fromDeletions.selected }
      }
    }
  }

  const lines: string[] = []
  for (const group of groups) {
    const states = await Promise.all(group.members.map(async (member) => ({ member, ...(await queuedFor(member)) })))
    const going = states.filter((state) => state.selected)
    const staying = states.filter((state) => state.queued && !state.selected)
    if (!going.length || !staying.length) continue
    const title = async (member: LinkedOptionListMember) => (await _readLinkedList(member, client)).title
    const names = async (list: typeof states) => (await Promise.all(list.map((state) => title(state.member)))).map((t) => `"${t}"`).join(", ")
    lines.push(`• "${group.name}": changes to ${await names(going)} go out in this publish, but those queued for ${await names(staying)} don't, so the lists won't match in the app until they are published too`)
  }
  return lines
}

