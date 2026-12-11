import { isNull } from "drizzle-orm";

import db from "@/databases/pg/drizzle";
import type { DbOrTransaction } from "@/databases/pg/db-client";
import { scripts as scriptsTable, scriptsDrafts } from "@/databases/pg/schema";
import { _getDataKeys } from "@/databases/queries/data-keys";
import { _saveScripts } from "@/databases/mutations/scripts";
import {
    collectNuidSearchPublishErrors,
    relinkNuidSearchFields,
    type NuidLibraryKeyFull,
    type NuidRelinkChange,
    type NuidRelinkUnresolved,
} from "@/lib/nuid-search/fields";
import { indexDataKeysById } from "@/lib/nuid-search/resolve";
import type { ScriptField } from "@/types";

/**
 * NUID Search fields with no key of this library (no id, or an id from another editor that an older
 * import kept), and the library key each can safely be linked to: the one key with the field's name
 * and kind. Used by the publish check (to offer the fix) and the relink action (to make it).
 */

export type NuidRelinkScript = {
    scriptId: string;
    title: string;
    /** Has a draft (of `draftOwnerId`); otherwise the published script, which the relink drafts. */
    isDraft: boolean;
    draftOwnerId: string | null;
    nuidSearchEnabled: boolean;
    relinked: NuidRelinkChange[];
    unresolved: NuidRelinkUnresolved[];
    /** The fields after the relink. */
    fields: ScriptField[];
};

export type NuidRelinkPlan = {
    scripts: NuidRelinkScript[];
    /** Scripts left alone because another user has unpublished changes in them. */
    othersDrafts: { scriptId: string; title: string; relinkable: number }[];
};

export type NuidRelinkScope = {
    /** Drafts of this user only; null for every user's drafts (an admin publishing everything). */
    draftsOf: string | null;
    /** Also published scripts without a draft (they become drafts of `actingUserId` when relinked). */
    includePublished: boolean;
    /** Who the relink is for: another user's draft is never written. */
    actingUserId: string | null;
    /** Only these scripts. */
    scriptIds?: string[];
};

export async function planNuidSearchRelinks(scope: NuidRelinkScope, client?: DbOrTransaction): Promise<NuidRelinkPlan> {
    const executor = client || db;
    const [draftRows, publishedRows, library] = await Promise.all([
        executor
            .select({
                scriptId: scriptsDrafts.scriptId,
                scriptDraftId: scriptsDrafts.scriptDraftId,
                createdByUserId: scriptsDrafts.createdByUserId,
                data: scriptsDrafts.data,
            })
            .from(scriptsDrafts),
        scope.includePublished
            ? executor
                .select({
                    scriptId: scriptsTable.scriptId,
                    title: scriptsTable.title,
                    nuidSearchEnabled: scriptsTable.nuidSearchEnabled,
                    nuidSearchFields: scriptsTable.nuidSearchFields,
                })
                .from(scriptsTable)
                .where(isNull(scriptsTable.deletedAt))
            : Promise.resolve([]),
        _getDataKeys({ returnDraftsIfExist: true, client: executor }),
    ]);
    if (library.errors?.length) throw new Error(library.errors.join(", "));

    const index = indexDataKeysById((library.data || []) as any);
    const getLibraryKey = (id: string) => index.get(id) as NuidLibraryKeyFull | undefined;
    const candidates = (library.data || []) as NuidLibraryKeyFull[];
    const only = scope.scriptIds?.length ? new Set(scope.scriptIds) : null;

    type Source = Omit<NuidRelinkScript, "relinked" | "unresolved" | "fields"> & { current: ScriptField[] };
    const sources: Source[] = [];
    const drafted = new Set<string>();
    draftRows.forEach(row => {
        const id = `${row.scriptDraftId || row.scriptId || ""}`;
        if (!id) return;
        drafted.add(id);
        if (row.scriptId) drafted.add(`${row.scriptId}`);
        if (row.data?.archived) return; // the publish ignores archived scripts too
        sources.push({
            scriptId: id,
            title: `${row.data?.title || id}`,
            isDraft: true,
            draftOwnerId: row.createdByUserId || null,
            nuidSearchEnabled: !!row.data?.nuidSearchEnabled,
            current: (row.data?.nuidSearchFields || []) as ScriptField[],
        });
    });
    publishedRows.forEach(row => {
        if (drafted.has(row.scriptId)) return;
        sources.push({
            scriptId: row.scriptId,
            title: `${row.title || row.scriptId}`,
            isDraft: false,
            draftOwnerId: null,
            nuidSearchEnabled: !!row.nuidSearchEnabled,
            current: (row.nuidSearchFields || []) as ScriptField[],
        });
    });

    const plan: NuidRelinkPlan = { scripts: [], othersDrafts: [] };
    for (const source of sources) {
        if (only && !only.has(source.scriptId)) continue;
        if (!source.current.length) continue;
        // NUID Search off: the app ignores its fields and the publish does not check them, so neither
        // does this (a draft is not changed for them, nor listed as needing the user)
        if (!source.nuidSearchEnabled) continue;
        const { current, ...script } = source;
        const res = relinkNuidSearchFields(current, { getLibraryKey, candidates });
        if (!res.relinked.length && !res.unresolved.length) continue;

        const inScope = !source.isDraft || scope.draftsOf === null || source.draftOwnerId === scope.draftsOf;
        if (!inScope) continue;
        // another user's draft is theirs to change
        if (source.isDraft && scope.actingUserId && source.draftOwnerId && source.draftOwnerId !== scope.actingUserId) {
            if (res.relinked.length) plan.othersDrafts.push({ scriptId: source.scriptId, title: source.title, relinkable: res.relinked.length });
            continue;
        }
        plan.scripts.push({ ...script, relinked: res.relinked, unresolved: res.unresolved, fields: res.fields as ScriptField[] });
    }
    plan.scripts.sort((a, b) => Number(b.isDraft) - Number(a.isDraft) || a.title.localeCompare(b.title));
    return plan;
}

