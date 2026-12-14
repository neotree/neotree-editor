'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLinkIcon } from 'lucide-react';

import type { DataKey } from '@/contexts/data-keys';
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
import { isDataKeyReplacementCompatible } from '@/lib/data-key-option-compatibility';
import { dataKeyTypeFamily } from '@/lib/data-key-types';
import type { OperationPreview } from '@/databases/mutations/data-keys';

import type { DeleteImpactItem } from './delete-confirmation';
import { groupScriptsByTitle, SearchableReplacementSelect, type DeletePreviewResult } from './delete-replacement-dialog';
import { MergeChangeTotals, MergeReport } from './merge/merge-report';
import { Callout } from './merge/shared';

function getTitle(key?: Pick<DataKey, 'name' | 'label' | 'uniqueKey'> | null) {
    return key?.name || key?.label || key?.uniqueKey || 'Untitled data key';
}

function pluralizeScripts(count: number) {
    return `${count} script${count === 1 ? '' : 's'}`;
}

/**
 * Replaces a standalone option (an option key no parent links) with another
 * key in every script that uses it. Every occurrence is listed first, and the
 * exact change is previewed before it runs. The replaced key stays in the
 * library; deleting it is a separate action.
 */
export function StandaloneOptionReplaceDialog({
    dataKey,
    dataKeys,
    impact,
    open,
    loading,
    busy,
    onOpenChange,
    onPreview,
    onConfirm,
}: {
    dataKey: DataKey;
    dataKeys: DataKey[];
    /** Where the key is used; null until the usage check finishes. */
    impact: DeleteImpactItem | null;
    open: boolean;
    loading?: boolean;
    busy?: boolean;
    onOpenChange: (open: boolean) => void;
    /** Dry run of the replacement in every script using the key. */
    onPreview: (replacementId: string) => Promise<DeletePreviewResult>;
    onConfirm: (replacementId: string) => Promise<boolean>;
}) {
    const [replacementId, setReplacementId] = useState('');
    const [confirming, setConfirming] = useState(false);
    const [preview, setPreview] = useState<{ key: string; loading: boolean; data: OperationPreview | null; error: string }>({
        key: '', loading: false, data: null, error: '',
    });

    const goBackRef = useRef<HTMLButtonElement>(null);
    useEffect(() => { if (confirming) goBackRef.current?.focus(); }, [confirming]);

    const scripts = useMemo(() => impact?.scripts || [], [impact]);
    const scriptIds = useMemo(() => Array.from(new Set(scripts.map((script) => script.scriptId))), [scripts]);
    // Scripts are grouped by title for reading, but separate scripts can share one: counts use ids.
    const scriptCount = scriptIds.length;
    const scriptGroups = useMemo(() => groupScriptsByTitle(scripts), [scripts]);
    const occurrenceCount = scriptGroups.reduce((sum, group) => sum + group.usages.length, 0);
    const unused = !loading && !!impact && !scripts.length;

    const candidates = useMemo(() => {
        const family = dataKeyTypeFamily(dataKey.dataType);
        return dataKeys
            .filter((candidate) => (
                !!candidate.uuid &&
                candidate.uuid !== dataKey.uuid &&
                !candidate.isDeleted &&
                dataKeyTypeFamily(candidate.dataType) === family &&
                isDataKeyReplacementCompatible({ target: dataKey, replacement: candidate })
            ))
            .sort((a, b) => getTitle(a).localeCompare(getTitle(b)));
    }, [dataKey, dataKeys]);

    const replacement = dataKeys.find((candidate) => candidate.uuid === replacementId);

    const previewKey = JSON.stringify([replacementId, scriptIds]);
    useEffect(() => {
        if (!open || !confirming || !replacementId) return;
        let cancelled = false;
        setPreview({ key: previewKey, loading: true, data: null, error: '' });
        onPreview(replacementId)
            .then((res) => !cancelled && setPreview({ key: previewKey, loading: false, data: res.preview || null, error: res.errors?.[0] || '' }))
            .catch((e: any) => !cancelled && setPreview({ key: previewKey, loading: false, data: null, error: e.message || 'Preview failed.' }));
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, confirming, previewKey]);

    const previewData = preview.key === previewKey ? preview.data : null;
    const previewConflicts = previewData?.conflicts || [];
    const previewBlocked = preview.loading || preview.key !== previewKey || !!preview.error || !previewData || !!previewConflicts.length;

    const reset = () => {
        setReplacementId('');
        setConfirming(false);
        setPreview({ key: '', loading: false, data: null, error: '' });
    };

    const handleOpenChange = (nextOpen: boolean) => {
        if (!nextOpen) reset();
        onOpenChange(nextOpen);
    };

    const handleReplace = async () => {
        if (!replacementId || previewBlocked) return;
        const success = await onConfirm(replacementId);
        if (success) reset();
    };

    const title = getTitle(dataKey);

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{confirming ? 'Confirm replacement' : `Replace “${title}”`}</DialogTitle>
                    <DialogDescription>
                        {loading
                            ? 'Checking where this option is used…'
                            : confirming
                                ? 'Review exactly what changes in each script, then confirm.'
                                : unused
                                    ? 'This option is not used in any script, so there is nothing to replace.'
                                    : 'This standalone option is not linked to any parent key. Replacing it changes every occurrence below, across all scripts.'}
                    </DialogDescription>
                </DialogHeader>

                {loading ? (
                    <div role="status" aria-live="polite" className="space-y-3">
                        <span className="sr-only">Checking where this option is used…</span>
                        <Skeleton className="h-24 w-full" />
                        <Skeleton className="h-9 w-full" />
                    </div>
                ) : confirming ? (
                    <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
                        <div role="status" className="rounded-md border border-border bg-muted/50 p-3 text-sm">
                            <span className="font-medium">{title}</span> is replaced by{' '}
                            <span className="font-medium">{getTitle(replacement)}</span> in{' '}
                            {pluralizeScripts(scriptCount)}. {title} stays in the library.
                        </div>

                        <div className="space-y-2 border-t border-border pt-3">
                            <div className="flex flex-wrap items-center gap-2">
                                <div className="text-sm font-medium">Exact changes</div>
                                {previewData && <MergeChangeTotals totals={previewData.report.totals} />}
                            </div>
                            <div className="text-xs text-muted-foreground">
                                The change is run against the current drafts and rolled back, so this is exactly what will
                                happen. It can be reverted from the data key history until it is published.
                            </div>
                            {preview.loading || preview.key !== previewKey ? (
                                <div role="status" aria-live="polite" className="space-y-2">
                                    <span className="sr-only">Preparing preview…</span>
                                    <Skeleton className="h-9 w-full" />
                                    <Skeleton className="h-9 w-full" />
                                </div>
                            ) : preview.error ? (
                                <Callout variant="error">{preview.error}</Callout>
                            ) : previewData ? (
                                <>
                                    {!!previewConflicts.length && (
                                        <Callout variant="error">
                                            <div className="font-medium">Other people have unpublished changes here.</div>
                                            <ul className="mt-1 list-inside list-disc">
                                                {previewConflicts.map((conflict, index) => (
                                                    <li key={`${conflict.title}-${index}`}>
                                                        {conflict.userName} — {conflict.kind === 'script' ? 'script' : 'data key'} “{conflict.title}”
                                                    </li>
                                                ))}
                                            </ul>
                                            <div className="mt-1">Try again after those changes are published or discarded.</div>
                                        </Callout>
                                    )}
                                    <MergeReport report={previewData.report} emptyMessage="No script changes." />
                                </>
                            ) : null}
                        </div>
                    </div>
                ) : unused ? null : (
                    <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
                        <Callout variant="warning">
                            Used {occurrenceCount} time{occurrenceCount === 1 ? '' : 's'} in{' '}
                            {pluralizeScripts(scriptCount)}. Every occurrence listed here, and any condition
                            that refers to it, switches to the replacement.
                        </Callout>

                        <div className="rounded-lg border border-border bg-card p-4">
                            <div className="flex flex-wrap items-center gap-2">
                                <div className="font-semibold">{dataKey.label || title}</div>
                                {!!dataKey.label && dataKey.label !== title && (
                                    <span className="text-xs text-muted-foreground">{title}</span>
                                )}
                                <Badge variant="secondary" className="font-normal">{dataKey.dataType || 'unknown type'}</Badge>
                                <div className="ml-auto text-xs text-muted-foreground">{pluralizeScripts(scriptCount)}</div>
                            </div>

                            <ul className="mt-3 max-h-56 space-y-0.5 overflow-y-auto rounded-md border border-border p-1">
                                {scriptGroups.map((group) => (
                                    <li key={group.key} className="rounded px-2 py-1 text-xs hover:bg-accent/50">
                                        <div className="truncate font-medium">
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

                            <div className="mt-3">
                                <SearchableReplacementSelect
                                    candidates={candidates}
                                    dataTypeLabel={dataKey.dataType || 'option'}
                                    pickerDescription="Only same-type data keys are listed."
                                    excludedDataKeyId={dataKey.uuid}
                                    value={replacementId}
                                    onChange={setReplacementId}
                                    disabled={!candidates.length || busy}
                                />
                                {!candidates.length && (
                                    <p className="mt-2 text-xs text-destructive">
                                        No other {dataKey.dataType || 'option'} key exists to replace it with.
                                    </p>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                <DialogFooter>
                    <div className="flex w-full justify-end gap-x-2">
                        {confirming ? (
                            <>
                                <Button ref={goBackRef} type="button" variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
                                    Go back
                                </Button>
                                <Button type="button" variant="destructive" disabled={busy || previewBlocked} onClick={handleReplace}>
                                    Replace in {pluralizeScripts(scriptCount)}
                                </Button>
                            </>
                        ) : (
                            <>
                                <Button type="button" variant="outline" disabled={busy} onClick={() => handleOpenChange(false)}>
                                    {unused ? 'Close' : 'Cancel'}
                                </Button>
                                {!loading && !unused && (
                                    <Button
                                        type="button"
                                        variant="destructive"
                                        disabled={busy || !replacementId}
                                        onClick={() => setConfirming(true)}
                                    >
                                        Continue
                                    </Button>
                                )}
                            </>
                        )}
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
