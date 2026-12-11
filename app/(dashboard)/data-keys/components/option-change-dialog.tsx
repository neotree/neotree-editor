'use client';

import { useEffect, useMemo, useState } from 'react';
import { ExternalLinkIcon } from 'lucide-react';

import type { DataKey } from '@/contexts/data-keys';
import { SelectModal } from '@/components/select-modal';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';

import type { DeleteImpactItem } from './delete-confirmation';
import { groupScriptsByTitle } from './delete-replacement-dialog';
import { Callout } from './merge/shared';

export type OptionChangeRequest = {
    mode: 'unlink' | 'replace';
    /** The options being changed: one for replace, one or more for unlink. */
    children: DataKey[];
};

function getTitle(key: Pick<DataKey, 'name' | 'label' | 'uniqueKey'>) {
    return key.name || key.label || key.uniqueKey || 'Untitled data key';
}

/**
 * Confirms unlinking options from a parent data key, or picks the key that
 * replaces one. Both apply to every question owned by the parent (where the
 * option shows as one of the parent's answers); the change is queued in the
 * form and its exact effect is reviewed again before saving.
 */
export function DataKeyOptionChangeDialog({
    request,
    parentTitle,
    impact,
    loadingImpact,
    impactError,
    candidates,
    currentOptions,
    onOpenChange,
    onConfirm,
}: {
    request: OptionChangeRequest | null;
    parentTitle: string;
    /** Where each option is used through this parent; only saved options are checked. */
    impact: DeleteImpactItem[];
    loadingImpact?: boolean;
    impactError?: string;
    /** Replace mode: the keys that can take the option's place. */
    candidates: DataKey[];
    /** The parent's option list as it is in the form. */
    currentOptions: string[];
    onOpenChange: (open: boolean) => void;
    onConfirm: (replacementUniqueKey?: string) => void;
}) {
    const open = !!request;
    const isReplace = request?.mode === 'replace';
    const children = request?.children || [];
    const child = children[0];

    const [replacementUniqueKey, setReplacementUniqueKey] = useState('');
    useEffect(() => { setReplacementUniqueKey(''); }, [request]);

    const replacement = useMemo(
        () => candidates.find((key) => key.uniqueKey === replacementUniqueKey),
        [candidates, replacementUniqueKey],
    );

    const usedItems = impact.filter((item) => item.scripts.length);
    const replacementIsOption = !!replacement && currentOptions.includes(replacement.uniqueKey);

    const title = isReplace
        ? `Replace “${child ? getTitle(child) : ''}”`
        : children.length === 1 ? `Unlink “${getTitle(children[0])}”` : `Unlink ${children.length} options`;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>
                        {isReplace
                            ? <>Choose any {child?.dataType || ''} key from the library. It takes this option&apos;s place in “{parentTitle}” and in every question in the scripts where “{parentTitle}” lists it.</>
                            : <>{children.length === 1 ? 'This option is' : 'These options are'} removed from “{parentTitle}” and from every question in the scripts where “{parentTitle}” lists {children.length === 1 ? 'it' : 'them'}. {children.length === 1 ? 'It stays' : 'They stay'} in the library and in other data keys.</>}
                    </DialogDescription>
                </DialogHeader>

                <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
                    {isReplace && (
                        <div className="space-y-2">
                            <SelectModal
                                modal
                                selected={replacementUniqueKey}
                                placeholder="Select the replacement data key"
                                search={{ placeholder: 'Search data keys' }}
                                description={`Data keys of the same type (${child?.dataType || 'unknown type'}) from the whole library. Keys that would create a circular reference are hidden.`}
                                options={candidates.map((key) => ({
                                    value: key.uniqueKey,
                                    label: key.name || key.uniqueKey,
                                    caption: currentOptions.includes(key.uniqueKey)
                                        ? `${key.dataType || ''} · already an option`
                                        : (key.dataType || ''),
                                    description: key.label && key.label !== key.name ? key.label : undefined,
                                }))}
                                onSelect={(selected) => setReplacementUniqueKey(`${selected[0]?.value || ''}`)}
                            />
                            {!candidates.length && (
                                <p className="text-xs text-destructive">
                                    No other {child?.dataType || ''} data key can replace this option.
                                </p>
                            )}
                            {replacementIsOption && (
                                <p className="text-xs text-muted-foreground">
                                    “{getTitle(replacement!)}” is already an option of “{parentTitle}”: this option is removed
                                    from the list, and questions that showed both keep a single “{getTitle(replacement!)}”.
                                </p>
                            )}
                        </div>
                    )}

                    {loadingImpact ? (
                        <div role="status" aria-live="polite" className="space-y-2">
                            <span className="sr-only">Checking where the options are used…</span>
                            <Skeleton className="h-9 w-full" />
                            <Skeleton className="h-9 w-full" />
                        </div>
                    ) : impactError ? (
                        <Callout variant="error">Could not check where the option is used: {impactError}</Callout>
                    ) : !usedItems.length ? (
                        <div className="rounded-md border border-border bg-muted/50 p-3 text-sm text-muted-foreground">
                            No script question lists {children.length === 1 ? 'this option' : 'these options'} through “{parentTitle}”, so only the data key changes.
                        </div>
                    ) : (
                        usedItems.map((item) => (
                            <div key={item.dataKeyId || item.uniqueKey} className="rounded-lg border border-border bg-card p-3">
                                <div className="flex flex-wrap items-center gap-2 text-sm">
                                    <span className="font-semibold">{item.name || item.label || item.uniqueKey}</span>
                                    <Badge variant="secondary" className="font-normal">{item.dataType || 'unknown type'}</Badge>
                                    <span className="ml-auto text-xs text-muted-foreground">
                                        {isReplace
                                            ? (replacement ? <>replaced by <span className="font-medium text-foreground">{getTitle(replacement)}</span> in</> : 'used in')
                                            : <span className="text-destructive">removed from</span>}
                                        {' '}{groupScriptsByTitle(item.scripts).length} script{groupScriptsByTitle(item.scripts).length === 1 ? '' : 's'}
                                    </span>
                                </div>
                                <ul className="mt-2 max-h-40 space-y-0.5 overflow-y-auto rounded-md border border-border p-1">
                                    {groupScriptsByTitle(item.scripts).map((group) => (
                                        <li key={group.key} className="rounded px-2 py-1 text-xs">
                                            <div className="font-medium">
                                                {group.title}
                                                {group.scriptIds.length > 1 && (
                                                    <span className="ml-1.5 font-normal text-muted-foreground">
                                                        ({group.scriptIds.length} scripts with this title)
                                                    </span>
                                                )}
                                            </div>
                                            <ul className="mt-0.5 space-y-0.5">
                                                {group.usages.map((usage) => (
                                                    <li key={`${usage.href}::${usage.label}`}>
                                                        <a
                                                            href={usage.href}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                            className="flex min-w-0 items-center gap-x-1 text-muted-foreground hover:text-foreground"
                                                        >
                                                            <span className="min-w-0 truncate">{usage.label}</span>
                                                            <ExternalLinkIcon className="h-3 w-3 shrink-0 text-primary" />
                                                        </a>
                                                    </li>
                                                ))}
                                            </ul>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ))
                    )}

                    {isReplace && !!replacement && (
                        <p className="px-1 text-xs text-muted-foreground">
                            Conditions that refer to the option by name are updated in those scripts.
                        </p>
                    )}
                    <p className="px-1 text-xs text-muted-foreground">
                        Applied when you save the data key. You can review the exact script changes before saving.
                    </p>
                </div>

                <DialogFooter>
                    <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button
                        type="button"
                        variant={isReplace ? 'default' : 'destructive'}
                        disabled={loadingImpact || (isReplace && !replacement)}
                        onClick={() => onConfirm(isReplace ? replacementUniqueKey : undefined)}
                    >
                        {isReplace ? 'Replace' : 'Unlink'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
