'use client';

import { useEffect, useState } from "react";
import { X } from "lucide-react";

import {
    getLinkableLists,
    getScriptLinkableLists,
    saveLinkedOptionListGroup,
    type LinkableLists,
    type LinkedOptionListsOverview,
    type ScriptLinkableLists,
} from "@/app/actions/linked-option-lists";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LINKED_OPTION_LIST_KIND_LABELS, linkedMemberKey, type LinkedOptionListMember } from "@/lib/linked-option-lists";

type Group = LinkedOptionListsOverview["groups"][number];
type Entry = { member: LinkedOptionListMember; title: string };

const selectClass = "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm";

export function GroupForm({ group, onClose, onSaved }: { group: Group | null; onClose: () => void; onSaved: () => void }) {
    const [name, setName] = useState(group?.name || "");
    const [entries, setEntries] = useState<Entry[]>(() =>
        (group?.lists || []).map((list) => ({ member: list.member, title: list.scriptTitle ? `${list.title} · ${list.scriptTitle}` : list.title })));
    const [linkable, setLinkable] = useState<LinkableLists | null>(null);
    const [scriptId, setScriptId] = useState("");
    const [scriptLists, setScriptLists] = useState<ScriptLinkableLists["lists"]>([]);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    useEffect(() => { getLinkableLists().then(setLinkable); }, []);
    useEffect(() => {
        setScriptLists([]);
        if (scriptId) getScriptLinkableLists(scriptId).then((res) => setScriptLists(res.lists));
    }, [scriptId]);

    const has = (member: LinkedOptionListMember) => entries.some((e) => linkedMemberKey(e.member) === linkedMemberKey(member));
    const add = (entry: Entry) => { if (!has(entry.member)) setEntries((prev) => [...prev, entry]); };
    const scriptTitle = linkable?.scripts.find((s) => s.scriptId === scriptId)?.title;

    const save = async () => {
        setSaving(true);
        setError(null);
        const res = await saveLinkedOptionListGroup({ groupId: group?.groupId, name, members: entries.map((e) => e.member) });
        setSaving(false);
        if (!res.success) return setError(res.errors?.join("\n") || "Could not save");
        onSaved();
    };

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{group ? "Edit linked lists" : "Link lists"}</DialogTitle>
                    <DialogDescription>
                        Choose the lists that must always hold the same options. Each list can be in one group only.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-5">
                    <div className="space-y-2">
                        <Label htmlFor="linked-group-name">Name</Label>
                        <Input id="linked-group-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. HCW cadre" />
                    </div>

                    <div className="space-y-2">
                        <Label>Linked lists ({entries.length})</Label>
                        {!entries.length && <div className="text-sm text-muted-foreground">Add at least two lists below.</div>}
                        {entries.map((entry) => (
                            <div key={linkedMemberKey(entry.member)} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                                <div>
                                    <div>{entry.title}</div>
                                    <div className="text-xs text-muted-foreground">{LINKED_OPTION_LIST_KIND_LABELS[entry.member.kind]}</div>
                                </div>
                                <Button variant="ghost" size="icon" aria-label={`Remove ${entry.title}`}
                                    onClick={() => setEntries((prev) => prev.filter((e) => linkedMemberKey(e.member) !== linkedMemberKey(entry.member)))}>
                                    <X className="h-4 w-4" />
                                </Button>
                            </div>
                        ))}
                    </div>

                    <div className="space-y-2">
                        <Label htmlFor="linked-add-key">Add a data key&apos;s options</Label>
                        <select id="linked-add-key" className={selectClass} value="" disabled={!linkable}
                            onChange={(e) => {
                                const key = linkable?.dataKeys.find((k) => k.uniqueKey === e.target.value);
                                if (key) add({ member: { kind: "data_key", dataKeyId: key.uniqueKey }, title: `${key.name}${key.label && key.label !== key.name ? ` (${key.label})` : ""}` });
                            }}>
                            <option value="">{linkable ? "Choose a data key…" : "Loading…"}</option>
                            {linkable?.dataKeys.map((key) => (
                                <option key={key.uniqueKey} value={key.uniqueKey} disabled={has({ kind: "data_key", dataKeyId: key.uniqueKey })}>
                                    {key.name}{key.label && key.label !== key.name ? ` (${key.label})` : ""} · {key.optionsCount} options
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className="space-y-2">
                        <Label htmlFor="linked-add-script">Add a list from a script</Label>
                        <select id="linked-add-script" className={selectClass} value={scriptId} disabled={!linkable} onChange={(e) => setScriptId(e.target.value)}>
                            <option value="">{linkable ? "Choose a script…" : "Loading…"}</option>
                            {linkable?.scripts.map((script) => <option key={script.scriptId} value={script.scriptId}>{script.title}</option>)}
                        </select>
                        {!!scriptId && (
                            <select aria-label="Choose a list from the script" className={selectClass} value=""
                                onChange={(e) => {
                                    const list = scriptLists.find((l) => linkedMemberKey(l.member) === e.target.value);
                                    if (list) add({ member: list.member, title: `${list.title}${scriptTitle ? ` · ${scriptTitle}` : ""}` });
                                }}>
                                <option value="">{scriptLists.length ? "Choose a list…" : "Loading…"}</option>
                                {scriptLists.map((list) => (
                                    <option key={linkedMemberKey(list.member)} value={linkedMemberKey(list.member)} disabled={has(list.member)}>
                                        {list.title} · {list.optionsCount} options
                                    </option>
                                ))}
                            </select>
                        )}
                    </div>

                    {error && <div className="whitespace-pre-wrap text-sm text-destructive">{error}</div>}
                </div>

                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <Button onClick={save} disabled={saving || !name.trim() || entries.length < 2}>{saving ? "Saving…" : "Save"}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
