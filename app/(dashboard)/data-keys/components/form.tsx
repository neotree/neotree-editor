"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { LinkedListNoticeBanner } from '@/components/linked-option-lists/notice';
import { useForm, Controller } from 'react-hook-form';
import { ArrowLeftRightIcon, EditIcon, ExternalLinkIcon, EyeIcon, MoreVertical, PlusIcon, TrashIcon } from 'lucide-react';
import { arrayMoveImmutable } from "array-move";
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { v4 as uuidv4 } from "uuid";
import axios from "axios";
import { useQueryState } from "nuqs";

import { LockStatus } from '@/components/lock-status';
import { type DataKeyFormData, useDataKeysCtx } from '@/contexts/data-keys';
import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";

import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useConfirmModal } from '@/hooks/use-confirm-modal';
import { Checkbox } from "@/components/ui/checkbox";
import { DataTable } from '@/components/data-table';
import { dataKeyTypes } from '@/constants';
import { Loader } from '@/components/loader';
import { SelectModal } from "@/components/select-modal";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { TableCell, TableRow } from "@/components/ui/table";
import { Separator } from "@/components/ui/separator";
import { useIsLocked } from '@/hooks/use-is-locked';
import { isNuidManagedDataKey, getNuidFieldTypeForDataKey, NUID_FIELD_TYPE_LABELS, NUID_SUPPORTED_KEYS_DESCRIPTION } from '@/lib/nuid-search';
import { useAppContext } from "@/contexts/app";
import { useContentViewOnly } from "@/hooks/use-content-lock";
import { cn } from "@/lib/utils";
import type { SaveDataKeysResponse } from "@/databases/mutations/data-keys/_save";
import type { UpdateDataKeysRefsResponse } from "@/databases/mutations/data-keys/_update_data_keys_refs";
import type { DataKey } from '@/contexts/data-keys';
import { buildDataKeyParentIndex, getDataKeyParentTitle, wouldCreateDataKeyCycle } from '@/lib/data-key-children';
import { normalizeDataKeyType } from '@/lib/data-key-types';
import { fetchDataKeyUnlinkImpact, type DeleteImpactItem } from './delete-confirmation';
import { DataKeyOptionChangeDialog, type OptionChangeRequest } from './option-change-dialog';
import {
    getOptionReplacementCandidates,
    isReplaceableOption,
    replaceOptionEdit,
    undoOptionEdit,
    unlinkOptionEdit,
    type DataKeyOptionEdits,
} from '@/lib/data-key-option-edits';
import { MergeChangeTotals, MergeReport } from './merge/merge-report';
import { Callout } from './merge/shared';
import type { OperationPreview } from '@/databases/mutations/data-keys';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { DataKeySaveProgress } from '@/components/data-key-save-progress';
import { DataKeyLabelNotice, DataKeyNameNotice, useDataKeyDuplicateCheck } from './duplicate-notice';
import { getFractionLabels, getFractionStorageKeys, isFractionDataType, validateFractionDataKey } from '@/lib/fraction-data-keys';

/** Opens the script's NUID Search page on the field. */
function getNuidUsageHref(usage: { scriptId: string; fieldIndex?: number | null; }) {
    return Number.isFinite(usage.fieldIndex)
        ? `/script/${usage.scriptId}?nuidSearchField=${usage.fieldIndex}`
        : `/script/${usage.scriptId}`;
}

type SaveRefsImpact = NonNullable<NonNullable<SaveDataKeysResponse['info']>['refs']>;

export function DataKeyForm(props: {
    disabled?: boolean;
}) {
    const { loadingDataKeys, } = useDataKeysCtx();
    
    if (loadingDataKeys) return <Loader overlay />;

    return <Form {...props} />;
}

