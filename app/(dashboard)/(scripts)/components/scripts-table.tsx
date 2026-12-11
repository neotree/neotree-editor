'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Edit, ExternalLink } from "lucide-react";
import Link from "next/link";

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { TableCell, TableRow } from "@/components/ui/table";
import { DataTable } from "@/components/data-table";
import {
    getScriptsConditionErrors,
    recheckScriptConditionErrors,
    getScriptsWithFieldKeyCollisions,
    type ScriptConditionReport,
    type ScriptFieldKeyCollisionReport,
} from "@/app/actions/scripts";
import { ScriptIssueBadge, type ScriptIssue } from "@/components/script-issues";
import { getFieldKeyCollisionRule } from "@/lib/field-key-collisions";
import { useScriptsContext } from "@/contexts/scripts";
import { Loader } from "@/components/loader";
import { cn } from "@/lib/utils";
import { useAppContext } from "@/contexts/app";
import { useContentViewOnly } from "@/hooks/use-content-lock";
import { useContentSyncStatus } from "@/hooks/use-content-sync-status";
import { ContentSyncStatusBadge } from "@/components/content-sync-status-badge";
import { ScriptsTableBottomActions } from "./scripts-table-bottom-actions";
import { ScriptsTableActions } from "./scripts-table-row-actions";
import { ScriptsExportModal } from "./scripts-export-modal";
import { ScriptsFab } from "./scripts-fab";
import { UseScriptsTableParams, useScriptsTable } from "../hooks/use-scripts-table";
import { Separator } from "@/components/ui/separator";
import { ScriptsTableSearch } from "./scripts-table-search";
import { ScriptsTableFilters } from './scripts-table-filters';
import moment from "moment";

type Props = UseScriptsTableParams;

