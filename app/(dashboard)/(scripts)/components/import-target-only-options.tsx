'use client';

import { useMemo, useState } from "react";
import { ListX, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CHANGELOG_ACTION_BADGE_CLASSES, CHANGELOG_DEFAULT_ACTION_BADGE_CLASS } from "@/lib/changelog-utils";
import { cn } from "@/lib/utils";
import type { ScriptImportTargetOnlyOption } from "@/lib/script-import-preview";

const SEARCH_FROM = 10;

/**
 * Options suggested for removal: the source knows them, or its question has one with the same label.
 * Never one that a condition of the script still uses: removing it would leave that condition invalid.
 */
export function suggestedTargetOnlyRemovals(items: ScriptImportTargetOnlyOption[]) {
    return items.filter(i => (i.knownOnSource || !!i.sameLabelOnSource) && !i.usedBy?.length).map(i => i.id);
}

const USED_BY_SHOWN = 3;

/** The conditions that compare the question against this option. */
function UsedBy({ item, removing }: { item: ScriptImportTargetOnlyOption; removing: boolean }) {
    const usedBy = item.usedBy || [];
    if (!usedBy.length) return null;
    return (
        <div className="mt-1 flex flex-col gap-y-0.5">
            <Badge variant="outline" className={cn("w-fit whitespace-nowrap font-normal", removing ? CHANGELOG_ACTION_BADGE_CLASSES.delete : CHANGELOG_DEFAULT_ACTION_BADGE_CLASS)}>
                Used by {usedBy.length === 1 ? 'a condition' : `${usedBy.length} conditions`}
            </Badge>
            <ul className="text-xs text-muted-foreground">
                {usedBy.slice(0, USED_BY_SHOWN).map(location => <li key={location}>{location}</li>)}
                {usedBy.length > USED_BY_SHOWN && <li>&hellip;and {usedBy.length - USED_BY_SHOWN} more</li>}
            </ul>
            {removing && (
                <span className="text-xs text-destructive">
                    Removing it leaves {usedBy.length === 1 ? 'that condition' : 'those conditions'} invalid until fixed.
                </span>
            )}
        </div>
    );
}

function Reason({ item }: { item: ScriptImportTargetOnlyOption }) {
    if (item.sameLabelOnSource) {
        return (
            <Badge variant="outline" className={cn("whitespace-nowrap font-normal", CHANGELOG_ACTION_BADGE_CLASSES.restore)}>
                Source uses <span className="ml-1 font-mono">{item.sameLabelOnSource}</span>
            </Badge>
        );
    }
    if (item.knownOnSource) {
        return (
            <Badge variant="outline" className={cn("whitespace-nowrap font-normal", CHANGELOG_ACTION_BADGE_CLASSES.restore)}>
                Removed on the source
            </Badge>
        );
    }
    return <Badge variant="outline" className={cn("whitespace-nowrap font-normal", CHANGELOG_DEFAULT_ACTION_BADGE_CLASS)}>Only here</Badge>;
}

/**
 * Options that questions here have and the source's questions do not. An import keeps them unless the
 * person importing removes them; the ones the source most likely removed on purpose are ticked to start.
 */
export function ImportTargetOnlyOptions({
    items,
    value,
    onChange,
    disabled,
}: {
    items: ScriptImportTargetOnlyOption[];
    /** Ids of the options to remove. */
    value: string[];
    onChange: (value: string[]) => void;
    disabled?: boolean;
}) {
    const [search, setSearch] = useState('');
    const removed = useMemo(() => new Set(value), [value]);
    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return !q ? items : items.filter(i => `${i.label} ${i.value} ${i.path}`.toLowerCase().includes(q));
    }, [items, search]);
    const suggested = useMemo(() => suggestedTargetOnlyRemovals(items), [items]);

    if (!items.length) return null;

    const toggle = (id: string) => onChange(removed.has(id) ? value.filter(v => v !== id) : [...value, id]);
    const removedCount = items.filter(i => removed.has(i.id)).length;

    return (
        <div className="flex flex-col gap-y-3 rounded-md border p-4">
            <div className="flex gap-x-3">
                <ListX className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
                <div className="flex flex-col gap-y-1">
                    <div className="font-medium">
                        {items.length === 1 ? '1 option is' : `${items.length} options are`} only on this editor&apos;s questions
                    </div>
                    <p className="text-sm text-muted-foreground">
                        The source&apos;s questions don&apos;t have {items.length === 1 ? 'it' : 'them'}. Ticked options are removed by this import;
                        the others stay. Options the source knows but doesn&apos;t offer on that question, or that it replaced with one of the
                        same label, are ticked to start with, unless a condition of this script still uses them.
                    </p>
                </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
                {items.length >= SEARCH_FROM && (
                    <div className="relative w-full sm:w-56">
                        <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                        <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Find an option" className="h-8 pl-7 text-xs" />
                    </div>
                )}
                <span className="text-muted-foreground">
                    {removedCount ? `${removedCount} of ${items.length} will be removed` : `All ${items.length} stay`}
                </span>
                <div className="flex-1" />
                <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" disabled={disabled || !removedCount}
                    onClick={() => onChange([])}>
                    Keep all
                </Button>
                <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" disabled={disabled || !suggested.length}
                    onClick={() => onChange(suggested)}>
                    Remove suggested
                </Button>
                <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" disabled={disabled || removedCount === items.length}
                    onClick={() => onChange(items.map(i => i.id))}>
                    Remove all
                </Button>
            </div>

            <div className="max-h-80 overflow-y-auto rounded-md border">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="w-28">Remove</TableHead>
                            <TableHead>Option</TableHead>
                            <TableHead>Question</TableHead>
                            <TableHead>Why</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {filtered.map(item => {
                            const remove = removed.has(item.id);
                            const id = `remove-target-only-${item.id}`;
                            return (
                                <TableRow
                                    key={item.id}
                                    data-state={remove ? 'selected' : undefined}
                                    className={cn(!disabled && "cursor-pointer")}
                                    onClick={(e) => {
                                        if (disabled || (e.target as HTMLElement).closest('button,label,a')) return;
                                        toggle(item.id);
                                    }}
                                >
                                    <TableCell>
                                        <div className="flex items-center gap-x-2">
                                            <Checkbox
                                                id={id}
                                                checked={remove}
                                                disabled={disabled}
                                                onCheckedChange={() => toggle(item.id)}
                                                aria-label={`Remove ${item.label || item.value}`}
                                            />
                                            <Label htmlFor={id} secondary className="cursor-pointer text-xs">{remove ? 'Remove' : 'Keep'}</Label>
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <div className="font-medium">{item.label || item.value}</div>
                                        {item.value && item.value !== item.label && (
                                            <div className="font-mono text-xs text-muted-foreground">{item.value}</div>
                                        )}
                                    </TableCell>
                                    <TableCell className="text-xs text-muted-foreground">{item.path}</TableCell>
                                    <TableCell>
                                        <Reason item={item} />
                                        <UsedBy item={item} removing={remove} />
                                    </TableCell>
                                </TableRow>
                            );
                        })}
                        {!filtered.length && (
                            <TableRow>
                                <TableCell colSpan={4} className="py-4 text-center text-xs text-muted-foreground">No option matches &ldquo;{search}&rdquo;.</TableCell>
                            </TableRow>
                        )}
                    </TableBody>
                </Table>
            </div>
        </div>
    );
}
