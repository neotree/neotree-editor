"use client"

import { useCallback, useMemo, useState, useEffect } from "react"
import { Controller, useForm } from "react-hook-form"
import axios from "axios"
import Link from "next/link"

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useDataKeysCtx } from "@/contexts/data-keys"
import type { getLeanAlias } from "@/app/actions/aliases"
import { SelectDataKey } from "@/components/select-data-key"
import { CONDITIONAL_EXP_EXAMPLE } from "@/constants"
import type { ScriptField as FieldType } from "@/types"
import { DialogClose } from "@/components/ui/dialog"
import { Modal } from "@/components/modal"
import { Button } from "@/components/ui/button"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { FieldTypes, nuidSearchOptions, PERIOD_FIELD_FORMATS } from "@/constants/fields"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { DateTimePicker } from "@/components/datetime-picker"
import { Checkbox } from "@/components/ui/checkbox"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { validateDropdownValues } from "@/lib/validate-dropdown-values"
import { cn } from "@/lib/utils"
import { isEmpty } from "@/lib/isEmpty"
import { Title } from "../title"
import type { useScreenForm } from "../../hooks/use-screen-form"
import { useField } from "../../hooks/use-field"
import { FieldItems } from "./field-items"
import { useAlertModal } from "@/hooks/use-alert-modal"
import { ConditionalExpressionModal } from "@/components/conditional-expression-modal"
import { CalculationEditor, ConditionEditor, useConditionKeys } from "@/components/conditional-expression"
import { useFieldKeyCollisions } from "@/components/field-key-collisions"
import { useConfirmModal } from "@/hooks/use-confirm-modal"
import { collectNewOutcomeKeyCollisions, type ConditionKey } from "@/lib/conditional-expression"
import { ParentKeyOptionsHint } from "./parent-key-options-hint"
import { LinkedListNoticeBanner } from "@/components/linked-option-lists/notice"
import { fractionFieldPatch, getFractionStorageKeys } from "@/lib/fraction-data-keys"

type Props = {
  open: boolean
  disabled?: boolean
  field?: {
    index: number
    data: FieldType
  }
  /** The field is a column of a table screen: worded as a column and given a column heading. */
  isColumn?: boolean
  /** Persisted field used to grandfather only pre-existing key collisions. */
  baselineField?: FieldType
  form: ReturnType<typeof useScreenForm>
  onClose: () => void
  scriptId: any
  unavailableOutcomeKeys?: Record<string, string>
}

