'use client';

import { useMemo, useState, useTransition } from 'react';
import { Copy, MoreVertical, EditIcon, EyeIcon, TrashIcon, ExternalLink, Replace } from 'lucide-react';
import Link from 'next/link';

import { useDataKeysCtx } from '@/contexts/data-keys';
import { buildDataKeyParentIndex, isStandaloneOptionKey } from '@/lib/data-key-children';
import { DataKeyParentsIndicator } from './parents-indicator';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { useAlertModal } from '@/hooks/use-alert-modal';
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { Clipboard } from "@/components/clipboard";
import { Loader } from '@/components/loader';
import { LockStatus, type LockStatusProps } from "@/components/lock-status";
import { useIsLocked } from "@/hooks/use-is-locked";
import { fetchDataKeyDeleteImpact, previewDataKeyDelete, type DeleteImpactItem } from './delete-confirmation';
import { DataKeyDeleteReplacementDialog } from './delete-replacement-dialog';
import { StandaloneOptionReplaceDialog } from './standalone-option-replace-dialog';

export function DataKeysTableRowActions({
    rowIndex,
    disabled,
    setCurrentDataKeyUuid,
}: {
    rowIndex: number;
    disabled: boolean;
    setCurrentDataKeyUuid: (uuid: string) => void;
}) {
    const [isTransitionPending, startTransition] = useTransition();
    const [impactLoading, setImpactLoading] = useState(false);
    const [replacementImpact, setReplacementImpact] = useState<DeleteImpactItem[]>([]);
    const [showReplacementDialog, setShowReplacementDialog] = useState(false);
    const [showReplaceDialog, setShowReplaceDialog] = useState(false);
    const [replaceImpact, setReplaceImpact] = useState<DeleteImpactItem | null>(null);
    const [replaceImpactLoading, setReplaceImpactLoading] = useState(false);

    const { dataKeys, allDataKeys, deleteDataKeys, deleting } = useDataKeysCtx();
    const { alert } = useAlertModal();

    const dataKey = dataKeys[rowIndex];

    // A key linked as a child option of another key cannot be deleted from the
    // library — it must be unlinked from its parent(s) first, so the delete
    // action is hidden and the linked parents are surfaced instead.
    const parentIndex = useMemo(() => buildDataKeyParentIndex(allDataKeys), [allDataKeys]);
    const linkedParents = !dataKey?.uniqueKey ? [] : (parentIndex.get(dataKey.uniqueKey) || []);
    const isChildKey = !!linkedParents.length;
    const isStandaloneOption = isStandaloneOptionKey(dataKey, parentIndex);

    const lockStatusParams: LockStatusProps = {
        isDraft: dataKey?.isDraft,
        userId: dataKey?.draftCreatedByUserId,
        dataType: 'data key',
    };

    const isLocked = useIsLocked(lockStatusParams);

    disabled = disabled || isLocked;

    if (!dataKey) return null;

    // Opens instantly with a skeleton; the usage check fills it in.
    const openReplaceDialog = async () => {
        setReplaceImpact(null);
        setReplaceImpactLoading(true);
        setShowReplaceDialog(true);
        try {
            const impact = await fetchDataKeyDeleteImpact([dataKey.uuid]);
            setReplaceImpact(impact.find((item) => item.dataKeyId === dataKey.uuid) || {
                dataKeyId: dataKey.uuid,
                uniqueKey: dataKey.uniqueKey,
                name: dataKey.name || '',
                label: dataKey.label || '',
                dataType: dataKey.dataType || '',
                options: dataKey.options || [],
                scripts: [],
            });
        } catch (e: any) {
            setShowReplaceDialog(false);
            alert({
                title: 'Error',
                message: `Failed to check data key usage: ${e.message}`,
                variant: 'error',
            });
        } finally {
            setReplaceImpactLoading(false);
        }
    };

    return (
        <div className="flex gap-x-2">
            {isTransitionPending && <Loader overlay />}

            <DataKeyDeleteReplacementDialog
                open={showReplacementDialog}
                onOpenChange={setShowReplacementDialog}
                impact={replacementImpact}
                dataKeys={allDataKeys}
                deleting={deleting}
                loading={impactLoading}
                description={isStandaloneOption
                    ? 'This standalone option is used in the scripts below. Deleting it removes it from every occurrence listed, unless you choose a replacement to take its place.'
                    : undefined}
                onConfirm={async ({ replacements, scriptRemovals }) => {
                    const success = await deleteDataKeys([dataKey.uuid], replacements, { scriptRemovals });
                    if (success) setShowReplacementDialog(false);
                    return success;
                }}
                onDeleteAnyway={async ({ replacements, scriptRemovals }) => {
                    const success = await deleteDataKeys([dataKey.uuid], replacements, {
                        allowMissingReplacements: true,
                        scriptRemovals,
                    });
                    if (success) setShowReplacementDialog(false);
                    return success;
                }}
                onPreview={({ replacements, scriptRemovals, scriptSelections }, action) => previewDataKeyDelete({
                    dataKeysIds: [dataKey.uuid],
                    replacements,
                    scriptRemovals,
                    ...(action === 'scripts' ? { scriptsOnly: scriptSelections } : {}),
                    ...(action === 'deleteAnyway' ? { allowMissingReplacements: true } : {}),
                })}
                onApplyToScripts={async ({ replacements, scriptRemovals, scriptSelections }) => {
                    const success = await deleteDataKeys([dataKey.uuid], replacements, {
                        scriptRemovals,
                        scriptsOnly: scriptSelections,
                    });
                    if (success) setShowReplacementDialog(false);
                    return success;
                }}
            />

            {isStandaloneOption && (
                <StandaloneOptionReplaceDialog
                    open={showReplaceDialog}
                    onOpenChange={setShowReplaceDialog}
                    dataKey={dataKey}
                    dataKeys={allDataKeys}
                    impact={replaceImpact}
                    loading={replaceImpactLoading}
                    busy={deleting}
                    // The server replaces in every script using the key when it runs, not only the ones listed here.
                    onPreview={(replacementId) => previewDataKeyDelete({
                        dataKeysIds: [dataKey.uuid],
                        replacements: { [dataKey.uuid]: replacementId },
                        replaceEverywhere: true,
                    })}
                    onConfirm={async (replacementId) => {
                        const success = await deleteDataKeys([dataKey.uuid], { [dataKey.uuid]: replacementId }, {
                            replaceEverywhere: true,
                        });
                        if (success) setShowReplaceDialog(false);
                        return !!success;
                    }}
                />
            )}

            <DataKeyParentsIndicator parents={linkedParents} />

            <LockStatus {...lockStatusParams} />

            <DropdownMenu>
                <DropdownMenuTrigger>
                    <MoreVertical className="h-4 w-4" />
                </DropdownMenuTrigger>

                <DropdownMenuContent>
                    <DropdownMenuItem
                        asChild
                        onClick={() => setTimeout(() => startTransition(() => {}), 0)}
                    >
                        <Link href={`/data-keys/edit/${dataKey.uuid}`}>
                            {disabled ? (
                                <>
                                    <EyeIcon className="h-4 w-4 mr-2" /> View
                                </>
                            ) : (
                                <>
                                    <EditIcon className="h-4 w-4 mr-2" /> Edit
                                </>
                            )}
                        </Link>
                    </DropdownMenuItem>

                    <DropdownMenuItem
                            asChild
                        >
                            <Clipboard showValueOnToast value={dataKey.uuid}>
                                <Copy className="mr-2 h-4 w-4" />
                                Copy ID
                            </Clipboard>
                        </DropdownMenuItem>

                    <DropdownMenuItem asChild>
                        <Link target="_blank" href={`/data-keys/${dataKey.uuid}/metadata`}>
                            <ExternalLink className="h-4 w-4 mr-2" />
                            View metadata
                        </Link>
                    </DropdownMenuItem>

                    {isStandaloneOption && !disabled && (
                        <DropdownMenuItem onClick={() => setTimeout(openReplaceDialog, 0)}>
                            <Replace className="h-4 w-4 mr-2" /> Replace
                        </DropdownMenuItem>
                    )}

                    <DropdownMenuItem
                        className={cn('text-destructive', (disabled || isChildKey) && 'hidden')}
                        onClick={() => setTimeout(async () => {
                            // Open instantly with a skeleton; the usage check fills it in.
                            setReplacementImpact([]);
                            setImpactLoading(true);
                            setShowReplacementDialog(true);
                            try {
                                const impact = await fetchDataKeyDeleteImpact([dataKey.uuid]);
                                setReplacementImpact(impact);
                            } catch (e: any) {
                                setShowReplacementDialog(false);
                                alert({
                                    title: 'Error',
                                    message: `Failed to check data key usage: ${e.message}`,
                                    variant: 'error',
                                });
                            } finally {
                                setImpactLoading(false);
                            }
                        }, 0)}
                    >
                        <TrashIcon className="h-4 w-4 mr-2" /> Delete
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    );
}
