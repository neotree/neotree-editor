import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm"

import { _saveChangeLogs, type SaveChangeLogData } from "@/databases/mutations/changelogs/_save-change-log"
import logger from "@/lib/logger"
import db from "@/databases/pg/drizzle"
import type { DbOrTransaction } from "@/databases/pg/db-client"
import { diagnoses, diagnosesDrafts, diagnosesHistory, pendingDeletion } from "@/databases/pg/schema"
import { _saveDiagnosesHistory } from "./_diagnoses_history"
import { v4 } from "uuid"
import { removeHexCharacters } from "@/databases/utils"
import { getPublishedEntityVersion } from "@/lib/changelog-rollback"
import { buildDeleteChangeSnapshots } from "@/lib/changelog-publish"
import { selectionWhere, type DraftSelection } from "@/lib/draft-selection"

export async function _publishDiagnoses(opts?: {
  scriptsIds?: string[]
  diagnosesIds?: string[]
  broadcastAction?: boolean
  userId?: string | null
  publisherUserId?: string | null
  dataVersion?: number
  client?: DbOrTransaction
  /** Only these drafts / queued deletions; omitted = everything in scope. */
  selection?: DraftSelection
}): Promise<{ success: boolean; errors?: string[] }> {
  const { scriptsIds, diagnosesIds } = { ...opts }

  const results: { success: boolean; errors?: string[] } = { success: false }
  const changeLogs: SaveChangeLogData[] = []

  if (!opts?.client || !Number.isFinite(opts?.dataVersion)) {
    return { success: false, errors: ["Diagnosis publish must run inside a release transaction with a valid dataVersion"] }
  }

  try {
    const executor = opts.client
    let updates: (typeof diagnosesDrafts.$inferSelect)[] = []
    let inserts: (typeof diagnosesDrafts.$inferSelect)[] = []

    if (scriptsIds?.length || diagnosesIds?.length) {
      const res = await executor.query.diagnosesDrafts.findMany({
        where: and(
          or(
            !scriptsIds?.length ? undefined : inArray(diagnosesDrafts.scriptId, scriptsIds),
            !scriptsIds?.length ? undefined : inArray(diagnosesDrafts.scriptDraftId, scriptsIds),
            !diagnosesIds?.length ? undefined : inArray(diagnosesDrafts.diagnosisId, diagnosesIds),
            !diagnosesIds?.length ? undefined : inArray(diagnosesDrafts.diagnosisDraftId, diagnosesIds),
          ),
          !opts?.userId ? undefined : eq(diagnosesDrafts.createdByUserId, opts.userId),
        ),
      })

      updates = res.filter((s) => s.diagnosisId)
      inserts = res.filter((s) => !s.diagnosisId)
    } else {
      const _diagnosesDrafts = await executor.query.diagnosesDrafts.findMany({
        where: and(
          isNotNull(diagnosesDrafts.scriptId),
          !opts?.userId ? undefined : eq(diagnosesDrafts.createdByUserId, opts.userId),
          selectionWhere(diagnosesDrafts.diagnosisDraftId, opts?.selection?.diagnosisDraftIds),
        ),
      })
      updates = _diagnosesDrafts.filter((s) => s.diagnosisId)
      inserts = _diagnosesDrafts.filter((s) => !s.diagnosisId)
    }

    if (updates.length) {
      // we'll use data before to compare changes
      let dataBefore: (typeof diagnoses.$inferSelect)[] = []
      const persistedUpdates: typeof diagnosesDrafts.$inferSelect[] = []
      if (updates.filter((c) => c.diagnosisId).length) {
        dataBefore = await executor.query.diagnoses.findMany({
          where: inArray(
            diagnoses.diagnosisId,
            updates.filter((c) => c.diagnosisId).map((c) => c.diagnosisId!),
          ),
        })
      }

      for (const { diagnosisId: _diagnosisId, data: c } of updates) {
        const diagnosisId = _diagnosisId!
        const sourceDraft = updates.find((draft) => draft.diagnosisId === diagnosisId)

        const { diagnosisId: __diagnosisId, id, oldDiagnosisId, createdAt, updatedAt, deletedAt, ...payload } = c

        const nextData = {
          ...payload,
          publishDate: new Date(),
          version: sql`${diagnoses.version} + 1`,
        }

        const [persisted] = await executor.update(diagnoses).set(nextData).where(eq(diagnoses.diagnosisId, diagnosisId)).returning()
        if (persisted && sourceDraft) persistedUpdates.push({ ...sourceDraft, data: persisted })
      }

      const updateChangeLogs = await _saveDiagnosesHistory({
        drafts: persistedUpdates,
        previous: dataBefore,
        userId: opts?.publisherUserId,
        client: executor,
      })
      changeLogs.push(...updateChangeLogs.map(log => ({
        ...log,
        dataVersion: opts?.dataVersion
      })))
    }

    if (inserts.length) {
      // we'll use data before to compare changes
      let dataBefore: (typeof diagnoses.$inferSelect)[] = []
      const persistedInserts: typeof diagnosesDrafts.$inferSelect[] = []
      if (inserts.filter((c) => c.diagnosisId).length) {
        dataBefore = await executor.query.diagnoses.findMany({
          where: inArray(
            diagnoses.diagnosisId,
            inserts.filter((c) => c.diagnosisId).map((c) => c.diagnosisId!),
          ),
        })
      }

      for (const { id, scriptId: _scriptId, scriptDraftId, data } of inserts) {
        const diagnosisId = data.diagnosisId || v4()
        const scriptId = (data.scriptId || _scriptId || scriptDraftId)!
        const payload = {
          ...data,
          diagnosisId,
          scriptId,
          version: getPublishedEntityVersion({ currentVersion: data.version, isCreate: true }),
        }

        inserts = inserts.map((d) => {
          if (d.id === id) d.data.diagnosisId = diagnosisId
          return d
        })

        const [persisted] = await executor.insert(diagnoses).values(payload).returning()
        const sourceDraft = inserts.find((draft) => draft.id === id)
        if (persisted && sourceDraft) persistedInserts.push({ ...sourceDraft, data: persisted })
      }

      const insertChangeLogs = await _saveDiagnosesHistory({
        drafts: persistedInserts,
        previous: dataBefore,
        userId: opts?.publisherUserId,
        client: executor,
      })
      changeLogs.push(...insertChangeLogs.map(log => ({
        ...log,
        dataVersion: opts?.dataVersion
      })))
    }

    await executor.delete(diagnosesDrafts).where(and(
      !opts?.userId ? undefined : eq(diagnosesDrafts.createdByUserId, opts.userId),
      // A selection only removes what was just published: drafts of a never-published script stay.
      !opts?.selection ? undefined : isNotNull(diagnosesDrafts.scriptId),
      selectionWhere(diagnosesDrafts.diagnosisDraftId, opts?.selection?.diagnosisDraftIds),
    ))

    let deleted = await executor.query.pendingDeletion.findMany({
      where: and(
        isNotNull(pendingDeletion.diagnosisId),
        !opts?.userId ? undefined : eq(pendingDeletion.createdByUserId, opts.userId),
        selectionWhere(pendingDeletion.id, opts?.selection?.pendingDeletionIds),
      ),
      columns: { diagnosisId: true },
      with: {
        diagnosis: true,
      },
    })

    deleted = deleted.filter((c) => c.diagnosis)

    if (deleted.length) {
      const deletedAt = new Date()

      const deletedRows = await executor
        .update(diagnoses)
        .set({ deletedAt, version: sql`${diagnoses.version} + 1` })
        .where(
          inArray(
            diagnoses.diagnosisId,
            deleted.map((c) => c.diagnosisId!),
          ),
        )
        .returning()
      const deletedById = new Map(deletedRows.map((row) => [row.diagnosisId, row]))

      const historyPayload = deleted.map((c) => ({
        version:
          deletedById.get(c.diagnosisId!)?.version ?? getPublishedEntityVersion({ currentVersion: c.diagnosis!.version, isCreate: false }),
        diagnosisId: c.diagnosisId!,
        scriptId: c.diagnosis!.scriptId,
        changes: {
          action: "delete_diagnosis",
          description: "Delete diagnosis",
          oldValues: [{ deletedAt: null }],
          newValues: [{ deletedAt }],
        },
      }))

      await executor.insert(diagnosesHistory).values(historyPayload)

      if (opts?.publisherUserId) {
        for (let index = 0; index < deleted.length; index++) {
          const entry = deleted[index]
          const history = historyPayload[index]
          if (!entry?.diagnosisId) continue

          const { previousSnapshot, fullSnapshot } = buildDeleteChangeSnapshots({
            previousEntity: entry.diagnosis ?? {},
            deletedFields: { deletedAt },
            sanitize: removeHexCharacters,
          })

          changeLogs.push({
            entityId: entry.diagnosisId,
            entityType: "diagnosis",
            action: "delete",
            version: history.version,
            dataVersion: opts.dataVersion,
            changes: history.changes,
            fullSnapshot,
            previousSnapshot,
            baselineSnapshot: previousSnapshot,
            description: history.changes.description,
            userId: opts.publisherUserId,
            scriptId: entry.diagnosis?.scriptId || null,
            diagnosisId: entry.diagnosisId,
            isActive: true,
          })
        }
      }
    }

    await executor
      .delete(pendingDeletion)
      .where(
        and(
          or(isNotNull(pendingDeletion.diagnosisId), isNotNull(pendingDeletion.diagnosisDraftId)),
          !opts?.userId ? undefined : eq(pendingDeletion.createdByUserId, opts.userId),
          selectionWhere(pendingDeletion.id, opts?.selection?.pendingDeletionIds),
        ),
      )

    if (changeLogs.length) {
      const saveResult = await _saveChangeLogs({ data: changeLogs, client: executor })
      if (!saveResult.success) throw new Error(saveResult.errors?.join(", ") || "Failed to save diagnosis changelogs")
    }

    results.success = true
  } catch (e: any) {
    results.success = false
    results.errors = [e.message]
    logger.error("_publishDiagnoses ERROR", e)
  }

  return results
}
