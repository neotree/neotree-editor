'use client';

import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useRef,
    useState,
    useMemo,
} from "react";
import axios, { all } from 'axios';
import { useQueryState } from "nuqs";
import { useRouter } from 'next/navigation';

import { useAlertModal } from "@/hooks/use-alert-modal";
import { Alert } from "@/components/alert";
import { dataKeysSortOpts } from "@/constants";
import * as actions from '@/app/actions/data-keys';
import { DeleteDataKeysParams, DeleteDataKeysResponse, MergeDataKeysParams, MergeDataKeysResponse, SaveDataKeysParams } from '@/databases/mutations/data-keys';
import { _getDataKeys, } from "@/databases/queries/data-keys";
import { Pagination } from "@/types";
import { recordPendingDeletionChange } from "@/lib/change-tracker";
import { pendingChangesAPI } from "@/lib/indexed-db";
import { useAppContext } from "@/contexts/app";
import { buildDataKeyParentIndex, isStandaloneOptionKey } from "@/lib/data-key-children";
import { matchesDataKeySearch } from "@/lib/data-keys-search";
import { SocketEventsListener } from "@/components/socket-events-listener";
import { DataKeySaveProgress } from "@/components/data-key-save-progress";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { v4 as uuidv4 } from "uuid";
import { boolean } from "drizzle-orm/gel-core";

function paginateData<T>(
    data: T[],
    page: number,
    limit: number
): { data: T[], pagination: Pagination } {
    const total = data.length;
    const totalPages = Math.ceil(total / limit);
    const startIndex = (page - 1) * limit;
    const endIndex = startIndex + limit;

    return {
        data: data.slice(startIndex, endIndex),
        pagination: {
            page,
            limit,
            total,
            totalPages,
        }
    };
}

export type DataKey = Awaited<ReturnType<typeof _getDataKeys>>['data'][0];

const getDataKeyTitle = (dataKey?: Partial<DataKey>) => {
    return dataKey?.name || dataKey?.label || dataKey?.uniqueKey || 'Data key';
};

const buildTrackableSnapshot = (dataKey?: Partial<DataKey>) => {
    if (!dataKey) return null;

    return {
        uuid: dataKey.uuid || '',
        uniqueKey: dataKey.uniqueKey || '',
        name: dataKey.name || '',
        refId: dataKey.refId || '',
        dataType: dataKey.dataType || '',
        confidential: !!dataKey.confidential,
        confidentialLabelOnly: !!dataKey.confidentialLabelOnly,
        label: dataKey.label || '',
        options: Array.isArray(dataKey.options) ? dataKey.options : [],
        metadata: dataKey.metadata || {},
        version: typeof dataKey.version === 'number'
            ? dataKey.version
            : Number(dataKey.version || 0) || 0,
    };
};

export type DataKeyFormData = {
    name: DataKey['name'];
    refId: DataKey['refId'];
    dataType: DataKey['dataType'];
    confidential: DataKey['confidential'];
    confidentialLabelOnly: DataKey['confidentialLabelOnly'];
    label: DataKey['label'];
    options: DataKey['options'];
    metadata: DataKey['metadata'];
    version: DataKey['version'];
};

export type ExportDataKeysFormData = {
    overwriteExisting: boolean;
    uuids: string[];
    siteId: string;
};

export type GetDataKeysParams = {
    dataKeysIds?: string[];
    names?: string[];
    uniqueKeys?: string[];
    keys?: {
        name: string;
        label: string;
        dataType: string;
    }[];
    returnDraftsIfExist?: boolean;
    withDeleted?: boolean;
    dateAfter?: string;
};

