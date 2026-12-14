'use server';

// NEOAPP-1606: managing groups of option lists that must stay identical. Seeing them is open to every editor;
// creating, changing and aligning groups needs the same permission as editing data keys (super user).
import { eq } from 'drizzle-orm';

import db from '@/databases/pg/drizzle';
import { linkedOptionLists } from '@/databases/pg/schema';
import { describeWriter, runContentTransaction } from '@/lib/server/content-write-lock';
import logger from '@/lib/logger';
import socket from '@/lib/socket';
import { isAllowed } from './is-allowed';
import { _getDataKeys } from '@/databases/queries/data-keys';
import { _getDiagnoses, _getProblems, _getScreens, _getScripts } from '@/databases/queries/scripts';
import {
    _alignLinkedOptionListGroup,
    _getLinkedOptionListGroups,
    _getLinkedOptionListsStatus,
    _readLinkedList,
    hasLinkedOptionListsTable,
} from '@/databases/mutations/linked-option-lists';
import { linkedMemberKey, parseLinkedMember, type LinkedOptionListMember } from '@/lib/linked-option-lists';
import type { ScriptField, ScriptItem } from '@/types';

async function assertCanManageLinkedLists() {
    const session = await isAllowed();
    if (session.user?.role !== 'super_user') throw new Error('Forbidden: only super users can link option lists');
    return session;
}

const MIGRATION_HINT = 'Linked option lists are not set up on this database yet: run manual_migrations/2026-12-04_add_linked_option_lists.sql.';

export type LinkedOptionListsOverview = {
    ready: boolean;
    canManage: boolean;
    groups: {
        groupId: string;
        name: string;
        matches: boolean;
        lists: {
            member: LinkedOptionListMember;
            memberKey: string;
            title: string;
            scriptTitle?: string;
            missing: boolean;
            options: { uniqueKey: string; label: string }[];
            /** Options the other lists have and this one doesn't. */
            missingOptions: { uniqueKey: string; label: string }[];
            /** CDS lists: options with no conditional expression yet. */
            emptyExpressionOptions: { uniqueKey: string; label: string }[];
        }[];
    }[];
    errors?: string[];
};

export async function getLinkedOptionListsOverview(): Promise<LinkedOptionListsOverview> {
    const result: LinkedOptionListsOverview = { ready: false, canManage: false, groups: [] };
    try {
        const session = await isAllowed();
        result.canManage = session.user?.role === 'super_user';
        result.ready = await hasLinkedOptionListsTable();
        if (!result.ready) return result;

        const status = await _getLinkedOptionListsStatus();
        const allKeys = Array.from(new Set(status.flatMap((s) => s.lists.flatMap((l) => l.options))));
        const keys = allKeys.length ? (await _getDataKeys({ uniqueKeys: allKeys, returnDraftsIfExist: true })).data : [];
        const labelOf = new Map(keys.map((k) => [k.uniqueKey, k.label || k.name]));
        const scriptIds = Array.from(new Set(status.flatMap((s) => s.lists.map((l) => l.scriptId)).filter(Boolean))) as string[];
        const scripts = scriptIds.length ? (await _getScripts({ scriptsIds: scriptIds })).data : [];
        const scriptTitle = new Map(scripts.map((s) => [s.scriptId, s.title]));
        const withLabels = (list: string[] = []) => list.map((uniqueKey) => ({ uniqueKey, label: labelOf.get(uniqueKey) || uniqueKey }));

        result.groups = status.map(({ group, lists, mismatches }) => ({
            groupId: group.groupId,
            name: group.name,
            matches: !mismatches.length,
            lists: lists.map((list) => ({
                member: list.member,
                memberKey: linkedMemberKey(list.member),
                title: list.title,
                scriptTitle: list.scriptId ? scriptTitle.get(list.scriptId) : undefined,
                missing: !!list.missing,
                options: withLabels(list.options),
                missingOptions: withLabels(mismatches.find((m) => linkedMemberKey(m.member) === linkedMemberKey(list.member))?.missingOptions),
                emptyExpressionOptions: withLabels(list.emptyExpressionOptions),
            })),
        }));
    } catch (e: any) {
        logger.error('getLinkedOptionListsOverview ERROR', e.message);
        result.errors = [e.message];
    }
    return result;
}

export type LinkableLists = {
    dataKeys: { uniqueKey: string; name: string; label: string; optionsCount: number }[];
    scripts: { scriptId: string; title: string }[];
};

