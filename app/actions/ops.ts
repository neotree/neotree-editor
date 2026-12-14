"use server"

import { revalidatePath as _revalidatePath } from "next/cache"
import { SCRIPT_COMPUTED_KEYS } from "@/lib/script-computed-props";

import socket from "@/lib/socket"
import logger from "@/lib/logger"
import { isAllowed } from "./is-allowed"
import { getAuthenticatedUser } from "./get-authenticated-user"
import { _clearPendingDeletion, _processPendingDeletion } from "@/databases/mutations/ops"
import { _countPendingImportDrafts, _getPendingImportScriptsWithDrafts, _settlePendingScriptImports } from "@/databases/mutations/scripts/_script_import_sources"
import { clearContentSyncStatusCache, getOpenHotfixes, recordTargetFingerprints } from "@/lib/server/content-sync"
import { normalizeContentSyncSettings, type ContentSyncSettings, type OpenHotfix } from "@/lib/content-sync"
import * as opsQueries from "@/databases/queries/ops"
import * as scriptsQueries from "@/databases/queries/scripts"
import * as scriptsMutations from "@/databases/mutations/scripts"
import * as configKeysMutations from "@/databases/mutations/config-keys"
import * as configKeysQueries from "@/databases/queries/config-keys"
import * as hospitalsMutations from "@/databases/mutations/hospitals"
import * as hospitalsQueries from "@/databases/queries/hospitals"
import * as drugsLibraryMutations from "@/databases/mutations/drugs-library"
import * as drugsLibraryQueries from "@/databases/queries/drugs-library"
import * as dataKeysMutations from "@/databases/mutations/data-keys"
import * as dataKeysQueries from "@/databases/queries/data-keys"
import { _getEditorInfo, type GetEditorInfoResults } from "@/databases/queries/editor-info"
import { _saveChangeLog } from "@/databases/mutations/changelogs/_save-change-log"
import {
  _findLinkedListsSplitBySelection as findLinkedListsSplitBySelection,
  _getLinkedOptionListsStatus as getLinkedOptionListsStatus,
} from "@/databases/mutations/linked-option-lists"
import { buildReleasePublishChangeLog } from "@/databases/mutations/changelogs"
import { getScriptsWithConditionErrors, getScriptsWithFieldKeyCollisions, recomputeScriptsConditionErrors } from "./scripts"
import { describeFieldKeyCollisionCounts } from "@/lib/field-key-collisions"
import type { PublishDataResponse } from "@/lib/publish-data"
import { collectNuidSearchPublishErrors } from "@/lib/nuid-search/fields"
import { planNuidSearchRelinks, summariseNuidRelinkPlan } from "@/lib/server/nuid-relink"
import type { NuidSearchPublishDetails } from "@/lib/publish-data"
import { indexDataKeysById } from "@/lib/nuid-search/resolve"
import {
  buildDataContract,
  describeContractDiff,
  diffDataContracts,
  screensAfterPublish,
  toDataContractWarning,
} from "@/lib/data-contract"
import db from "@/databases/pg/drizzle"
import { describeWriter, runContentTransaction } from "@/lib/server/content-write-lock"
import {
  configKeysDrafts,
  dataKeysDrafts,
  diagnosesDrafts,
  drugsLibraryDrafts,
  editorInfo,
  hospitalsDrafts,
  pendingDeletion,
  problemsDrafts,
  screensDrafts,
  scriptsDrafts,
} from "@/databases/pg/schema"
import { and, count, eq, inArray, isNotNull, isNull, notInArray, or, sql } from "drizzle-orm"
import type { DbOrTransaction } from "@/databases/pg/db-client"
import { countDraftSelection, parseDraftSelection, selectionWhere, type DraftSelection } from "@/lib/draft-selection"
import { _expandPublishSelection, type AddedEntity } from "@/databases/mutations/ops/_publish-selection"
import { describeError } from "@/lib/server/db-errors";

export type PendingDraftQueueScope = "all" | "mine"
export type PendingDraftQueueTab = "all" | "creates" | "updates" | "deletes" | "mine"
export type PendingDraftQueueSort = "recent" | "oldest" | "creator" | "entity" | "title" | "action"
export type PendingDraftQueueGroupBy = "parent" | "creator" | "entity"
export type PendingDraftQueueEntityType =
  | "script"
  | "screen"
  | "diagnosis"
  | "problem"
  | "config_key"
  | "hospital"
  | "drugs_library"
  | "data_key"
  | "alias"
export type PendingDraftQueueAction = "create" | "update" | "delete"

export type PendingDraftQueueDiffPreview = {
  field: string
  before: string
  after: string
}

export type PendingDraftQueueEntry = {
  id: string
  entityType: PendingDraftQueueEntityType
  action: PendingDraftQueueAction
  title: string
  description: string
  entityId: string
  draftId?: string | null
  publishedEntityId?: string | null
  parentEntityId?: string | null
  parentTitle?: string | null
  href?: string | null
  searchHref?: string | null
  createdAt: string
  createdByUserId?: string | null
  createdByName: string
  createdByEmail?: string | null
  isUnpublished: boolean
  source: "draft" | "pending_deletion"
  statusLabel: string
  changedFields: string[]
  changedFieldCount: number
  diffPreview: PendingDraftQueueDiffPreview[]
  reviewGroupId: string
  reviewGroupLabel: string
  conflictLabels: string[]
  infoLabels: string[]
  isStale: boolean
  ageInDays: number
  parentHref?: string | null
}

export type PendingDraftQueueSummary = {
  totalEntries: number
  totalDrafts: number
  totalDeletes: number
  totalCreates: number
  totalUpdates: number
  uniqueEntities: number
  entityCounts: Record<string, number>
  scope: PendingDraftQueueScope
  scopeLabel: string
  staleEntries: number
  conflictEntries: number
}

export type PendingDraftQueueFilters = {
  scope: PendingDraftQueueScope
  tab: PendingDraftQueueTab
  query: string
  entityType: "all" | PendingDraftQueueEntityType
  creator: string
  sort: PendingDraftQueueSort
  groupBy: PendingDraftQueueGroupBy
  page: number
  pageSize: number
}

export type PendingDraftQueueMeta = {
  filters: PendingDraftQueueFilters
  pagination: {
    page: number
    pageSize: number
    totalEntries: number
    totalPages: number
    returnedEntries: number
    hasPreviousPage: boolean
    hasNextPage: boolean
  }
  tabCounts: Record<PendingDraftQueueTab, number>
  creators: Array<{ value: string; label: string; count: number }>
  entityTypes: Array<{ value: PendingDraftQueueEntityType; label: string; count: number }>
}

function toIsoString(value: Date | string | null | undefined) {
  if (!value) return new Date(0).toISOString()
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

const PENDING_DRAFT_STALE_DAYS = 14
const PENDING_DRAFT_PAGE_SIZE = 20
const entityTypeLabels: Record<PendingDraftQueueEntityType, string> = {
  script: "Script",
  screen: "Screen",
  diagnosis: "Diagnosis",
  problem: "Problem",
  config_key: "Config Key",
  hospital: "Hospital",
  drugs_library: "Drugs Library",
  data_key: "Data Key",
  alias: "Alias",
}
const actionLabelByTab: Record<Exclude<PendingDraftQueueTab, "all" | "mine">, PendingDraftQueueAction> = {
  creates: "create",
  updates: "update",
  deletes: "delete",
}
const ignoredDiffKeys = new Set([
  "id",
  "version",
  "publishDate",
  "createdAt",
  "updatedAt",
  "deletedAt",
  "oldScreenId",
  "oldScriptId",
  "oldDiagnosisId",
  "oldProblemId",
  "scriptId",
  "screenId",
  "diagnosisId",
  "problemId",
  "configKeyId",
  "hospitalId",
  "itemId",
  "dataKeyId",
  "uuid",
  // computed by the editor, never an edit (see lib/script-computed-props)
  ...SCRIPT_COMPUTED_KEYS,
])

function getCreatedByLabel(createdBy?: { displayName?: string | null; email?: string | null } | null) {
  return createdBy?.displayName || createdBy?.email || "Unknown user"
}

function buildChangelogSearchHref(entityId?: string | null) {
  return entityId ? `/changelogs?q=${encodeURIComponent(entityId)}` : null
}

function summarizeDraftAction(hasPublishedEntity: boolean, noun: string) {
  return hasPublishedEntity ? `Draft update to published ${noun}` : `New ${noun} draft`
}

function toPlainRecord(value: unknown) {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {}
}

function previewValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "Empty"
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  return JSON.stringify(value, null, 2)
}

function valuesEqual(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right)
}

function buildDiffPreview({
  action,
  draftData,
  publishedData,
}: {
  action: PendingDraftQueueAction
  draftData?: unknown
  publishedData?: unknown
}) {
  if (action === "delete") {
    return { changedFields: [], diffPreview: [] as PendingDraftQueueDiffPreview[] }
  }

  const draft = toPlainRecord(draftData)
  const published = toPlainRecord(publishedData)
  const keys = Array.from(new Set([...Object.keys(draft), ...Object.keys(published)]))
    .filter((key) => !ignoredDiffKeys.has(key))
    .sort((a, b) => a.localeCompare(b))

  const changedFields: string[] = []
  const diffPreview: PendingDraftQueueDiffPreview[] = []

  for (const key of keys) {
    const before = published[key]
    const after = draft[key]

    if (action === "create") {
      const isMeaningful = after !== null && after !== undefined && after !== "" && JSON.stringify(after) !== "[]"
      if (!isMeaningful) continue
      changedFields.push(key)
      diffPreview.push({ field: key, before: "New", after: previewValue(after) })
      continue
    }

    if (valuesEqual(before, after)) continue
    changedFields.push(key)
    diffPreview.push({ field: key, before: previewValue(before), after: previewValue(after) })
  }

  return {
    changedFields,
    diffPreview,
  }
}

function normalizePendingDraftQueueFilters(
  params:
    | {
        scope?: PendingDraftQueueScope
        tab?: PendingDraftQueueTab
        query?: string
        entityType?: "all" | PendingDraftQueueEntityType
        creator?: string
        sort?: PendingDraftQueueSort
        groupBy?: PendingDraftQueueGroupBy
        page?: number
        pageSize?: number
      }
    | undefined,
  canViewAll: boolean,
) {
  const requestedScope = params?.scope === "all" && canViewAll ? "all" : "mine"
  const tab: PendingDraftQueueTab =
    params?.tab && ["all", "creates", "updates", "deletes", "mine"].includes(params.tab) ? params.tab : "all"

  return {
    scope: tab === "mine" ? "mine" : requestedScope,
    tab,
    query: typeof params?.query === "string" ? params.query.trim() : "",
    entityType:
      params?.entityType && ["all", ...Object.keys(entityTypeLabels)].includes(params.entityType)
        ? (params.entityType as "all" | PendingDraftQueueEntityType)
        : "all",
    creator: typeof params?.creator === "string" ? params.creator : "all",
    sort: params?.sort && ["recent", "oldest", "creator", "entity", "title", "action"].includes(params.sort) ? params.sort : "recent",
    groupBy: params?.groupBy && ["parent", "creator", "entity"].includes(params.groupBy) ? params.groupBy : "parent",
    page: Math.max(1, Number(params?.page) || 1),
    pageSize: Math.min(100, Math.max(10, Number(params?.pageSize) || PENDING_DRAFT_PAGE_SIZE)),
  } satisfies PendingDraftQueueFilters
}

function shouldIncludeDraftRows({ filters, entityType }: { filters: PendingDraftQueueFilters; entityType: PendingDraftQueueEntityType }) {
  if (filters.tab === "deletes") return false
  if (filters.entityType !== "all") return filters.entityType === entityType
  return entityType !== "alias"
}

