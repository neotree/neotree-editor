'use client';

import { useMemo, useState } from "react";
import { ArrowRight, RefreshCw, Search, ShieldAlert } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { CHANGELOG_ACTION_BADGE_CLASSES, CHANGELOG_DEFAULT_ACTION_BADGE_CLASS } from "@/lib/changelog-utils";
import { cn } from "@/lib/utils";
import type { ConfidentialityLevel, ScriptImportConfidentiality } from "@/lib/script-import-preview";

const LEVEL: Record<ConfidentialityLevel, { label: string; className: string; description: string }> = {
    confidential: {
        label: 'Confidential',
        className: CHANGELOG_ACTION_BADGE_CLASSES.delete,
        description: 'The value and the label are hidden everywhere the key is used.',
    },
    label_only: {
        label: 'Label only',
        className: CHANGELOG_ACTION_BADGE_CLASSES.restore,
        description: 'The label (e.g. a healthcare worker’s name) is hidden from exports; the value is exported.',
    },
    none: {
        label: 'Not confidential',
        className: CHANGELOG_DEFAULT_ACTION_BADGE_CLASS,
        description: 'Nothing is hidden: the value and the label appear in exports.',
    },
};

const SEARCH_FROM = 8;

/**
 * What publishing does with these drafts: it asks to confirm a key that stops being confidential at all,
 * not a move between the two confidential levels (lib publish rules, databases/mutations/data-keys).
 */
export function publishNote(lowered: Pick<ScriptImportConfidentiality, 'source'>[]) {
    const toNone = lowered.filter(i => i.source === 'none').length;
    if (toNone === lowered.length) return 'It is saved as a draft, and publishing asks to confirm it again.';
    if (!toNone) return 'It is saved as a draft and goes live when published: publishing does not ask again for a key that stays label-only confidential.';
    return 'It is saved as a draft. Publishing asks to confirm again for the keys that stop being confidential at all, not for those that stay label-only confidential.';
}