export function Field<P = {}>({ open, field: fieldProp, baselineField, isColumn, form, scriptId, unavailableOutcomeKeys, disabled: disabledProp, onClose }: Props & P) {
  const { confirm: confirmDiscard } = useConfirmModal()
  const { extractDataKeys } = useDataKeysCtx()
  const { alert } = useAlertModal()

  const { data: field, index: fieldIndex } = { ...fieldProp }

  const [showForm, setShowForm] = useState(!!field)

  const { getDefaultValues } = useField(
    !field
      ? undefined
      : {
          ...field,
        },
  )

  const listStyle = form.watch("listStyle")
  const screenKeyId = form.getValues("keyId")
  const screenRefIdDataKey = form.getValues("refIdDataKey")

  const screenDataKey = useMemo(() => {
    const keyId = screenKeyId || screenRefIdDataKey
    const [key] = !keyId ? [null] : extractDataKeys([keyId])
    return key
  }, [screenKeyId, screenRefIdDataKey, extractDataKeys])

  const {
    control,
    reset: resetForm,
    register,
    getValues,
    watch,
    setValue,
    handleSubmit,
    formState: { isDirty: fieldFormIsDirty },
  } = useForm({
    defaultValues: getDefaultValues(),
  })
  const [alias, setAlias] = useState("")
  const { conditionKeys, keysLoading, keysReady } = useConditionKeys()
  const [conditionHasErrors, setConditionHasErrors] = useState(false)
  const [calculationHasErrors, setCalculationHasErrors] = useState(false)

  const type = watch("type")
  const format = watch("format")
  const key = watch("key")
  const keyId = watch("keyId")
  const label = watch("label")
  const optional = watch("optional")
  const printable = watch("printable")
  const ips = watch("ips")
  const confidential = watch("confidential")
  const confidentialLabelOnly = watch("confidentialLabelOnly")
  const maxDate = watch("maxDate")
  const minDate = watch("minDate")
  const maxTime = watch("maxTime")
  const minTime = watch("minTime")
  const prePopulate = watch("prePopulate")
  const defaultValue = watch("defaultValue")
  const values = watch("values")
  const items = watch("items")
  const unit = watch("unit")
  const valuesOptions = watch("valuesOptions")
  const editable = watch("editable")
  const printDisplayColumns = watch('printDisplayColumns');
  const numeratorLabel = watch("numeratorLabel")
  const denominatorLabel = watch("denominatorLabel")
  const reservedKeyCollisions = useMemo(
    () => collectNewOutcomeKeyCollisions(
      { screens: [{ type: "form", fields: [{ fieldId: field?.fieldId, key, label, items }] }] },
      { screens: [{ type: "form", fields: baselineField ? [baselineField] : [] }] },
    ),
    [baselineField, field?.fieldId, items, key, label],
  )

  const valuesErrors = useMemo(() => validateDropdownValues(values), [values])

  // The screen as it would look once this field is saved, so a key clash shows
  // up here rather than at publish time.
  const condition = watch("condition")
  const screenFields = form.watch("fields")
  const screenRepeatable = form.watch("repeatable")
  const candidateFields = useMemo(() => {
    const siblings: FieldType[] = screenFields || []
    const edited = { fieldId: fieldProp?.data?.fieldId, key, label, type, condition }
    if (fieldProp && fieldProp.index >= 0) {
      return siblings.map((f, i) => (i === fieldProp.index ? { ...f, ...edited } : f))
    }
    return [...siblings, edited as FieldType]
  }, [screenFields, fieldProp, key, label, type, condition])

  const keyCollisions = useFieldKeyCollisions({
    fields: candidateFields as any,
    repeatable: screenRepeatable,
    keys: conditionKeys,
  })
  const currentKeyCollisions = keyCollisions.forKey(key)

  // Keys on the parent screen (incl. this field), so conditions can reference
  // sibling fields that haven't been saved yet. Deduplication + precedence is
  // handled by mergeConditionKeys inside ConditionEditor.
  const localConditionKeys = useMemo<ConditionKey[]>(() => {
    const siblings: FieldType[] = form.getValues("fields") || []
    const arr: ConditionKey[] = siblings.map((f) => ({
      name: `${f?.key || ""}`.trim(),
      label: `${f?.key || ""}${f?.label ? ` - ${f.label}` : ""}`,
      dataType: f?.type,
    }))
    if (key) arr.push({ name: `${key}`.trim(), label: `${key}${label ? ` - ${label}` : ""}`, dataType: type })
    return arr.filter((k) => !!k.name)
  }, [form, key, label, type])

  const isDateField = useMemo(() => type === "date" || type === "datetime", [type])
  const isTimeField = useMemo(() => type === "time", [type])
  const isTextField = useMemo(() => type === "text", [type])
  const isPeriodField = useMemo(() => type === "period", [type])
  const isNumberField = useMemo(() => type === "number", [type])
  const isDropdownField = useMemo(() => type === "dropdown", [type])
  const isMultiSelectField = useMemo(() => type === "multi_select", [type])
  const isFractionField = useMemo(() => type === "fraction", [type])


  const getAlias = useCallback(async (name: string) => {
    if (!name) return
    try {
      const res = await axios.get<Awaited<ReturnType<typeof getLeanAlias>>>(
        "/api/aliases/lean?data=" + JSON.stringify({ script: scriptId, name: name }),
      )
      setAlias(res?.data?.alias || "")
    } catch (err) {
      setAlias("")
    }
  }, [])

  useEffect(() => {
    getAlias(key)
  }, [getAlias, key])

  const disabled = useMemo(() => !!disabledProp, [disabledProp])

  const onSave = handleSubmit(async (data) => {
    const normalizeCharacterLimit = (value?: string) => {
      const trimmed = `${value || ""}`.trim()
      if (!trimmed) return { value: "", valid: true }

      const parsed = Number(trimmed)
      const isValid = Number.isInteger(parsed) && parsed > 0

      return {
        value: isValid ? `${parsed}` : trimmed,
        valid: isValid,
      }
    }

    const normalizedMinLength = normalizeCharacterLimit(data.minLength)
    const normalizedMaxLength = normalizeCharacterLimit(data.maxLength)

    if (!normalizedMinLength.valid) {
      alert({
        title: "Invalid minimum characters",
        message: "Minimum characters must be a whole number greater than 0.",
        variant: "error",
      })
      return
    }

    if (!normalizedMaxLength.valid) {
      alert({
        title: "Invalid maximum characters",
        message: "Maximum characters must be a whole number greater than 0.",
        variant: "error",
      })
      return
    }

    if (
      normalizedMinLength.value &&
      normalizedMaxLength.value &&
      Number(normalizedMinLength.value) > Number(normalizedMaxLength.value)
    ) {
      alert({
        title: "Invalid character range",
        message: "Minimum characters cannot be greater than maximum characters.",
        variant: "error",
      })
      return
    }

    const normalizedData = {
      ...data,
      tableHeading: `${data.tableHeading || ""}`.trim(),
      minLength: normalizedMinLength.value,
      maxLength: normalizedMaxLength.value,
    }

    if (!isEmpty(fieldIndex) && field) {
      // shouldDirty: editing an existing field must count as an unsaved change of the screen, or
      // leaving the page dropped the edit without a warning.
      form.setValue(
        "fields",
        form.getValues("fields").map((f, i) => ({
          ...f,
          ...(i === fieldIndex ? normalizedData : null),
        })),
        { shouldDirty: true },
      )
    } else {
      form.setValue("fields", [...form.getValues("fields"), normalizedData], { shouldDirty: true })
    }
    onClose()
  })

  const valuesParsed = useMemo(() => {
    return (values || "")
      .split("\n")
      .map((v = "") => v.trim())
      .map((value) => {
        const valueSplit = value.split(",")
        return { value: valueSplit[0], label: valueSplit[1] }
      })
      .filter((o) => o.value && o.label)
  }, [values])

  const dataKey = useMemo(() => {
    const [key] = !keyId ? [null] : extractDataKeys([keyId])
    return key
  }, [keyId, extractDataKeys])

  const inheritedConfidential = useMemo(() => {
    return !!dataKey?.confidential
  }, [dataKey?.confidential])

  const inheritedConfidentialLabelOnly = useMemo(() => {
    return !!dataKey?.confidentialLabelOnly
  }, [dataKey?.confidentialLabelOnly])

  // Follows the data key. Done on load too, so it does not count as an edit (opening a page must
  // not leave "unsaved changes"); choosing another key marks the form changed on its own.
  useEffect(() => {
    if (!!confidential !== inheritedConfidential) {
      setValue("confidential", inheritedConfidential, { shouldDirty: false, })
    }
  }, [confidential, inheritedConfidential, setValue]);

  useEffect(() => {
    if (!!confidentialLabelOnly !== inheritedConfidentialLabelOnly) {
      setValue("confidentialLabelOnly", inheritedConfidentialLabelOnly, { shouldDirty: false, })
    }
  }, [confidentialLabelOnly, inheritedConfidentialLabelOnly, setValue]);

  // A fraction field shows its data key's numerator and denominator labels (same rule as above:
  // following the key on load is not an edit).
  const inheritedNumeratorLabel = useMemo(() => fractionFieldPatch(dataKey).numeratorLabel, [dataKey])
  const inheritedDenominatorLabel = useMemo(() => fractionFieldPatch(dataKey).denominatorLabel, [dataKey])

  useEffect(() => {
    if (!isFractionField || !dataKey) return
    if ((numeratorLabel || "") !== (inheritedNumeratorLabel || "")) {
      setValue("numeratorLabel", inheritedNumeratorLabel || "", { shouldDirty: false, })
    }
    if ((denominatorLabel || "") !== (inheritedDenominatorLabel || "")) {
      setValue("denominatorLabel", inheritedDenominatorLabel || "", { shouldDirty: false, })
    }
  }, [isFractionField, dataKey, numeratorLabel, denominatorLabel, inheritedNumeratorLabel, inheritedDenominatorLabel, setValue]);

  const isKeyDisabled = disabled || !!field;

  return (
    <>
      <Modal
        open={open}
        contentProps={{ className: "sm:max-w-2xl" }}
        onOpenChange={(open) => {
          const applyOpenChange = () => {
            if (!open) onClose()
            resetForm(getDefaultValues())
            setShowForm(!!field)
          }
          // Closing with unsaved changes (Esc, clicking outside, Cancel) asks first, in the app's dialog
          if (!open && fieldFormIsDirty) {
            confirmDiscard(applyOpenChange, {
              title: "Discard changes?",
              message: `Discard your changes to this ${isColumn ? "column" : "field"}?`,
              positiveLabel: "Discard",
              negativeLabel: "Keep editing",
              danger: true,
            })
            return
          }
          applyOpenChange()
        }}
        title={isColumn ? (field ? "Edit column" : "New column") : (field ? "Edit field" : "New field")}
        actions={
          <>
            <span className={cn("text-danger text-xs", disabled && "hidden")}>* Required</span>

            <div className="flex-1" />

            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>

            <Button
              disabled={disabled || !type || !!reservedKeyCollisions.length || (showForm && (conditionHasErrors || calculationHasErrors))}
              onClick={() => {
                if (!showForm) {
                  setShowForm(true)
                  resetForm({
                    ...getDefaultValues(),
                    type,
                  })
                } else {
                  setValue(
                    "valuesOptions",
                    valuesOptions.filter((o) => o.optionLabel && o.key),
                    { shouldDirty: true },
                  )
                  onSave()
                }
              }}
            >
              {showForm ? "Save" : "Continue"}
            </Button>
          </>
        }
      >
        {!showForm ? (
          <RadioGroup
            defaultValue={type}
            onValueChange={(value) => setValue("type", value, { shouldDirty: true })}
            className="flex flex-col gap-y-4"
          >
            {FieldTypes.map((t) => (
              <div key={t.name} className="flex items-center space-x-2">
                <RadioGroupItem value={t.name} id={t.name} />
                <Label htmlFor={t.name}>{t.label}</Label>
              </div>
            ))}
          </RadioGroup>
        ) : (
          <div className="flex flex-col gap-y-5">
            <>
              <Title>Field type</Title>

              <div>
                <Label htmlFor="type">Type *</Label>
                <Select
                  value={type}
                  required
                  name="type"
                  disabled
                  onValueChange={(value) => {
                    setValue("type", value as typeof type, { shouldDirty: true })
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select type" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectLabel>User role</SelectLabel>
                      {FieldTypes.map((t) => (
                        <SelectItem key={t.name} value={t.name}>
                          {t.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
            </>

            <>
              <Title>Flow control</Title>
              <div>
                <Label htmlFor="condition">Conditional expression <ConditionalExpressionModal /></Label>
                <Controller
                  control={control}
                  name="condition"
                  render={({ field: { value, onChange } }) => (
                    <ConditionEditor
                      id="condition"
                      rows={5}
                      value={value || ""}
                      onChange={onChange}
                      keys={conditionKeys}
                      extraKeys={localConditionKeys}
                      keysLoading={keysLoading}
                      keysReady={keysReady}
                      unavailableKeys={unavailableOutcomeKeys}
                      disabled={disabled}
                      initialValue={field?.condition || ""}
                      onValidityChange={setConditionHasErrors}
                    />
                  )}
                />
                <span className="text-xs text-muted-foreground">Example: {CONDITIONAL_EXP_EXAMPLE}</span>
              </div>
            </>

            <>
              <Title>Properties</Title>

              <div className="flex flex-col gap-y-5 sm:gap-y-0 sm:flex-row sm:gap-x-2 sm:items-center">
                <div>
                  <Label error={!disabled && !key} htmlFor="key">
                    Key *
                  </Label>
                  <SelectDataKey
                    modal
                    value={key}
                    disabled={isKeyDisabled}
                    type={type}
                    filterDataKeys={(k) => {
                      const opts = screenDataKey?.options || []
                      if (!screenDataKey) return true;
                      return opts.includes(k.uniqueKey);
                    }}
                    onChange={([item]) => {
                      setValue("key", item?.name, { shouldDirty: true })
                      setValue("keyId", item?.uniqueKey, { shouldDirty: true })
                      setValue("label", item?.label, { shouldDirty: true })
                      setValue("confidential", !!item?.confidential, { shouldDirty: true })
                      setValue("confidentialLabelOnly", !!item?.confidentialLabelOnly, { shouldDirty: true })
                    }}
                  />
                  {!!screenDataKey && !isKeyDisabled && (
                    <ParentKeyOptionsHint dataKey={screenDataKey} owner="screen" className="mt-1 max-w-[280px]" />
                  )}

                  {currentKeyCollisions.map((collision, i) => (
                    <p
                      key={`${collision.kind}-${i}`}
                      className={cn(
                        "mt-1 max-w-[280px] text-xs",
                        collision.severity === "blocking" ? "text-destructive" : "text-amber-600 dark:text-amber-400",
                      )}
                    >
                      {collision.message}
                    </p>
                  ))}
                </div>

                <div className="flex-1">
                  <Label error={!disabled && !label} htmlFor="label">
                    Label *
                  </Label>
                  <Input 
                    {...register("label", { 
                      disabled: isKeyDisabled, 
                    })} 
                    name="label" 
                    error={!disabled && !label} 
                  />
                </div>
              </div>
              {!!reservedKeyCollisions.length && (
                <p className="text-xs text-destructive">{reservedKeyCollisions[0].message}</p>
              )}

              {isColumn && (
                <div>
                  <Label htmlFor="tableHeading">Column heading (optional)</Label>
                  <Input
                    {...register("tableHeading", { disabled })}
                    name="tableHeading"
                    noRing={false}
                    placeholder={label || ""}
                  />
                  <span className="text-xs text-muted-foreground">
                    Shown at the top of this column. Leave empty to use the label.
                  </span>
                </div>
              )}

              {isFractionField && (
                <>
                  <span className="text-xs text-muted-foreground">
                    A fraction is captured as two numbers shown together, e.g. blood pressure 120 / 80.
                    The labels of the two numbers come from the data key and are edited in the data keys library.
                    {!!`${key || ""}`.trim() && (
                      <>
                        {" "}The numbers are saved separately
                        as <span className="font-mono">{getFractionStorageKeys(key).numeratorKey}</span> and{" "}
                        <span className="font-mono">{getFractionStorageKeys(key).denominatorKey}</span>; use these keys in conditions.
                      </>
                    )}
                  </span>

                  <div className="flex flex-col gap-y-5 sm:gap-y-0 sm:flex-row sm:gap-x-2 sm:items-center">
                    <div className="sm:flex-1">
                      <Label htmlFor="numeratorLabel">Numerator label</Label>
                      <Input name="numeratorLabel" value={numeratorLabel || ""} disabled readOnly noRing={false} />
                    </div>

                    <div className="sm:flex-1">
                      <Label htmlFor="denominatorLabel">Denominator label</Label>
                      <Input name="denominatorLabel" value={denominatorLabel || ""} disabled readOnly noRing={false} />
                    </div>
                  </div>

                  <div className="flex flex-col gap-y-2">
                    <div className="flex flex-col gap-y-5 sm:gap-y-0 sm:flex-row sm:gap-x-2 sm:items-center">
                      <div className="sm:flex-1">
                        <Label htmlFor="minValue">{numeratorLabel || "Numerator"} min value</Label>
                        <Input {...register("minValue", { disabled })} name="minValue" noRing={false} />
                      </div>

                      <div className="sm:flex-1">
                        <Label htmlFor="maxValue">{numeratorLabel || "Numerator"} max value</Label>
                        <Input {...register("maxValue", { disabled })} name="maxValue" noRing={false} />
                      </div>
                    </div>

                    <div className="flex flex-col gap-y-5 sm:gap-y-0 sm:flex-row sm:gap-x-2 sm:items-center">
                      <div className="sm:flex-1">
                        <Label htmlFor="denominatorMinValue">{denominatorLabel || "Denominator"} min value</Label>
                        <Input {...register("denominatorMinValue", { disabled })} name="denominatorMinValue" noRing={false} />
                      </div>

                      <div className="sm:flex-1">
                        <Label htmlFor="denominatorMaxValue">{denominatorLabel || "Denominator"} max value</Label>
                        <Input {...register("denominatorMaxValue", { disabled })} name="denominatorMaxValue" noRing={false} />
                      </div>
                    </div>

                    <div>
                      <Label htmlFor="format">Format</Label>
                      <Input {...register("format", { disabled })} name="format" noRing={false} />
                    </div>

                    <span className="text-xs text-muted-foreground">
                      Format: Add as many # as the number of decimal digits or leave empty
                    </span>
                  </div>
                </>
              )}

              {(isTextField || isNumberField || isFractionField) && (
                <div>
                  <Label htmlFor="unit">Unit (optional)</Label>
                  <Input {...register("unit", { disabled })} name="unit" noRing={false} />
                  <span className="text-xs text-muted-foreground">
                    Displayed next to the value on summaries and printouts.
                  </span>
                </div>
              )}

              {isTextField && (
                <div className="flex flex-col gap-y-5 sm:gap-y-0 sm:flex-row sm:gap-x-2 sm:items-center">
                  <div className="sm:flex-1">
                    <Label htmlFor="minLength">Min characters (optional)</Label>
                    <Input
                      {...register("minLength", { disabled })}
                      name="minLength"
                      type="number"
                      min={1}
                      step={1}
                      noRing={false}
                    />
                  </div>

                  <div className="sm:flex-1">
                    <Label htmlFor="maxLength">Max characters (optional)</Label>
                    <Input
                      {...register("maxLength", { disabled })}
                      name="maxLength"
                      type="number"
                      min={1}
                      step={1}
                      noRing={false}
                    />
                  </div>
                </div>
              )}

              {isTextField && (
                <span className="text-xs text-muted-foreground">
                  Leave empty for no limit. Mobile will enforce these only while clinicians type into standard text fields.
                </span>
              )}

              <div>
                <Label htmlFor="refKey">Reference Key</Label>
                <Controller
                  control={control}
                  name="refKey"
                  render={({ field: { value, onChange } }) => {
                    return (
                      <SelectDataKey
                        value={`${value || ""}`}
                        disabled={false}
                        onChange={([item]) => {
                          onChange(item.name)
                          setValue("refKeyId", item?.uniqueKey, { shouldDirty: true })
                        }}
                      />
                    )
                  }}
                />
                <span className="text-xs text-muted-foreground">
                  Link this field to <b>another field with this key</b>
                </span>
              </div>

              <div className="flex flex-col gap-y-5 sm:gap-y-0 sm:flex-row sm:gap-x-2 sm:items-center">
                <TooltipProvider delayDuration={0}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      {/* not a <button>: the Switch inside is one, and buttons cannot be nested */}
                      <div
                        role="button"
                        tabIndex={0}
                        className="flex-1 flex items-center space-x-2 opacity-70 cursor-not-allowed text-left"
                        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                        onClick={() =>
                          alert({
                            title: "Confidentiality is managed in Data Keys",
                            message: "Change this in the Data Key. Fields inherit confidential status automatically.",
                            variant: "info",
                          })
                        }
                      >
                        <Switch id="confidential" disabled checked={inheritedConfidential} />
                        <Label htmlFor="confidential">Confidential</Label>
                      </div>
                    </TooltipTrigger>
                    <TooltipContent>
                      <div className="flex flex-col gap-y-1">
                        <span>Change confidentiality in the Data Key library.</span>
                        {!!keyId && (
                          <Link
                            href={`/data-keys/edit/${keyId}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="underline"
                          >
                            Open Data Key
                          </Link>
                        )}
                      </div>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>

                <div className="flex-1 flex items-center space-x-2">
                  <Switch
                    id="optional"
                    disabled={disabled}
                    checked={optional}
                    onCheckedChange={(checked) => setValue("optional", checked, { shouldDirty: true })}
                  />
                  <Label htmlFor="optional">Optional</Label>
                </div>
              </div>

              <TooltipProvider delayDuration={0}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    {/* not a <button>: the Switch inside is one, and buttons cannot be nested */}
                    <div
                      role="button"
                      tabIndex={0}
                      className="flex items-center space-x-2 opacity-70 cursor-not-allowed text-left"
                      onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                      onClick={() =>
                        alert({
                          title: "Confidentiality is managed in Data Keys",
                          message: "Change this in the Data Key. Fields inherit confidential status automatically.",
                          variant: "info",
                        })
                      }
                    >
                      <Switch id="confidentialLabelOnly" disabled checked={inheritedConfidentialLabelOnly} />
                      <Label htmlFor="confidentialLabelOnly">Confidential (label only)</Label>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    <div className="flex flex-col gap-y-1">
                      <span>Change confidentiality in the Data Key library.</span>
                      {!!keyId && (
                        <Link
                          href={`/data-keys/edit/${keyId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline"
                        >
                          Open Data Key
                        </Link>
                      )}
                    </div>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>

              {(isDropdownField || isMultiSelectField) && (
                <>
                  {!!isMultiSelectField && (
                    <div>
                      <Label secondary htmlFor="listStyle">
                        List style
                      </Label>
                      <Select
                        value={listStyle}
                        name="listStyle"
                        onValueChange={(val: typeof listStyle) => {
                          form.setValue("listStyle", val || "none")
                        }}
                      >
                        <SelectTrigger>
                          <SelectValue placeholder="Select" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectItem value="none">None</SelectItem>
                            <SelectItem value="bullet">Bullet</SelectItem>
                            <SelectItem value="number">Number</SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  <LinkedListNoticeBanner
                    member={form.getValues("screenId") && keyId ? { kind: "field_items", screenId: form.getValues("screenId"), fieldKeyId: keyId } : null}
                    refreshKey={(baselineField?.items || []).map((item) => item?.keyId).join(",")}
                    className="mb-3"
                  />

                  <Controller
                    control={control}
                    name="items"
                    render={({ field: { value, onChange } }) => {
                      return (
                        <FieldItems
                          disabled={disabled}
                          items={value}
                          fieldType={type}
                          onChange={onChange}
                          dataKey={dataKey}
                          conditionKeys={conditionKeys}
                          extraConditionKeys={localConditionKeys}
                          conditionKeysLoading={keysLoading}
                        />
                      )
                    }}
                  />
                </>
              )}

              {(isPeriodField || isNumberField || isDateField) && (
                <>
                  <div>
                    <Label htmlFor="calculation">{isDateField ? "Date calculation" : "Reference expression"} <ConditionalExpressionModal /></Label>
                    <Controller
                      control={control}
                      name="calculation"
                      render={({ field: { value, onChange } }) => (
                        <CalculationEditor
                          id="calculation"
                          resultType={isDateField ? "date" : "number"}
                          rows={2}
                          value={value || ""}
                          onChange={onChange}
                          keys={conditionKeys}
                          extraKeys={localConditionKeys}
                          keysLoading={keysLoading}
                          keysReady={keysReady}
                          unavailableKeys={unavailableOutcomeKeys}
                          disabled={disabled}
                          initialValue={(field as { calculation?: string } | undefined)?.calculation || ""}
                          onValidityChange={setCalculationHasErrors}
                        />
                      )}
                    />
                    <span className="mt-3 block text-xs text-muted-foreground">
                      {isDateField
                        ? "Example: $LMPDate + 280 days"
                        : "Example: $key, SUM($a,$b), or plain language like $Weight plus $Height"}
                    </span>
                  </div>
                </>
              )}

              {isPeriodField && (
                <div>
                  <Label htmlFor="periodFormart">Format</Label>
                  <Select
                    value={format}
                    required
                    name="format"
                    onValueChange={(value) => {
                      setValue("format", value || "days_hours", { shouldDirty: true })
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select type" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectLabel>Formats</SelectLabel>
                        {PERIOD_FIELD_FORMATS.map((t) => (
                          <SelectItem key={t.value} value={t.value}>
                            {t.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
              )}

              {isNumberField && (
                <>
                  <div className="flex flex-col gap-y-2">
                    <div className="flex flex-col gap-y-5 sm:gap-y-0 sm:flex-row sm:gap-x-2 sm:items-center">
                      <div className="sm:flex-1">
                        <Label htmlFor="minValue">Min value</Label>
                        <Input {...register("minValue", { disabled })} name="minValue" noRing={false} />
                      </div>

                      <div className="sm:flex-1">
                        <Label htmlFor="maxValue">Max value</Label>
                        <Input {...register("maxValue", { disabled })} name="maxValue" noRing={false} />
                      </div>

                      <div className="sm:flex-1">
                        <Label htmlFor="format">Format</Label>
                        <Input {...register("format", { disabled })} name="format" noRing={false} />
                      </div>
                    </div>

                    <span className="text-xs text-muted-foreground">
                      Format: Add as many # as the number of decimal digits or leave empty
                    </span>
                  </div>
                </>
              )}

              {isDateField && (
                <>
                  <div className="flex flex-col gap-y-5 sm:gap-y-0 sm:flex-row sm:gap-x-2 sm:items-center">
                    <div className="flex-1 flex flex-col gap-y-5">
                      <div>
                        <Label>Min date</Label>
                        <DateTimePicker
                          disabled={disabled || minDate === "date_now"}
                          type="datetime"
                          value={minDate}
                          onChange={({ date }) => {
                            let _minDate = date?.toISOString?.() || ""
                            if (minDate === "date_now") _minDate = minDate
                            setValue("minDate", _minDate, { shouldDirty: true })
                          }}
                        />
                      </div>

                      <div className="flex-1 flex items-center space-x-2">
                        <Checkbox
                          id="minDateCurrent"
                          disabled={disabled}
                          checked={minDate === "date_now"}
                          onCheckedChange={(checked) =>
                            setValue("minDate", checked ? "date_now" : "", { shouldDirty: true })
                          }
                        />
                        <Label htmlFor="minDateCurrent">Current date</Label>
                      </div>

                      <div>
                        <Label htmlFor="minDateKey">Min Date Key e.g $DateOfBirth</Label>
                        <Controller
                          control={control}
                          name="minDateKey"
                          render={({ field: { value, onChange } }) => {
                            return (
                              <SelectDataKey
                                value={`${value || ""}`}
                                disabled={false}
                                onChange={([item]) => {
                                  onChange(item.name)
                                  setValue("minDateKeyId", item?.uniqueKey, { shouldDirty: true })
                                }}
                              />
                            )
                          }}
                        />
                      </div>
                    </div>

                    <div className="flex-1 flex flex-col gap-y-5">
                      <div>
                        <Label>Max date</Label>
                        <DateTimePicker
                          disabled={disabled || maxDate === "date_now"}
                          type="datetime"
                          value={maxDate}
                          onChange={({ date }) => {
                            let _maxDate = date?.toISOString?.() || ""
                            if (maxDate === "date_now") _maxDate = maxDate
                            setValue("maxDate", _maxDate, { shouldDirty: true })
                          }}
                        />
                      </div>

                      <div className="flex-1 flex items-center space-x-2">
                        <Checkbox
                          id="maxDateCurrent"
                          disabled={disabled}
                          checked={maxDate === "date_now"}
                          onCheckedChange={(checked) =>
                            setValue("maxDate", checked ? "date_now" : "", { shouldDirty: true })
                          }
                        />
                        <Label htmlFor="maxDateCurrent">Current date</Label>
                      </div>

                      <div>
                        <Label htmlFor="maxDateKey">Max Date Key e.g $DateOfBirth</Label>
                        <Controller
                          control={control}
                          name="maxDateKey"
                          render={({ field: { value, onChange } }) => {
                            return (
                              <SelectDataKey
                                value={`${value || ""}`}
                                disabled={false}
                                onChange={([item]) => {
                                  onChange(item.name)
                                  setValue("maxDateKeyId", item?.uniqueKey, { shouldDirty: true })
                                }}
                              />
                            )
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  <Title>Default</Title>

                  <RadioGroup
                    disabled={disabled}
                    defaultValue={defaultValue || "empty"}
                    onValueChange={(value) =>
                      setValue("defaultValue", (value === "empty" ? "" : value) || "", { shouldDirty: true })
                    }
                    className="flex flex-col gap-y-4"
                  >
                    {[
                      { label: "Empty", name: "empty" },
                      { label: "Current time", name: "date_now" },
                      { label: "Today at noon", name: "date_noon" },
                      { label: "Today at midnight", name: "date_midnight" },
                    ].map((t) => (
                      <div key={t.name} className="flex items-center space-x-2">
                        <RadioGroupItem value={t.name} id={t.name} />
                        <Label htmlFor={t.name}>{t.label}</Label>
                      </div>
                    ))}
                  </RadioGroup>
                </>
              )}

              {isTimeField && (
                <>
                  <div className="flex flex-col gap-y-5 sm:gap-y-0 sm:flex-row sm:gap-x-2 sm:items-center">
                    <div className="flex-1 flex flex-col gap-y-5">
                      <div>
                        <Label>Min time</Label>
                        {minTime === "time_now" ? (
                          <Input disabled type="time" />
                        ) : (
                          <DateTimePicker
                            disabled={disabled}
                            type="time"
                            value={minTime}
                            onChange={({ time }) => setValue("minTime", time || "", { shouldDirty: true })}
                          />
                        )}
                      </div>

                      <div className="flex-1 flex items-center space-x-2">
                        <Checkbox
                          id="minTime"
                          disabled={disabled}
                          checked={minTime === "time_now"}
                          onCheckedChange={(checked) =>
                            setValue("minTime", checked ? "time_now" : "", { shouldDirty: true })
                          }
                        />
                        <Label htmlFor="minTime">Current time</Label>
                      </div>
                    </div>

                    <div className="flex-1 flex flex-col gap-y-5">
                      <div>
                        <Label>Max time</Label>
                        {maxTime === "time_now" ? (
                          <Input disabled type="time" />
                        ) : (
                          <DateTimePicker
                            disabled={disabled}
                            type="time"
                            value={maxTime}
                            onChange={({ time }) => setValue("maxTime", time || "", { shouldDirty: true })}
                          />
                        )}
                      </div>

                      <div className="flex-1 flex items-center space-x-2">
                        <Checkbox
                          id="maxTime"
                          disabled={disabled}
                          checked={maxTime === "time_now"}
                          onCheckedChange={(checked) =>
                            setValue("maxTime", checked ? "time_now" : "", { shouldDirty: true })
                          }
                        />
                        <Label htmlFor="maxTime">Current time</Label>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </>

            {isTextField && (
              <>
                <Title>Default</Title>

                <RadioGroup
                  disabled={disabled}
                  defaultValue={defaultValue || "empty"}
                  onValueChange={(value) =>
                    setValue("defaultValue", (value === "empty" ? "" : value) || "", { shouldDirty: true })
                  }
                  className="flex flex-col gap-y-4"
                >
                  {[
                    { label: "Empty", name: "empty" },
                    { label: "Generated ID", name: "uid" },
                  ].map((t) => (
                    <div key={t.name} className="flex items-center space-x-2">
                      <RadioGroupItem value={t.name} id={t.name} />
                      <Label htmlFor={t.name}>{t.label}</Label>
                    </div>
                  ))}
                </RadioGroup>
              </>
            )}

            <>
              <Title>Neotree ID Search</Title>
              <div className="flex flex-col gap-y-4">
                {nuidSearchOptions.map((o) => {
                  const id = `prePopulate_${o.value}`
                  const all = nuidSearchOptions
                    .filter((o) => o.value !== nuidSearchOptions[0].value)
                    .map((o) => o.value)
                  const checked = prePopulate.includes(o.value) || prePopulate.length === all.length

                  return (
                    <div key={id} className="flex items-center space-x-2">
                      <Checkbox
                        id={id}
                        checked={checked}
                        disabled={disabled}
                        onCheckedChange={(checked) => {
                          let data: string[] = []
                          if (checked) {
                            data = [...prePopulate, o.value]
                            if (o.value === nuidSearchOptions[0].value) {
                              data = all
                            }
                          } else {
                            data = prePopulate.filter((s) => s !== o.value)
                            if (o.value === nuidSearchOptions[0].value) data = []
                          }
                          setValue("prePopulate", data, { shouldDirty: true })
                        }}
                      />
                      <Label htmlFor={id}>{o.label}</Label>
                    </div>
                  )
                })}
              </div>
              {prePopulate?.length > 0 && (
                <div className="max-w-64">
                  <Label secondary htmlFor="alias">
                    ALIAS
                  </Label>
                  <Input value={alias} disabled={true} name="alias" placeholder="" noRing={false} />
                </div>
              )}
            </>

            <>
              <Title>Print</Title>
              {isMultiSelectField && (
                <div>
                  <div className="flex-1 flex items-center space-x-2">
                    <Checkbox
                      id="field_printDisplayColumns"
                      disabled={disabled}
                      checked={printDisplayColumns === 1}
                      onCheckedChange={() => setValue("printDisplayColumns", printDisplayColumns !== 1 ? 1 : 2, { shouldDirty: true })}
                    />
                    <Label htmlFor="field_printDisplayColumns">Single print display column</Label>
                  </div>
                </div>
              )}

              <div>
                <div className="flex-1 flex items-center space-x-2">
                  <Checkbox
                    id="printable"
                    disabled={disabled}
                    checked={printable}
                    onCheckedChange={() => setValue("printable", !printable, { shouldDirty: true })}
                  />
                  <Label htmlFor="printable">Print</Label>
                </div>

                <span className="text-muted-foreground text-xs">
                  If not checked, data will not be display on the session summary and the printout.
                </span>
              </div>
            </>
            <>
              <Title>Patient summary</Title>
              <div>
                <div className="flex-1 flex items-center space-x-2">
                  <Checkbox
                    id="ips"
                    disabled={disabled}
                    checked={ips}
                    onCheckedChange={() => setValue("ips", !ips, { shouldDirty: true })}
                  />
                  <Label htmlFor="ips">Show on patient summary (IPS)</Label>
                </div>
                <span className="text-muted-foreground text-xs">
                  If not checked, this field will be excluded from the patient summary dataset.
                </span>
              </div>
            </>
            <>
              <Title>Editable</Title>
              <div>
                <div className="flex-1 flex items-center space-x-2">
                  <Checkbox
                    id="editable"
                    disabled={disabled}
                    checked={editable}
                    onCheckedChange={() => setValue("editable", !editable, { shouldDirty: true })}
                  />
                  <Label htmlFor="editable">Editable</Label>
                </div>

                <span className="text-muted-foreground text-xs">
                  If not checked,values on a form field,if auto populated will be read only.
                </span>
              </div>
            </>
          </div>
        )}
      </Modal>
    </>
  )
}