export type tDataKeysCtx = {
    currentDataKeyUuid: string;
    loadingDataKeys: boolean;
    saving: boolean;
    exporting: boolean;
    deleting: boolean;
    dataKeys: DataKey[];
    allDataKeys: DataKey[];
    errors?: string[];
    selected: { index: number; uuid: string; }[];
    sort: string;
    filter: string;
    searchValue: string;
    pagination?: Pagination;
    currentPage: number;
    itemsPerPage: number;
    unusedDataKeys: {
        data: DataKey[];
        show: boolean;
        errors: string[];
    };
    exportRequestKey: string;
    setExportRequestKey: React.Dispatch<React.SetStateAction<string>>;
    getLatestDataKeys: () => Promise<void>;
    setUnusedDataKeys: React.Dispatch<React.SetStateAction<tDataKeysCtx['unusedDataKeys']>>;
    setCurrentPage: (page: number) => void;
    setSearchValue: (value: string) => void;
    saveDataKeys: (
        data: DataKeyFormData[],
        cb?: ((error?: string) => void)
    ) => Promise<Awaited<ReturnType<typeof actions.saveDataKeys>>>;
    deleteDataKeys: (
        data: string[],
        replacements?: Record<string, string>,
        opts?: {
            allowMissingReplacements?: boolean;
            scriptRemovals?: Record<string, string[]>;
            /** Selected scripts only — the keys stay in the library. */
            scriptsOnly?: Record<string, string[]>;
            /** Replace in every script using the key (worked out by the server); the keys stay in the library. */
            replaceEverywhere?: boolean;
        },
    ) => Promise<boolean>;
    /** Applies a merge; resolves to the recorded merge id, or null when it failed (the error is shown). */
    mergeDataKeys: (params: Omit<MergeDataKeysParams, 'userId' | 'broadcastAction' | 'dryRun'>) => Promise<string | null>;
    merging: boolean;
    exportDataKeys: (data: ExportDataKeysFormData) => Promise<void>;
    setSort: (value: string) => void;
    onSort: (value: string) => void;
    setFilter: (value: string) => void;
    setCurrentDataKeyUuid: (uuid: string) => void;
    loadDataKeys: (params?: GetDataKeysParams) => Promise<void>;
    loadUnusedDataKeys: () => Promise<void>;
    setSelected: React.Dispatch<tDataKeysCtx['selected']>;
    extractDataKeys: (uuids: string[], opts?: {
        withNested?: boolean;
    }) => DataKey[];
};

type LoadDataKeysOpts = { 
    silent?: boolean;
    appendResults?: boolean; 
};

export const DataKeysCtx = createContext<tDataKeysCtx>(null!);

export const useDataKeysCtx = () => {
    const ctx = useContext(DataKeysCtx);
    if (!ctx) throw new Error('useChart must be used within a <DataKeysCtxProvider />');
    return ctx;
};

