import { inArray, sql, type Column, type SQL } from "drizzle-orm"

/**
 * Publishing or discarding only some of the queued changes.
 *
 * The selection is made of pending-draft-queue entry ids (see getPendingDraftQueue in app/actions/ops.ts):
 *   draft:<type>:<draftId>                          a draft row
 *   delete:<type>:<publishedId>:<pendingDeletionId> a queued deletion (row of nt_pending_deletion)
 *
 * Without a selection every publish/discard step keeps its old behaviour (everything in scope).
 * With one, each step only touches the rows named here: both what it publishes AND what it cleans up
 * afterwards, so unselected drafts and queued deletions stay in the queue.
 */
export type DraftSelection = {
  scriptDraftIds: string[]
  screenDraftIds: string[]
  diagnosisDraftIds: string[]
  problemDraftIds: string[]
  configKeyDraftIds: string[]
  hospitalDraftIds: string[]
  drugsLibraryDraftIds: string[]
  dataKeyDraftUuids: string[]
  pendingDeletionIds: number[]
}

const DRAFT_KEYS = {
  script: "scriptDraftIds",
  screen: "screenDraftIds",
  diagnosis: "diagnosisDraftIds",
  problem: "problemDraftIds",
  config_key: "configKeyDraftIds",
  hospital: "hospitalDraftIds",
  drugs_library: "drugsLibraryDraftIds",
  data_key: "dataKeyDraftUuids",
} as const satisfies Record<string, Exclude<keyof DraftSelection, "pendingDeletionIds">>

const DELETE_TYPES = new Set([
  "script",
  "screen",
  "diagnosis",
  "problem",
  "config_key",
  "hospital",
  "drugs_library",
  "data_key",
  "alias",
])

export function emptyDraftSelection(): DraftSelection {
  return {
    scriptDraftIds: [],
    screenDraftIds: [],
    diagnosisDraftIds: [],
    problemDraftIds: [],
    configKeyDraftIds: [],
    hospitalDraftIds: [],
    drugsLibraryDraftIds: [],
    dataKeyDraftUuids: [],
    pendingDeletionIds: [],
  }
}

/** Turns queue entry ids into the row ids each publish/discard step filters on. Throws on an id it does not recognise. */
export function parseDraftSelection(entryIds: unknown): DraftSelection {
  if (!Array.isArray(entryIds)) throw new Error("The selected changes must be a list")
  if (!entryIds.length) throw new Error("No changes were selected")

  const selection = emptyDraftSelection()

  for (const raw of entryIds) {
    const entryId = typeof raw === "string" ? raw.trim() : ""
    const parts = entryId.split(":")
    const [source, type] = parts

    if (source === "draft" && parts.length === 3 && type in DRAFT_KEYS && parts[2]) {
      const key = DRAFT_KEYS[type as keyof typeof DRAFT_KEYS]
      if (!selection[key].includes(parts[2])) selection[key].push(parts[2])
      continue
    }

    if (source === "delete" && parts.length === 4 && DELETE_TYPES.has(type)) {
      const id = Number(parts[3])
      if (Number.isInteger(id) && id > 0) {
        if (!selection.pendingDeletionIds.includes(id)) selection.pendingDeletionIds.push(id)
        continue
      }
    }

    throw new Error(`Unrecognised change in the selection: ${entryId || String(raw)}`)
  }

  return selection
}

export function countDraftSelection(selection: DraftSelection) {
  return Object.values(selection).reduce((total, ids) => total + ids.length, 0)
}

/**
 * Filter for one selection list: `undefined` (no filter, everything in scope) when nothing was selected at
 * all, an `IN (...)` when ids were selected, and a condition that matches nothing when a selection was
 * made but holds none of this kind.
 */
export function selectionWhere(column: Column | SQL, ids: (string | number)[] | undefined | null): SQL | undefined {
  if (!ids) return undefined
  if (!ids.length) return sql`false`
  return inArray(column as Column, ids)
}

/**
 * The data keys a script, screen, diagnosis or problem draft points at: every `keyId` anywhere in it (the
 * screen's own key, its items, its fields and their items, a diagnosis or problem key, …).
 */
export function collectReferencedKeyIds(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    value.forEach((item) => collectReferencedKeyIds(item, into))
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (key === "keyId" && typeof item === "string" && item.trim()) into.add(item.trim())
      else collectReferencedKeyIds(item, into)
    }
  }
  return into
}

/** Adds ids to a selection list; returns true when anything was new. */
export function addToSelection<T extends string | number>(list: T[], ids: T[]): boolean {
  let added = false
  for (const id of ids) {
    if (!list.includes(id)) {
      list.push(id)
      added = true
    }
  }
  return added
}
