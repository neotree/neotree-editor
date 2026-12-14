import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm"
import { selectionWhere, type DraftSelection } from "@/lib/draft-selection"

import { _saveChangeLogs, type SaveChangeLogData } from "@/databases/mutations/changelogs/_save-change-log"
import logger from "@/lib/logger"
import db from "@/databases/pg/drizzle"
import type { DbOrTransaction } from "@/databases/pg/db-client"
import { drugsLibrary, drugsLibraryDrafts, drugsLibraryHistory, pendingDeletion } from "@/databases/pg/schema"
import { _saveDrugsLibraryItemsHistory } from "./_drugs-library-history"
import { v4 } from "uuid"
import { removeHexCharacters } from "@/databases/utils"
import { getPublishedEntityVersion } from "@/lib/changelog-rollback"

export async function _publishDrugsLibraryItems(opts?: {
  broadcastAction?: boolean
  userId?: string | null
  publisherUserId?: string | null
  dataVersion?: number
  client?: DbOrTransaction
  /** Only these drafts / queued deletions; omitted = everything in scope. */
  selection?: DraftSelection
}): Promise<{ success: boolean; errors?: string[] }> {
  const results: { success: boolean; errors?: string[] } = { success: false }
  const changeLogs: SaveChangeLogData[] = []

  if (!opts?.client || !Number.isFinite(opts?.dataVersion)) {
    return { success: false, errors: ["Drugs library publish must run inside a release transaction with a valid dataVersion"] }
  }

  try {
    const executor = opts.client
    let deleted = await executor.query.pendingDeletion.findMany({
      where: and(
        isNotNull(pendingDeletion.drugsLibraryItemId),
        !opts?.userId ? undefined : eq(pendingDeletion.createdByUserId, opts.userId),
        selectionWhere(pendingDeletion.id, opts?.selection?.pendingDeletionIds),
      ),
      columns: { drugsLibraryItemId: true },
      with: {
        drugsLibraryItem: true,
      },
    })

    deleted = deleted.filter((c) => c.drugsLibraryItem)

    if (deleted.length) {
      const deletedAt = new Date()

      const deletedRows = await executor
        .update(drugsLibrary)
        .set({
          deletedAt,
          key: sql`CONCAT(${drugsLibrary.key}, '_', ${drugsLibrary.itemId})`, // make the unique key available for use
          version: sql`${drugsLibrary.version} + 1`,
        })
        .where(
          inArray(
            drugsLibrary.itemId,
            deleted.map((c) => c.drugsLibraryItemId!),
          ),
        )
        .returning()
      const deletedById = new Map(deletedRows.map((row) => [row.itemId, row]))

      const historyPayload = deleted.map((c) => ({
        version:
          deletedById.get(c.drugsLibraryItemId!)?.version ??
          getPublishedEntityVersion({ currentVersion: c.drugsLibraryItem!.version, isCreate: false }),
        itemId: c.drugsLibraryItemId!,
        changes: {
          action: "delete_drugs_library_item",
          description: "Delete drugs library item",
          oldValues: [{ deletedAt: null, key: c.drugsLibraryItem!.key }],
          newValues: [{ deletedAt, key: `${c.drugsLibraryItem!.key}_${c.drugsLibraryItemId}` }],
        },
      }))

      await executor.insert(drugsLibraryHistory).values(historyPayload)

      if (opts?.publisherUserId) {
        for (let index = 0; index < deleted.length; index++) {
          const entry = deleted[index]
          const history = historyPayload[index]
          if (!entry?.drugsLibraryItemId) continue

          const snapshot = removeHexCharacters({
            ...(entry.drugsLibraryItem ?? {}),
            deletedAt,
            key: `${entry.drugsLibraryItem?.key ?? ""}_${entry.drugsLibraryItemId}`,
          })

          changeLogs.push({
            entityId: entry.drugsLibraryItemId,
            entityType: "drugs_library",
            action: "delete",
            version: history.version,
            dataVersion: opts.dataVersion,
            changes: history.changes,
            fullSnapshot: snapshot,
            previousSnapshot: removeHexCharacters(entry.drugsLibraryItem ?? {}),
            baselineSnapshot: removeHexCharacters(entry.drugsLibraryItem ?? {}),
            description: history.changes.description,
            userId: opts.publisherUserId,
            drugsLibraryItemId: entry.drugsLibraryItemId,
            isActive: true,
          })
        }
      }
    }

    await executor
      .delete(pendingDeletion)
      .where(
        and(
          or(isNotNull(pendingDeletion.drugsLibraryItemId), isNotNull(pendingDeletion.drugsLibraryItemDraftId)),
          !opts?.userId ? undefined : eq(pendingDeletion.createdByUserId, opts.userId),
          selectionWhere(pendingDeletion.id, opts?.selection?.pendingDeletionIds),
        ),
      )

    let updates: (typeof drugsLibraryDrafts.$inferSelect)[] = []
    let inserts: (typeof drugsLibraryDrafts.$inferSelect)[] = []

    const res = await executor.query.drugsLibraryDrafts.findMany({
      where: and(!opts?.userId ? undefined : eq(drugsLibraryDrafts.createdByUserId, opts?.userId), selectionWhere(drugsLibraryDrafts.itemDraftId, opts?.selection?.drugsLibraryDraftIds)),
    })

    updates = res.filter((s) => s.itemId)
    inserts = res.filter((s) => !s.itemId)

    if (updates.length) {
      let dataBefore: (typeof drugsLibrary.$inferSelect)[] = []
      const persistedUpdates: typeof drugsLibraryDrafts.$inferSelect[] = []
      if (updates.filter((c) => c.itemId).length) {
        dataBefore = await executor.query.drugsLibrary.findMany({
          where: inArray(
            drugsLibrary.itemId,
            updates.filter((c) => c.itemId).map((c) => c.itemId!),
          ),
        })
      }

      for (const { itemId: _itemId, data: c } of updates) {
        const itemId = _itemId!
        const sourceDraft = updates.find((draft) => draft.itemId === itemId)

        const { itemId: __itemId, id, createdAt, updatedAt, deletedAt, ...payload } = c

        const nextData = {
          ...payload,
          publishDate: new Date(),
          version: sql`${drugsLibrary.version} + 1`,
        }

        const [persisted] = await executor.update(drugsLibrary).set(nextData).where(eq(drugsLibrary.itemId, itemId)).returning()
        if (persisted && sourceDraft) persistedUpdates.push({ ...sourceDraft, data: persisted })
      }

      const updateChangeLogs = await _saveDrugsLibraryItemsHistory({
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
      let dataBefore: (typeof drugsLibrary.$inferSelect)[] = []
      const persistedInserts: typeof drugsLibraryDrafts.$inferSelect[] = []
      if (inserts.filter((c) => c.itemId).length) {
        dataBefore = await executor.query.drugsLibrary.findMany({
          where: inArray(
            drugsLibrary.itemId,
            inserts.filter((c) => c.itemId).map((c) => c.itemId!),
          ),
        })
      }

      for (const { id, data } of inserts) {
        const itemId = data.itemId || v4()
        const { id: _id, ...payload } = {
          ...data,
          itemId,
          version: getPublishedEntityVersion({ currentVersion: data.version, isCreate: true }),
        }

        inserts = inserts.map((d) => {
          if (d.id === id) d.data.itemId = itemId
          return d
        })

        const [persisted] = await executor.insert(drugsLibrary).values(payload).returning()
        const sourceDraft = inserts.find((draft) => draft.id === id)
        if (persisted && sourceDraft) persistedInserts.push({ ...sourceDraft, data: persisted })
      }

      const insertChangeLogs = await _saveDrugsLibraryItemsHistory({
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

    await executor
      .delete(drugsLibraryDrafts)
      .where(and(!opts?.userId ? undefined : eq(drugsLibraryDrafts.createdByUserId, opts.userId), selectionWhere(drugsLibraryDrafts.itemDraftId, opts?.selection?.drugsLibraryDraftIds)))

    if (changeLogs.length) {
      const saveResult = await _saveChangeLogs({ data: changeLogs, client: executor })
      if (!saveResult.success) throw new Error(saveResult.errors?.join(", ") || "Failed to save drugs library changelogs")
    }

    results.success = true
  } catch (e: any) {
    results.success = false
    results.errors = [e.message]
    logger.error("_publishDrugsLibraryItems ERROR", e.message)
  }

  return results
}
