'use client';

import { HistoryIcon, PlusIcon, Link2Icon } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { useDataKeysCtx } from '@/contexts/data-keys';
import { useAppContext } from '@/contexts/app';
import { useContentViewOnly } from "@/hooks/use-content-lock";
import { ContentLockNotice } from "@/components/content-lock-notice";
import { dataKeysSortOpts, dataKeysStatuses, dataKeyTypes, } from "@/constants";
import { ExportMetadataButton } from './export-metadata-button';
import { DuplicatesButton } from './duplicates-button';
import { 
    Select, 
    SelectGroup,
    SelectLabel,
    SelectTrigger, 
    SelectValue, 
    SelectContent, 
    SelectItem,
    SelectSeparator,
} from '@/components/ui/select';

export function DataKeysTableHeader() {
    const { isSuperUser } = useAppContext();
    const viewOnly = useContentViewOnly("dataKeys", null);
    const { 
        sort,
        filter,
        unusedDataKeys,
        setUnusedDataKeys,
        onSort,
        setFilter,
        loadUnusedDataKeys,
        loadDataKeys,
    } = useDataKeysCtx();
    const canManageDataKeys = isSuperUser && !viewOnly;

    return (
        <>
            <div className="p-4 flex flex-col gap-y-4">
                <ContentLockNotice area="dataKeys" />
                <div className="flex flex-wrap items-center">
                    <div className="text-2xl mb-auto">Data keys</div>
                    <div className="flex-1 flex flex-wrap items-center justify-end gap-4">
                        <div>
                            <Select
                                value={sort}
                                onValueChange={v => onSort(v)}
                            >
                                <SelectTrigger>
                                    <SelectValue 
                                        placeholder="Sort"
                                    />
                                </SelectTrigger>
                
                                <SelectContent>
                                    {dataKeysSortOpts.map(o => {
                                        return (
                                            <SelectItem
                                                key={o.value}
                                                value={o.value}
                                            >
                                                <div className="flex items-center gap-x-2 w-[160px]">
                                                    <o.Icon className="size-4" />
                                                    <span>{o.label}</span>
                                                </div>
                                            </SelectItem>
                                        )
                                    })}
                                </SelectContent>
                            </Select>
                        </div>

                        <div>
                            <Select
                                value={filter}
                                onValueChange={v => setFilter(v === 'all' ? '' : v)}
                            >
                                <SelectTrigger>
                                    <SelectValue 
                                        placeholder="All keys"
                                    />
                                </SelectTrigger>
                
                                <SelectContent>
                                    <SelectItem value="all">All keys</SelectItem>

                                    <SelectSeparator />

                                    <SelectGroup>
                                        <SelectLabel>Status</SelectLabel>
                                        {dataKeysStatuses.map(o => {
                                            return (
                                                <SelectItem
                                                    key={o.value}
                                                    value={o.value}
                                                >
                                                    {o.label}
                                                </SelectItem>
                                            )
                                        })}
                                    </SelectGroup>

                                    <SelectSeparator />

                                    <SelectGroup>
                                        <SelectLabel>Links</SelectLabel>
                                        <SelectItem value="parentKeys">Parent keys</SelectItem>
                                        <SelectItem value="childKeys">Child keys</SelectItem>
                                        <SelectItem value="standaloneOptions">Standalone options</SelectItem>
                                    </SelectGroup>

                                    <SelectSeparator />

                                    <SelectGroup>
                                        <SelectLabel>Types</SelectLabel>
                                        {dataKeyTypes.map(o => {
                                            return (
                                                <SelectItem
                                                    key={o.value}
                                                    value={o.value}
                                                >
                                                    {o.label}
                                                </SelectItem>
                                            )
                                        })}
                                    </SelectGroup>
                                </SelectContent>
                            </Select>
                        </div>

                        {canManageDataKeys && (
                            <Button
                                asChild
                                variant="ghost"
                                className="w-auto h-auto"
                            >
                                <Link href="/data-keys/new">
                                    <PlusIcon className="size-4 mr-2" />
                                    Add
                                </Link>
                            </Button>
                        )}

                        <Button
                            variant={unusedDataKeys.show ? 'primary-outline' : 'outline'}
                            className="w-auto h-auto"
                            onClick={() => {
                                if (unusedDataKeys.show) {
                                    setUnusedDataKeys(prev => ({ ...prev, show: false, }));
                                    loadDataKeys();
                                } else {
                                    loadUnusedDataKeys();
                                }
                            }}
                        >
                            {unusedDataKeys.show ? 'Show all keys' : 'Show unused keys'}
                        </Button>

                        {isSuperUser && <DuplicatesButton />}

                        <Button asChild variant="outline" className="w-auto h-auto">
                            <Link href="/data-keys/linked-lists">
                                <Link2Icon className="size-4 mr-2" />
                                Linked lists
                            </Link>
                        </Button>

                        {isSuperUser && (
                            <Button asChild variant="outline" className="w-auto h-auto">
                                <Link href="/data-keys/merge?tab=history">
                                    <HistoryIcon className="size-4 mr-2" />
                                    History
                                </Link>
                            </Button>
                        )}

                        <ExportMetadataButton />
                    </div>
                </div>
            </div>

            <Separator />
        </>
    );
}