export function ScriptsTable(props: Props) {
    const {
        selected,
        loading,
        scriptsIdsToExport,
        disabled,
        search,
        scriptsArr,
        setSearch,
        onSearch,
        setSelected,
        setScriptsIdsToExport,
        onDelete,
        onSort,
        onDuplicate,
        onArchive,
    } = useScriptsTable(props);

    const { sys, viewOnly: viewMode, isSuperUser } = useAppContext();
    const viewOnly = useContentViewOnly("scripts", null);
    const contentSyncStatus = useContentSyncStatus();
    // Content sync: on a target editor super users can still delete scripts (e.g. ones deleted on the source).
    const canDeleteOnTarget = viewOnly && !viewMode && !!isSuperUser;
    const { hospitals, } = useScriptsContext();

    const [conditionErrors, setConditionErrors] = useState<Record<string, ScriptConditionReport>>({});
    const [keyCollisions, setKeyCollisions] = useState<Record<string, ScriptFieldKeyCollisionReport>>({});
    const scriptsSignature = useMemo(
        () => (props.scripts?.data || [])
            .map((s: any) => `${s?.scriptId}:${s?.version}:${s?.isDraft ? 1 : 0}:${s?.hasChangedItems ? 1 : 0}`)
            .join(','),
        [props.scripts],
    );
    const loadIssues = useCallback(async (opts?: { cancelled?: () => boolean }) => {
        const isCancelled = () => !!opts?.cancelled?.();
        const input = (props.scripts?.data || []).map((s: any) => ({
            scriptId: s?.scriptId,
            nuidSearchFields: s?.nuidSearchFields,
            eligibilityCriteria: s?.eligibilityCriteria,
        }));
        if (!input.length) {
            setConditionErrors({});
            setKeyCollisions({});
            return;
        }
        await Promise.all([
            getScriptsConditionErrors(input)
                .then((res) => { if (!isCancelled()) setConditionErrors(res?.data || {}); })
                .catch(() => { /* badges are best-effort; ignore failures */ }),
            getScriptsWithFieldKeyCollisions({ scriptIds: input.map((s) => s.scriptId).filter(Boolean) })
                .then((res) => {
                    if (isCancelled()) return;
                    const byScript: Record<string, ScriptFieldKeyCollisionReport> = {};
                    for (const report of res?.scripts || []) byScript[report.scriptId] = report;
                    setKeyCollisions(byScript);
                })
                .catch(() => { /* badges are best-effort; ignore failures */ }),
        ]);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scriptsSignature]);

    useEffect(() => {
        let cancelled = false;
        void loadIssues({ cancelled: () => cancelled });
        return () => { cancelled = true; };
    }, [loadIssues]);

    const onRecheckIssues = useCallback(async (scriptId: string) => {
        await recheckScriptConditionErrors(scriptId);
        await loadIssues();
    }, [loadIssues]);

    const displayLoader = loading;

    return (
        <>
            {displayLoader && <Loader overlay />}

            {!!scriptsIdsToExport.length && (
                <ScriptsExportModal 
                    open 
                    scriptsIdsToExport={scriptsIdsToExport}
                    onOpenChange={() => setScriptsIdsToExport([])} 
                    setScriptsIdsToExport={setScriptsIdsToExport}
                />
            )}

            <ScriptsFab disabled={disabled} />

            <div className="flex flex-col gap-y-4">
                <div className="pt-4 px-4 flex items-center gap-x-2">
                    <div className="text-2xl">Scripts</div>
                </div>

                <div className="px-4">
                    <ScriptsTableSearch 
                        onSearch={onSearch}
                        search={search}
                        setSearch={setSearch}
                    />
                </div>

                <DataTable 
                    title={<ScriptsTableFilters />}
                    selectedIndexes={selected}
                    onSelect={setSelected}
                    selectable
                    sortable={!disabled && !search.value}
                    loading={loading}
                    maxRows={25}
                    onSort={onSort}
                    getRowOptions={({ rowIndex }) => {
                        const s = scriptsArr[rowIndex];
                        return !s ? {} : {
                            className: cn(
                                !viewOnly && (s.isDraft || s.hasChangedItems) && 'bg-danger/20 hover:bg-danger/30',
                            ),
                        };
                    }}
                    rowRenderer={!search.value ? undefined : ({ props, cells, rowIndex, }) => {
                        const s = scriptsArr[rowIndex];
                        const searchResults = search.results.find(r => r?.scriptId === s?.scriptId);

                        const nuidSearchFields = !searchResults ? [] : searchResults.matches.filter(f => f.field.includes('nuidSearchField'))

                        const scriptLink = !searchResults ? '' : `/script/${searchResults.scriptId}`;

                        const items = !searchResults ? [] : [
                            {
                                id: searchResults.scriptId,
                                title: searchResults.title,
                                type: 'script',
                                link: scriptLink,
                                fields: nuidSearchFields.map(f => {
                                    return {
                                        id: f.field,
                                        title: f.fieldValue,
                                        type: f.type,
                                        link: scriptLink+`?nuidSearchField=${f.fieldIndex}`,
                                        fields: [],
                                    };
                                }),
                            },

                            ...searchResults.screens.map(s => {
                                const link = `/script/${searchResults.scriptId}/screen/${s.screenId}`;
                                return {
                                    id: s.screenId,
                                    title: s.title,
                                    type: 'screen',
                                    link,
                                    fields: s.fields.map((f, i) => {
                                        const isMatch = !!s.matches.find(m => m.fieldIndex === i);
                                        return {
                                            id: i,
                                            title: f.label,
                                            type: f.type,
                                            link: `${link}?${f.type}=${i}`,
                                            isMatch,
                                        };
                                    }).filter(f => f.isMatch),
                                };
                            }),
                            ...searchResults.diagnoses.map(s => {
                                const link = `/script/${searchResults.scriptId}/diagnosis/${s.diagnosisId}`;
                                return {
                                    id: s.diagnosisId,
                                    title: s.title,
                                    type: 'diagnosis',
                                    link,
                                    fields: s.fields.map((f, i) => {
                                        const isMatch = !!s.matches.find(m => m.fieldIndex === i);
                                        return {
                                            id: i,
                                            title: f.label,
                                            type: f.type,
                                            link: `${link}?`,
                                            isMatch,
                                        };
                                    }).filter(f => f.isMatch),
                                };
                            }),
                            ...searchResults.problems.map(s => {
                                const link = `/script/${searchResults.scriptId}/problem/${s.problemId}`;
                                return {
                                    id: s.problemId,
                                    title: s.title,
                                    type: 'problem',
                                    link,
                                    fields: s.fields.map((f, i) => {
                                        const isMatch = !!s.matches.find(m => m.fieldIndex === i);
                                        return {
                                            id: i,
                                            title: f.label,
                                            type: f.type,
                                            link: `${link}?`,
                                            isMatch,
                                        };
                                    }).filter(f => f.isMatch),
                                };
                            }),
                        ];

                        return (
                            <Fragment key={s?.scriptId || rowIndex}>
                                <TableRow {...props}>
                                    {cells}
                                </TableRow>

                                {!!items.length && (
                                    <TableRow {...props} className={cn(props.className, 'bg-yellow-50 dark:bg-yellow-950/40 hover:bg-yellow-50 dark:hover:bg-yellow-950/60 p-0')}>
                                        <TableCell colSpan={cells.length} className="p-0">
                                            <div className="flex flex-col gap-y-2">
                                                {items.map((item, i) => {
                                                    return (
                                                        <div key={item.id} className="text-xs">
                                                            <div className="flex items-center gap-x-2 p-2 px-4">
                                                                <div>{item.title}</div>
                                                                <div className="ml-auto flex gap-x-2">
                                                                    <Link
                                                                        href={item.link}
                                                                        target="_blank"
                                                                        className="flex items-center gap-x-1"
                                                                    >
                                                                        {item.type}
                                                                        <ExternalLink className="h-3 w-3" />
                                                                    </Link>
                                                                </div>
                                                            </div>

                                                            {!item.fields.length ? null : (
                                                                <div className="p-4">
                                                                    <Card>
                                                                        <DataTable 
                                                                            columns={[
                                                                                {
                                                                                    name: 'Label',
                                                                                    thClassName: 'hidden',
                                                                                },
                                                                                {
                                                                                    name: '',
                                                                                    align: 'right',
                                                                                    cellClassName: 'w-30 text-right',
                                                                                    thClassName: 'hidden',
                                                                                    cellRenderer({ rowIndex }) {
                                                                                        const _item = item.fields[rowIndex];
                                                                                        if (!_item) return null;
                                                                                        return (
                                                                                            <Link
                                                                                                href={_item.link}
                                                                                                target="_blank"
                                                                                                className="flex items-center gap-x-1 justify-end"
                                                                                            >
                                                                                                {_item.type}
                                                                                                <ExternalLink className="h-3 w-3" />
                                                                                            </Link>
                                                                                        );
                                                                                    }
                                                                                }
                                                                            ]}
                                                                            data={item.fields.map(f => [
                                                                                f.title,
                                                                                '',
                                                                            ])}
                                                                        />
                                                                    </Card>
                                                                </div>
                                                            )}

                                                            {(i < items.length - 1) && <Separator />}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                )}
                            </Fragment>
                        );
                    }}
                    noDataMessage={(
                        <div className="mt-4 flex flex-col items-center justify-center gap-y-2">
                            <div>{!search.value ? 'No scripts saved.' : `No matches for '${search.value}'`}</div>
                        </div>
                    )}
                    columns={[
                        {
                            name: 'Position',
                            columnRenderer() {
                                return <span>{''}</span>;
                            },
                            cellRenderer({ rowIndex }) {
                                return rowIndex + 1;
                            },
                        },
                        {
                            name: 'Title',
                            cellRenderer({ rowIndex }) {
                                const s = scriptsArr[rowIndex];
                                const report = s ? conditionErrors[s.scriptId] : undefined;
                                const keyReport = s ? keyCollisions[s.scriptId] : undefined;

                                const issues: ScriptIssue[] = [
                                    // Each example names its own rule and severity. Deriving
                                    // either from the script-wide blocking count labelled every
                                    // warning as a same-screen duplicate.
                                    ...(keyReport?.examples || []).map((example) => ({
                                        severity: (example.severity === 'blocking' ? 'error' : 'warning') as ScriptIssue['severity'],
                                        group: getFieldKeyCollisionRule(example.kind)?.label || 'Duplicate field key',
                                        message: example.displayKey ? `${example.location} [${example.displayKey}]` : example.location,
                                        href: example.href,
                                    })),
                                    ...(report?.findings || []).map((finding) => ({
                                        severity: 'error' as ScriptIssue['severity'],
                                        group: 'Conditional expression',
                                        message: finding.location,
                                        href: finding.href,
                                    })),
                                ];

                                const syncPair = s && contentSyncStatus.settings?.showStatus ? contentSyncStatus.pairsByLocalScriptId.get(s.scriptId) : undefined;

                                return (
                                    <span className="inline-flex items-center gap-x-2">
                                        <span>{s?.title || ''}</span>
                                        <ScriptIssueBadge issues={issues} />
                                        {!viewOnly && !!s?.hasUnownedChanges && (
                                            <Badge
                                                variant="outline"
                                                className="whitespace-nowrap border-amber-500/20 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                                                title="Some unpublished changes in this script have no owner, so nobody's &quot;publish my changes&quot; includes them. Review them, then publish or discard."
                                            >
                                                Unowned changes
                                            </Badge>
                                        )}
                                        {!!syncPair && (
                                            <ContentSyncStatusBadge
                                                status={syncPair.status}
                                                sourceName={contentSyncStatus.sourceName}
                                                targetName={contentSyncStatus.targetName}
                                            />
                                        )}
                                    </span>
                                );
                            },
                        },
                        {
                            name: 'Description',
                        },
                        {
                            name: 'Hospital',
                            columnRenderer(col) {
                                return <div className="text-left min-w-55">{col}</div>;
                            },
                            cellRenderer({ rowIndex }) {
                                const s = scriptsArr[rowIndex];
                                if (!s) return null;
                                return hospitals.data.filter(h => h.hospitalId === s.hospitalId)[0]?.name || '';
                            },
                        },
                        {
                            name: 'Version',
                            align: 'right',
                            cellClassName: cn('w-[100px]', sys.data.hide_data_table_version === 'yes' && 'hidden'),
                            cellRenderer(cell) {
                                const s = scriptsArr[cell.rowIndex];

                                if (!s) return null;

                                const publishedVersion = s.isDraft ? Math.max(0, (s.version - 1)) : s.version;

                                return (
                                    <div className="inline-flex w-full justify-end items-center gap-x-[2px]">
                                        <div className={cn('w-2 h-2 rounded-full', publishedVersion ? 'bg-green-400' : 'bg-gray-300')} />
                                        <span>{publishedVersion || s.version}</span>
                                        {s.isDraft && <Edit className="h-4 w-4 text-muted-foreground" />}
                                    </div>
                                );
                            },
                        },
                        {
                            name: 'Created date',
                            columnRenderer(col) {
                                return <div className="text-left min-w-30">{col}</div>;
                            },
                            cellRenderer({ rowIndex, }) {
                                const s = scriptsArr[rowIndex];
                                if (!s) return null;
                                return <span>{moment(s.createdAt).format('DD MMM YYYY HH:mm')}</span>;
                            },
                        },
                        {
                            name: 'Last modified date',
                            columnRenderer(col) {
                                return <div className="text-left min-w-30">{col}</div>;
                            },
                            cellRenderer({ rowIndex, }) {
                                const s = scriptsArr[rowIndex];
                                if (!s) return null;
                                return <span>{moment(s.updatedAt).format('DD MMM YYYY HH:mm')}</span>;
                            },
                        },
                        {
                            name: 'Action',
                            align: 'right',
                            cellClassName: 'w-10',
                            cellRenderer({ rowIndex, }) {
                                const s = scriptsArr[rowIndex];
                                if (!s) return null;
                                return (
                                    <ScriptsTableActions 
                                        item={s}
                                        disabled={disabled}
                                        deleteDisabled={disabled && !canDeleteOnTarget}
                                        onRecheckIssues={() => onRecheckIssues(s.scriptId)}
                                        setScriptsIdsToExport={() => setScriptsIdsToExport([s.scriptId])}
                                        onDelete={() => onDelete([s.scriptId])}
                                        onDuplicate={() => onDuplicate([s.scriptId])}
                                        onArchive={() => onArchive([s.scriptId], {
                                            action: s.archived ? 'unarchive' : 'archive',
                                        })}
                                    />
                                );
                            },
                        },
                    ]}
                    data={scriptsArr.map(s => [
                        s.position,
                        s.title || '',
                        s.description || '',
                        s.hospitalName || '',
                        s.version,
                        '',
                        '',
                        '',
                    ])}
                />
            </div>

            <ScriptsTableBottomActions 
                selected={selected}
                disabled={disabled}
                selectedScriptsIds={selected.map(i => scriptsArr[i]?.scriptId).filter(s => s)}
                onDelete={() => onDelete(selected.map(i => scriptsArr[i]?.scriptId).filter(s => s))}
                setScriptsIdsToExport={() => setScriptsIdsToExport(selected.map(i => scriptsArr[i]?.scriptId).filter(s => s))}
            />
        </>
    )
}
