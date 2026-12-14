import type { DataKeyIntegrityPublishDetails } from "@/lib/data-key-integrity"
import type { DataContractWarning } from "@/lib/data-contract"

export type PublishDataResponse = {
  success: boolean
  errors?: string[]
  warnings?: string[]
  blockingDetails?: unknown
  /** Publishing a selection: what was added to it because the selected changes needed it (by queue entity type). */
  addedEntities?: { entityType: string; ids: string[] }[]
}

export function isDataKeyIntegrityPublishDetails(
  value: unknown,
): value is DataKeyIntegrityPublishDetails {
  if (!value || typeof value !== "object") return false

  const details = value as Partial<DataKeyIntegrityPublishDetails>
  if (
    typeof details.totalIssues !== "number"
    || typeof details.totalScripts !== "number"
    || !Array.isArray(details.summary)
    || !details.summary.every((line) => typeof line === "string")
    || !Array.isArray(details.scripts)
  ) {
    return false
  }

  return details.scripts.every((script) => (
    !!script
    && typeof script === "object"
    && typeof script.scriptId === "string"
    && typeof script.scriptTitle === "string"
    && typeof script.totalIssues === "number"
    && typeof script.registryHref === "string"
    && typeof script.scriptHref === "string"
    && Array.isArray(script.issues)
    && script.issues.every((issue) => (
      !!issue
      && typeof issue === "object"
      && typeof issue.scriptId === "string"
      && typeof issue.scriptTitle === "string"
      && typeof issue.ruleLabel === "string"
      && typeof issue.displayName === "string"
      && typeof issue.reason === "string"
      && typeof issue.location === "string"
      && typeof issue.usageHref === "string"
      && typeof issue.registryHref === "string"
      && typeof issue.scriptHref === "string"
    ))
  ))
}

export type ConfidentialDowngradeDetails = {
  confidentialDowngrades: { dataKeyId: string; name: string }[]
}

export function isConfidentialDowngradeDetails(
  value: unknown,
): value is ConfidentialDowngradeDetails {
  if (!value || typeof value !== "object") return false

  const details = value as Partial<ConfidentialDowngradeDetails>
  if (!Array.isArray(details.confidentialDowngrades) || !details.confidentialDowngrades.length) return false

  return details.confidentialDowngrades.every((key) => (
    !!key
    && typeof key === "object"
    && typeof key.dataKeyId === "string"
    && typeof key.name === "string"
  ))
}

/** A publish stopped by NUID Search fields, with the fields it can link by name. */
export type NuidSearchPublishDetails = {
  errors: string[]
  /** The publish scope it was checked for: 0 your drafts, 1 everyone's. */
  scope: 0 | 1
  /** Fields in these drafts that can be linked to the one library key of their name and kind. */
  relinkable: number
  scripts: {
    scriptId: string
    title: string
    relinked: { key: string; label: string; fromKeyId: string | null; toKeyId: string; toLabel: string }[]
    unresolved: { key: string; label: string; reason: "no_match" | "ambiguous" | "no_name" }[]
  }[]
  /** Published scripts (no draft) with the same problem, and the fields each can link. */
  elsewhere: { scriptId: string; title: string; relinkable: number }[]
  /** Drafts of other users with fields to link: theirs to change. */
  othersDrafts: { scriptId: string; title: string; relinkable: number }[]
}

export function isNuidSearchPublishDetails(value: unknown): value is { nuidSearch: NuidSearchPublishDetails } {
  if (!value || typeof value !== "object") return false
  const details = (value as { nuidSearch?: Partial<NuidSearchPublishDetails> }).nuidSearch
  return !!details
    && Array.isArray(details.errors)
    && Array.isArray(details.scripts)
    && Array.isArray(details.elsewhere)
    && typeof details.relinkable === "number"
}

/** Publish stopped because it changes data devices already collect (see lib/data-contract). */
export function isDataContractPublishDetails(value: unknown): value is { dataContract: DataContractWarning } {
  const w = (value as { dataContract?: Partial<DataContractWarning> } | null)?.dataContract
  return (
    !!w && Array.isArray(w.breaking) && Array.isArray(w.rules) && !!w.scriptTitles && typeof w.scriptTitles === "object"
  )
}