function shouldIncludePendingDeletionRows({
  filters,
  entityType,
}: {
  filters: PendingDraftQueueFilters
  entityType: PendingDraftQueueEntityType
}) {
  if (filters.tab === "creates" || filters.tab === "updates") return false
  if (filters.entityType !== "all") return filters.entityType === entityType
  return true
}

export async function getPendingDraftQueue(params?: {
  entryId?: string
  scope?: PendingDraftQueueScope
  tab?: PendingDraftQueueTab
  query?: string
  entityType?: "all" | PendingDraftQueueEntityType
  creator?: string
  sort?: PendingDraftQueueSort
  groupBy?: PendingDraftQueueGroupBy
  page?: number
  pageSize?: number
}): Promise<{
  success: boolean
  data: PendingDraftQueueEntry[]
  summary: PendingDraftQueueSummary
  meta: PendingDraftQueueMeta
  errors?: string[]
}> {
  try {
    const session = await isAllowed()
    const currentUserId = session.user?.userId || null
    const canViewAll = ["admin", "super_user"].includes(session.user?.role || "")
    const filters = normalizePendingDraftQueueFilters(params, canViewAll)
    const createdByFilter = filters.scope === "mine" && currentUserId ? currentUserId : null
    const includeScripts = shouldIncludeDraftRows({ filters, entityType: "script" })
    const includeScreens = shouldIncludeDraftRows({ filters, entityType: "screen" })
    const includeDiagnoses = shouldIncludeDraftRows({ filters, entityType: "diagnosis" })
    const includeProblems = shouldIncludeDraftRows({ filters, entityType: "problem" })
    const includeConfigKeys = shouldIncludeDraftRows({ filters, entityType: "config_key" })
    const includeHospitals = shouldIncludeDraftRows({ filters, entityType: "hospital" })
    const includeDrugsLibrary = shouldIncludeDraftRows({ filters, entityType: "drugs_library" })
    const includeDataKeys = shouldIncludeDraftRows({ filters, entityType: "data_key" })
    const includePendingDeletes =
      shouldIncludePendingDeletionRows({ filters, entityType: "script" }) ||
      shouldIncludePendingDeletionRows({ filters, entityType: "screen" }) ||
      shouldIncludePendingDeletionRows({ filters, entityType: "diagnosis" }) ||
      shouldIncludePendingDeletionRows({ filters, entityType: "problem" }) ||
      shouldIncludePendingDeletionRows({ filters, entityType: "config_key" }) ||
      shouldIncludePendingDeletionRows({ filters, entityType: "hospital" }) ||
      shouldIncludePendingDeletionRows({ filters, entityType: "drugs_library" }) ||
      shouldIncludePendingDeletionRows({ filters, entityType: "data_key" }) ||
      shouldIncludePendingDeletionRows({ filters, entityType: "alias" })

    const whereByUser = <TColumn>(column: TColumn) => (createdByFilter ? eq(column as any, createdByFilter) : undefined)

    const [
      scriptDraftRows,
      screenDraftRows,
      diagnosisDraftRows,
      problemDraftRows,
      configKeyDraftRows,
      hospitalDraftRows,
      drugsLibraryDraftRows,
      dataKeyDraftRows,
      pendingDeletionRows,
    ] = await Promise.all([
      includeScripts
        ? db.query.scriptsDrafts.findMany({
            where: whereByUser(scriptsDrafts.createdByUserId),
            with: { createdBy: true, script: true },
          })
        : Promise.resolve([]),
      includeScreens
        ? db.query.screensDrafts.findMany({
            where: whereByUser(screensDrafts.createdByUserId),
            with: { createdBy: true, screen: true, script: true, scriptDraft: true },
          })
        : Promise.resolve([]),
      includeDiagnoses
        ? db.query.diagnosesDrafts.findMany({
            where: whereByUser(diagnosesDrafts.createdByUserId),
            with: { createdBy: true, diagnosis: true, script: true, scriptDraft: true },
          })
        : Promise.resolve([]),
      includeProblems
        ? db.query.problemsDrafts.findMany({
            where: whereByUser(problemsDrafts.createdByUserId),
            with: { createdBy: true, problem: true, script: true, scriptDraft: true },
          })
        : Promise.resolve([]),
      includeConfigKeys
        ? db.query.configKeysDrafts.findMany({
            where: whereByUser(configKeysDrafts.createdByUserId),
            with: { createdBy: true, configKey: true },
          })
        : Promise.resolve([]),
      includeHospitals
        ? db.query.hospitalsDrafts.findMany({
            where: whereByUser(hospitalsDrafts.createdByUserId),
            with: { createdBy: true, hospital: true },
          })
        : Promise.resolve([]),
      includeDrugsLibrary
        ? db.query.drugsLibraryDrafts.findMany({
            where: whereByUser(drugsLibraryDrafts.createdByUserId),
            with: { createdBy: true, item: true },
          })
        : Promise.resolve([]),
      includeDataKeys
        ? db.query.dataKeysDrafts.findMany({
            where: whereByUser(dataKeysDrafts.createdByUserId),
          })
        : Promise.resolve([]),
      includePendingDeletes
        ? db.query.pendingDeletion.findMany({
            where: whereByUser(pendingDeletion.createdByUserId),
            with: {
              createdBy: true,
              script: true,
              screen: true,
              screenScript: true,
              diagnosis: true,
              diagnosisScript: true,
              problem: true,
              problemScript: true,
              configKey: true,
              hospital: true,
              drugsLibraryItem: true,
              dataKey: true,
              alias: true,
            },
          })
        : Promise.resolve([]),
    ])

    const entries: PendingDraftQueueEntry[] = [
      ...scriptDraftRows.map((draft): PendingDraftQueueEntry => {
        const entityId = draft.scriptId || draft.scriptDraftId
        const diff = buildDiffPreview({
          action: draft.scriptId ? "update" : "create",
          draftData: draft.data,
          publishedData: draft.script,
        })
        return {
          id: `draft:script:${draft.scriptDraftId}`,
          entityType: "script",
          action: draft.scriptId ? "update" : "create",
          title: draft.data.title || draft.data.printTitle || "Untitled Script",
          description: summarizeDraftAction(!!draft.scriptId, "script"),
          entityId,
          draftId: draft.scriptDraftId,
          publishedEntityId: draft.scriptId,
          href: entityId ? `/script/${entityId}` : null,
          searchHref: buildChangelogSearchHref(draft.scriptId),
          createdAt: toIsoString(draft.updatedAt ?? draft.createdAt),
          createdByUserId: draft.createdByUserId,
          createdByName: getCreatedByLabel(draft.createdBy),
          createdByEmail: draft.createdBy?.email || null,
          isUnpublished: !draft.scriptId,
          source: "draft",
          statusLabel: draft.scriptId ? "Draft update" : "New draft",
          changedFields: diff.changedFields,
          changedFieldCount: diff.changedFields.length,
          diffPreview: diff.diffPreview,
          reviewGroupId: `script:${entityId}`,
          reviewGroupLabel: draft.data.title || draft.data.printTitle || "Script",
          conflictLabels: [],
          infoLabels: [],
          isStale: false,
          ageInDays: 0,
          parentHref: null,
        }
      }),
      ...screenDraftRows.map((draft): PendingDraftQueueEntry => {
        const parentEntityId = draft.scriptId || draft.scriptDraftId
        const entityId = draft.screenId || draft.screenDraftId
        const parentTitle = draft.script?.title || draft.scriptDraft?.data?.title || draft.scriptDraft?.data?.printTitle || null
        const diff = buildDiffPreview({
          action: draft.screenId ? "update" : "create",
          draftData: draft.data,
          publishedData: draft.screen,
        })
        return {
          id: `draft:screen:${draft.screenDraftId}`,
          entityType: "screen",
          action: draft.screenId ? "update" : "create",
          title: draft.data.title || draft.data.sectionTitle || draft.data.previewTitle || "Untitled Screen",
          description: summarizeDraftAction(!!draft.screenId, "screen"),
          entityId,
          draftId: draft.screenDraftId,
          publishedEntityId: draft.screenId,
          parentEntityId,
          parentTitle,
          href: parentEntityId && entityId ? `/script/${parentEntityId}/screen/${entityId}` : null,
          searchHref: buildChangelogSearchHref(draft.screenId),
          createdAt: toIsoString(draft.updatedAt ?? draft.createdAt),
          createdByUserId: draft.createdByUserId,
          createdByName: getCreatedByLabel(draft.createdBy),
          createdByEmail: draft.createdBy?.email || null,
          isUnpublished: !draft.screenId,
          source: "draft",
          statusLabel: draft.screenId ? "Draft update" : "New draft",
          changedFields: diff.changedFields,
          changedFieldCount: diff.changedFields.length,
          diffPreview: diff.diffPreview,
          reviewGroupId: parentEntityId ? `parent:${parentEntityId}` : `screen:${entityId}`,
          reviewGroupLabel: parentTitle || "Ungrouped Screen Changes",
          conflictLabels: [],
          infoLabels: [],
          isStale: false,
          ageInDays: 0,
          parentHref: parentEntityId ? `/script/${parentEntityId}` : null,
        }
      }),
      ...diagnosisDraftRows.map((draft): PendingDraftQueueEntry => {
        const parentEntityId = draft.scriptId || draft.scriptDraftId
        const entityId = draft.diagnosisId || draft.diagnosisDraftId
        const parentTitle = draft.script?.title || draft.scriptDraft?.data?.title || draft.scriptDraft?.data?.printTitle || null
        const diff = buildDiffPreview({
          action: draft.diagnosisId ? "update" : "create",
          draftData: draft.data,
          publishedData: draft.diagnosis,
        })
        return {
          id: `draft:diagnosis:${draft.diagnosisDraftId}`,
          entityType: "diagnosis",
          action: draft.diagnosisId ? "update" : "create",
          title: draft.data.name || draft.data.key || "Untitled Diagnosis",
          description: summarizeDraftAction(!!draft.diagnosisId, "diagnosis"),
          entityId,
          draftId: draft.diagnosisDraftId,
          publishedEntityId: draft.diagnosisId,
          parentEntityId,
          parentTitle,
          href: parentEntityId && entityId ? `/script/${parentEntityId}/diagnosis/${entityId}` : null,
          searchHref: buildChangelogSearchHref(draft.diagnosisId),
          createdAt: toIsoString(draft.updatedAt ?? draft.createdAt),
          createdByUserId: draft.createdByUserId,
          createdByName: getCreatedByLabel(draft.createdBy),
          createdByEmail: draft.createdBy?.email || null,
          isUnpublished: !draft.diagnosisId,
          source: "draft",
          statusLabel: draft.diagnosisId ? "Draft update" : "New draft",
          changedFields: diff.changedFields,
          changedFieldCount: diff.changedFields.length,
          diffPreview: diff.diffPreview,
          reviewGroupId: parentEntityId ? `parent:${parentEntityId}` : `diagnosis:${entityId}`,
          reviewGroupLabel: parentTitle || "Ungrouped Diagnosis Changes",
          conflictLabels: [],
          infoLabels: [],
          isStale: false,
          ageInDays: 0,
          parentHref: parentEntityId ? `/script/${parentEntityId}` : null,
        }
      }),
      ...problemDraftRows.map((draft): PendingDraftQueueEntry => {
        const parentEntityId = draft.scriptId || draft.scriptDraftId
        const entityId = draft.problemId || draft.problemDraftId
        const parentTitle = draft.script?.title || draft.scriptDraft?.data?.title || draft.scriptDraft?.data?.printTitle || null
        const diff = buildDiffPreview({
          action: draft.problemId ? "update" : "create",
          draftData: draft.data,
          publishedData: draft.problem,
        })
        return {
          id: `draft:problem:${draft.problemDraftId}`,
          entityType: "problem",
          action: draft.problemId ? "update" : "create",
          title: draft.data.name || draft.data.key || "Untitled Problem",
          description: summarizeDraftAction(!!draft.problemId, "problem"),
          entityId,
          draftId: draft.problemDraftId,
          publishedEntityId: draft.problemId,
          parentEntityId,
          parentTitle,
          href: parentEntityId && entityId ? `/script/${parentEntityId}/problem/${entityId}` : null,
          searchHref: buildChangelogSearchHref(draft.problemId),
          createdAt: toIsoString(draft.updatedAt ?? draft.createdAt),
          createdByUserId: draft.createdByUserId,
          createdByName: getCreatedByLabel(draft.createdBy),
          createdByEmail: draft.createdBy?.email || null,
          isUnpublished: !draft.problemId,
          source: "draft",
          statusLabel: draft.problemId ? "Draft update" : "New draft",
          changedFields: diff.changedFields,
          changedFieldCount: diff.changedFields.length,
          diffPreview: diff.diffPreview,
          reviewGroupId: parentEntityId ? `parent:${parentEntityId}` : `problem:${entityId}`,
          reviewGroupLabel: parentTitle || "Ungrouped Problem Changes",
          conflictLabels: [],
          infoLabels: [],
          isStale: false,
          ageInDays: 0,
          parentHref: parentEntityId ? `/script/${parentEntityId}` : null,
        }
      }),
      ...configKeyDraftRows.map((draft): PendingDraftQueueEntry => {
        const entityId = draft.configKeyId || draft.configKeyDraftId
        const diff = buildDiffPreview({
          action: draft.configKeyId ? "update" : "create",
          draftData: draft.data,
          publishedData: draft.configKey,
        })
        return {
          id: `draft:config_key:${draft.configKeyDraftId}`,
          entityType: "config_key",
          action: draft.configKeyId ? "update" : "create",
          title: draft.data.label || draft.data.key || "Untitled Config Key",
          description: summarizeDraftAction(!!draft.configKeyId, "configuration key"),
          entityId,
          draftId: draft.configKeyDraftId,
          publishedEntityId: draft.configKeyId,
          href: "/configuration",
          searchHref: buildChangelogSearchHref(draft.configKeyId),
          createdAt: toIsoString(draft.updatedAt ?? draft.createdAt),
          createdByUserId: draft.createdByUserId,
          createdByName: getCreatedByLabel(draft.createdBy),
          createdByEmail: draft.createdBy?.email || null,
          isUnpublished: !draft.configKeyId,
          source: "draft",
          statusLabel: draft.configKeyId ? "Draft update" : "New draft",
          changedFields: diff.changedFields,
          changedFieldCount: diff.changedFields.length,
          diffPreview: diff.diffPreview,
          reviewGroupId: "entity:config_key",
          reviewGroupLabel: "Configuration Keys",
          conflictLabels: [],
          infoLabels: [],
          isStale: false,
          ageInDays: 0,
          parentHref: null,
        }
      }),
      ...hospitalDraftRows.map((draft): PendingDraftQueueEntry => {
        const entityId = draft.hospitalId || draft.hospitalDraftId
        const diff = buildDiffPreview({
          action: draft.hospitalId ? "update" : "create",
          draftData: draft.data,
          publishedData: draft.hospital,
        })
        return {
          id: `draft:hospital:${draft.hospitalDraftId}`,
          entityType: "hospital",
          action: draft.hospitalId ? "update" : "create",
          title: draft.data.name || "Untitled Hospital",
          description: summarizeDraftAction(!!draft.hospitalId, "hospital"),
          entityId,
          draftId: draft.hospitalDraftId,
          publishedEntityId: draft.hospitalId,
          href: `/hospitals?hospitalId=${encodeURIComponent(entityId)}`,
          searchHref: buildChangelogSearchHref(draft.hospitalId),
          createdAt: toIsoString(draft.updatedAt ?? draft.createdAt),
          createdByUserId: draft.createdByUserId,
          createdByName: getCreatedByLabel(draft.createdBy),
          createdByEmail: draft.createdBy?.email || null,
          isUnpublished: !draft.hospitalId,
          source: "draft",
          statusLabel: draft.hospitalId ? "Draft update" : "New draft",
          changedFields: diff.changedFields,
          changedFieldCount: diff.changedFields.length,
          diffPreview: diff.diffPreview,
          reviewGroupId: "entity:hospital",
          reviewGroupLabel: "Hospitals",
          conflictLabels: [],
          infoLabels: [],
          isStale: false,
          ageInDays: 0,
          parentHref: null,
        }
      }),
      ...drugsLibraryDraftRows.map((draft): PendingDraftQueueEntry => {
        const entityId = draft.itemId || draft.itemDraftId
        const diff = buildDiffPreview({
          action: draft.itemId ? "update" : "create",
          draftData: draft.data,
          publishedData: draft.item,
        })
        return {
          id: `draft:drugs_library:${draft.itemDraftId}`,
          entityType: "drugs_library",
          action: draft.itemId ? "update" : "create",
          title: draft.data.drug || draft.data.key || "Untitled Drug",
          description: summarizeDraftAction(!!draft.itemId, "drugs library item"),
          entityId,
          draftId: draft.itemDraftId,
          publishedEntityId: draft.itemId,
          href: `/drugs-fluids-and-feeds?itemId=${encodeURIComponent(entityId)}`,
          searchHref: buildChangelogSearchHref(draft.itemId),
          createdAt: toIsoString(draft.updatedAt ?? draft.createdAt),
          createdByUserId: draft.createdByUserId,
          createdByName: getCreatedByLabel(draft.createdBy),
          createdByEmail: draft.createdBy?.email || null,
          isUnpublished: !draft.itemId,
          source: "draft",
          statusLabel: draft.itemId ? "Draft update" : "New draft",
          changedFields: diff.changedFields,
          changedFieldCount: diff.changedFields.length,
          diffPreview: diff.diffPreview,
          reviewGroupId: "entity:drugs_library",
          reviewGroupLabel: "Drugs, Fluids, and Feeds",
          conflictLabels: [],
          infoLabels: [],
          isStale: false,
          ageInDays: 0,
          parentHref: null,
        }
      }),
      ...dataKeyDraftRows.map((draft): PendingDraftQueueEntry => {
        const entityId = draft.dataKeyId || draft.uuid
        const hrefId = draft.data?.uuid || draft.uuid
        const diff = buildDiffPreview({
          action: draft.dataKeyId ? "update" : "create",
          draftData: draft.data,
          publishedData: undefined,
        })
        return {
          id: `draft:data_key:${draft.uuid}`,
          entityType: "data_key",
          action: draft.dataKeyId ? "update" : "create",
          title: draft.data.label || draft.data.name || "Untitled Data Key",
          description: summarizeDraftAction(!!draft.dataKeyId, "data key"),
          entityId,
          draftId: draft.uuid,
          publishedEntityId: draft.dataKeyId,
          href: `/data-keys/edit/${encodeURIComponent(hrefId)}`,
          searchHref: buildChangelogSearchHref(draft.dataKeyId),
          createdAt: toIsoString(draft.updatedAt ?? draft.createdAt),
          createdByUserId: draft.createdByUserId,
          createdByName: "Unknown user",
          createdByEmail: null,
          isUnpublished: !draft.dataKeyId,
          source: "draft",
          statusLabel: draft.dataKeyId ? "Draft update" : "New draft",
          changedFields: diff.changedFields,
          changedFieldCount: diff.changedFields.length,
          diffPreview: diff.diffPreview,
          reviewGroupId: "entity:data_key",
          reviewGroupLabel: "Data Keys",
          conflictLabels: [],
          infoLabels: [],
          isStale: false,
          ageInDays: 0,
          parentHref: null,
        }
      }),
      ...pendingDeletionRows
        .filter(
          (row) =>
            (shouldIncludePendingDeletionRows({ filters, entityType: "script" }) && row.scriptId) ||
            (shouldIncludePendingDeletionRows({ filters, entityType: "screen" }) && row.screenId) ||
            (shouldIncludePendingDeletionRows({ filters, entityType: "diagnosis" }) && row.diagnosisId) ||
            (shouldIncludePendingDeletionRows({ filters, entityType: "problem" }) && row.problemId) ||
            (shouldIncludePendingDeletionRows({ filters, entityType: "config_key" }) && row.configKeyId) ||
            (shouldIncludePendingDeletionRows({ filters, entityType: "hospital" }) && row.hospitalId) ||
            (shouldIncludePendingDeletionRows({ filters, entityType: "drugs_library" }) && row.drugsLibraryItemId) ||
            (shouldIncludePendingDeletionRows({ filters, entityType: "data_key" }) && row.dataKeyId) ||
            (shouldIncludePendingDeletionRows({ filters, entityType: "alias" }) && row.aliasId),
        )
        .map((row): PendingDraftQueueEntry => {
          if (row.scriptId) {
            return {
              id: `delete:script:${row.scriptId}:${row.id}`,
              entityType: "script" as const,
              action: "delete" as const,
              title: row.script?.title || row.script?.printTitle || "Untitled Script",
              description: "Queued for deletion at next publish",
              entityId: row.scriptId,
              publishedEntityId: row.scriptId,
              href: `/script/${row.scriptId}`,
              searchHref: buildChangelogSearchHref(row.scriptId),
              createdAt: toIsoString(row.createdAt),
              createdByUserId: row.createdByUserId,
              createdByName: getCreatedByLabel(row.createdBy),
              createdByEmail: row.createdBy?.email || null,
              isUnpublished: false,
              source: "pending_deletion" as const,
              statusLabel: "Delete queued",
              changedFields: [],
              changedFieldCount: 0,
              diffPreview: [],
              reviewGroupId: `script:${row.scriptId}`,
              reviewGroupLabel: row.script?.title || row.script?.printTitle || "Script",
              conflictLabels: [],
              infoLabels: [],
              isStale: false,
              ageInDays: 0,
              parentHref: null,
            }
          }

          if (row.screenId) {
            return {
              id: `delete:screen:${row.screenId}:${row.id}`,
              entityType: "screen" as const,
              action: "delete" as const,
              title: row.screen?.title || row.screen?.sectionTitle || "Untitled Screen",
              description: "Queued for deletion at next publish",
              entityId: row.screenId,
              publishedEntityId: row.screenId,
              parentEntityId: row.screenScriptId,
              parentTitle: row.screenScript?.title || row.screenScript?.printTitle || null,
              href: row.screenScriptId ? `/script/${row.screenScriptId}/screen/${row.screenId}` : null,
              searchHref: buildChangelogSearchHref(row.screenId),
              createdAt: toIsoString(row.createdAt),
              createdByUserId: row.createdByUserId,
              createdByName: getCreatedByLabel(row.createdBy),
              createdByEmail: row.createdBy?.email || null,
              isUnpublished: false,
              source: "pending_deletion" as const,
              statusLabel: "Delete queued",
              changedFields: [],
              changedFieldCount: 0,
              diffPreview: [],
              reviewGroupId: row.screenScriptId ? `parent:${row.screenScriptId}` : `screen:${row.screenId}`,
              reviewGroupLabel: row.screenScript?.title || row.screenScript?.printTitle || "Ungrouped Screen Changes",
              conflictLabels: [],
              infoLabels: [],
              isStale: false,
              ageInDays: 0,
              parentHref: row.screenScriptId ? `/script/${row.screenScriptId}` : null,
            }
          }

          if (row.diagnosisId) {
            return {
              id: `delete:diagnosis:${row.diagnosisId}:${row.id}`,
              entityType: "diagnosis" as const,
              action: "delete" as const,
              title: row.diagnosis?.name || row.diagnosis?.key || "Untitled Diagnosis",
              description: "Queued for deletion at next publish",
              entityId: row.diagnosisId,
              publishedEntityId: row.diagnosisId,
              parentEntityId: row.diagnosisScriptId,
              parentTitle: row.diagnosisScript?.title || row.diagnosisScript?.printTitle || null,
              href: row.diagnosisScriptId ? `/script/${row.diagnosisScriptId}/diagnosis/${row.diagnosisId}` : null,
              searchHref: buildChangelogSearchHref(row.diagnosisId),
              createdAt: toIsoString(row.createdAt),
              createdByUserId: row.createdByUserId,
              createdByName: getCreatedByLabel(row.createdBy),
              createdByEmail: row.createdBy?.email || null,
              isUnpublished: false,
              source: "pending_deletion" as const,
              statusLabel: "Delete queued",
              changedFields: [],
              changedFieldCount: 0,
              diffPreview: [],
              reviewGroupId: row.diagnosisScriptId ? `parent:${row.diagnosisScriptId}` : `diagnosis:${row.diagnosisId}`,
              reviewGroupLabel: row.diagnosisScript?.title || row.diagnosisScript?.printTitle || "Ungrouped Diagnosis Changes",
              conflictLabels: [],
              infoLabels: [],
              isStale: false,
              ageInDays: 0,
              parentHref: row.diagnosisScriptId ? `/script/${row.diagnosisScriptId}` : null,
            }
          }

          if (row.problemId) {
            return {
              id: `delete:problem:${row.problemId}:${row.id}`,
              entityType: "problem" as const,
              action: "delete" as const,
              title: row.problem?.name || row.problem?.key || "Untitled Problem",
              description: "Queued for deletion at next publish",
              entityId: row.problemId,
              publishedEntityId: row.problemId,
              parentEntityId: row.problemScriptId,
              parentTitle: row.problemScript?.title || row.problemScript?.printTitle || null,
              href: row.problemScriptId ? `/script/${row.problemScriptId}/problem/${row.problemId}` : null,
              searchHref: buildChangelogSearchHref(row.problemId),
              createdAt: toIsoString(row.createdAt),
              createdByUserId: row.createdByUserId,
              createdByName: getCreatedByLabel(row.createdBy),
              createdByEmail: row.createdBy?.email || null,
              isUnpublished: false,
              source: "pending_deletion" as const,
              statusLabel: "Delete queued",
              changedFields: [],
              changedFieldCount: 0,
              diffPreview: [],
              reviewGroupId: row.problemScriptId ? `parent:${row.problemScriptId}` : `problem:${row.problemId}`,
              reviewGroupLabel: row.problemScript?.title || row.problemScript?.printTitle || "Ungrouped Problem Changes",
              conflictLabels: [],
              infoLabels: [],
              isStale: false,
              ageInDays: 0,
              parentHref: row.problemScriptId ? `/script/${row.problemScriptId}` : null,
            }
          }

          if (row.configKeyId) {
            return {
              id: `delete:config_key:${row.configKeyId}:${row.id}`,
              entityType: "config_key" as const,
              action: "delete" as const,
              title: row.configKey?.label || row.configKey?.key || "Untitled Config Key",
              description: "Queued for deletion at next publish",
              entityId: row.configKeyId,
              publishedEntityId: row.configKeyId,
              href: "/configuration",
              searchHref: buildChangelogSearchHref(row.configKeyId),
              createdAt: toIsoString(row.createdAt),
              createdByUserId: row.createdByUserId,
              createdByName: getCreatedByLabel(row.createdBy),
              createdByEmail: row.createdBy?.email || null,
              isUnpublished: false,
              source: "pending_deletion" as const,
              statusLabel: "Delete queued",
              changedFields: [],
              changedFieldCount: 0,
              diffPreview: [],
              reviewGroupId: "entity:config_key",
              reviewGroupLabel: "Configuration Keys",
              conflictLabels: [],
              infoLabels: [],
              isStale: false,
              ageInDays: 0,
              parentHref: null,
            }
          }

          if (row.hospitalId) {
            return {
              id: `delete:hospital:${row.hospitalId}:${row.id}`,
              entityType: "hospital" as const,
              action: "delete" as const,
              title: row.hospital?.name || "Untitled Hospital",
              description: "Queued for deletion at next publish",
              entityId: row.hospitalId,
              publishedEntityId: row.hospitalId,
              href: `/hospitals?hospitalId=${encodeURIComponent(row.hospitalId)}`,
              searchHref: buildChangelogSearchHref(row.hospitalId),
              createdAt: toIsoString(row.createdAt),
              createdByUserId: row.createdByUserId,
              createdByName: getCreatedByLabel(row.createdBy),
              createdByEmail: row.createdBy?.email || null,
              isUnpublished: false,
              source: "pending_deletion" as const,
              statusLabel: "Delete queued",
              changedFields: [],
              changedFieldCount: 0,
              diffPreview: [],
              reviewGroupId: "entity:hospital",
              reviewGroupLabel: "Hospitals",
              conflictLabels: [],
              infoLabels: [],
              isStale: false,
              ageInDays: 0,
              parentHref: null,
            }
          }

          if (row.drugsLibraryItemId) {
            return {
              id: `delete:drugs_library:${row.drugsLibraryItemId}:${row.id}`,
              entityType: "drugs_library" as const,
              action: "delete" as const,
              title: row.drugsLibraryItem?.drug || row.drugsLibraryItem?.key || "Untitled Drug",
              description: "Queued for deletion at next publish",
              entityId: row.drugsLibraryItemId,
              publishedEntityId: row.drugsLibraryItemId,
              href: `/drugs-fluids-and-feeds?itemId=${encodeURIComponent(row.drugsLibraryItemId)}`,
              searchHref: buildChangelogSearchHref(row.drugsLibraryItemId),
              createdAt: toIsoString(row.createdAt),
              createdByUserId: row.createdByUserId,
              createdByName: getCreatedByLabel(row.createdBy),
              createdByEmail: row.createdBy?.email || null,
              isUnpublished: false,
              source: "pending_deletion" as const,
              statusLabel: "Delete queued",
              changedFields: [],
              changedFieldCount: 0,
              diffPreview: [],
              reviewGroupId: "entity:drugs_library",
              reviewGroupLabel: "Drugs, Fluids, and Feeds",
              conflictLabels: [],
              infoLabels: [],
              isStale: false,
              ageInDays: 0,
              parentHref: null,
            }
          }

          if (row.dataKeyId) {
            return {
              id: `delete:data_key:${row.dataKeyId}:${row.id}`,
              entityType: "data_key" as const,
              action: "delete" as const,
              title: row.dataKey?.label || row.dataKey?.name || "Untitled Data Key",
              description: "Queued for deletion at next publish",
              entityId: row.dataKeyId,
              publishedEntityId: row.dataKeyId,
              href: `/data-keys/edit/${encodeURIComponent(row.dataKeyId)}`,
              searchHref: buildChangelogSearchHref(row.dataKeyId),
              createdAt: toIsoString(row.createdAt),
              createdByUserId: row.createdByUserId,
              createdByName: getCreatedByLabel(row.createdBy),
              createdByEmail: row.createdBy?.email || null,
              isUnpublished: false,
              source: "pending_deletion" as const,
              statusLabel: "Delete queued",
              changedFields: [],
              changedFieldCount: 0,
              diffPreview: [],
              reviewGroupId: "entity:data_key",
              reviewGroupLabel: "Data Keys",
              conflictLabels: [],
              infoLabels: [],
              isStale: false,
              ageInDays: 0,
              parentHref: null,
            }
          }

          return {
            id: `delete:alias:${row.aliasId}:${row.id}`,
            entityType: "alias" as const,
            action: "delete" as const,
            title: row.alias?.alias || row.alias?.name || "Alias",
            description: "Queued for deletion at next publish",
            entityId: row.aliasId || `alias-${row.id}`,
            publishedEntityId: row.aliasId,
            href: null,
            searchHref: buildChangelogSearchHref(row.aliasId),
            createdAt: toIsoString(row.createdAt),
            createdByUserId: row.createdByUserId,
            createdByName: getCreatedByLabel(row.createdBy),
            createdByEmail: row.createdBy?.email || null,
            isUnpublished: false,
            source: "pending_deletion" as const,
            statusLabel: "Delete queued",
            changedFields: [],
            changedFieldCount: 0,
            diffPreview: [],
            reviewGroupId: "entity:alias",
            reviewGroupLabel: "Aliases",
            conflictLabels: [],
            infoLabels: [],
            isStale: false,
            ageInDays: 0,
            parentHref: null,
          }
        }),
    ]

    const entityActionMap = new Map<string, Set<PendingDraftQueueAction>>()
    const parentDraftMap = new Set(
      entries.filter((entry) => entry.entityType === "script" && entry.source === "draft").map((entry) => entry.entityId),
    )
    const parentDeleteMap = new Set(
      entries
        .filter((entry) => entry.entityType === "script" && entry.action === "delete")
        .map((entry) => entry.publishedEntityId || entry.entityId),
    )

    for (const entry of entries) {
      const key = `${entry.entityType}:${entry.publishedEntityId || entry.entityId}`
      const actions = entityActionMap.get(key) || new Set<PendingDraftQueueAction>()
      actions.add(entry.action)
      entityActionMap.set(key, actions)
    }

    const enrichedEntries = entries.map((entry) => {
      const ageInDays = Math.floor((Date.now() - new Date(entry.createdAt).getTime()) / (1000 * 60 * 60 * 24))
      const conflictLabels = [...entry.conflictLabels]
      const infoLabels = [...entry.infoLabels]
      const actionSet = entityActionMap.get(`${entry.entityType}:${entry.publishedEntityId || entry.entityId}`)

      if (actionSet?.has("delete") && (actionSet.has("update") || actionSet.has("create")) && entry.entityType !== "alias") {
        conflictLabels.push("Has both a draft and a delete queued")
      }

      if (entry.parentEntityId && parentDraftMap.has(entry.parentEntityId)) {
        infoLabels.push("Parent script also has a draft")
      }

      if (entry.parentEntityId && parentDeleteMap.has(entry.parentEntityId)) {
        conflictLabels.push("Parent script is queued for deletion")
      }

      if (ageInDays >= PENDING_DRAFT_STALE_DAYS) {
        infoLabels.push(`Stale for ${ageInDays} days`)
      }

      return {
        ...entry,
        ageInDays,
        isStale: ageInDays >= PENDING_DRAFT_STALE_DAYS,
        conflictLabels,
        infoLabels,
      }
    })

    const scopedEntries = params?.entryId ? enrichedEntries.filter((entry) => entry.id === params.entryId) : enrichedEntries

    const creatorCounts = scopedEntries.reduce<Record<string, { label: string; count: number }>>((acc, entry) => {
      const key = entry.createdByUserId || entry.createdByName
      if (!acc[key]) acc[key] = { label: entry.createdByName, count: 0 }
      acc[key].count += 1
      return acc
    }, {})

    const entityCounts = scopedEntries.reduce<Record<string, number>>((acc, entry) => {
      acc[entry.entityType] = (acc[entry.entityType] || 0) + 1
      return acc
    }, {})
    const creatorOptions = Object.entries(creatorCounts)
      .map(([value, data]) => ({ value, label: data.label, count: data.count }))
      .sort((a, b) => a.label.localeCompare(b.label))
    const entityOptions = Object.entries(entityCounts)
      .map(([value, count]) => ({
        value: value as PendingDraftQueueEntityType,
        label: entityTypeLabels[value as PendingDraftQueueEntityType],
        count,
      }))
      .sort((a, b) => a.label.localeCompare(b.label))

    let filteredEntries = scopedEntries.filter((entry) => {
      if (filters.tab !== "all" && filters.tab !== "mine" && entry.action !== actionLabelByTab[filters.tab]) return false
      if (filters.entityType !== "all" && entry.entityType !== filters.entityType) return false
      if (filters.creator !== "all" && (entry.createdByUserId || entry.createdByName) !== filters.creator) return false
      if (!filters.query) return true

      const query = filters.query.toLowerCase()
      return [
        entry.title,
        entry.description,
        entry.entityId,
        entry.parentTitle,
        entry.createdByName,
        entry.reviewGroupLabel,
        entityTypeLabels[entry.entityType],
        ...entry.changedFields,
        ...entry.conflictLabels,
      ]
        .filter(Boolean)
        .some((value) => `${value}`.toLowerCase().includes(query))
    })

    filteredEntries = filteredEntries.sort((left, right) => {
      if (filters.sort === "oldest") return new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime()
      if (filters.sort === "creator")
        return left.createdByName.localeCompare(right.createdByName) || right.createdAt.localeCompare(left.createdAt)
      if (filters.sort === "entity")
        return (
          entityTypeLabels[left.entityType].localeCompare(entityTypeLabels[right.entityType]) ||
          right.createdAt.localeCompare(left.createdAt)
        )
      if (filters.sort === "title") return left.title.localeCompare(right.title) || right.createdAt.localeCompare(left.createdAt)
      if (filters.sort === "action") return left.action.localeCompare(right.action) || right.createdAt.localeCompare(left.createdAt)
      return new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()
    })

    const totalEntries = filteredEntries.length
    const totalPages = Math.max(1, Math.ceil(totalEntries / filters.pageSize))
    const page = Math.min(filters.page, totalPages)
    const startIndex = (page - 1) * filters.pageSize
    const pagedEntries = filteredEntries.slice(startIndex, startIndex + filters.pageSize)

    const uniqueEntities = new Set(scopedEntries.map((entry) => `${entry.entityType}:${entry.entityId}`)).size
    const totalDeletes = scopedEntries.filter((entry) => entry.action === "delete").length
    const totalCreates = scopedEntries.filter((entry) => entry.action === "create").length
    const totalUpdates = scopedEntries.filter((entry) => entry.action === "update").length
    const staleEntries = scopedEntries.filter((entry) => entry.isStale).length
    const conflictEntries = scopedEntries.filter((entry) => entry.conflictLabels.length > 0).length
    const tabCounts = {
      all: scopedEntries.length,
      creates: totalCreates,
      updates: totalUpdates,
      deletes: totalDeletes,
      mine: currentUserId ? scopedEntries.filter((entry) => entry.createdByUserId === currentUserId).length : 0,
    } satisfies Record<PendingDraftQueueTab, number>

    return {
      success: true,
      data: pagedEntries,
      summary: {
        totalEntries: totalEntries,
        totalDrafts: scopedEntries.filter((entry) => entry.source === "draft").length,
        totalDeletes,
        totalCreates,
        totalUpdates,
        uniqueEntities,
        entityCounts,
        scope: filters.scope,
        scopeLabel: filters.scope === "all" ? "Team publish queue" : "Your draft queue",
        staleEntries,
        conflictEntries,
      },
      meta: {
        filters: { ...filters, page },
        pagination: {
          page,
          pageSize: filters.pageSize,
          totalEntries,
          totalPages,
          returnedEntries: pagedEntries.length,
          hasPreviousPage: page > 1,
          hasNextPage: page < totalPages,
        },
        tabCounts,
        creators: creatorOptions,
        entityTypes: entityOptions,
      },
    }
  } catch (e: any) {
    logger.error("getPendingDraftQueue ERROR", e.message)
    return {
      success: false,
      data: [],
      summary: {
        totalEntries: 0,
        totalDrafts: 0,
        totalDeletes: 0,
        totalCreates: 0,
        totalUpdates: 0,
        uniqueEntities: 0,
        entityCounts: {},
        scope: "mine",
        scopeLabel: "Draft queue",
        staleEntries: 0,
        conflictEntries: 0,
      },
      meta: {
        filters: {
          scope: "mine",
          tab: "all",
          query: "",
          entityType: "all",
          creator: "all",
          sort: "recent",
          groupBy: "parent",
          page: 1,
          pageSize: PENDING_DRAFT_PAGE_SIZE,
        },
        pagination: {
          page: 1,
          pageSize: PENDING_DRAFT_PAGE_SIZE,
          totalEntries: 0,
          totalPages: 1,
          returnedEntries: 0,
          hasPreviousPage: false,
          hasNextPage: false,
        },
        tabCounts: {
          all: 0,
          creates: 0,
          updates: 0,
          deletes: 0,
          mine: 0,
        },
        creators: [],
        entityTypes: [],
      },
      errors: [describeError(e)],
    }
  }
}