/** What can be linked: data keys that have options, and the scripts (pick one to see its lists). */
export async function getLinkableLists(): Promise<LinkableLists & { errors?: string[] }> {
    try {
        await isAllowed();
        const [keys, scripts] = await Promise.all([
            _getDataKeys({ returnDraftsIfExist: true }),
            _getScripts({ returnDraftsIfExist: true }),
        ]);
        return {
            dataKeys: keys.data
                .filter((k) => Array.isArray(k.options) && k.options.length)
                .map((k) => ({ uniqueKey: k.uniqueKey, name: k.name, label: k.label, optionsCount: (k.options as string[]).length }))
                .sort((a, b) => a.name.localeCompare(b.name)),
            scripts: scripts.data.map((s) => ({ scriptId: s.scriptId, title: s.title })).sort((a, b) => a.title.localeCompare(b.title)),
        };
    } catch (e: any) {
        logger.error('getLinkableLists ERROR', e.message);
        return { dataKeys: [], scripts: [], errors: [e.message] };
    }
}

export type ScriptLinkableLists = {
    lists: { member: LinkedOptionListMember; title: string; optionsCount: number }[];
    errors?: string[];
};

/** The lists of one script that can be linked: its CDS lists and every screen or form field with items. */
export async function getScriptLinkableLists(scriptId: string): Promise<ScriptLinkableLists> {
    try {
        await isAllowed();
        const [screens, diagnoses, problems] = await Promise.all([
            _getScreens({ scriptsIds: [scriptId] }),
            _getDiagnoses({ scriptsIds: [scriptId] }),
            _getProblems({ scriptsIds: [scriptId] }),
        ]);
        const lists: ScriptLinkableLists['lists'] = [
            { member: { kind: 'cds_diagnoses', scriptId }, title: 'CDS-suggested diagnoses', optionsCount: diagnoses.data.filter((d) => !d.isDeleted).length },
            { member: { kind: 'cds_problems', scriptId }, title: 'CDS-suggested problems', optionsCount: problems.data.filter((p) => !p.isDeleted).length },
        ];
        for (const screen of screens.data.filter((s) => !s.isDeleted).sort((a, b) => a.position - b.position)) {
            const title = screen.title || screen.sectionTitle || 'Untitled screen';
            const items = (screen.items || []) as ScriptItem[];
            if (items.length) lists.push({ member: { kind: 'screen_items', screenId: screen.screenId }, title: `${title} (screen items)`, optionsCount: items.length });
            for (const field of (screen.fields || []) as ScriptField[]) {
                if (field.keyId && (field.items || []).length) {
                    lists.push({
                        member: { kind: 'field_items', screenId: screen.screenId, fieldKeyId: field.keyId },
                        title: `${title}: ${field.label || field.key}`,
                        optionsCount: (field.items || []).length,
                    });
                }
            }
        }
        return { lists };
    } catch (e: any) {
        logger.error('getScriptLinkableLists ERROR', e.message);
        return { lists: [], errors: [e.message] };
    }
}

function notifyChanged() {
    socket.emit('data_changed', 'linked_option_lists');
}

/** Creates a group (no groupId) or replaces a group's name and members. A list can be in one group only. */
export async function saveLinkedOptionListGroup(params: {
    groupId?: string;
    name: string;
    members: unknown[];
}): Promise<{ success: boolean; groupId?: string; errors?: string[] }> {
    try {
        const session = await assertCanManageLinkedLists();
        if (!(await hasLinkedOptionListsTable())) throw new Error(MIGRATION_HINT);

        const name = `${params.name || ''}`.trim();
        if (!name) throw new Error('Give the group a name');

        const members: LinkedOptionListMember[] = [];
        for (const raw of params.members || []) {
            const member = parseLinkedMember(raw);
            if (!member) throw new Error('One of the lists is not recognised');
            if (!members.some((m) => linkedMemberKey(m) === linkedMemberKey(member))) members.push(member);
        }
        if (members.length < 2) throw new Error('Link at least two lists');
        for (const member of members) {
            const details = await _readLinkedList(member);
            if (details.missing) throw new Error(`"${details.title}" no longer exists`);
        }

        const groups = await _getLinkedOptionListGroups();
        for (const member of members) {
            const other = groups.find((g) => g.groupId !== params.groupId && g.members.some((m) => linkedMemberKey(m) === linkedMemberKey(member)));
            if (other) throw new Error(`"${(await _readLinkedList(member)).title}" is already linked in "${other.name}". A list can only be in one group.`);
        }

        let groupId = params.groupId;
        if (groupId) {
            const updated = await db.update(linkedOptionLists).set({ name, members }).where(eq(linkedOptionLists.groupId, groupId)).returning();
            if (!updated.length) throw new Error('This group no longer exists');
        } else {
            const [created] = await db.insert(linkedOptionLists).values({ name, members, createdByUserId: session.user?.userId }).returning();
            groupId = created.groupId;
        }
        notifyChanged();
        return { success: true, groupId };
    } catch (e: any) {
        logger.error('saveLinkedOptionListGroup ERROR', e.message);
        return { success: false, errors: [e.message] };
    }
}