function Form({
    disabled,
}: {
    disabled?: boolean;
}) {
    const { dataKeyId, } = useParams();
    const router = useRouter();
    const searchParams = useSearchParams();

    const { allDataKeys: dataKeys, loadingDataKeys, saving, saveDataKeys, getLatestDataKeys } = useDataKeysCtx();
    const { confirm, } = useConfirmModal();
    const viewOnly = useContentViewOnly("dataKeys", null);

    const dataKey = useMemo(() => dataKeys.find(k => (
        (k.uuid === dataKeyId) ||
        (k.uniqueKey === dataKeyId)
    )), [dataKeys, dataKeyId]);
    const prefill = useMemo(() => ({
        name: searchParams.get('name') || '',
        label: searchParams.get('label') || '',
        dataType: searchParams.get('dataType') || '',
    }), [searchParams]);
    // Opened from a script's data key check to create a key for one of its references: an existing
    // key can be used for that reference instead. Only a path back into a script is followed.
    const returnTo = useMemo(() => {
        const value = searchParams.get('returnTo') || '';
        return /^\/script\/[^/]/.test(value) && !value.startsWith('//') ? value : '';
    }, [searchParams]);

    const isLocked = useIsLocked({
        isDraft: !!dataKey?.isDraft,
        userId: dataKey?.draftCreatedByUserId,
    });

    const isReadOnly = !!disabled || isLocked || viewOnly;

    const isNuidManaged = isNuidManagedDataKey(dataKey as any);
    // Keys created for NUID Search edit like any other key; the note below the key says
    // how NUID Search pages follow the change.
    const optionsLocked = isReadOnly;

    const [shouldResetForm, setShouldResetForm] = useState(false);
    const [currentDataKey, setCurrentDataKey] = useState(dataKey);
    const {
        control,
        register,
        handleSubmit,
        watch,
        setValue,
        getValues,
    } = useForm({
        defaultValues: {
            ...dataKey,
            name: dataKey?.name || prefill.name || '',
            refId: dataKey?.refId || '',
            dataType: dataKey?.dataType || prefill.dataType || '',
            confidential: dataKey ? !!dataKey.confidential : true,
            confidentialLabelOnly: dataKey ? !!dataKey.confidentialLabelOnly : false,
            label: dataKey?.label || prefill.label || '',
            options: dataKey?.options || [],
            metadata: dataKey?.metadata || {},
            version: dataKey?.version || 1,
            deletedUniqueKeys: [] as string[],
            optionReplacements: {} as Record<string, string>,
        },
    });

    const dataType = watch('dataType');
    const uniqueKeyValue = watch('uniqueKey');
    const options = watch('options');
    const nameValue = watch('name');
    const labelValue = watch('label');
    const confidential = !!watch('confidential');
    const confidentialLabelOnly = !!watch('confidentialLabelOnly');
    const metadataValue = watch('metadata');
    const isFractionKey = isFractionDataType(dataType);
    const fractionLabels = useMemo(() => getFractionLabels(metadataValue), [metadataValue]);
    const savedFractionLabels = useMemo(() => getFractionLabels(dataKey?.metadata), [dataKey?.metadata]);
    const fractionLabelsChanged = isFractionKey && (
        fractionLabels.numeratorLabel !== savedFractionLabels.numeratorLabel ||
        fractionLabels.denominatorLabel !== savedFractionLabels.denominatorLabel
    );
    const fractionErrors = useMemo(
        () => validateFractionDataKey({ dataType, metadata: metadataValue }),
        [dataType, metadataValue],
    );
    const optionsSignature = useMemo(() => JSON.stringify(options || []), [options]);
    const savedOptionsSignature = useMemo(() => JSON.stringify(dataKey?.options || []), [dataKey?.options]);

    const [previewingImpact, setPreviewingImpact] = useState(false);
    const [impactPreview, setImpactPreview] = useState<UpdateDataKeysRefsResponse['affected']>();
    const [impactPreviewStats, setImpactPreviewStats] = useState<UpdateDataKeysRefsResponse['info']>();
    const [saveImpact, setSaveImpact] = useState<SaveRefsImpact>();
    // Saving unlinks rewrites the parent's screens: it is previewed first, and
    // the saved change is recorded so it can be reviewed and reverted.
    const [unlinkReview, setUnlinkReview] = useState<{
        payload: DataKeyFormData;
        loading: boolean;
        preview: OperationPreview | null;
        error: string;
        /** The preview's progress channel. */
        progressKey: string;
    } | null>(null);
    // In the URL: saving reloads the library, which remounts this form.
    const [savedUnlinkOperationId, setSavedUnlinkOperationId] = useQueryState('change', {
        defaultValue: '',
        clearOnDefault: true,
        shallow: true,
    });
    // Unlink / Replace of options: confirmed (with where they are used) before being queued.
    const [optionChange, setOptionChange] = useState<null | {
        request: OptionChangeRequest;
        impact: DeleteImpactItem[];
        loading: boolean;
        error: string;
    }>(null);

    const dataTypeInfo = dataKeyTypes.find(t => t.value === dataType);

    useEffect(() => {
        if (
            (dataKey && shouldResetForm) || 
            (
                isLocked && 
                dataKey && 
                (JSON.stringify({ ...dataKey }) !== JSON.stringify({ ...currentDataKey })) &&
                (JSON.stringify(options) !== JSON.stringify(dataKey.options))
            )
        ) {
            setShouldResetForm(false);
            setCurrentDataKey(dataKey);
            setValue('name', dataKey?.name || prefill.name || '');
            setValue('refId', dataKey?.refId || '');
            setValue('dataType', dataKey?.dataType || prefill.dataType || '');
            setValue('confidential', dataKey ? !!dataKey.confidential : true);
            setValue('confidentialLabelOnly', dataKey ? !!dataKey.confidentialLabelOnly : false);
            setValue('label', dataKey?.label || prefill.label || '');
            setValue('options', dataKey?.options || []);
            setValue('metadata', dataKey?.metadata || {});
            setValue('version', dataKey?.version || 1);
            setValue('deletedUniqueKeys', [] as string[]);
        }
    }, [dataKey, options, currentDataKey, isLocked, shouldResetForm, setValue]);

    const buildPreviewPayload = useCallback(() => {
        const values = getValues();
        return [{
            uuid: (values as any)?.uuid || dataKey?.uuid || '',
            uniqueKey: (values as any)?.uniqueKey || dataKey?.uniqueKey || '',
            name: values.name || '',
            label: values.label || '',
            dataType: values.dataType || '',
            confidential: !!values.confidential,
            confidentialLabelOnly: !!values.confidentialLabelOnly,
            refId: values.refId || '',
            options: values.options || [],
            metadata: values.metadata || {},
            version: typeof values.version === 'string' ? Number(values.version) : values.version,
        }];
    }, [getValues, dataKey?.uuid, dataKey?.uniqueKey]);

    const loadImpactPreview = useCallback(async () => {
        if (!dataKey?.uuid && !dataKey?.uniqueKey) {
            setImpactPreview(undefined);
            setImpactPreviewStats(undefined);
            return;
        }

        try {
            setPreviewingImpact(true);
            const response = await axios.post<UpdateDataKeysRefsResponse>('/api/data-keys/refs-preview', {
                data: buildPreviewPayload(),
            });
            setImpactPreview(response.data.affected);
            setImpactPreviewStats(response.data.info);
        } catch (e: any) {
            setImpactPreview(undefined);
            setImpactPreviewStats(undefined);
        } finally {
            setPreviewingImpact(false);
        }
    }, [dataKey?.uuid, dataKey?.uniqueKey, buildPreviewPayload]);

    useEffect(() => {
        if (!dataKey) return;
        const changed = (
            `${nameValue || ''}` !== `${dataKey.name || ''}` ||
            `${labelValue || ''}` !== `${dataKey.label || ''}` ||
            `${uniqueKeyValue || ''}` !== `${dataKey.uniqueKey || ''}` ||
            `${dataType || ''}` !== `${dataKey.dataType || ''}` ||
            !!confidential !== !!dataKey.confidential ||
            !!confidentialLabelOnly !== !!dataKey.confidentialLabelOnly ||
            fractionLabelsChanged ||
            optionsSignature !== savedOptionsSignature
        );
        if (!changed) {
            setImpactPreview(undefined);
            setImpactPreviewStats(undefined);
            return;
        }

        const timeout = setTimeout(() => {
            loadImpactPreview();
        }, 350);

        return () => clearTimeout(timeout);
    }, [
        dataKey,
        nameValue,
        labelValue,
        uniqueKeyValue,
        dataType,
        confidential,
        confidentialLabelOnly,
        fractionLabelsChanged,
        fractionLabels.numeratorLabel,
        fractionLabels.denominatorLabel,
        optionsSignature,
        savedOptionsSignature,
        loadImpactPreview,
    ]);

    // A NUID Search field takes its type from its key: a new type the mobile app can show
    // changes the fields that use this key (a choice becomes a search, or the reverse); any
    // other type leaves them in error until they are linked to another key.
    const nuidTypeChange = useMemo(() => {
        if (!dataKey || !dataType) return null;
        const from = getNuidFieldTypeForDataKey(dataKey);
        const to = getNuidFieldTypeForDataKey({ dataType });
        if (from === to) return null;
        const usages = (impactPreview?.usages || []).filter(u => u.kind === 'script_nuid_search_field');
        return { usages, checking: previewingImpact, to };
    }, [dataKey, dataType, impactPreview, previewingImpact]);

    const onSave = handleSubmit(async (data) => {
        if (isReadOnly) return;

        const uuid = (data as any)?.uuid || dataKey?.uuid || uuidv4();
        const uniqueKey = (data as any)?.uniqueKey ?? dataKey?.uniqueKey ?? null;
        // Reconcile removals from the snapshot this form opened with. This also
        // prevents a remove-then-readd sequence from being sent as an unlink.
        const finalOptions = data.options || [];
        const baseOptions = currentDataKey?.options || [];
        const removedOptions = baseOptions.filter(option => !finalOptions.includes(option));
        const payload = {
            ...data,
            uuid,
            uniqueKey,
            deletedUniqueKeys: removedOptions,
            ...(currentDataKey ? { baseOptions } : {}),
            version: typeof data.version === "string" ? Number(data.version) : data.version,
        } as DataKeyFormData & {
            uuid: string;
            uniqueKey?: string | null;
        };

        setValue("uuid" as any, uuid);
        if (uniqueKey) {
            setValue("uniqueKey" as any, uniqueKey);
        }

        if (removedOptions.length) {
            await reviewUnlinks(payload as unknown as DataKeyFormData);
            return;
        }
        await performSave(payload as unknown as DataKeyFormData);
    });

    const performSave = async (payload: DataKeyFormData) => {
        const res = await saveDataKeys([{ ...payload }]);
        await getLatestDataKeys();
        setShouldResetForm(true);
        if (res && 'info' in res) {
            setSaveImpact(res.info?.refs);
        }
        if (res && !res.errors?.length) {
            setValue('deletedUniqueKeys', []);
            setValue('optionReplacements', {});
            if ('operationId' in res && res.operationId) setSavedUnlinkOperationId(res.operationId);
        }
        return res;
    };

    const reviewUnlinks = async (payload: DataKeyFormData) => {
        const progressKey = uuidv4();
        setUnlinkReview({ payload, loading: true, preview: null, error: '', progressKey });
        try {
            const response = await axios.post<SaveDataKeysResponse>('/api/data-keys/save/preview', { data: [payload], progressKey });
            setUnlinkReview((current) => current && ({
                ...current,
                loading: false,
                preview: response.data.preview || null,
                error: response.data.errors?.[0] || '',
            }));
        } catch (e: any) {
            setUnlinkReview((current) => current && ({ ...current, loading: false, error: e.message || 'Preview failed.' }));
        }
    };

    const isFormDisabled = isReadOnly || saving;

    // Same key / same label as an existing data key: checked for a new key, and for an existing
    // key's name or label once it changes (its own never conflicts with itself).
    const typedName = watch('name');
    const typedLabel = watch('label');
    const duplicateCheck = useDataKeyDuplicateCheck({
        name: typedName,
        label: typedLabel,
        uuid: dataKey?.uuid,
        checkName: !dataKey || `${typedName || ''}`.trim() !== `${dataKey.name || ''}`.trim(),
        checkLabel: !dataKey || `${typedLabel || ''}`.trim().toLowerCase() !== `${dataKey.label || ''}`.trim().toLowerCase(),
        enabled: !isReadOnly,
    });
    // Back to the script's data key check, with the repair for that reference open on this key.
    const chooseExistingKey = !returnTo || !!dataKey ? undefined : (key: { uniqueKey: string; }) => {
        router.push(`${returnTo}${returnTo.includes('?') ? '&' : '?'}dataKeyRepairTarget=${encodeURIComponent(key.uniqueKey)}`);
    };

    // One row per stored option, in order. Options whose data key no longer exists get a placeholder row
    // instead of being skipped, so row actions always act on the option they show.
    const children = useMemo((): ((typeof dataKeys)[0] & { missing?: boolean; })[] => {
        return (options || []).map(o => dataKeys.find(k => k.uniqueKey === o) || {
            uniqueKey: o,
            name: '(missing data key)',
            label: o,
            dataType: '',
            missing: true,
        } as unknown as (typeof dataKeys)[0] & { missing?: boolean });
    }, [dataKeys, options]);

    // Parents that link this key as a child option — shown so users understand
    // why the key cannot be deleted from the library and where to unlink it.
    const linkedParents = useMemo(() => {
        if (!dataKey?.uniqueKey) return [];
        return buildDataKeyParentIndex(dataKeys).get(dataKey.uniqueKey) || [];
    }, [dataKeys, dataKey?.uniqueKey]);

    // Only keys that keep the option pool healthy are offered: no self-link, no
    // circular references, and — once the pool has a single type — only keys of
    // that same type, so every child always has valid replacement candidates.
    // The description tells users WHY a key they searched for may be missing.
    const { addableDataKeys, addableDescription } = useMemo(() => {
        const parentUniqueKey = `${dataKey?.uniqueKey || uniqueKeyValue || ''}`.trim();
        const childTypes = new Set(children.map(k => normalizeDataKeyType(k.dataType)).filter(Boolean));
        const requiredType = childTypes.size === 1 ? Array.from(childTypes)[0] : null;
        const requiredTypeLabel = requiredType ? (children[0]?.dataType || requiredType) : '';

        const filtered = dataKeys.filter(k => {
            if (!k.uniqueKey || options.includes(k.uniqueKey)) return false;
            if (parentUniqueKey && k.uniqueKey === parentUniqueKey) return false;
            if (requiredType && normalizeDataKeyType(k.dataType) !== requiredType) return false;
            if (parentUniqueKey && wouldCreateDataKeyCycle({
                dataKeys,
                parentUniqueKey,
                childUniqueKey: k.uniqueKey,
            })) return false;
            return true;
        });

        return {
            addableDataKeys: filtered,
            addableDescription: requiredType
                ? `Only ${requiredTypeLabel} data keys are listed, to match the existing options. Already-linked keys and keys that would create circular references are hidden.`
                : 'Already-linked keys and keys that would create circular references are hidden.',
        };
    }, [dataKeys, options, children, dataKey?.uniqueKey, uniqueKeyValue]);

    // Unlinking removes an option from this data key and from every question it owns; replacing puts
    // another library key in its place there. The child stays in the library either way. Only options
    // that were part of the last-saved list change questions; unsaved additions are just edited locally.
    const savedOptions = useMemo(() => dataKey?.options || [], [dataKey?.options]);

    const getOptionEdits = useCallback((): DataKeyOptionEdits => ({
        options: getValues('options') || [],
        deletedUniqueKeys: getValues('deletedUniqueKeys') || [],
        optionReplacements: getValues('optionReplacements') || {},
    }), [getValues]);

    const setOptionEdits = useCallback((edits: DataKeyOptionEdits) => {
        setValue('options', edits.options);
        setValue('deletedUniqueKeys', edits.deletedUniqueKeys);
        setValue('optionReplacements', edits.optionReplacements);
    }, [setValue]);

    const openOptionChange = useCallback(async (mode: OptionChangeRequest['mode'], childrenToChange: DataKey[]) => {
        if (!childrenToChange.length) return;
        const request: OptionChangeRequest = { mode, children: childrenToChange };

        const savedChildren = childrenToChange.filter(child => (
            !!dataKey?.uniqueKey && savedOptions.includes(child.uniqueKey)
        ));
        setOptionChange({ request, impact: [], loading: !!savedChildren.length, error: '' });
        if (!savedChildren.length) return;

        try {
            const impact = await fetchDataKeyUnlinkImpact(
                dataKey!.uniqueKey,
                savedChildren.map(child => child.uniqueKey),
            );
            setOptionChange(current => current?.request === request ? { ...current, impact, loading: false } : current);
        } catch (e: any) {
            setOptionChange(current => current?.request === request
                ? { ...current, loading: false, error: e.message || 'Failed to check option usage.' }
                : current);
        }
    }, [dataKey, savedOptions]);

    const applyOptionChange = useCallback((replacementUniqueKey?: string) => {
        const request = optionChange?.request;
        if (!request) return;
        let edits = getOptionEdits();
        if (request.mode === 'replace' && replacementUniqueKey) {
            edits = replaceOptionEdit(edits, { child: request.children[0].uniqueKey, replacement: replacementUniqueKey, savedOptions });
        } else {
            request.children.forEach(child => {
                edits = unlinkOptionEdit(edits, { child: child.uniqueKey, savedOptions });
            });
        }
        setOptionEdits(edits);
        setOptionChange(null);
    }, [optionChange, getOptionEdits, setOptionEdits, savedOptions]);

    const replacementCandidates = useMemo(() => {
        const request = optionChange?.request;
        if (request?.mode !== 'replace' || !request.children[0]) return [];
        return getOptionReplacementCandidates({
            dataKeys,
            parentUniqueKey: `${dataKey?.uniqueKey || uniqueKeyValue || ''}`,
            child: request.children[0],
        }).sort((a, b) => `${a.name || a.uniqueKey}`.localeCompare(`${b.name || b.uniqueKey}`));
    }, [optionChange?.request, dataKeys, dataKey?.uniqueKey, uniqueKeyValue]);

    // Queued unlinks are applied on save — this keeps them reviewable (and
    // undoable) instead of invisible between removal and save.
    const pendingUnlinkKeys = watch('deletedUniqueKeys');
    const pendingReplacementsMap = watch('optionReplacements');
    const pendingUnlinks = useMemo(() => {
        return (pendingUnlinkKeys || []).map(uniqueKey => {
            const child = dataKeys.find(k => k.uniqueKey === uniqueKey);
            const replacementKey = (pendingReplacementsMap || {})[uniqueKey] || '';
            const replacement = !replacementKey ? undefined : dataKeys.find(k => k.uniqueKey === replacementKey);
            return {
                uniqueKey,
                title: child?.name || child?.label || uniqueKey,
                replacementTitle: !replacementKey ? '' : (replacement?.name || replacement?.label || replacementKey),
            };
        });
    }, [pendingUnlinkKeys, pendingReplacementsMap, dataKeys]);

    const undoUnlink = useCallback((uniqueKey: string) => {
        setOptionEdits(undoOptionEdit(getOptionEdits(), { uniqueKey, savedOptions }));
    }, [getOptionEdits, setOptionEdits, savedOptions]);

    const pendingReplacementCount = pendingUnlinks.filter(item => !!item.replacementTitle).length;
    const pendingRemovalCount = pendingUnlinks.length - pendingReplacementCount;
    const describePendingChanges = () => [
        pendingRemovalCount ? `unlinking ${pendingRemovalCount === 1 ? 'an option' : `${pendingRemovalCount} options`}` : '',
        pendingReplacementCount ? `replacing ${pendingReplacementCount === 1 ? 'an option' : `${pendingReplacementCount} options`}` : '',
    ].filter(Boolean).join(' and ');

    // While saving, the save progress dialog (data keys context) shows what is happening instead.
    const displayLoader = loadingDataKeys;

    const renderAffectedTables = useCallback((affected?: UpdateDataKeysRefsResponse['affected']) => {
        if (!affected) return null;

        const getUsageLinkLabel = (usage: NonNullable<UpdateDataKeysRefsResponse['affected']>['usages'][number]) => {
            if (usage.kind === 'screen') return 'screen';
            if (usage.kind === 'screen_field') return 'field';
            if (usage.kind === 'screen_item') return 'item';
            if (usage.kind === 'screen_field_item') return 'field item';
            if (usage.kind === 'diagnosis') return 'diagnosis';
            if (usage.kind === 'diagnosis_symptom' || usage.kind === 'problem_symptom') return 'symptom';
            if (usage.kind === 'problem') return 'problem';
            if (usage.kind === 'script_nuid_search_field') return 'NUID search field';
            return 'open';
        };

        const getUsageHref = (usage: NonNullable<UpdateDataKeysRefsResponse['affected']>['usages'][number]) => {
            if (usage.kind === 'script_nuid_search_field') return getNuidUsageHref(usage);
            if (usage.kind === 'screen_field' && usage.screenId && usage.id) {
                return `/script/${usage.scriptId}/screen/${usage.screenId}?field=${usage.id}`;
            }
            if (usage.kind === 'screen_field' && usage.screenId && Number.isFinite(usage.fieldIndex)) {
                return `/script/${usage.scriptId}/screen/${usage.screenId}?field=${usage.fieldIndex}`;
            }
            if (usage.kind === 'screen_item' && usage.screenId && usage.id) {
                return `/script/${usage.scriptId}/screen/${usage.screenId}?item=${usage.id}`;
            }
            if (usage.kind === 'screen_item' && usage.screenId && Number.isFinite(usage.screenItemIndex)) {
                return `/script/${usage.scriptId}/screen/${usage.screenId}?item=${usage.screenItemIndex}`;
            }
            if (
                usage.kind === 'screen_field_item'
                && usage.screenId
                && Number.isFinite(usage.fieldIndex)
                && usage.id
            ) {
                return `/script/${usage.scriptId}/screen/${usage.screenId}?field=${usage.fieldIndex}&fieldItem=${usage.id}`;
            }
            if (
                usage.kind === 'screen_field_item'
                && usage.screenId
                && Number.isFinite(usage.fieldIndex)
                && Number.isFinite(usage.fieldItemIndex)
            ) {
                return `/script/${usage.scriptId}/screen/${usage.screenId}?field=${usage.fieldIndex}&fieldItem=${usage.fieldItemIndex}`;
            }
            if (usage.kind === 'screen_field_item' && usage.screenId && Number.isFinite(usage.fieldIndex)) {
                return `/script/${usage.scriptId}/screen/${usage.screenId}?field=${usage.fieldIndex}`;
            }
            if (usage.kind === 'diagnosis_symptom' && usage.diagnosisId && usage.id) {
                return `/script/${usage.scriptId}/diagnosis/${usage.diagnosisId}?symptom=${usage.id}`;
            }
            if (usage.kind === 'diagnosis_symptom' && usage.diagnosisId && Number.isFinite(usage.diagnosisSymptomIndex)) {
                return `/script/${usage.scriptId}/diagnosis/${usage.diagnosisId}?symptom=${usage.diagnosisSymptomIndex}`;
            }
            if (usage.kind === 'diagnosis_symptom' && usage.diagnosisId) {
                return `/script/${usage.scriptId}/diagnosis/${usage.diagnosisId}`;
            }
            if (usage.problemId) return `/script/${usage.scriptId}/problem/${usage.problemId}`;
            if (usage.diagnosisId) return `/script/${usage.scriptId}/diagnosis/${usage.diagnosisId}`;
            if (usage.screenId) return `/script/${usage.scriptId}/screen/${usage.screenId}`;
            return `/script/${usage.scriptId}`;
        };

        const usageByScript = new Map<string, NonNullable<UpdateDataKeysRefsResponse['affected']>['usages']>();
        (affected.usages || []).forEach((usage) => {
            const current = usageByScript.get(usage.scriptId) || [];
            current.push(usage);
            usageByScript.set(usage.scriptId, current);
        });

        const scriptRows = (affected.scripts || []).map((script) => ({
            ...script,
            usages: usageByScript.get(script.scriptId) || [],
        }));

        return (
            <div className="space-y-3">                
                <DataTable
                    title={`Affected scripts (${scriptRows.length})`}
                    rowRenderer={({ props, cells, rowIndex }) => {
                        const row = scriptRows[rowIndex];
                        if (!row) return null;

                        return (
                            <Fragment key={row.scriptId || rowIndex}>
                                <TableRow {...props}>
                                    {cells}
                                </TableRow>

                                {!!row.usages.length && (
                                    <TableRow {...props} className={cn(props.className, 'bg-yellow-50 dark:bg-yellow-950/40 hover:bg-yellow-50 dark:hover:bg-yellow-950/60 p-0')}>
                                        <TableCell colSpan={cells.length} className="p-0">
                                            <div className="flex flex-col gap-y-2">
                                                {row.usages.map((usage, index) => {
                                                    return (
                                                        <div key={`${usage.kind}-${usage.id}-${index}`} className="text-xs">
                                                            <div className="flex items-center gap-x-2 p-2 px-4">
                                                                <div className="font-medium">{usage.title}</div>
                                                                <div className="text-muted-foreground">{usage.location}</div>
                                                                <div className="ml-auto flex gap-x-2">
                                                                    <Link
                                                                        href={getUsageHref(usage)}
                                                                        target="_blank"
                                                                        rel="noopener noreferrer"
                                                                        className="flex items-center gap-x-1"
                                                                    >
                                                                        {getUsageLinkLabel(usage)}
                                                                        <ExternalLinkIcon className="h-3 w-3" />
                                                                    </Link>
                                                                </div>
                                                            </div>
                                                            {(index < row.usages.length - 1) && <Separator />}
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
                    columns={[
                        { name: 'Script title' },
                        { name: 'Script ID' },
                        { name: 'Matches', align: 'right' },
                        {
                            name: 'Usage links',
                            cellClassName: 'min-w-[220px]',
                            cellRenderer({ rowIndex }) {
                                const script = scriptRows[rowIndex];
                                if (!script?.usages.length) {
                                    return <span className="text-xs text-muted-foreground">No direct usage links</span>;
                                }

                                const visibleUsages = script.usages.slice(0, 3);

                                return (
                                    <div className="flex flex-wrap items-center gap-2 text-xs">
                                        {visibleUsages.map((usage, index) => (
                                            <Link
                                                key={`${usage.kind}-${usage.id}-${index}`}
                                                href={getUsageHref(usage)}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="inline-flex items-center gap-1 rounded border px-2 py-1 text-primary hover:bg-primary/10"
                                            >
                                                <span>{usage.title || getUsageLinkLabel(usage)}</span>
                                                <ExternalLinkIcon className="h-3 w-3" />
                                            </Link>
                                        ))}
                                        {script.usages.length > visibleUsages.length && (
                                            <span className="text-muted-foreground">
                                                +{script.usages.length - visibleUsages.length} more
                                            </span>
                                        )}
                                    </div>
                                );
                            },
                        },
                        {
                            name: '',
                            align: 'right',
                            cellClassName: 'w-12',
                            cellRenderer({ rowIndex }) {
                                const script = scriptRows[rowIndex];
                                if (!script?.scriptId) return null;

                                return (
                                    <Link
                                        href={`/script/${script.scriptId}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        title="Open script"
                                    >
                                        <ExternalLinkIcon className="h-4 w-4 text-primary" />
                                    </Link>
                                );
                            },
                        },
                    ]}
                    data={scriptRows.map(s => [
                        s.scriptTitle || '',
                        s.scriptId || '',
                        `${s.usages.length}`,
                        '',
                        '',
                    ])}
                />
            </div>
        );
    }, []);


    return (
        <>
            {displayLoader && <Loader overlay />}

            <DataKeyOptionChangeDialog
                request={optionChange?.request || null}
                parentTitle={dataKey?.name || nameValue || dataKey?.label || 'this data key'}
                impact={optionChange?.impact || []}
                loadingImpact={optionChange?.loading}
                impactError={optionChange?.error}
                candidates={replacementCandidates}
                currentOptions={options || []}
                onOpenChange={(open) => {
                    if (!open) setOptionChange(null);
                }}
                onConfirm={applyOptionChange}
            />

            <Card>
                <CardContent>
                    <CardHeader>
                        <CardTitle>{!dataKey ? 'New' : 'Edit'} data key</CardTitle>
                        <CardDescription className="hidden">{''}</CardDescription>
                    </CardHeader>

                    <div className="flex-1 flex flex-col py-2 px-0 gap-y-4 overflow-y-auto">
                        {isLocked && (
                            <div>
                                <LockStatus 
                                    card
                                    isDraft={!!dataKey?.isDraft}
                                    userId={dataKey?.draftCreatedByUserId}
                                    dataType="data key"
                                />
                            </div>
                        )}

                        <Controller 
                            control={control}
                            name="dataType"
                            disabled={isFormDisabled}
                            rules={{ required: true, }}
                            render={({ field: { value, onChange, } }) => {
                                return (
                                    <>
                                        <div className="px-4">
                                            <Label htmlFor="name">Data type *</Label>
                                            <Select
                                                value={value}
                                                name="name"
                                                disabled={isFormDisabled}
                                                onValueChange={val => {
                                                    onChange(val);

                                                    const dataTypeInfo = dataKeyTypes.find(t => t.value === val);
                                                    const savedOptions = dataKey?.options || [];
                                                    const pendingUnlinks = getValues('deletedUniqueKeys') || [];

                                                    if (!dataTypeInfo?.hasChildren) {
                                                        // The options leave with the type change, so they must leave the screens that show
                                                        // them too: queue them as unlinks, reviewed (exact changes) before saving.
                                                        const leaving = (getValues('options') || []).filter(o => savedOptions.includes(o));
                                                        setValue('deletedUniqueKeys', Array.from(new Set([...pendingUnlinks, ...leaving])));
                                                        setValue('options', []);
                                                        // nothing is left to take their place
                                                        setValue('optionReplacements', {});
                                                    } else {
                                                        // Back to a type with options: the saved options return, so they are no longer unlinked.
                                                        setValue('options', savedOptions);
                                                        setValue('deletedUniqueKeys', pendingUnlinks.filter(k => !savedOptions.includes(k)));
                                                        setValue('optionReplacements', {});
                                                    }
                                                }}
                                            >
                                                <SelectTrigger>
                                                    <SelectValue placeholder="Select type" />
                                                </SelectTrigger>
                                                <SelectContent>
                                                    <SelectGroup>
                                                        {dataKeyTypes.map((t) => (
                                                            <SelectItem key={t.value} value={t.value}>
                                                                {t.label}
                                                            </SelectItem>
                                                        ))}
                                                    </SelectGroup>
                                                </SelectContent>
                                            </Select>
                                            {!!nuidTypeChange && (nuidTypeChange.checking || !!nuidTypeChange.usages.length) && (
                                                <div className="mt-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
                                                    {nuidTypeChange.checking ? 'Checking NUID Search pages that use this key…' : (
                                                        <>
                                                            <div>
                                                                {nuidTypeChange.usages.length} NUID Search field{nuidTypeChange.usages.length === 1 ? ' uses' : 's use'} this key.{' '}
                                                                {nuidTypeChange.to ? (
                                                                    <>After saving, {nuidTypeChange.usages.length === 1 ? 'it becomes a' : 'they become'} <b>{NUID_FIELD_TYPE_LABELS[nuidTypeChange.to]}</b>{nuidTypeChange.usages.length === 1 ? ' field' : ' fields'} on the app. Check the conditions that use {nuidTypeChange.usages.length === 1 ? 'it' : 'them'}.</>
                                                                ) : (
                                                                    <>The mobile app can&apos;t show a <b>{dataType}</b> key on the NUID Search page, so after saving {nuidTypeChange.usages.length === 1 ? 'it shows' : 'they show'} an error and block publishing until {nuidTypeChange.usages.length === 1 ? 'it is' : 'each is'} linked to another key. {NUID_SUPPORTED_KEYS_DESCRIPTION}</>
                                                                )}
                                                            </div>
                                                            <ul className="mt-1 list-disc pl-5">
                                                                {nuidTypeChange.usages.map(u => (
                                                                    <li key={`${u.scriptId}:${u.id}`}>
                                                                        <a className="underline" href={getNuidUsageHref(u)} target="_blank" rel="noopener noreferrer">
                                                                            {u.scriptTitle || 'Script'}: {u.title}
                                                                        </a>
                                                                    </li>
                                                                ))}
                                                            </ul>
                                                        </>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    </>
                                );
                            }}
                        />

                        <div className="px-4">
                            <Label htmlFor="name">Key *</Label>
                            <Input
                                disabled={isFormDisabled}
                                {...register('name', {
                                    disabled: isFormDisabled,
                                    required: true,
                                })}
                            />
                            {isNuidManaged && (
                                <span className="block text-xs text-muted-foreground">
                                    Created for NUID Search. Edit it like any other key: NUID Search pages that use it
                                    pick up the new key, label and options. If you change its data type, link those
                                    fields to a matching key on the script&apos;s NUID Search page.
                                </span>
                            )}
                            <DataKeyNameNotice check={duplicateCheck} onUseKey={chooseExistingKey} />
                        </div>

                        <div className="px-4">
                            <Label htmlFor="label">Label *</Label>
                            <Input 
                                disabled={isFormDisabled}
                                {...register('label', {
                                    disabled: isFormDisabled,
                                    required: true,
                                })}
                            />
                            <DataKeyLabelNotice check={duplicateCheck} onUseKey={chooseExistingKey} />
                        </div>

                        {isFractionKey && (
                            <div className="px-4 flex flex-col gap-y-2">
                                <div className="flex flex-col gap-y-5 sm:gap-y-0 sm:flex-row sm:gap-x-2">
                                    <div className="sm:flex-1">
                                        <Label htmlFor="numeratorLabel">Numerator label *</Label>
                                        <Input
                                            id="numeratorLabel"
                                            name="numeratorLabel"
                                            disabled={isFormDisabled}
                                            value={`${metadataValue?.numeratorLabel ?? ''}`}
                                            onChange={e => setValue(
                                                'metadata',
                                                { ...getValues('metadata'), numeratorLabel: e.target.value },
                                                { shouldDirty: true },
                                            )}
                                        />
                                    </div>

                                    <div className="sm:flex-1">
                                        <Label htmlFor="denominatorLabel">Denominator label *</Label>
                                        <Input
                                            id="denominatorLabel"
                                            name="denominatorLabel"
                                            disabled={isFormDisabled}
                                            value={`${metadataValue?.denominatorLabel ?? ''}`}
                                            onChange={e => setValue(
                                                'metadata',
                                                { ...getValues('metadata'), denominatorLabel: e.target.value },
                                                { shouldDirty: true },
                                            )}
                                        />
                                    </div>
                                </div>
                                <span className="text-xs text-muted-foreground">
                                    A fraction is captured as two numbers shown together. Example: blood pressure, with
                                    numerator label Systolic and denominator label Diastolic, is captured as 120 / 80.
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    The two numbers are saved separately
                                    as <span className="font-mono">{getFractionStorageKeys(nameValue || 'KEY').numeratorKey}</span> and{' '}
                                    <span className="font-mono">{getFractionStorageKeys(nameValue || 'KEY').denominatorKey}</span>.
                                    Use these keys in conditions.
                                </span>
                                {fractionErrors
                                    .filter(error => /different/.test(error))
                                    .map(error => (
                                        <p key={error} className="text-xs text-destructive">{error}</p>
                                    ))}
                            </div>
                        )}

                        <div className="px-4 hidden">
                            <Label htmlFor="refId">Ref ID</Label>
                            <Input 
                                disabled={isFormDisabled}
                                {...register('refId', {
                                    disabled: isFormDisabled,
                                    required: false,
                                })}
                            />
                        </div>

                        <div className="px-4">
                            <div className="flex items-center space-x-2">
                                <Switch
                                    id="dataKeyConfidential"
                                    checked={confidential}
                                    disabled={isFormDisabled}
                                    onCheckedChange={checked => {
                                        if (!checked && confidential) {
                                            confirm(
                                                () => setValue('confidential', false, { shouldDirty: true }),
                                                {
                                                    title: 'Disable confidentiality?',
                                                    message: 'You are about to mark this Data Key as non-confidential. This can expose sensitive data in linked scripts. Only continue if you fully understand the impact.',
                                                    danger: true,
                                                },
                                            );
                                            return;
                                        }

                                        setValue('confidential', checked, { shouldDirty: true });
                                        if (checked && confidentialLabelOnly) {
                                            setValue('confidentialLabelOnly', false, { shouldDirty: true });
                                        }
                                    }}
                                />
                                <Label htmlFor="dataKeyConfidential">Confidential</Label>
                            </div>
                            <span className="text-xs text-muted-foreground">
                                Hides this Data Key&apos;s value and label everywhere it is used.
                            </span>
                        </div>

                        <div className="px-4">
                            <div className="flex items-center space-x-2">
                                <Switch
                                    id="dataKeyConfidentialLabelOnly"
                                    checked={confidentialLabelOnly}
                                    disabled={isFormDisabled || confidential}
                                    onCheckedChange={checked => {
                                        if (!checked && confidentialLabelOnly) {
                                            confirm(
                                                () => setValue('confidentialLabelOnly', false, { shouldDirty: true }),
                                                {
                                                    title: 'Disable label-only confidentiality?',
                                                    message: 'You are about to mark this Data Key\'s label as non-confidential. This can expose sensitive labels (e.g. names) in exports. Only continue if you fully understand the impact.',
                                                    danger: true,
                                                },
                                            );
                                            return;
                                        }

                                        setValue('confidentialLabelOnly', checked, { shouldDirty: true });
                                    }}
                                />
                                <Label htmlFor="dataKeyConfidentialLabelOnly">Confidential (label only)</Label>
                            </div>
                            <span className="text-xs text-muted-foreground">
                                Hides only this Data Key&apos;s label (e.g. a healthcare worker&apos;s name) from exports, while
                                keeping its value exportable. Disabled while &quot;Confidential&quot; is on above.
                            </span>
                        </div>

                        <Controller
                            control={control}
                            name="options"
                            disabled={isFormDisabled}
                            render={({ field: { value, onChange, }, }) => {
                                if (!dataTypeInfo?.hasChildren) return <></>;

                                return (
                                    <div className="mt-4 pt-4 border-t border-t-border">
                                        <LinkedListNoticeBanner
                                            member={uniqueKeyValue ? { kind: 'data_key', dataKeyId: uniqueKeyValue } : null}
                                            refreshKey={dataKey?.options}
                                            className="mb-4"
                                        />
                                        <DataTable
                                            sortable={!optionsLocked}
                                            onSort={(oldIndex: number, newIndex: number) => {
                                                if (optionsLocked) return;
                                                const sorted = arrayMoveImmutable([...value], oldIndex, newIndex);
                                                onChange(sorted);
                                            }}
                                            search={{}}
                                            title="Options"
                                            headerActions={optionsLocked ? null : (
                                                <>
                                                    {children.length > 1 && (
                                                        <SelectModal
                                                            multiple
                                                            search={{
                                                                placeholder: 'Search options',
                                                            }}
                                                            description="Selected options will be removed from this data key and from the questions in scripts that list them through it. They stay in the library."
                                                            options={children.map(k => ({
                                                                value: k.uniqueKey,
                                                                label: k.name,
                                                                caption: k.dataType || '',
                                                                description: k.label,
                                                            }))}
                                                            trigger={(
                                                                <Button
                                                                    variant="ghost"
                                                                    className="w-auto h-auto text-destructive hover:text-destructive"
                                                                >
                                                                    <TrashIcon className="w-4 h-4 mr-2" />
                                                                    Unlink
                                                                </Button>
                                                            )}
                                                            onSelect={(selectedOptions) => {
                                                                const chosen = selectedOptions
                                                                    .map(o => children.find(k => k.uniqueKey === `${o.value}`)!)
                                                                    .filter(k => k);
                                                                if (chosen.length) setTimeout(() => openOptionChange('unlink', chosen), 0);
                                                            }}
                                                        />
                                                    )}

                                                    <SelectModal
                                                        multiple
                                                        search={{
                                                            placeholder: 'Search data keys',
                                                        }}
                                                        description={addableDescription}
                                                        options={addableDataKeys.map(k => ({
                                                            label: k.name,
                                                            value: k.uniqueKey,
                                                            caption: k.dataType || '',
                                                            description: k.label,
                                                        }))}
                                                        trigger={(
                                                            <Button 
                                                                variant="ghost"
                                                                className="w-auto h-auto"
                                                            >
                                                                <PlusIcon className="w-4 h-4 mr-2" />
                                                                Add
                                                            </Button>
                                                        )}
                                                        onSelect={(keys) => {
                                                            const added = keys.map(k => `${k.value}`);
                                                            onChange([...value, ...added]);

                                                            // Re-adding a child cancels its pending unlink.
                                                            const addedSet = new Set(added);
                                                            const currentDeleted = getValues('deletedUniqueKeys') || [];
                                                            if (currentDeleted.some(k => addedSet.has(k))) {
                                                                setValue('deletedUniqueKeys', currentDeleted.filter(k => !addedSet.has(k)));
                                                                const currentReplacements = { ...(getValues('optionReplacements') || {}) };
                                                                added.forEach(k => delete currentReplacements[k]);
                                                                setValue('optionReplacements', currentReplacements);
                                                            }
                                                        }}
                                                    />
                                                </>
                                            )}
                                            noDataMessage={(
                                                <div className="mt-4 flex flex-col items-center justify-center gap-y-2">
                                                    <div>Data keys has no options</div>
                                                </div>
                                            )}
                                            columns={[
                                                {
                                                    name: 'Key',
                                                },
                                                {
                                                    name: 'Label',
                                                },
                                                {
                                                    name: 'Data type',
                                                },

                                                {
                                                    name: '',
                                                    align: 'right',
                                                    cellClassName: 'w-20',
                                                    cellRenderer({ rowIndex }) {
                                                        // Rows render from `children` (one per option, with a
                                                        // placeholder for an option missing from the library).
                                                        const child = children[rowIndex];

                                                        if (!child) return null;

                                                        return (
                                                            <>
                                                                <DropdownMenu>
                                                                    <DropdownMenuTrigger>
                                                                        <MoreVertical className="h-4 w-4" />
                                                                    </DropdownMenuTrigger>

                                                                    <DropdownMenuContent>
                                                                        {!child.missing && (
                                                                            <DropdownMenuItem asChild>
                                                                                <Link
                                                                                    href={`/data-keys/edit/${child.uuid}`}
                                                                                    target="_blank"
                                                                                    rel="noopener noreferrer"
                                                                                >
                                                                                    {isReadOnly ? (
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
                                                                        )}

                                                                        {!optionsLocked && (
                                                                            <DropdownMenuItem
                                                                                disabled={!isReplaceableOption(child)}
                                                                                onClick={() => setTimeout(() => openOptionChange('replace', [child]), 0)}
                                                                            >
                                                                                <ArrowLeftRightIcon className="h-4 w-4 mr-2 shrink-0" />
                                                                                <span>
                                                                                    Replace
                                                                                    {!isReplaceableOption(child) && (
                                                                                        // a disabled item shows no tooltip: say why here
                                                                                        <span className="block text-xs">
                                                                                            {child.missing ? 'Missing from the library' : 'Has options of its own'}: unlink instead
                                                                                        </span>
                                                                                    )}
                                                                                </span>
                                                                            </DropdownMenuItem>
                                                                        )}

                                                                        {!optionsLocked && (
                                                                            <DropdownMenuItem
                                                                                className="text-destructive"
                                                                                onClick={() => setTimeout(() => openOptionChange('unlink', [child]), 0)}
                                                                            >
                                                                                <TrashIcon className="h-4 w-4 mr-2" /> Unlink
                                                                            </DropdownMenuItem>
                                                                        )}
                                                                    </DropdownMenuContent>
                                                                </DropdownMenu>
                                                            </>
                                                        );
                                                    },
                                                }
                                            ]}
                                            data={children.map(v => [
                                                v.name || '',
                                                v.label || '',
                                                v.dataType || '',
                                                '',
                                            ])}
                                        />
                                    </div>
                                );
                            }}  
                        />
                    </div>

                    <br />

                    <div className="px-4 space-y-4">
                        {!!savedUnlinkOperationId && !pendingUnlinks.length && (
                            <Callout variant="info" className="flex flex-wrap items-center gap-x-2">
                                <span>Option changes saved as drafts. You can review exactly what changed, and revert it until it is published.</span>
                                <Link href={`/data-keys/merge/history/${savedUnlinkOperationId}`} className="text-primary hover:underline">
                                    View changes
                                </Link>
                            </Callout>
                        )}

                        <Dialog open={!!unlinkReview} onOpenChange={(open) => !open && !saving && setUnlinkReview(null)}>
                            <DialogContent className="max-w-2xl">
                                <DialogHeader>
                                    <DialogTitle>Review changes before saving</DialogTitle>
                                    <DialogDescription>
                                        {describePendingChanges().replace(/^./, c => c.toUpperCase())} updates every question in the
                                        scripts that list {pendingUnlinks.length === 1 ? 'it' : 'them'} through this data key. This is exactly what will change.
                                    </DialogDescription>
                                </DialogHeader>
                                <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
                                    {unlinkReview?.loading ? (
                                        <DataKeySaveProgress requestKey={unlinkReview.progressKey} preview />
                                    ) : unlinkReview?.error ? (
                                        <Callout variant="error">{unlinkReview.error}</Callout>
                                    ) : unlinkReview?.preview ? (
                                        <>
                                            {!!unlinkReview.preview.conflicts.length && (
                                                <Callout variant="error">
                                                    <div className="font-medium">Other people have unpublished changes here.</div>
                                                    <ul className="mt-1 list-inside list-disc">
                                                        {unlinkReview.preview.conflicts.map((conflict, index) => (
                                                            <li key={`${conflict.title}-${index}`}>
                                                                {conflict.userName} — {conflict.kind === 'script' ? 'script' : 'data key'} “{conflict.title}”
                                                            </li>
                                                        ))}
                                                    </ul>
                                                    <div className="mt-1">Save after those changes are published or discarded.</div>
                                                </Callout>
                                            )}
                                            <MergeChangeTotals totals={unlinkReview.preview.report.totals} />
                                            <MergeReport report={unlinkReview.preview.report} emptyMessage="No script changes." />
                                            <div className="text-xs text-muted-foreground">
                                                Saved as drafts; you can revert it from the data key history until it is published.
                                            </div>
                                        </>
                                    ) : null}
                                </div>
                                <DialogFooter>
                                    <Button variant="outline" disabled={saving} onClick={() => setUnlinkReview(null)}>
                                        Back
                                    </Button>
                                    <Button
                                        disabled={saving || !unlinkReview || unlinkReview.loading || !!unlinkReview.error
                                            || !unlinkReview.preview || !!unlinkReview.preview.conflicts.length}
                                        onClick={async () => {
                                            if (!unlinkReview) return;
                                            const res = await performSave(unlinkReview.payload);
                                            if (res && !res.errors?.length) setUnlinkReview(null);
                                        }}
                                    >
                                        Save
                                    </Button>
                                </DialogFooter>
                            </DialogContent>
                        </Dialog>

                        {!!pendingUnlinks.length && !isReadOnly && (
                            <div className="rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 space-y-3">
                                <div className="font-medium text-amber-950 dark:text-amber-100">
                                    Pending option changes ({pendingUnlinks.length})
                                </div>
                                <div className="text-sm text-amber-900 dark:text-amber-100">
                                    Applied when you save, to every question in the scripts that list these options through this data key. Cancelling discards them.
                                </div>
                                <div className="space-y-1">
                                    {pendingUnlinks.map(item => (
                                        <div
                                            key={item.uniqueKey}
                                            className="flex items-center justify-between gap-x-2 rounded border border-amber-200 dark:border-amber-800 bg-white dark:bg-background px-2 py-1 text-sm"
                                        >
                                            <div className="min-w-0 truncate">
                                                <span className="font-medium">{item.title}</span>
                                                <span className="text-muted-foreground">
                                                    {item.replacementTitle
                                                        ? <> — replaced by <span className="font-medium text-foreground">{item.replacementTitle}</span></>
                                                        : ' — unlinked and removed from linked questions'}
                                                </span>
                                            </div>
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                className="h-auto w-auto px-2 py-1 text-xs"
                                                onClick={() => undoUnlink(item.uniqueKey)}
                                            >
                                                Undo
                                            </Button>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {!!linkedParents.length && (
                            <div className="rounded-md border border-border p-3 space-y-3">
                                <div className="font-medium">Linked parents ({linkedParents.length})</div>
                                <div className="text-sm text-muted-foreground">
                                    This data key is a child option of the data keys below. It cannot be deleted from the library while linked — unlink it from each parent first.
                                </div>
                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                    {linkedParents.map(parent => (
                                        <Link
                                            key={parent.uniqueKey}
                                            href={`/data-keys/edit/${parent.uuid}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-primary hover:bg-primary/10"
                                        >
                                            <span>{getDataKeyParentTitle(parent)}</span>
                                            <ExternalLinkIcon className="h-3 w-3" />
                                        </Link>
                                    ))}
                                </div>
                            </div>
                        )}

                        {(!!dataKey || !!saveImpact?.affected) && (
                            <div className="rounded-md border border-border p-3 space-y-3">
                                <div className="flex items-center justify-between gap-x-2">
                                    <div className="font-medium">Affected entities</div>
                                    {!!dataKey && (
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={previewingImpact || isFormDisabled}
                                            onClick={() => loadImpactPreview()}
                                        >
                                            {previewingImpact ? 'Refreshing...' : 'Refresh Preview'}
                                        </Button>
                                    )}
                                </div>

                                {!!impactPreview && (
                                    <>
                                        <div className="text-sm">
                                            Before update: {(impactPreview.scripts?.length || 0)} scripts, {(impactPreview.screens?.length || 0)} screens, {(impactPreview.diagnoses?.length || 0)} diagnoses
                                        </div>
                                        {renderAffectedTables(impactPreview)}
                                    </>
                                )}
                                {!impactPreview && !!dataKey && !previewingImpact && (
                                    <div className="text-sm text-muted-foreground">
                                        No pending impact preview yet. Change key, label, type, or confidentiality to load preview.
                                    </div>
                                )}

                                {!!saveImpact?.affected && (
                                    <>
                                        <div className="text-sm">
                                            After update: {(saveImpact.affected.scripts?.length || 0)} scripts, {(saveImpact.affected.screens?.length || 0)} screens, {(saveImpact.affected.diagnoses?.length || 0)} diagnoses
                                        </div>
                                        {renderAffectedTables(saveImpact.affected)}
                                    </>
                                )}

                                {!!impactPreviewStats && (
                                    <div className="text-xs text-muted-foreground">
                                        Preview matching: {impactPreviewStats.matchedByUniqueKey} key-id, {impactPreviewStats.matchedByLegacyName} legacy-name, {impactPreviewStats.matchedByLegacyLabel} legacy-label, {impactPreviewStats.ambiguousLegacySkips} ambiguous skipped
                                    </div>
                                )}

                                {!!saveImpact?.info && (
                                    <div className="text-xs text-muted-foreground">
                                        Save matching: {saveImpact.info.matchedByUniqueKey} key-id, {saveImpact.info.matchedByLegacyName} legacy-name, {saveImpact.info.matchedByLegacyLabel} legacy-label, {saveImpact.info.ambiguousLegacySkips} ambiguous skipped
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    <CardFooter className="gap-x-2 mt-4">
                        <div className="ml-auto" />

                        <Button
                            variant="ghost"
                            onClick={() => {
                                if (pendingUnlinks.length && !isReadOnly) {
                                    confirm(() => router.push('/data-keys'), {
                                        title: 'Discard pending option changes?',
                                        message: `You have ${pendingUnlinks.length} pending option change${pendingUnlinks.length === 1 ? '' : 's'} that will be lost if you leave without saving.`,
                                        positiveLabel: 'Leave',
                                        danger: true,
                                    });
                                    return;
                                }
                                router.push('/data-keys');
                            }}
                        >
                            Cancel
                        </Button>

                        {!isReadOnly && (
                            <Button
                                onClick={() => onSave()}
                                disabled={isFormDisabled || previewingImpact || duplicateCheck.blocked || !!fractionErrors.length}
                                title={duplicateCheck.blocked ? 'This data key already exists' : undefined}
                            >
                                Save
                            </Button>
                        )}
                    </CardFooter>
                </CardContent>
            </Card>
        </>
    );
}