export async function getEditorDetails(): Promise<{
  errors?: string[]
  shouldPublishData: boolean
  pendingDeletion: number
  myPendingDeletion: number
  drafts: typeof opsQueries.defaultCountDraftsData
  myDrafts: typeof opsQueries.defaultCountDraftsData
  myDraftQueueCount: number
  info: GetEditorInfoResults["data"]
  /** Content sync settings and open hotfixes, for the editing lock in the UI (lib/content-sync.ts). */
  contentSync: { settings: ContentSyncSettings; hotfixes: OpenHotfix[] }
}> {
  const errors: string[] = []
  let shouldPublishData = false
  try {
    const authenticatedUser = await getAuthenticatedUser()
    const editorInfo = await _getEditorInfo()
    editorInfo.errors?.forEach((e) => errors.push(e))

    const pendingDeletion = await opsQueries._countPendingDeletion()
    pendingDeletion.errors?.forEach((e) => errors.push(e))
    const currentUserId = authenticatedUser?.userId || null

    const { errors: draftsErrors, ...drafts } = await opsQueries._countDrafts()
    draftsErrors?.forEach((e) => errors.push(e))
    const { errors: myDraftsErrors, ...myDrafts } = currentUserId
      ? await opsQueries._countDrafts(currentUserId)
      : { ...opsQueries.defaultCountDraftsData, errors: undefined }
    myDraftsErrors?.forEach((e) => errors.push(e))
    const myPendingDeletion = currentUserId ? await opsQueries._countPendingDeletion(currentUserId) : { total: 0, errors: undefined }
    myPendingDeletion.errors?.forEach((e) => errors.push(e))

    // Publishable whenever any drafts or queued deletions exist. (A hardcoded
    // mode === "development" flag previously gated this but was always true.)
    shouldPublishData = !!drafts.total || !!pendingDeletion.total

    return {
      pendingDeletion: pendingDeletion.total,
      myPendingDeletion: myPendingDeletion.total,
      drafts,
      myDrafts,
      myDraftQueueCount: myDrafts.total + myPendingDeletion.total,
      errors: errors.length ? errors : undefined,
      shouldPublishData,
      info: editorInfo.data,
      contentSync: {
        settings: normalizeContentSyncSettings((editorInfo.data as any)?.contentSync),
        hotfixes: await getOpenHotfixes().catch(() => []),
      },
    }
  } catch (e: any) {
    logger.error("getEditorDetails ERROR", e.message)
    return {
      errors: [e.message, ...errors],
      pendingDeletion: 0,
      myPendingDeletion: 0,
      drafts: opsQueries.defaultCountDraftsData,
      myDrafts: opsQueries.defaultCountDraftsData,
      myDraftQueueCount: 0,
      shouldPublishData,
      info: null,
      contentSync: { settings: normalizeContentSyncSettings(null), hotfixes: [] },
    }
  }
}