export async function deleteLinkedOptionListGroup(groupId: string): Promise<{ success: boolean; errors?: string[] }> {
    try {
        await assertCanManageLinkedLists();
        await db.delete(linkedOptionLists).where(eq(linkedOptionLists.groupId, groupId));
        notifyChanged();
        return { success: true };
    } catch (e: any) {
        logger.error('deleteLinkedOptionListGroup ERROR', e.message);
        return { success: false, errors: [e.message] };
    }
}

/** Makes every list in the group match one of them, as drafts. */
export async function alignLinkedOptionListGroup(params: {
    groupId: string;
    source: unknown;
}): Promise<{ success: boolean; updated?: number; warnings?: string[]; errors?: string[] }> {
    try {
        const session = await assertCanManageLinkedLists();
        const source = parseLinkedMember(params.source);
        if (!source) throw new Error('Choose the list the others should match');
        const userId = session.user?.userId;
        const res = await runContentTransaction(
            { label: await describeWriter('making linked option lists match', userId) },
            (tx) => _alignLinkedOptionListGroup({ groupId: params.groupId, source, userId, client: tx }),
        );
        socket.emit('data_changed', 'save_screens');
        return { success: true, ...res };
    } catch (e: any) {
        logger.error('alignLinkedOptionListGroup ERROR', e.message);
        return { success: false, errors: [e.message] };
    }
}

export type LinkedListNotice = {
    groupId: string;
    groupName: string;
    /** The other lists this one is linked with. */
    others: string[];
    missingOptions: string[];
    emptyExpressionOptions: string[];
};

/**
 * What an editor of one list needs to know: that it is linked (so changes spread), whether it is missing
 * options the others have, and (CDS lists) which rows still have no expression. Null when not linked.
 */
export async function getLinkedListNotices(members: unknown[]): Promise<Record<string, LinkedListNotice>> {
    const notices: Record<string, LinkedListNotice> = {};
    try {
        await isAllowed();
        if (!(await hasLinkedOptionListsTable())) return notices;
        const wanted = new Set((members || []).map(parseLinkedMember).filter(Boolean).map((m) => linkedMemberKey(m!)));
        if (!wanted.size) return notices;

        const groups = (await _getLinkedOptionListGroups()).filter((g) => g.members.some((m) => wanted.has(linkedMemberKey(m))));
        if (!groups.length) return notices;
        // only the groups these lists are in: reading every list of every group for one notice is wasted work
        const status = await _getLinkedOptionListsStatus(undefined, groups.map((g) => g.groupId));
        const allKeys = Array.from(new Set(status.flatMap((s) => s.lists.flatMap((l) => l.options))));
        const keys = allKeys.length ? (await _getDataKeys({ uniqueKeys: allKeys, returnDraftsIfExist: true })).data : [];
        const labelOf = new Map(keys.map((k) => [k.uniqueKey, k.label || k.name]));
        const labels = (list: string[] = []) => list.map((key) => labelOf.get(key) || key);

        for (const { group, lists, mismatches } of status) {
            for (const list of lists) {
                const key = linkedMemberKey(list.member);
                if (!wanted.has(key)) continue;
                notices[key] = {
                    groupId: group.groupId,
                    groupName: group.name,
                    others: lists.filter((l) => linkedMemberKey(l.member) !== key).map((l) => l.title),
                    missingOptions: labels(mismatches.find((m) => linkedMemberKey(m.member) === key)?.missingOptions),
                    emptyExpressionOptions: labels(list.emptyExpressionOptions),
                };
            }
        }
    } catch (e: any) {
        logger.error('getLinkedListNotices ERROR', e.message);
    }
    return notices;
}
