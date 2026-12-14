// NEOAPP-1606: option lists that must stay identical although they sit under different data keys or places.
// Pure helpers shared by the server (sync, warnings) and the UI. Every kind of list is reduced to the same
// thing: an ordered list of option data-key uniqueKeys.
import type { LinkedOptionListMember } from "@/databases/pg/schema"

export type { LinkedOptionListMember }

export type LinkedOptionListKind = LinkedOptionListMember["kind"]

export const LINKED_OPTION_LIST_KIND_LABELS: Record<LinkedOptionListKind, string> = {
  data_key: "Data key options",
  screen_items: "Screen items",
  field_items: "Form field items",
  cds_diagnoses: "CDS-suggested diagnoses",
  cds_problems: "CDS-suggested problems",
}

/** Stable identity of a member, used to compare members and to keep one member in one group. */
export function linkedMemberKey(member: LinkedOptionListMember): string {
  switch (member.kind) {
    case "data_key":
      return `data_key:${member.dataKeyId}`
    case "screen_items":
      return `screen_items:${member.screenId}`
    case "field_items":
      return `field_items:${member.screenId}:${member.fieldKeyId}`
    case "cds_diagnoses":
      return `cds_diagnoses:${member.scriptId}`
    case "cds_problems":
      return `cds_problems:${member.scriptId}`
  }
}

export function sameLinkedMember(a: LinkedOptionListMember, b: LinkedOptionListMember) {
  return linkedMemberKey(a) === linkedMemberKey(b)
}

/** Validates a member coming from a request; returns null when it is not a well-formed member. */
export function parseLinkedMember(value: unknown): LinkedOptionListMember | null {
  if (!value || typeof value !== "object") return null
  const v = value as Record<string, unknown>
  const text = (key: string) => (typeof v[key] === "string" && `${v[key]}`.trim() ? `${v[key]}`.trim() : null)
  switch (v.kind) {
    case "data_key":
      return text("dataKeyId") ? { kind: "data_key", dataKeyId: text("dataKeyId")! } : null
    case "screen_items":
      return text("screenId") ? { kind: "screen_items", screenId: text("screenId")! } : null
    case "field_items":
      return text("screenId") && text("fieldKeyId")
        ? { kind: "field_items", screenId: text("screenId")!, fieldKeyId: text("fieldKeyId")! }
        : null
    case "cds_diagnoses":
      return text("scriptId") ? { kind: "cds_diagnoses", scriptId: text("scriptId")! } : null
    case "cds_problems":
      return text("scriptId") ? { kind: "cds_problems", scriptId: text("scriptId")! } : null
    default:
      return null
  }
}

const unique = (values: string[]) => Array.from(new Set(values.filter(Boolean)))

export type OptionListDiff = { added: string[]; removed: string[] }

/** What changed in one list: options (uniqueKeys) added and removed. Reordering is not a change. */
export function diffOptionLists(before: string[], after: string[]): OptionListDiff {
  const was = new Set(before)
  const now = new Set(after)
  return {
    added: unique(after).filter((key) => !was.has(key)),
    removed: unique(before).filter((key) => !now.has(key)),
  }
}

export function isEmptyDiff(diff: OptionListDiff) {
  return !diff.added.length && !diff.removed.length
}

/**
 * Applies a change to another list: removed options go, added ones are appended in the order they were
 * added. Everything else keeps its place, so each list keeps its own order.
 */
export function applyOptionListDiff(current: string[], diff: OptionListDiff): string[] {
  const removed = new Set(diff.removed)
  const next = unique(current).filter((key) => !removed.has(key))
  for (const key of diff.added) if (!next.includes(key)) next.push(key)
  return next
}

/**
 * Applies a change to a question's items: items of removed options go, an item is appended for each added
 * option (`makeItem` returns null when it can't make one). Every other item is kept as it is, including items
 * with no option key, so a sync never drops anything it wasn't asked to change.
 */
export function applyOptionDiffToItems<T extends { keyId?: string | null }>(
  items: T[],
  diff: OptionListDiff,
  makeItem: (keyId: string) => T | null,
): T[] {
  const removed = new Set(diff.removed)
  const kept = items.filter((item) => !item?.keyId || !removed.has(`${item.keyId}`))
  const present = new Set(kept.map((item) => `${item?.keyId || ""}`))
  const added = unique(diff.added).filter((key) => !present.has(key)).map(makeItem).filter(Boolean) as T[]
  return [...kept, ...added]
}

/** The change that makes `current` hold exactly the options of `target`. */
export function diffToMatch(current: string[], target: string[]): OptionListDiff {
  return diffOptionLists(current, target)
}

export type LinkedListState = {
  member: LinkedOptionListMember
  /** Missing = the list no longer exists (deleted screen, script, data key). */
  missing?: boolean
  options: string[]
}

export type LinkedListMismatch = {
  member: LinkedOptionListMember
  /** Options other lists in the group have and this one doesn't. */
  missingOptions: string[]
}

/**
 * Lists in a group that don't hold every option the others hold. A list missing nothing is fine even if
 * others are missing its options: those others are reported instead.
 */
export function findLinkedListMismatches(states: LinkedListState[]): LinkedListMismatch[] {
  const present = states.filter((state) => !state.missing)
  const all = unique(present.flatMap((state) => state.options))
  return present
    .map((state) => {
      const own = new Set(state.options)
      return { member: state.member, missingOptions: all.filter((key) => !own.has(key)) }
    })
    .filter((mismatch) => mismatch.missingOptions.length > 0)
}