export const revalidatePath = async (path: Parameters<typeof _revalidatePath>[0], type?: Parameters<typeof _revalidatePath>[1]) =>
  _revalidatePath(path, type)

export const countAllDrafts = async () => {
  try {
    const configKeys = await configKeysQueries._countConfigKeys()
    const hospitals = await hospitalsQueries._countHospitals()
    const drugsLibraryItems = await drugsLibraryQueries._countDrugsLibraryItems()
    const dataKeys = await dataKeysQueries._countDataKeys()
    const screens = await scriptsQueries._countScreens()
    const scripts = await scriptsQueries._countScripts()
    const diagnoses = await scriptsQueries._countDiagnoses()
    const problems = await scriptsQueries._countProblems()

    return {
      configKeys: configKeys.data.allDrafts,
      hospitals: hospitals.data.allDrafts,
      drugsLibrary: drugsLibraryItems.data.allDrafts,
      screens: screens.data.allDrafts,
      scripts: scripts.data.allDrafts,
      diagnoses: diagnoses.data.allDrafts,
      problems: problems.data.allDrafts,
      dataKeys: dataKeys.data.allDrafts,
    }
  } catch (e: any) {
    logger.error("countAllDrafts ERROR", e.message)
    return {
      screens: 0,
      scripts: 0,
      configKeys: 0,
      hospitals: 0,
      diagnoses: 0,
      problems: 0,
    }
  }
}

