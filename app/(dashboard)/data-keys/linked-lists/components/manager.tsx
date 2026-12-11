'use client';

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Link2, Pencil, Plus, Trash2 } from "lucide-react";

import {
    alignLinkedOptionListGroup,
    deleteLinkedOptionListGroup,
    type LinkedOptionListsOverview,
} from "@/app/actions/linked-option-lists";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useAlertModal } from "@/hooks/use-alert-modal";
import { useConfirmModal } from "@/hooks/use-confirm-modal";
import { LINKED_OPTION_LIST_KIND_LABELS } from "@/lib/linked-option-lists";
import { GroupForm } from "./group-form";

type Group = LinkedOptionListsOverview["groups"][number];

export function LinkedListsManager({ overview }: { overview: LinkedOptionListsOverview }) {
    const router = useRouter();
    const { alert } = useAlertModal();
    const { confirm } = useConfirmModal();
    const [editing, setEditing] = useState<Group | "new" | null>(null);
    const { canManage } = overview;

    const remove = (group: Group) => confirm(async () => {
        const res = await deleteLinkedOptionListGroup(group.groupId);
        if (!res.success) return alert({ title: "Error", message: res.errors?.join("\n") || "Could not delete the group", variant: "error" });
        router.refresh();
    }, {
        title: "Unlink these lists",
        message: `Stop keeping the lists in "${group.name}" in sync? The lists themselves are not changed.`,
        positiveLabel: "Unlink",
        danger: true,
    });

    const align = (group: Group, list: Group["lists"][number]) => confirm(async () => {
        const res = await alignLinkedOptionListGroup({ groupId: group.groupId, source: list.member });
        if (!res.success) return alert({ title: "Error", message: res.errors?.join("\n") || "Could not update the lists", variant: "error" });
        alert({
            title: res.warnings?.length ? "Updated with warnings" : "Lists updated",
            message: [
                `${res.updated || 0} list${res.updated === 1 ? "" : "s"} now match "${list.title}". The changes are drafts: review them on Pending changes and publish.`,
                ...(res.warnings || []),
            ].join("<br /><br />"),
            variant: res.warnings?.length ? "info" : "success",
        });
        router.refresh();
    }, {
        title: "Make all lists match",
        message: `Every other list in "${group.name}" will get exactly the options of "${list.title}": missing ones are added, extra ones removed. New CDS rows get no expression until you write one.`,
        positiveLabel: "Make them match",
    });

    if (!overview.ready) {
        return (
            <Card>
                <CardContent className="p-6 text-sm">
                    Linked option lists are not set up on this database yet. Run
                    <code className="mx-1">manual_migrations/2026-12-04_add_linked_option_lists.sql</code>
                    and reload this page.
                </CardContent>
            </Card>
        );
    }

    return (
        <div className="space-y-6 mb-20">
            <Card>
                <CardHeader>
                    <CardTitle>Keep option lists identical</CardTitle>
                    <CardDescription>
                        Link lists that must always hold the same options, even though they use different data keys: for example
                        Cadre and CadreDis, or a script&apos;s CDS-suggested diagnoses and its diagnosis screen. Adding or removing an
                        option in one list then adds or removes it in the others, as drafts you review on Pending changes. CDS-suggested
                        rows keep their own conditional expression; a row added this way has none until you write one.
                    </CardDescription>
                </CardHeader>
                {canManage && (
                    <CardContent>
                        <Button onClick={() => setEditing("new")}><Plus className="mr-2 h-4 w-4" /> Link lists</Button>
                    </CardContent>
                )}
            </Card>

            {overview.errors?.length ? <div className="text-sm text-destructive">{overview.errors.join(", ")}</div> : null}

            {!overview.groups.length && (
                <div className="text-sm text-muted-foreground">No lists are linked yet.</div>
            )}

            {overview.groups.map((group) => (
                <Card key={group.groupId}>
                    <CardHeader className="flex flex-row items-start justify-between gap-4">
                        <div className="space-y-1">
                            <CardTitle className="flex items-center gap-2">
                                <Link2 className="h-4 w-4" /> {group.name}
                            </CardTitle>
                            <div>
                                {group.matches
                                    ? <Badge variant="secondary">All lists match</Badge>
                                    : <Badge variant="destructive">Lists don&apos;t match</Badge>}
                            </div>
                        </div>
                        {canManage && (
                            <div className="flex gap-2">
                                <Button variant="outline" size="sm" onClick={() => setEditing(group)}><Pencil className="mr-1 h-3 w-3" /> Edit</Button>
                                <Button variant="outline" size="sm" onClick={() => remove(group)}><Trash2 className="mr-1 h-3 w-3" /> Unlink</Button>
                            </div>
                        )}
                    </CardHeader>
                    <CardContent className="space-y-3">
                        {group.lists.map((list) => (
                            <div key={list.memberKey} className="rounded-md border p-3 text-sm">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <div className="font-medium">{list.title}</div>
                                        <div className="text-xs text-muted-foreground">
                                            {LINKED_OPTION_LIST_KIND_LABELS[list.member.kind]}
                                            {list.scriptTitle ? ` · ${list.scriptTitle}` : ""}
                                            {` · ${list.options.length} option${list.options.length === 1 ? "" : "s"}`}
                                        </div>
                                    </div>
                                    {canManage && !group.matches && !list.missing && (
                                        <Button variant="ghost" size="sm" onClick={() => align(group, list)}>Make all match this list</Button>
                                    )}
                                </div>
                                {list.missing && <div className="mt-2 text-destructive">This list no longer exists. Remove it from the group.</div>}
                                {!!list.missingOptions.length && (
                                    <div className="mt-2 text-destructive">
                                        Missing: {list.missingOptions.map((o) => o.label).join(", ")}
                                    </div>
                                )}
                                {!!list.emptyExpressionOptions.length && (
                                    <div className="mt-2 text-amber-700 dark:text-amber-400">
                                        No conditional expression yet (never suggested): {list.emptyExpressionOptions.map((o) => o.label).join(", ")}
                                    </div>
                                )}
                            </div>
                        ))}
                    </CardContent>
                </Card>
            ))}

            {editing && (
                <GroupForm
                    group={editing === "new" ? null : editing}
                    onClose={() => setEditing(null)}
                    onSaved={() => { setEditing(null); router.refresh(); }}
                />
            )}
        </div>
    );
}
