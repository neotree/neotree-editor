"use server"

import logger from "@/lib/logger"
import socket from "@/lib/socket"
import { isAllowed } from "./is-allowed"
import { describeWriter, runContentTransaction } from "@/lib/server/content-write-lock"
import { assertContentEditable } from "@/lib/server/content-sync"
import { describeError } from "@/lib/server/db-errors"
import { applyNuidSearchRelinks, planNuidSearchRelinks } from "@/lib/server/nuid-relink"

export type RelinkNuidSearchFieldsResult = Awaited<ReturnType<typeof applyNuidSearchRelinks>> & {
    success: boolean
    errors?: string[]
}

/**
 * Links NUID Search fields that have no key of this library (no id, or another editor's id) to the
 * one library key with their name and kind, and saves the scripts as drafts. Never guesses: a field
 * with no such key, or more than one, is left for the author.
 *
 * `scope` is the publish scope: 0 your drafts, 1 everyone's (admins). `includePublished` also fixes
 * published scripts with NUID Search on that have the same problem (they become your drafts).
 */
export async function relinkNuidSearchFields({
    scope = 0,
    includePublished = false,
}: {
    scope?: number
    includePublished?: boolean
} = {}): Promise<RelinkNuidSearchFieldsResult> {
    const empty = { scripts: [], relinked: 0, unresolved: [], othersDrafts: [], remainingErrors: [] }
    try {
        const session = await isAllowed(["update_scripts"])
        const userId = session.user?.userId
        if (!userId) throw new Error("Relinking needs a signed-in user")
        if (scope === 1 && !["admin", "super_user"].includes(session.user?.role || "")) {
            throw new Error("Only admins can change drafts belonging to other users")
        }
        const relinkScope = {
            draftsOf: scope === 1 ? null : userId,
            includePublished: !!includePublished,
            actingUserId: userId,
        }

        // locked content (a sync target) is refused before anything is written
        const plan = await planNuidSearchRelinks(relinkScope)
        const scriptIds = plan.scripts.filter((s) => s.relinked.length).map((s) => s.scriptId)
        if (!scriptIds.length) return { success: true, ...empty, unresolved: plan.scripts.flatMap((s) => s.unresolved.map((u) => ({ scriptId: s.scriptId, title: s.title, ...u }))), othersDrafts: plan.othersDrafts }
        await assertContentEditable({ area: "scripts", scriptIds, userRole: session.user?.role, viaApiKey: session.viaApiKey })

        const res = await runContentTransaction(
            { label: await describeWriter("a NUID Search relink", userId) },
            (tx) => applyNuidSearchRelinks({ scope: { ...relinkScope, scriptIds }, userId, client: tx }),
        )
        if (res.relinked) socket.emit("data_changed", "relink_nuid_search_fields")
        logger.log("relinkNuidSearchFields", JSON.stringify({ userId, scope, includePublished, relinked: res.relinked, scripts: res.scripts.length }))
        return { success: true, ...res }
    } catch (e: any) {
        logger.error("relinkNuidSearchFields ERROR", e.message)
        return { success: false, errors: [describeError(e)], ...empty }
    }
}