// The condition and duplicate-key checks look at whole scripts (with all their drafts); with a selection they
// can flag changes that were not selected.
const WHOLE_SCRIPT_CHECK_NOTE = " (these checks look at whole scripts, so they can include changes you didn't select)"

/**
 * Every selected change must still be queued and within reach: your own, unless an admin is acting on
 * everyone's (userId null). Otherwise the filters would just skip it and the editor would think it went out.
 */
async function assertSelectionInScope(
  selection: DraftSelection,
  userId: string | null | undefined,
  verb: "published" | "discarded",
  client: DbOrTransaction = db,
) {
  const lists = [
    { ids: selection.scriptDraftIds, table: scriptsDrafts, id: scriptsDrafts.scriptDraftId, owner: scriptsDrafts.createdByUserId },
    { ids: selection.screenDraftIds, table: screensDrafts, id: screensDrafts.screenDraftId, owner: screensDrafts.createdByUserId },
    { ids: selection.diagnosisDraftIds, table: diagnosesDrafts, id: diagnosesDrafts.diagnosisDraftId, owner: diagnosesDrafts.createdByUserId },
    { ids: selection.problemDraftIds, table: problemsDrafts, id: problemsDrafts.problemDraftId, owner: problemsDrafts.createdByUserId },
    { ids: selection.configKeyDraftIds, table: configKeysDrafts, id: configKeysDrafts.configKeyDraftId, owner: configKeysDrafts.createdByUserId },
    { ids: selection.hospitalDraftIds, table: hospitalsDrafts, id: hospitalsDrafts.hospitalDraftId, owner: hospitalsDrafts.createdByUserId },
    { ids: selection.drugsLibraryDraftIds, table: drugsLibraryDrafts, id: drugsLibraryDrafts.itemDraftId, owner: drugsLibraryDrafts.createdByUserId },
    { ids: selection.dataKeyDraftUuids, table: dataKeysDrafts, id: dataKeysDrafts.uuid, owner: dataKeysDrafts.createdByUserId },
    { ids: selection.pendingDeletionIds, table: pendingDeletion, id: pendingDeletion.id, owner: pendingDeletion.createdByUserId },
  ]

  let missing = 0
  for (const list of lists) {
    if (!list.ids.length) continue
    const [row] = await client
      .select({ total: count() })
      .from(list.table as any)
      .where(and(inArray(list.id as any, list.ids), !userId ? undefined : eq(list.owner as any, userId)))
    missing += list.ids.length - Number(row?.total || 0)
  }

  if (missing) {
    throw new Error(
      `Nothing was ${verb}. ${missing === 1
        ? "One of the selected changes is no longer in the queue, or belongs"
        : `${missing} of the selected changes are no longer in the queue, or belong`} to someone else. Refresh the page and select again.`,
    )
  }
}