function LevelBadge({ level }: { level: ConfidentialityLevel }) {
    const { label, className, description } = LEVEL[level];
    return (
        <TooltipProvider delayDuration={200}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <Badge variant="outline" className={cn("whitespace-nowrap font-normal", className)}>{label}</Badge>
                </TooltipTrigger>
                <TooltipContent className="max-w-xs">{description}</TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}

function UsedIn({ scripts }: { scripts?: { scriptId: string; title: string }[] }) {
    if (!scripts) return <span className="text-muted-foreground">&mdash;</span>;
    if (!scripts.length) return <span className="whitespace-nowrap text-muted-foreground">No scripts yet</span>;
    const text = `${scripts.length} script${scripts.length === 1 ? '' : 's'}`;
    return (
        <TooltipProvider delayDuration={200}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <span className="cursor-help whitespace-nowrap underline decoration-dotted underline-offset-2">{text}</span>
                </TooltipTrigger>
                <TooltipContent className="max-w-sm">
                    <div className="mb-1 font-medium">Used here in</div>
                    <ul className="list-disc pl-4">
                        {scripts.slice(0, 15).map(s => <li key={s.scriptId}>{s.title}</li>)}
                        {scripts.length > 15 && <li>&hellip;and {scripts.length - 15} more</li>}
                    </ul>
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}

function ChoiceTable({
    items,
    lowered,
    onToggle,
    onSetMany,
    disabled,
}: {
    items: ScriptImportConfidentiality[];
    lowered: Set<string>;
    onToggle: (uniqueKey: string) => void;
    onSetMany: (uniqueKeys: string[], lower: boolean) => void;
    disabled?: boolean;
}) {
    const loweredCount = items.filter(i => lowered.has(i.uniqueKey)).length;
    return (
        <div className="flex flex-col gap-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted-foreground">
                    {loweredCount ? `${loweredCount} of ${items.length} will be lowered` : `All ${items.length} stay as they are here`}
                </span>
                <div className="flex-1" />
                <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" disabled={disabled || !loweredCount}
                    onClick={() => onSetMany(items.map(i => i.uniqueKey), false)}>
                    Keep all
                </Button>
                <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" disabled={disabled || loweredCount === items.length}
                    onClick={() => onSetMany(items.map(i => i.uniqueKey), true)}>
                    Lower all
                </Button>
            </div>
            <div className="rounded-md border">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="w-24">Lower</TableHead>
                            <TableHead>Data key</TableHead>
                            <TableHead>Here &rarr; source</TableHead>
                            <TableHead>Used here in</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {items.map(item => {
                            const lower = lowered.has(item.uniqueKey);
                            const id = `lower-confidentiality-${item.uniqueKey}`;
                            return (
                                <TableRow
                                    key={item.uniqueKey}
                                    data-state={lower ? 'selected' : undefined}
                                    className={cn(!disabled && "cursor-pointer")}
                                    onClick={(e) => {
                                        // the checkbox and its label toggle on their own
                                        if (disabled || (e.target as HTMLElement).closest('button,label,a')) return;
                                        onToggle(item.uniqueKey);
                                    }}
                                >
                                    <TableCell>
                                        <div className="flex items-center gap-x-2">
                                            <Checkbox
                                                id={id}
                                                checked={lower}
                                                disabled={disabled}
                                                onCheckedChange={() => onToggle(item.uniqueKey)}
                                                aria-label={`Lower the confidentiality of ${item.label}`}
                                            />
                                            <Label htmlFor={id} secondary className="cursor-pointer text-xs">{lower ? 'Lower' : 'Keep'}</Label>
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <div className="font-medium">{item.label}</div>
                                        {item.name && item.name !== item.label && (
                                            <div className="font-mono text-xs text-muted-foreground">{item.name}</div>
                                        )}
                                    </TableCell>
                                    <TableCell>
                                        <div className="flex items-center gap-x-1.5">
                                            <LevelBadge level={item.here} />
                                            <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                                            <LevelBadge level={item.source} />
                                        </div>
                                    </TableCell>
                                    <TableCell className="text-sm"><UsedIn scripts={item.usedIn} /></TableCell>
                                </TableRow>
                            );
                        })}
                    </TableBody>
                </Table>
            </div>
        </div>
    );
}

/**
 * Data keys the source has less confidential than this editor. Each stays as it is here unless the person
 * importing chooses to lower it; lowering needs an explicit acknowledgement, and the preview must be updated
 * with the choices before importing (lowering also changes the fields of every script using the key).
 */
export function ImportConfidentialityChoices({
    items,
    value,
    applied,
    onChange,
    onUpdatePreview,
    acknowledged,
    onAcknowledgedChange,
    disabled,
}: {
    items: ScriptImportConfidentiality[];
    /** The keys chosen to be lowered (uniqueKeys). */
    value: string[];
    /** The choices the current preview was made with. */
    applied: string[];
    onChange: (value: string[]) => void;
    onUpdatePreview: () => void;
    acknowledged: boolean;
    onAcknowledgedChange: (acknowledged: boolean) => void;
    disabled?: boolean;
}) {
    const [search, setSearch] = useState('');
    const lowered = useMemo(() => new Set(value), [value]);
    const pendingUpdate = useMemo(() => {
        const a = new Set(applied);
        return value.length !== a.size || value.some(k => !a.has(k));
    }, [value, applied]);

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return !q ? items : items.filter(i => `${i.label} ${i.name}`.toLowerCase().includes(q));
    }, [items, search]);
    const fresh = filtered.filter(i => !i.keptBefore);
    const keptBefore = filtered.filter(i => i.keptBefore);

    const loweredItems = items.filter(i => lowered.has(i.uniqueKey));
    const usedInScripts = new Set(loweredItems.flatMap(i => (i.usedIn || []).map(s => s.scriptId))).size;

    const toggle = (uniqueKey: string) => onChange(lowered.has(uniqueKey) ? value.filter(k => k !== uniqueKey) : [...value, uniqueKey]);
    const setMany = (uniqueKeys: string[], lower: boolean) => {
        const next = new Set(value);
        uniqueKeys.forEach(k => (lower ? next.add(k) : next.delete(k)));
        onChange(Array.from(next));
    };

    if (!items.length) return null;

    return (
        <div className="flex flex-col gap-y-3 rounded-md border border-amber-300 p-4 dark:border-amber-800">
            <div className="flex gap-x-3">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="flex flex-col gap-y-1">
                    <div className="font-medium">
                        {items.length === 1 ? '1 data key is' : `${items.length} data keys are`} less confidential on the source
                    </div>
                    <p className="text-sm text-muted-foreground">
                        {items.length === 1 ? 'It stays' : 'They stay'} as confidential as {items.length === 1 ? 'it is' : 'they are'} here
                        unless you choose to lower {items.length === 1 ? 'it' : 'them'}. Lowering exposes data that is hidden today,
                        in every script here that uses the key, not only in this import.
                    </p>
                </div>
            </div>

            {items.length >= SEARCH_FROM && (
                <div className="relative">
                    <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Find a data key" className="h-9 pl-8" />
                </div>
            )}

            {!!fresh.length && (
                <ChoiceTable items={fresh} lowered={lowered} onToggle={toggle} onSetMany={setMany} disabled={disabled} />
            )}

            {!!keptBefore.length && (
                <details className="text-sm" open={!fresh.length}>
                    <summary className="cursor-pointer text-primary">
                        Kept here at an earlier import ({keptBefore.length})
                    </summary>
                    <p className="mb-2 mt-1 text-xs text-muted-foreground">
                        The source had these at the same level when this script was last imported, and they were kept here then.
                    </p>
                    <ChoiceTable items={keptBefore} lowered={lowered} onToggle={toggle} onSetMany={setMany} disabled={disabled} />
                </details>
            )}

            {!fresh.length && !keptBefore.length && (
                <div className="text-sm text-muted-foreground">No data key matches &ldquo;{search}&rdquo;.</div>
            )}

            {pendingUpdate && (
                <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm">
                    <span className="flex-1">
                        Your choices are not in the preview yet. Update it to see everything they change.
                    </span>
                    <Button type="button" size="sm" onClick={onUpdatePreview} disabled={disabled}>
                        <RefreshCw className="mr-2 h-3.5 w-3.5" />
                        Update preview
                    </Button>
                </div>
            )}

            {!!loweredItems.length && (
                <div className="flex gap-x-2 rounded-md bg-red-500/5 px-3 py-2">
                    <Checkbox
                        id="confidentiality-acknowledged"
                        checked={acknowledged}
                        disabled={disabled}
                        onCheckedChange={(checked) => onAcknowledgedChange(checked === true)}
                        className="mt-0.5"
                    />
                    <Label secondary htmlFor="confidentiality-acknowledged" className="text-sm leading-snug">
                        I understand that lowering {loweredItems.length === 1 ? 'this data key' : `these ${loweredItems.length} data keys`} can
                        expose patient or staff data{usedInScripts ? ` in ${usedInScripts} script${usedInScripts === 1 ? '' : 's'} here` : ''}.
                        {' '}{publishNote(loweredItems)}
                    </Label>
                </div>
            )}
        </div>
    );
}