export function DataKeysCtxProvider({
    children,
    prefetchDataKeys = true,
    initialDataKeys = [],
}: {
    children: React.ReactNode;
    prefetchDataKeys?: boolean;
    initialDataKeys?: DataKey[];
}) {
    const mounted = useRef(false);
    const router = useRouter();
    const { alert } = useAlertModal();
    const { authenticatedUser } = useAppContext();

    const [currentDataKeyUuid, setCurrentDataKeyUuid] = useQueryState('uuid', {
        clearOnDefault: true,
        shallow: true,
        history: 'push',
        defaultValue: '',
    });

    const [selected, setSelected] = useState<tDataKeysCtx['selected']>([]);
    const [sort, setSort] = useState(dataKeysSortOpts[0].value);
    const [filter, setFilter] = useState('');
    const [searchValue, setSearchValue] = useState('');
    const [currentPage, setCurrentPage] = useState(1);
    const [itemsPerPage] = useState(100);

    /*****************************************************
     ************ LOAD
    ******************************************************/
    const [loadingDataKeys, setLoadingDataKeys] = useState(false);
    const [allDataKeys, setAllDataKeys] = useState<DataKey[]>(initialDataKeys || []);
    const [allDataKeysLastFetchedDate, setAllDataKeysLastFetchedDate] = useState(
        initialDataKeys?.length ? new Date().toISOString() : ''
    );
    const [errors, setErrors] = useState<string[] | undefined>();

    const [unusedDataKeys, setUnusedDataKeys] = useState<tDataKeysCtx['unusedDataKeys']>({ 
        data: [], 
        show: false, 
        errors: [], 
    });

    // Fetch ALL data once without pagination
    const loadDataKeys = useCallback(async (
        params?: GetDataKeysParams,
        opts?: LoadDataKeysOpts,
    ) => {
        setLoadingDataKeys(!opts?.silent);

        try {
            // Build query params (without pagination)
            const queryParams = new URLSearchParams();

            // Add filters if needed
            if (params?.names?.length) {
                queryParams.set('names', JSON.stringify(params.names));
            }
            if (params?.uniqueKeys?.length) {
                queryParams.set('uniqueKeys', JSON.stringify(params.uniqueKeys));
            }
            if (params?.dataKeysIds?.length) {
                queryParams.set('dataKeysIds', JSON.stringify(params.dataKeysIds));
            }
            if (params?.dateAfter) {
                queryParams.set('dateAfter', `${params.dateAfter || ''}`);
            }

            const response = await axios.get<{ data: DataKey[], errors?: string[] }>(`/api/data-keys?${queryParams.toString()}`);

            const errors = response.data.errors || [];

            if (errors.length) throw new Error(errors.join(', '));

            // Apply sorting on client side using current sort value
            const sortedData = sortDataKeys(response.data.data, sort);

            setAllDataKeys(prev => {
                if (opts?.appendResults) {
                    let arr = prev.map(d => {
                        return sortedData.find(d2 => d2.uuid === d.uuid) || d;
                    });
                    arr = [
                        ...arr,
                        ...sortedData.filter(d => !arr.map(d => d.uuid).includes(d.uuid)),
                    ];
                    return arr;
                } else {
                    return sortedData;
                }
            });
            setCurrentPage(1);
            setAllDataKeysLastFetchedDate(new Date().toISOString());

            // The full library excludes keys queued for deletion, so any local "delete" entry for a key that is
            // listed again is stale (its deletion was reverted, maybe by someone else).
            if (!queryParams.toString()) {
                pendingChangesAPI.clearStaleDeletions("dataKey", sortedData.map(d => d.uuid)).catch(() => {});
            }
        } catch (e: any) {
            if (!opts?.silent) {
                setErrors([e.message]);
                alert({
                    variant: 'error',
                    title: "Error",
                    message: "Failed to load data keys: " + e.message,
                    buttonLabel: "Try again",
                    onClose: () => loadDataKeys(),
                });
            }
        } finally {
            setLoadingDataKeys(false);
        }
    }, [sort]); // Include sort in dependencies

    // Fetch ALL data once without pagination
    const loadUnusedDataKeys = useCallback(async () => {
        setLoadingDataKeys(true);

        try {
            const response = await axios.get<{ data: DataKey[], errors?: string[] }>(`/api/data-keys/unused`);

            // Apply sorting on client side using current sort value
            const sortedData = sortDataKeys(response.data.data, sort);

            setUnusedDataKeys({ data: sortedData, show: true, errors: response.data.errors || [], });
            setCurrentPage(1);
        } catch (e: any) {
            setUnusedDataKeys({ data: [], show: true, errors: [e.message], });
        } finally {
            setLoadingDataKeys(false);
        }
    }, [sort]); // Include sort in dependencies

    // Apply filters and search to get filtered data
    const filteredDataKeys = useMemo(() => {
        let filtered = unusedDataKeys.show ? [...unusedDataKeys.data] : [...allDataKeys];


        if (filter) {
            if (filter === 'published') {
                filtered = filtered.filter(dataKey => !dataKey?.isDraft);
            } else if (filter === 'draft' || filter === 'drafts') {
                filtered = filtered.filter(dataKey => !!dataKey?.isDraft);
            } else if (filter === 'parentKeys') {
                filtered = filtered.filter(dataKey => !!(dataKey?.options || []).length);
            } else if (filter === 'childKeys') {
                const parentIndex = buildDataKeyParentIndex(allDataKeys);
                filtered = filtered.filter(dataKey => (
                    !!dataKey?.uniqueKey && !!(parentIndex.get(dataKey.uniqueKey) || []).length
                ));
            } else if (filter === 'standaloneOptions') {
                const parentIndex = buildDataKeyParentIndex(allDataKeys);
                filtered = filtered.filter(dataKey => isStandaloneOptionKey(dataKey, parentIndex));
            } else {
                filtered = filtered.filter(dataKey => dataKey?.dataType === filter);
            }
        }


        if (searchValue) {
            filtered = filtered.filter(dataKey => matchesDataKeySearch(dataKey, searchValue));
        }

        return filtered;
    }, [allDataKeys, unusedDataKeys, filter, searchValue]);

    const { dataKeys, pagination } = useMemo(() => {
        if (!filteredDataKeys.length) {
            return { dataKeys: [], pagination: undefined };
        }

        const paginatedResult = paginateData(filteredDataKeys, currentPage, itemsPerPage);

        return {
            dataKeys: paginatedResult.data,
            pagination: paginatedResult.pagination,
        };
    }, [filteredDataKeys, currentPage, itemsPerPage]);

    useEffect(() => {
        if (!mounted.current) {
            mounted.current = true;
            if (prefetchDataKeys) loadDataKeys();
        }
    }, [prefetchDataKeys, loadDataKeys]);

    // Reset to page 1 when filter or search changes
    useEffect(() => {
        setCurrentPage(1);
        setSelected([]);
    }, [filter, searchValue]);

    // Re-sort data when sort value changes and we have data
    useEffect(() => {
        if (mounted.current && allDataKeys.length > 0) {
            const sortedData = sortDataKeys([...allDataKeys], sort);
            setAllDataKeys(sortedData);
            setCurrentPage(1);
            setSelected([]);
        }
    }, [sort]); // This effect handles sorting when sort state changes

    /*****************************************************
     ************ SAVE
    ******************************************************/
    const [saving, setSaving] = useState(false);
    // A save also updates every script using the key, which can take a while: show how far it got.
    const [saveProgressKey, setSaveProgressKey] = useState<string | null>(null);

    const saveDataKeys: tDataKeysCtx['saveDataKeys'] = useCallback(async (data, cb) => {
        const progressKey = uuidv4();
        try {
            setSaving(true);
            setSaveProgressKey(progressKey);

            const dataWithNumberVersion = data.map(d => ({
                ...d,
                version: typeof d.version === 'string' ? Number(d.version) : d.version,
            }));

            const response = await axios.post('/api/data-keys/save', {
                data: dataWithNumberVersion,
                broadcastAction: true,
                progressKey,
            } satisfies SaveDataKeysParams);
            const res = response.data as Awaited<ReturnType<typeof actions.saveDataKeys>>;
            // Close the progress before the result alert opens, so two dialogs never close at once.
            setSaveProgressKey(null);

            if (res.errors?.length) {
                alert({
                    title: 'Error',
                    message: res.errors.join(', '),
                    variant: 'error',
                });
                return res;
            } else {
                await loadDataKeys();
                router.refresh();
                const conditionsRewritten = ("info" in res ? res.info?.conditionsRewritten : 0) || 0;
                const warnings = (res as { warnings?: string[] }).warnings || [];
                const messages = [
                    conditionsRewritten
                        ? `${conditionsRewritten} condition${conditionsRewritten === 1 ? ' was' : 's were'} updated to the new name in the scripts using it.`
                        : '',
                    ...warnings,
                ].filter(Boolean);
                alert({
                    message: messages.length ? `Data key saved. ${messages.join(' ')}` : "Data key saved!",
                    variant: 'success',
                    onClose: () => cb?.(),
                });
                return res;
            }
        } catch(e: any) {
            setSaveProgressKey(null);
            alert({
                title: 'Error',
                message: 'Failed to save data key: ' + e.message,
                onClose: () => cb?.(e.message),
            });
            return { success: false, errors: [e.message], };
        } finally {
            setSaving(false);
            setSaveProgressKey(null);
        }
    }, [alert, router.refresh, loadDataKeys]);

    /*****************************************************
     ************ DELETE
    ******************************************************/
    const [deleting, setDeleting] = useState(false);

    const recordDeletionPendingChanges = useCallback(async (keysToDelete: DataKey[]) => {
        if (!keysToDelete.length) return;

        const userId = authenticatedUser?.userId;
        const userName = authenticatedUser?.displayName;

        for (const key of keysToDelete) {
            if (!key?.uuid) continue;

            const snapshot = buildTrackableSnapshot(key);
            if (!snapshot) continue;

            const entityTitle = getDataKeyTitle(key);

            await recordPendingDeletionChange({
                entityId: key.uuid,
                entityType: "dataKey",
                entityTitle,
                snapshot,
                userId,
                userName,
                description: `Marked "${entityTitle}" for deletion`,
            });
        }
    }, [authenticatedUser?.userId, authenticatedUser?.displayName]);

    const deleteDataKeys: tDataKeysCtx['deleteDataKeys'] = useCallback(async (data, replacements, opts) => {
        const keysToDelete = allDataKeys.filter(key => key?.uuid && data.includes(key.uuid));

        try {
            setDeleting(true);

            const response = await axios.delete<DeleteDataKeysResponse>('/api/data-keys', {
                data: {
                    dataKeysIds: data,
                    broadcastAction: true,
                    replacements,
                    allowMissingReplacements: opts?.allowMissingReplacements,
                    scriptRemovals: opts?.scriptRemovals,
                    scriptsOnly: opts?.scriptsOnly,
                    replaceEverywhere: opts?.replaceEverywhere,
                } satisfies DeleteDataKeysParams,
            });

            const res = response.data;

            if (res.errors?.length) throw new Error(res.errors[0]);

            // Scripts-only changes keep the keys, so nothing is queued for deletion.
            if (!opts?.scriptsOnly && !opts?.replaceEverywhere) await recordDeletionPendingChanges(keysToDelete);

            setSelected([]);

            await loadDataKeys();

            router.refresh();

            // A change that touched scripts opens its report, where it can also be reverted.
            if (res.operationId && res.preview?.scriptsChanged) {
                router.push(`/data-keys/merge/history/${res.operationId}?merged=1`);
                return true;
            }

            alert({
                title: 'Success',
                message: opts?.replaceEverywhere
                    ? 'Replaced in every script. The data key remains in the library.'
                    : opts?.scriptsOnly
                    ? 'Selected scripts updated. The data keys remain in the library.'
                    : (replacements && Object.keys(replacements).length
                        ? 'Data key replacements saved and deletion queued successfully!'
                        : 'Data keys deleted successfully!'),
                variant: 'success',
            });
            return true;
        } catch(e: any) {
            alert({
                title: 'Error',
                message: e.message,
                variant: 'error',
            });
            // A rejected delete usually means the local list is stale (e.g. the
            // key became a child option elsewhere) — resync so the UI reflects
            // the state the server enforced.
            await loadDataKeys();
            return false;
        } finally {
            setDeleting(false);
        }
    }, [router.refresh, alert, loadDataKeys, allDataKeys, recordDeletionPendingChanges]);

    /*****************************************************
     ************ MERGE
    ******************************************************/
    const [merging, setMerging] = useState(false);

    const mergeDataKeys: tDataKeysCtx['mergeDataKeys'] = useCallback(async (params) => {
        try {
            setMerging(true);

            const response = await axios.post<MergeDataKeysResponse>('/api/data-keys/merge', params);
            const res = response.data;
            if (res.errors?.length || !res.mergeId) throw new Error(res.errors?.[0] || 'The merge could not be recorded.');

            const deletedIds = new Set(res.preview?.deletedDataKeyIds || []);
            if (deletedIds.size) {
                await recordDeletionPendingChanges(allDataKeys.filter(key => key?.uuid && deletedIds.has(key.uuid)));
            }

            setSelected([]);
            await loadDataKeys();
            router.refresh();
            return res.mergeId;
        } catch (e: any) {
            alert({
                title: 'Error',
                message: e.message,
                variant: 'error',
            });
            await loadDataKeys();
            return null;
        } finally {
            setMerging(false);
        }
    }, [router.refresh, alert, loadDataKeys, allDataKeys, recordDeletionPendingChanges]);

    /*****************************************************
     ************ EXPORT
    ******************************************************/
    const [exporting, setExporting] = useState(false);
    const [exportRequestKey, setExportRequestKey] = useState(Math.random().toString(12).substring(2));

    const exportDataKeys = useCallback(async (
        data: Parameters<tDataKeysCtx['exportDataKeys']>[0],
    ) => {
        try {
            setExporting(true);

            const payload = { ...data, requestKey: exportRequestKey, };

            let res = null as (Awaited<ReturnType<typeof actions.exportDataKeys>> & {
                started?: boolean;
            }) | null;

            await new Promise<any>(resolve => {
                (async () => {
                    const exportFn = async () => {
                        const response = await axios.post<
                            { started?: boolean; } & Awaited<ReturnType<typeof actions.exportDataKeys>>
                        >(`/api/data-keys/export`, payload);
                        return response.data;
                    };

                    res = await exportFn();

                    let exportInterval = setInterval(() => {
                        (async () => {
                            res = await exportFn();
                            if (!res?.started) {
                                resolve(null);
                                clearInterval(exportInterval);
                            }
                        })();
                    }, 10000);
                })();
            });

            if (res && !res?.started) {
                if (res.errors?.length) throw new Error(res.errors[0]);

                await loadDataKeys();

                setSelected([]);

                alert({
                    title: 'Success',
                    message: 'Data exported successfully!',
                    variant: 'success',
                });
            }
        } catch(e: any) {
            alert({
                title: 'Error',
                message: e.message,
                variant: 'error',
            });
        } finally {
            setExporting(false);
        }
    }, [exportRequestKey, alert]);


    /*****************************************************/

    const onSort = useCallback((sortValue = dataKeysSortOpts[0].value) => {
        setSort(sortValue);
        setSelected([]);
        setCurrentPage(1);
    }, []);

    const extractDataKeys: tDataKeysCtx['extractDataKeys'] = useCallback((uuids, opts) => {
        let keys = (uuids || [])
            .map(o => allDataKeys.find(k => (k.uniqueKey === o) || (k.uuid === o))!)
            .filter(k => k);

        if (opts?.withNested) {
            keys.filter(k => Array.isArray(k.options) && k.options.length).forEach(k => {
                const nested = extractDataKeys(k.options, opts);
                keys = [...keys, ...nested];
            });
        }

        return keys.filter((k, i) => keys.map(k => k.uniqueKey).indexOf(k.uniqueKey) === i);
    }, [allDataKeys]);

    const getLatestDataKeys = useCallback(async (opts?: LoadDataKeysOpts) => {
        if (allDataKeysLastFetchedDate) {
            loadDataKeys(
                { dateAfter: allDataKeysLastFetchedDate },
                { appendResults: true, ...opts },
            );
        }
    }, [allDataKeysLastFetchedDate, loadDataKeys]);

    if (errors?.length) return null;

    return (
        <>
            <DataKeysCtx.Provider
                value={{
                    loadingDataKeys,
                    saving,
                    exporting,
                    deleting,
                    dataKeys,
                    allDataKeys,
                    errors,
                    selected,
                    currentDataKeyUuid,
                    sort,
                    filter,
                    searchValue,
                    pagination,
                    currentPage,
                    itemsPerPage,
                    unusedDataKeys,
                    exportRequestKey,
                    setExportRequestKey,
                    getLatestDataKeys,
                    setUnusedDataKeys,
                    setCurrentPage,
                    setSearchValue,
                    extractDataKeys,
                    deleteDataKeys,
                    mergeDataKeys,
                    merging,
                    saveDataKeys,
                    exportDataKeys,
                    setCurrentDataKeyUuid,
                    loadDataKeys,
                    loadUnusedDataKeys,
                    setSelected,
                    setSort,
                    onSort,
                    setFilter,
                }}
            >
                {children}
            </DataKeysCtx.Provider>

            <AlertDialog open={!!saveProgressKey}>
                <AlertDialogContent className="sm:max-w-md">
                    <AlertDialogTitle className="sr-only">Saving the data key</AlertDialogTitle>
                    <AlertDialogDescription className="sr-only">Progress of the save</AlertDialogDescription>
                    {!!saveProgressKey && <DataKeySaveProgress requestKey={saveProgressKey} />}
                </AlertDialogContent>
            </AlertDialog>

            <SocketEventsListener
                events={[
                    {
                        name: 'mode_changed',
                        onEvent: { refreshRouter: true, },
                    },
                    {
                        name: 'update_system',
                        onEvent: { refreshRouter: true, },
                    },
                    {
                        name: 'data_changed',
                        onEvent: { callback: () => getLatestDataKeys({ silent: true, }), },
                    },

                ]}
            />
        </>
    );
}