/**
 * A screen, diagnosis or problem of a script that has never been published can only go out with that script:
 * the published row needs the script to exist.
 */
async function assertSelectedChildrenHaveScripts(selection: DraftSelection, client: DbOrTransaction = db) {
  const children = [
    { ids: selection.screenDraftIds, table: screensDrafts, id: screensDrafts.screenDraftId },
    { ids: selection.diagnosisDraftIds, table: diagnosesDrafts, id: diagnosesDrafts.diagnosisDraftId },
    { ids: selection.problemDraftIds, table: problemsDrafts, id: problemsDrafts.problemDraftId },
  ]

  const missingScriptDraftIds = new Set<string>()
  for (const child of children) {
    if (!child.ids.length) continue
    const rows = await client
      .select({ scriptDraftId: child.table.scriptDraftId })
      .from(child.table)
      .where(and(inArray(child.id, child.ids), isNull(child.table.scriptId)))
    for (const row of rows) {
      if (row.scriptDraftId && !selection.scriptDraftIds.includes(row.scriptDraftId)) missingScriptDraftIds.add(row.scriptDraftId)
    }
  }
  if (!missingScriptDraftIds.size) return

  const scriptRows = await client
    .select({ data: scriptsDrafts.data })
    .from(scriptsDrafts)
    .where(inArray(scriptsDrafts.scriptDraftId, Array.from(missingScriptDraftIds)))
  const titles = scriptRows.map((row) => `• ${row.data?.title || "Untitled script"}`)

  throw new Error([
    "Nothing was published. These scripts have never been published, so their screens, diagnoses and problems can only be published together with them. Select the script as well:",
    ...titles,
  ].join("<br />"))
}

/**
 * Discarding a selected draft of a script that IS published: screen, diagnosis and problem changes saved while
 * that draft existed point at it through a cascading foreign key, so deleting it would take them along even
 * though they were not selected. They also carry the published script's id, so unlink them from the draft and
 * they stay queued on their own. (Children of a never-published script have no script to fall back on and do
 * go with it; the discard dialog says so.)
 */
async function detachUnselectedChildrenOfPublishedScripts(selection: DraftSelection, client: DbOrTransaction) {
  if (!selection.scriptDraftIds.length) return
  const ofSelectedScripts = <T>(column: T) => inArray(column as any, selection.scriptDraftIds)

  await client.update(screensDrafts).set({ scriptDraftId: null }).where(and(
    ofSelectedScripts(screensDrafts.scriptDraftId),
    isNotNull(screensDrafts.scriptId),
    selection.screenDraftIds.length ? notInArray(screensDrafts.screenDraftId, selection.screenDraftIds) : undefined,
  ))
  await client.update(diagnosesDrafts).set({ scriptDraftId: null }).where(and(
    ofSelectedScripts(diagnosesDrafts.scriptDraftId),
    isNotNull(diagnosesDrafts.scriptId),
    selection.diagnosisDraftIds.length ? notInArray(diagnosesDrafts.diagnosisDraftId, selection.diagnosisDraftIds) : undefined,
  ))
  await client.update(problemsDrafts).set({ scriptDraftId: null }).where(and(
    ofSelectedScripts(problemsDrafts.scriptDraftId),
    isNotNull(problemsDrafts.scriptId),
    selection.problemDraftIds.length ? notInArray(problemsDrafts.problemDraftId, selection.problemDraftIds) : undefined,
  ))
  // Queued deletions of a published script's screens, diagnoses and problems (not of the script itself).
  await client.update(pendingDeletion).set({ scriptDraftId: null }).where(and(
    ofSelectedScripts(pendingDeletion.scriptDraftId),
    or(isNotNull(pendingDeletion.screenId), isNotNull(pendingDeletion.diagnosisId), isNotNull(pendingDeletion.problemId)),
    selection.pendingDeletionIds.length ? notInArray(pendingDeletion.id, selection.pendingDeletionIds) : undefined,
  ))
}

type PublishDataOptions = {
  scope: number
  allowConfidentialDowngrade?: boolean
  allowDataContractChanges?: boolean
  /** Pending draft queue entry ids to publish; omitted = everything in scope. */
  entryIds?: string[]
}