/** What the publish says about a plan: how many fields it can link for the user, and where. */
export function summariseNuidRelinkPlan(plan: NuidRelinkPlan) {
    const relinkable = plan.scripts.reduce((sum, s) => sum + s.relinked.length, 0);
    const unresolved = plan.scripts.reduce((sum, s) => sum + s.unresolved.length, 0);
    return { relinkable, unresolved, scripts: plan.scripts.filter(s => s.relinked.length).length };
}

/**
 * Links the plan's fields and saves each script it changes as a draft (of `userId`), in the caller's
 * transaction. Returns what was linked, and the NUID Search errors the changed scripts still have.
 */
export async function applyNuidSearchRelinks({
    scope,
    userId,
    client,
}: {
    scope: NuidRelinkScope;
    userId: string;
    client: DbOrTransaction;
}) {
    const plan = await planNuidSearchRelinks({ ...scope, actingUserId: userId }, client);
    const toSave = plan.scripts.filter(s => s.relinked.length);
    if (toSave.length) {
        const saved = await _saveScripts({
            data: toSave.map(s => ({ scriptId: s.scriptId, nuidSearchFields: s.fields })) as any,
            userId,
            broadcastAction: false,
            draftOrigin: "other",
            client,
        });
        if (saved.errors?.length) throw new Error(saved.errors.join(", "));
    }

    // what is still wrong with the scripts it changed (another problem, or a field it could not match)
    const library = await _getDataKeys({ returnDraftsIfExist: true, client });
    if (library.errors?.length) throw new Error(library.errors.join(", "));
    const index = indexDataKeysById((library.data || []) as any);
    const remaining = collectNuidSearchPublishErrors(
        toSave.map(s => ({ title: s.title, nuidSearchEnabled: s.nuidSearchEnabled, nuidSearchFields: s.fields })),
        { getLibraryKey: (id) => index.get(id) as NuidLibraryKeyFull | undefined },
    );

    return {
        scripts: toSave.map(s => ({ scriptId: s.scriptId, title: s.title, relinked: s.relinked, wasDraft: s.isDraft })),
        relinked: toSave.reduce((sum, s) => sum + s.relinked.length, 0),
        unresolved: plan.scripts.flatMap(s => s.unresolved.map(u => ({ scriptId: s.scriptId, title: s.title, ...u }))),
        othersDrafts: plan.othersDrafts,
        remainingErrors: remaining,
    };
}