function sortDataKeys (
    dataKeys: DataKey[],
    sortValue = dataKeysSortOpts[0].value,
) {
    let sorted = [...dataKeys];

    const sortFn = ({ key1, key2, sortDirection, }: {
        sortDirection: 'asc' | 'desc',
        key1: string;
        key2: string;
    }) => {
        key1 = (key1 || '').trim().toLowerCase();
        key2 = (key2 || '').trim().toLowerCase();

        let returnVal = 0;

        if (sortDirection === 'asc') {
            if(key1 < key2) returnVal = -1;
            if(key1 > key2) returnVal = 1;
        } else {
            if(key1 > key2) returnVal = -1;
            if(key1 < key2) returnVal = 1;
        }

        return returnVal;
    };

    switch(sortValue) {
        case 'refId.asc':
            sorted = dataKeys.sort((key1, key2) => sortFn({
                sortDirection: 'asc',
                key1: (key1.refId || '').trim(),
                key2: (key2.refId || '').trim(),
            }));
            break;

        case 'refId.desc':
            sorted = dataKeys.sort((key1, key2) => sortFn({
                sortDirection: 'desc',
                key1: (key1.refId || '').trim(),
                key2: (key2.refId || '').trim(),
            }));
            break;

        case 'key.desc':
            sorted = dataKeys.sort((key1, key2) => sortFn({
                sortDirection: 'desc',
                key1: key1.name,
                key2: key2.name,
            }));
            break;

        case 'label.asc':
            sorted = dataKeys.sort((key1, key2) => sortFn({
                sortDirection: 'asc',
                key1: (key1.label || key1.name || '').trim(),
                key2: (key2.label || key2.name || '').trim(),
            }));
            break;

        case 'label.desc':
            sorted = dataKeys.sort((key1, key2) => sortFn({
                sortDirection: 'desc',
                key1: (key1.label || key1.name || '').trim(),
                key2: (key2.label || key2.name || '').trim(),
            }));
            break;

        case 'type.asc':
            sorted = dataKeys.sort((key1, key2) => sortFn({
                sortDirection: 'asc',
                key1: (key1.dataType || '').trim(),
                key2: (key2.dataType || '').trim(),
            }));
            break;

        case 'type.desc':
            sorted = dataKeys.sort((key1, key2) => sortFn({
                sortDirection: 'desc',
                key1: (key1.dataType || '').trim(),
                key2: (key2.dataType || '').trim(),
            }));
            break;

        case 'createdAt.asc':
            sorted = dataKeys.sort((key1, key2) => sortFn({
                sortDirection: 'asc',
                key1: new Date(key1.createdAt || '').getTime().toString(),
                key2: new Date(key2.createdAt || '').getTime().toString(),
            }));
            break;

        case 'createdAt.desc':
            sorted = dataKeys.sort((key1, key2) => sortFn({
                sortDirection: 'desc',
                key1: new Date(key1.createdAt || '').getTime().toString(),
                key2: new Date(key2.createdAt || '').getTime().toString(),
            }));
            break;

        case 'updatedAt.asc':
            sorted = dataKeys.sort((key1, key2) => sortFn({
                sortDirection: 'asc',
                key1: new Date(key1.updatedAt || '').getTime().toString(),
                key2: new Date(key2.updatedAt || '').getTime().toString(),
            }));
            break;

        case 'updatedAt.desc':
            sorted = dataKeys.sort((key1, key2) => sortFn({
                sortDirection: 'desc',
                key1: new Date(key1.updatedAt || '').getTime().toString(),
                key2: new Date(key2.updatedAt || '').getTime().toString(),
            }));
            break;

        default:
            sorted = dataKeys.sort((key1, key2) => sortFn({
                sortDirection: 'asc',
                key1: key1.name,
                key2: key2.name,
            }));
    }

    return sorted;
}