export async function publishData({
  scope,
  allowConfidentialDowngrade,
  allowDataContractChanges,
  entryIds,
}: PublishDataOptions): Promise<PublishDataResponse> {
  const results: PublishDataResponse = { success: true }
  let confidentialDowngradeDetails: { dataKeyId: string; name: string }[] | null = null
  let confidentialDowngradeErrors: string[] | null = null
  try {
    const session = await isAllowed([
      "create_config_keys",
      "update_config_keys",
      "create_scripts",
      "update_scripts",
      "create_diagnoses",
      "update_diagnoses",
      "create_problems",
      "update_problems",
      "create_screens",
      "update_screens",
    ])

    const publisherUserId = session?.user?.userId || null
    if (!publisherUserId) {
      throw new Error("Publishing requires an authenticated user")
    }

    let userId: string | null = publisherUserId

    if (scope === 1) {
      // Publishing every user's drafts releases other people's unfinished work to devices.
      if (!["admin", "super_user"].includes(session?.user?.role || "")) {
        throw new Error("Only admins can publish drafts belonging to other users")
      }
      userId = null
    }

    // Publishing a selection: only the chosen drafts / queued deletions go out, the rest stay queued.
    // Checked here to fail fast, and again inside the transaction where no other publish/discard can interleave.
    let selection = entryIds === undefined ? undefined : parseDraftSelection(entryIds)
    // What the selected changes need goes out with them (a never-published script, a new or renamed key, …),
    // even when it is on another page of the queue; the publisher is told what was added.
    let selectionAdditions: string[] = []
    let addedEntities: AddedEntity[] = []
    if (selection) {
      await assertSelectionInScope(selection, userId, "published")
      const expanded = await _expandPublishSelection({ selection, userId })
      if (expanded.blocked.length) {
        throw new Error([
          "Nothing was published. The selected changes need these too:",
          ...expanded.blocked.map((line) => `• ${line}`),
        ].join("<br />"))
      }
      selection = expanded.selection
      selectionAdditions = expanded.added
      addedEntities = expanded.addedEntities
      await assertSelectedChildrenHaveScripts(selection)
    }

    const draftScopeFilter = <TColumn>(column: TColumn) => (!userId ? undefined : eq(column as any, userId))
    let promotedImportScriptIds: string[] = []
    const publishScriptIds = new Set<string>()
    try {
      const draftRows = await Promise.all([
        db.select({ scriptId: scriptsDrafts.scriptId, scriptDraftId: scriptsDrafts.scriptDraftId }).from(scriptsDrafts).where(and(draftScopeFilter(scriptsDrafts.createdByUserId), selectionWhere(scriptsDrafts.scriptDraftId, selection?.scriptDraftIds))),
        db.select({ scriptId: screensDrafts.scriptId, scriptDraftId: screensDrafts.scriptDraftId }).from(screensDrafts).where(and(draftScopeFilter(screensDrafts.createdByUserId), selectionWhere(screensDrafts.screenDraftId, selection?.screenDraftIds))),
        db.select({ scriptId: diagnosesDrafts.scriptId, scriptDraftId: diagnosesDrafts.scriptDraftId }).from(diagnosesDrafts).where(and(draftScopeFilter(diagnosesDrafts.createdByUserId), selectionWhere(diagnosesDrafts.diagnosisDraftId, selection?.diagnosisDraftIds))),
        db.select({ scriptId: problemsDrafts.scriptId, scriptDraftId: problemsDrafts.scriptDraftId }).from(problemsDrafts).where(and(draftScopeFilter(problemsDrafts.createdByUserId), selectionWhere(problemsDrafts.problemDraftId, selection?.problemDraftIds))),
      ])
      for (const rows of draftRows) {
        for (const row of rows) {
          const scriptId = row?.scriptId || row?.scriptDraftId
          if (scriptId) publishScriptIds.add(`${scriptId}`)
        }
      }
    } catch (e: any) {
      logger.error("publishData scope-scripts lookup ERROR", e.message)
    }

    const publishScope = Array.from(publishScriptIds)

    const ceGate = await getScriptsWithConditionErrors({
      scriptIds: publishScope,
      forceRefresh: true,
    })
    if (ceGate.scripts.length) {
      const top = ceGate.scripts.slice(0, 10)
      const lines = top.map((s) => `• ${s.title} (${s.count} issue${s.count === 1 ? "" : "s"})`)
      const more = ceGate.scripts.length - top.length
      if (more > 0) lines.push(`• …and ${more} more script${more === 1 ? "" : "s"}`)
      results.warnings = [
        `${ceGate.scripts.length} script${ceGate.scripts.length === 1 ? "" : "s"} being published contain ${ceGate.totalFindings} conditional-expression issue${ceGate.totalFindings === 1 ? "" : "s"}. These will reach the mobile app as-is${selection ? WHOLE_SCRIPT_CHECK_NOTE : ""}:`,
        ...lines,
      ]
    }

    // Duplicate field keys break a screen in the app before conditions are even
    // evaluated: one field is dropped and both answers land on the same key.
    const keyGate = await getScriptsWithFieldKeyCollisions({ scriptIds: publishScope })
    if (keyGate.scripts.length) {
      const affected = keyGate.scripts.filter((s) => s.blocking > 0)
      const top = (affected.length ? affected : keyGate.scripts).slice(0, 10)
      const lines = top.map((s) => `• ${s.title} (${describeFieldKeyCollisionCounts(s.byKind).join(", ")})`)
      const more = (affected.length ? affected : keyGate.scripts).length - top.length
      if (more > 0) lines.push(`• …and ${more} more script${more === 1 ? "" : "s"}`)

      const headline = keyGate.totalBlocking
        ? `${keyGate.totalBlocking} field${keyGate.totalBlocking === 1 ? " uses a key that is" : "s use keys that are"} used more than once on the same screen. The app drops one field per duplicate and writes both answers to the same key:`
        : `${describeFieldKeyCollisionCounts(keyGate.totalsByKind).join(", ")}. Review before this reaches the app:`
      results.warnings = [...(results.warnings || []), selection ? `${headline.replace(/:$/, "")}${WHOLE_SCRIPT_CHECK_NOTE}:` : headline, ...lines]
      results.blockingDetails = { ...(results.blockingDetails || {}), fieldKeyCollisions: keyGate }
    }

    // Linked option lists (NEOAPP-1606) that no longer match, or CDS rows added to them that have no
    // expression yet. Worth a look before release, never blocking.
    try {
      const linked = await getLinkedOptionListsStatus()
      const lines: string[] = []
      for (const { group, lists, mismatches } of linked) {
        if (mismatches.length) lines.push(`• "${group.name}": ${mismatches.length} of ${lists.length} lists are missing options the others have`)
        const noExpression = lists.reduce((total, list) => total + (list.emptyExpressionOptions?.length || 0), 0)
        if (noExpression) lines.push(`• "${group.name}": ${noExpression} CDS-suggested option${noExpression === 1 ? " has" : "s have"} no conditional expression yet`)
      }
      if (lines.length) {
        results.warnings = [...(results.warnings || []), "Linked option lists need attention (see Data keys → Linked lists):", ...lines]
      }
      // The check above reads the lists with their drafts. Publishing a selection can send one linked list's
      // changes without the others', so the app gets lists that don't match even though the editor shows them matching.
      if (selection) {
        const split = await findLinkedListsSplitBySelection(selection)
        if (split.length) {
          results.warnings = [...(results.warnings || []), "Linked option lists this publish only sends in part (select their other changes too, or publish them next):", ...split]
        }
      }
    } catch (e: any) {
      logger.error("publishData linked option lists check ERROR", e.message)
    }

    // NUID Search is only checked here: saving a draft never blocks, so unfinished
    // work can be kept, but a field the app cannot use must not reach devices.
    // Every field must be a library key; drafts count, as they publish together.
    const [nuidDraftRows, nuidLibrary] = await Promise.all([
      db
        .select({ data: scriptsDrafts.data })
        .from(scriptsDrafts)
        .where(and(draftScopeFilter(scriptsDrafts.createdByUserId), selectionWhere(scriptsDrafts.scriptDraftId, selection?.scriptDraftIds))),
      dataKeysQueries._getDataKeys({ returnDraftsIfExist: true }),
    ])

    const filteredNuidDraftRows: typeof nuidDraftRows = [];
    nuidDraftRows.forEach(s => {
      if (!s.data?.archived) filteredNuidDraftRows.push(s); // ignore archived scripts when validating nuid fields
    });

    if (nuidLibrary.errors?.length) throw new Error(nuidLibrary.errors.join(", "))
    const nuidLibraryIndex = indexDataKeysById((nuidLibrary.data || []) as any)
    const nuidErrors = collectNuidSearchPublishErrors(filteredNuidDraftRows.map((row) => ({
      title: row.data?.title,
      nuidSearchEnabled: row.data?.nuidSearchEnabled,
      nuidSearchFields: row.data?.nuidSearchFields,
    })), { getLibraryKey: (keyId) => nuidLibraryIndex.get(keyId) })
    if (nuidErrors.length) {
      // Offer the safe fix with the error: fields linked to no key of this library that have exactly
      // one library key of their name and kind, in these drafts (and, the same problem, elsewhere).
      try {
        const [inDrafts, everywhere] = await Promise.all([
          planNuidSearchRelinks({ draftsOf: userId, includePublished: false, actingUserId: publisherUserId }),
          planNuidSearchRelinks({ draftsOf: userId, includePublished: true, actingUserId: publisherUserId }),
        ])
        const nuidSearch: NuidSearchPublishDetails = {
          errors: nuidErrors,
          scope: scope === 1 ? 1 : 0,
          relinkable: summariseNuidRelinkPlan(inDrafts).relinkable,
          scripts: inDrafts.scripts.map((s) => ({
            scriptId: s.scriptId,
            title: s.title,
            relinked: s.relinked.map((r) => ({ key: r.key, label: r.label, fromKeyId: r.fromKeyId, toKeyId: r.toKeyId, toLabel: r.toLabel })),
            unresolved: s.unresolved.map((u) => ({ key: u.key, label: u.label, reason: u.reason })),
          })),
          elsewhere: everywhere.scripts
            .filter((s) => !s.isDraft && s.relinked.length)
            .map((s) => ({ scriptId: s.scriptId, title: s.title, relinkable: s.relinked.length })),
          othersDrafts: inDrafts.othersDrafts,
        }
        results.blockingDetails = { ...(results.blockingDetails || {}), nuidSearch }
      } catch (e: any) {
        // the error below is what matters; the offer is a convenience
        logger.error("publishData NUID relink plan ERROR", e.message)
      }
      const top = nuidErrors.slice(0, 10).map((line) => `• ${line}`)
      if (nuidErrors.length > top.length) top.push(`• …and ${nuidErrors.length - top.length} more`)
      throw new Error([
        "Nothing was published. These NUID Search fields can't be used by the app. Fix them on the script's NUID Search page, then publish again:",
        ...top,
      ].join("<br />"))
    }

    // Data contract: compare the data the app would produce before and after this
    // publish. Removed keys, changed types and removed options break sessions
    // already on devices and the data pipeline that reads them. Only what this
    // publish sends counts: the publisher's drafts and deletions (everyone's when scope is 1).
    // With a selection, only the selected drafts and deletions (otherwise the check can miss a key that goes
    // because an unselected draft "adds it back", or warn about removals that aren't going out).
    const contractDeletions = await db.query.pendingDeletion.findMany({
      where: and(draftScopeFilter(pendingDeletion.createdByUserId), selectionWhere(pendingDeletion.id, selection?.pendingDeletionIds)),
      columns: { scriptId: true, screenId: true, screenScriptId: true },
    })
    const ids = (values: (string | null)[]) => values.filter((id): id is string => !!id)
    const deleted = {
      scriptIds: ids(contractDeletions.map((d) => d.scriptId)),
      screenIds: ids(contractDeletions.map((d) => d.screenId)),
    }
    const screenScriptIds = ids(contractDeletions.map((d) => d.screenScriptId))
    const contractScope = Array.from(new Set([...publishScope, ...deleted.scriptIds, ...screenScriptIds]))
    if (contractScope.length) {
      const screensOf = (returnDraftsIfExist: boolean) =>
        scriptsQueries._getScreens({ scriptsIds: contractScope, returnDraftsIfExist, includePendingDeletion: true })
      const [liveScreens, withDrafts] = await Promise.all([screensOf(false), screensOf(true)])
      // Selected screen drafts, by the screen they are a draft of (screenId; a new screen's draft id is its screenId).
      const selectedScreenIds = !selection ? null : new Set(
        (selection.screenDraftIds.length
          ? await db.select({ screenId: screensDrafts.screenId, screenDraftId: screensDrafts.screenDraftId, data: screensDrafts.data })
            .from(screensDrafts).where(inArray(screensDrafts.screenDraftId, selection.screenDraftIds))
          : []
        ).flatMap((row) => [row.screenId, row.screenDraftId, (row.data as { screenId?: string } | null)?.screenId]).filter(Boolean) as string[],
      )
      const publishedDrafts = withDrafts.data.filter((s) => s.isDraft
        && (!userId || s.draftCreatedByUserId === userId)
        && (!selectedScreenIds || selectedScreenIds.has(`${s.screenId}`)))
      const nextScreens = screensAfterPublish(liveScreens.data, publishedDrafts, deleted)
      const contractChanges = diffDataContracts(buildDataContract(liveScreens.data), buildDataContract(nextScreens))
      const titles = new Map(nextScreens.concat(liveScreens.data).map((s) => [s.scriptId, s.scriptTitle]))
      const dataContract = toDataContractWarning(contractChanges, (id) => titles.get(id))
      // Stop before publishing so the publisher can cancel, discard or confirm (allowDataContractChanges).
      // (Set on `results`: the finally block below returns it, overriding any other return value.)
      if (dataContract && !allowDataContractChanges) {
        results.success = false
        results.errors = describeContractDiff(contractChanges, (id) => titles.get(id))
        results.blockingDetails = { ...(results.blockingDetails || {}), dataContract }
        return results
      }
    }

    if (selectionAdditions.length) {
      results.warnings = [
        ...(results.warnings || []),
        "Also published, because the selected changes need them:",
        ...selectionAdditions.map((line) => `• ${line}`),
      ]
    }

    await runContentTransaction({ label: await describeWriter('a publish', publisherUserId) }, async (tx) => {
      const lockedEditor = await tx.execute<{ id: number; dataVersion: number }>(
        sql`select id, data_version as "dataVersion" from nt_editor_info limit 1 for update`,
      )
      const editor = lockedEditor?.[0]
      if (!editor?.id || !Number.isFinite(editor.dataVersion)) {
        throw new Error("Failed to lock editor info")
      }

      const nextDataVersion = Number(editor.dataVersion) + 1

      // Re-checked under the content write lock: a publish/discard that finished meanwhile may have taken
      // some of the selected changes, and they must not silently drop out of this release.
      let dataKeyOperationsQueuedBefore: Map<string, number> | undefined
      if (selection) {
        await assertSelectionInScope(selection, userId, "published", tx)
        // What the selection needs was worked out before the lock (and checked by the gates above with it): if
        // another change since means it needs more, or something it can't take, nothing goes out.
        const recheck = await _expandPublishSelection({ selection, userId, client: tx })
        if (recheck.blocked.length || countDraftSelection(recheck.selection) !== countDraftSelection(selection)) {
          throw new Error("Nothing was published. The changes the selection needs were changed by someone else while publishing. Please try again.")
        }
        await assertSelectedChildrenHaveScripts(selection, tx)
        dataKeyOperationsQueuedBefore = await dataKeysMutations._countDataKeyOperationQueue({ userId, client: tx })
      }
      // Imports whose drafts this publish can publish (see _settlePendingScriptImports below).
      const importsWithDraftsBefore = await _getPendingImportScriptsWithDrafts(tx)
      // Publishing a selection can take only part of an import: counted so settling can tell.
      const importQueueBefore = selection ? await _countPendingImportDrafts(tx) : undefined

      const publishConfigKeys = await configKeysMutations._publishConfigKeys({
        userId,
        publisherUserId,
        dataVersion: nextDataVersion,
        selection,
        client: tx,
      })
      if (!publishConfigKeys.success) throw new Error(publishConfigKeys.errors?.join(", ") || "Failed to publish config keys")

      const publishHospitals = await hospitalsMutations._publishHospitals({
        userId,
        publisherUserId,
        dataVersion: nextDataVersion,
        selection,
        client: tx,
      })
      if (!publishHospitals.success) throw new Error(publishHospitals.errors?.join(", ") || "Failed to publish hospitals")

      const publishDrugsLibraryItems = await drugsLibraryMutations._publishDrugsLibraryItems({
        userId,
        publisherUserId,
        dataVersion: nextDataVersion,
        selection,
        client: tx,
      })
      if (!publishDrugsLibraryItems.success) throw new Error(publishDrugsLibraryItems.errors?.join(", ") || "Failed to publish drugs library items")

      const publishDataKeys = await dataKeysMutations._publishDataKeys({
        userId,
        publisherUserId,
        dataVersion: nextDataVersion,
        allowConfidentialDowngrade,
        selection,
        client: tx,
      })
      if (!publishDataKeys.success) {
        if (publishDataKeys.confidentialDowngrades?.length) {
          confidentialDowngradeDetails = publishDataKeys.confidentialDowngrades
          confidentialDowngradeErrors = publishDataKeys.errors || null
        }
        throw new Error(publishDataKeys.errors?.join(", ") || "Failed to publish data keys")
      }

      const publishScripts = await scriptsMutations._publishScripts({
        userId,
        publisherUserId,
        dataVersion: nextDataVersion,
        selection,
        client: tx,
      })
      if (!publishScripts.success) throw new Error(publishScripts.errors?.join(", ") || "Failed to publish scripts")

      const publishScreens = await scriptsMutations._publishScreens({
        userId,
        publisherUserId,
        dataVersion: nextDataVersion,
        selection,
        client: tx,
      })
      if (!publishScreens.success) throw new Error(publishScreens.errors?.join(", ") || "Failed to publish screens")

      const publishDiagnoses = await scriptsMutations._publishDiagnoses({
        userId,
        publisherUserId,
        dataVersion: nextDataVersion,
        selection,
        client: tx,
      })
      if (!publishDiagnoses.success) throw new Error(publishDiagnoses.errors?.join(", ") || "Failed to publish diagnoses")

      const publishProblems = await scriptsMutations._publishProblems({
        userId,
        publisherUserId,
        dataVersion: nextDataVersion,
        selection,
        client: tx,
      })
      if (!publishProblems.success) throw new Error(publishProblems.errors?.join(", ") || "Failed to publish problems")

      // Release fence: data keys were deleted before screens/diagnoses/problems
      // published. If any surviving published entity (or remaining draft) still
      // references them — e.g. the replacement sync drafts were discarded while
      // the pending deletion survived — abort the whole release.
      const deletedDataKeyUniqueKeys = publishDataKeys.deletedUniqueKeys || []
      if (deletedDataKeyUniqueKeys.length) {
        const refsCleared = await dataKeysMutations._assertDataKeyRefsCleared({
          uniqueKeys: deletedDataKeyUniqueKeys,
          client: tx,
        })
        if (!refsCleared.success) {
          throw new Error(refsCleared.errors?.join(", ") || "Data keys queued for deletion are still referenced")
        }
      }

      const processPendingDeletion = await _processPendingDeletion({
        userId,
        publisherUserId: publisherUserId || undefined,
        pendingDeletionIds: selection?.pendingDeletionIds,
        client: tx,
      })
      if (!processPendingDeletion.success) throw new Error(processPendingDeletion.errors?.join(", ") || "Failed to publish pending deletions")

      // Imports whose drafts are now all published become the base for the next import's merge.
      const settled = await _settlePendingScriptImports({
        outcome: "published",
        withDraftsBeforePublish: importsWithDraftsBefore,
        queuedBefore: importQueueBefore,
        client: tx,
      })
      promotedImportScriptIds = settled.promotedScriptIds || []

      await tx.update(editorInfo).set({ dataVersion: nextDataVersion, lastPublishDate: new Date() }).where(eq(editorInfo.id, editor.id))

      // Data key merges, deletes and unlinks whose drafts just went out become history.
      await dataKeysMutations._settleDataKeyOperations({
        outcome: "published",
        userId,
        actorUserId: publisherUserId,
        dataVersion: nextDataVersion,
        onlyIfCleared: !!selection,
        queuedBefore: dataKeyOperationsQueuedBefore,
        client: tx,
      })

      const releaseLog = await _saveChangeLog({
        data: buildReleasePublishChangeLog({
          dataVersion: nextDataVersion,
          userId: publisherUserId,
        }),
        client: tx,
      })

      if (!releaseLog.success) {
        throw new Error(releaseLog.errors?.join(", ") || "Failed to save release changelog")
      }
    })

    // Only now that they went out: the browser forgets its local change log for what the selection added.
    if (addedEntities.length) results.addedEntities = addedEntities

    // Content sync: the published imports are new sync points; record this editor's side of them.
    if (promotedImportScriptIds.length) await recordTargetFingerprints(promotedImportScriptIds)
    // published content changed: the sync status must be recomputed, not served from cache
    clearContentSyncStatusCache()

    socket.emit("data_changed", "publish_data")
  } catch (e: any) {
    results.success = false
    if (confidentialDowngradeDetails) {
      results.errors = confidentialDowngradeErrors || [e.message]
      results.blockingDetails = { ...(results.blockingDetails || {}), confidentialDowngrades: confidentialDowngradeDetails }
    } else {
      results.errors = [e.message]
    }
    logger.error("publishData ERROR", e.message)
  } finally {
    return results
  }
}

export async function discardDrafts({
  scope,
  entryIds,
}: {
  scope: number
  /** Pending draft queue entry ids to discard; omitted = everything in scope. */
  entryIds?: string[]
}) {
  const results: { success: boolean; errors?: string[] } = { success: true }
  try {
    const session = await isAllowed(["delete_config_keys", "delete_scripts", "delete_diagnoses", "delete_problems", "delete_screens"])

    let userId: string | null | undefined = session?.user?.userId

    // Without a user the filters below match every row, i.e. "discard my drafts" would discard
    // everybody's (API-key requests have no user). Fail closed instead.
    if (!userId && scope !== 1) {
      throw new Error("Discarding drafts requires an authenticated user")
    }

    if (scope === 1) {
      // Discarding every user's drafts is destructive to other people's work
      if (!["admin", "super_user"].includes(session?.user?.role || "")) {
        throw new Error("Only admins can discard drafts belonging to other users")
      }
      userId = undefined
    }

    // Discarding a selection: only the chosen drafts / queued deletions go, the rest stay queued.
    // (A never-published script draft takes its screens, diagnoses and problems with it.)
    const selection = entryIds === undefined ? undefined : parseDraftSelection(entryIds)
    if (selection) await assertSelectionInScope(selection, userId, "discarded")

    const byUser = <TColumn>(column: TColumn) => (!userId ? undefined : eq(column as any, userId))

    const affectedScriptIds = new Set<string>()
    try {
      const draftScriptRows = await Promise.all([
        db.select({ scriptId: scriptsDrafts.scriptId }).from(scriptsDrafts).where(and(byUser(scriptsDrafts.createdByUserId), selectionWhere(scriptsDrafts.scriptDraftId, selection?.scriptDraftIds))),
        db.select({ scriptId: screensDrafts.scriptId }).from(screensDrafts).where(and(byUser(screensDrafts.createdByUserId), selectionWhere(screensDrafts.screenDraftId, selection?.screenDraftIds))),
        db.select({ scriptId: diagnosesDrafts.scriptId }).from(diagnosesDrafts).where(and(byUser(diagnosesDrafts.createdByUserId), selectionWhere(diagnosesDrafts.diagnosisDraftId, selection?.diagnosisDraftIds))),
        db.select({ scriptId: problemsDrafts.scriptId }).from(problemsDrafts).where(and(byUser(problemsDrafts.createdByUserId), selectionWhere(problemsDrafts.problemDraftId, selection?.problemDraftIds))),
      ])
      for (const rows of draftScriptRows) for (const r of rows) if (r?.scriptId) affectedScriptIds.add(`${r.scriptId}`)
    } catch (e: any) {
      logger.error("discardDrafts affected-scripts lookup ERROR", e.message)
    }

    await runContentTransaction({ label: await describeWriter('a discard of unpublished changes', session?.user?.userId) }, async (tx) => {
      if (selection) {
        // Re-checked under the content write lock (see publishData).
        await assertSelectionInScope(selection, userId, "discarded", tx)
        await detachUnselectedChildrenOfPublishedScripts(selection, tx)
      }
      // Discarding a selection can take only part of an import: counted so settling can tell.
      const importQueueBefore = selection ? await _countPendingImportDrafts(tx) : undefined

      await tx.delete(configKeysDrafts).where(and(byUser(configKeysDrafts.createdByUserId), selectionWhere(configKeysDrafts.configKeyDraftId, selection?.configKeyDraftIds)))
      await tx.delete(hospitalsDrafts).where(and(byUser(hospitalsDrafts.createdByUserId), selectionWhere(hospitalsDrafts.hospitalDraftId, selection?.hospitalDraftIds)))
      await tx.delete(drugsLibraryDrafts).where(and(byUser(drugsLibraryDrafts.createdByUserId), selectionWhere(drugsLibraryDrafts.itemDraftId, selection?.drugsLibraryDraftIds)))
      await tx.delete(dataKeysDrafts).where(and(byUser(dataKeysDrafts.createdByUserId), selectionWhere(dataKeysDrafts.uuid, selection?.dataKeyDraftUuids)))
      await tx.delete(scriptsDrafts).where(and(byUser(scriptsDrafts.createdByUserId), selectionWhere(scriptsDrafts.scriptDraftId, selection?.scriptDraftIds)))
      await tx.delete(screensDrafts).where(and(byUser(screensDrafts.createdByUserId), selectionWhere(screensDrafts.screenDraftId, selection?.screenDraftIds)))
      await tx.delete(diagnosesDrafts).where(and(byUser(diagnosesDrafts.createdByUserId), selectionWhere(diagnosesDrafts.diagnosisDraftId, selection?.diagnosisDraftIds)))
      await tx.delete(problemsDrafts).where(and(byUser(problemsDrafts.createdByUserId), selectionWhere(problemsDrafts.problemDraftId, selection?.problemDraftIds)))

      const clearPendingDeletion = await _clearPendingDeletion({ userId, pendingDeletionIds: selection?.pendingDeletionIds, client: tx })
      if (!clearPendingDeletion.success) {
        throw new Error(clearPendingDeletion.errors?.join(", ") || "Failed to clear queued deletions")
      }

      // Their drafts are gone, so data key operations that made them never happened.
      await dataKeysMutations._settleDataKeyOperations({ outcome: "discarded", userId, onlyIfCleared: !!selection, client: tx })
      // An import whose drafts were all discarded is forgotten; the previous import stays the base. One that
      // already went out in part is settled as published instead.
      await _settlePendingScriptImports({ outcome: "discarded", queuedBefore: importQueueBefore, client: tx })
    })

    if (affectedScriptIds.size) void recomputeScriptsConditionErrors(Array.from(affectedScriptIds))
    clearContentSyncStatusCache()

    socket.emit("data_changed", "discard_drafts")
  } catch (e: any) {
    results.success = false
    results.errors = [e.message]
    logger.error("discardDrafts ERROR", e.message)
  } finally {
    return results
  }
}

const OWNED_DRAFT_TABLES = [
  { name: "scripts", table: scriptsDrafts, owner: scriptsDrafts.createdByUserId },
  { name: "screens", table: screensDrafts, owner: screensDrafts.createdByUserId },
  { name: "diagnoses", table: diagnosesDrafts, owner: diagnosesDrafts.createdByUserId },
  { name: "problems", table: problemsDrafts, owner: problemsDrafts.createdByUserId },
  { name: "configKeys", table: configKeysDrafts, owner: configKeysDrafts.createdByUserId },
  { name: "hospitals", table: hospitalsDrafts, owner: hospitalsDrafts.createdByUserId },
  { name: "drugsLibraryItems", table: drugsLibraryDrafts, owner: drugsLibraryDrafts.createdByUserId },
  { name: "dataKeys", table: dataKeysDrafts, owner: dataKeysDrafts.createdByUserId },
  { name: "pendingDeletions", table: pendingDeletion, owner: pendingDeletion.createdByUserId },
] as const

async function assertAdmin() {
  const session = await isAllowed()
  if (!["admin", "super_user"].includes(session?.user?.role || "") || !session.user?.userId) {
    throw new Error("Only admins can manage drafts that have no owner")
  }
  return session.user
}

/**
 * Drafts (and queued deletions) without an owner: created through an API key, a maintenance script, or
 * before ownership was recorded. "Publish / discard my changes" never includes them, so they can neither
 * be published nor discarded from the UI.
 */
export async function countOwnerlessDrafts(): Promise<{ total: number; byType: Record<string, number>; errors?: string[] }> {
  try {
    await assertAdmin()
    const byType: Record<string, number> = {}
    for (const { name, table, owner } of OWNED_DRAFT_TABLES) {
      const [row] = await db.select({ count: count() }).from(table as any).where(isNull(owner as any))
      byType[name] = Number(row?.count || 0)
    }
    return { total: Object.values(byType).reduce((a, b) => a + b, 0), byType }
  } catch (e: any) {
    return { total: 0, byType: {}, errors: [describeError(e)] }
  }
}

/** An admin takes over every ownerless draft, so it can be reviewed and then published or discarded. */
export async function adoptOwnerlessDrafts(): Promise<{ success: boolean; adopted?: number; errors?: string[] }> {
  try {
    const user = await assertAdmin()
    let adopted = 0
    await runContentTransaction({ label: await describeWriter('a take-over of drafts with no owner', user.userId) }, async (tx) => {
      for (const { table, owner } of OWNED_DRAFT_TABLES) {
        const rows = await tx
          .update(table as any)
          .set({ createdByUserId: user.userId } as any)
          .where(isNull(owner as any))
          .returning({ id: (table as any).id })
        adopted += rows.length
      }
    })
    logger.log("adoptOwnerlessDrafts", JSON.stringify({ userId: user.userId, adopted }))
    socket.emit("data_changed", "adopt_ownerless_drafts")
    return { success: true, adopted }
  } catch (e: any) {
    logger.error("adoptOwnerlessDrafts ERROR", e.message)
    return { success: false, errors: [describeError(e)] }
  }
}
