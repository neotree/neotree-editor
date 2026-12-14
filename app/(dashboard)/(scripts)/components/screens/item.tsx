"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { v4 } from "uuid"
import { Controller, useForm } from "react-hook-form"
import Link from "next/link"

import type { useScreenForm } from "../../hooks/use-screen-form"
import type { ScriptItem as ItemType } from "@/types"
import { DialogClose } from "@/components/ui/dialog"
import { Modal } from "@/components/modal"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { isEmpty } from "@/lib/isEmpty"
import { cn } from "@/lib/utils"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { SelectModal } from "@/components/select-modal"
import { SelectDataKey } from "@/components/select-data-key"
import { useDataKeysCtx } from "@/contexts/data-keys"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { useConfirmModal } from "@/hooks/use-confirm-modal"
import { useAlertModal } from "@/hooks/use-alert-modal"
import { applyItemEdit } from "@/lib/apply-item-edit"
import { LockedOptionKeyHint, ParentKeyOptionsHint } from "./parent-key-options-hint"

type Props = {
  open: boolean
  disabled?: boolean
  form: ReturnType<typeof useScreenForm>
  types?: { value: string; label: string }[]
  subTypes?: { value: string; label: string }[]
  itemType?: string
  item?: {
    index: number
    data: ItemType
  }
  onClose: () => void
}

export function Item<P = {}>({
  open,
  item: itemProp,
  itemType,
  form,
  disabled: disabledProp,
  types = [],
  subTypes = [],
  onClose,
}: Props & P) {
  const { confirm: confirmDiscard } = useConfirmModal()
  const { extractDataKeys } = useDataKeysCtx()
  const { alert } = useAlertModal()

  const screenType = form.getValues("type")
  const screenKeyId = form.getValues("keyId")
  const rankItems = form.watch('rankItems');
  const screenRefIdDataKey = form.getValues("refIdDataKey")
  const isDiagnosisScreen = screenType === "diagnosis"
  const isProblemsScreen = screenType === "problems"
  const isProgressScreen = screenType === "progress"
  const isChecklistScreen = screenType === "checklist"
  const isMultiSelectScreen = screenType === "multi_select"
  const isSingleSelectScreen = screenType === "single_select"
  const isEdlizSummaryScreen = ["zw_edliz_summary_table", "mwi_edliz_summary_table"].includes(screenType!)

  const screenDataKey = useMemo(() => {
    const keyId = screenKeyId || screenRefIdDataKey
    const [key] = !keyId ? [null] : extractDataKeys([keyId])
    return key
  }, [screenKeyId, screenRefIdDataKey, extractDataKeys])

  const { data: item, index: itemIndex } = { ...itemProp }

  const [isCustomType, setIsCustomType] = useState(false)
  const [isCustomSubType, setIsCustomSubType] = useState(false)

  useEffect(() => {
    setIsCustomType(!types.length)
    setIsCustomSubType(!subTypes.length)
  }, [open, types, subTypes])

  const getDefaultValues = useCallback(() => {
    return {
      itemId: item?.itemId || v4(),
      id: item?.id || "",
      label: item?.label || "",
      position: item?.position || 1,
      subType: item?.subType || "",
      type: item?.type || itemType || "",
      exclusive: item?.exclusive || false,
      exclusiveGroup: item?.exclusiveGroup || "",
      forbidWith: item?.forbidWith || [],
      confidential: item?.confidential || false,
      confidentialLabelOnly: item?.confidentialLabelOnly || false,
      checked: item?.checked || false,
      enterValueManually: item?.enterValueManually || false,
      enterValueManuallyLabel: item?.enterValueManuallyLabel || "",
      min: item?.min || '',
      max: item?.max || '',
      severity_order: item?.severity_order || "",
      summary: item?.summary || "",
      key: item?.key || "",
      score: item?.score || ("" as unknown as number),
      dataType: (() => {
        switch (screenType) {
          //   case 'list':
          //     return 'void';
          case "checklist":
            return "boolean"
          case "single_select":
            return "id"
          case "diagnosis":
            return "diagnosis"
          default:
            return null
        }
      })(),
      ...item,
    } satisfies ItemType
  }, [item, screenType, itemType])

  const {
    control,
    reset: resetForm,
    watch,
    register,
    handleSubmit,
    setValue,
    formState: { errors, isDirty: itemFormIsDirty },
  } = useForm({
    defaultValues: getDefaultValues(),
  })

  const id = watch("id")
  const subType = watch("subType")
  const type = watch("type")
  const label = watch("label")
  const key = watch("key")
  const keyId = watch("keyId")
  const enterValueManually = watch("enterValueManually")
  const confidential = watch("confidential")
  const confidentialLabelOnly = watch("confidentialLabelOnly")
  const exclusive = watch("exclusive")
  const checked = watch("checked")

  const keyHasError = false // key && /[a-zA-Z0-9]+/.test(key) ? false : true;

  const disabled = useMemo(() => !!disabledProp, [disabledProp])
  const items = form.watch("items")

  const forbidOptions = useMemo(() => {
    const currentItemId = item?.itemId
    return (items || [])
      .filter((option) => option?.itemId && option.itemId !== currentItemId)
      .map((option) => ({
        value: option.itemId,
        label: option.label || option.id || option.itemId,
      }))
  }, [items, item?.itemId])

  const onSave = handleSubmit(async (data) => {
    const manualLabel = `${data.enterValueManuallyLabel || ""}`.trim()

    if (data.enterValueManually && !manualLabel) {
      alert({
        title: "Manual value label required",
        message: "Add a label for the manual entry textbox before saving this item.",
        variant: "error",
      })
      return
    }

    data = {
      ...data,
      enterValueManuallyLabel: data.enterValueManually ? manualLabel : "",
    }

    if (!isEmpty(itemIndex) && item) {
      const items = form.getValues("items")
      // Saving an item unchanged must not mark the screen as edited.
      const { next, changed } = applyItemEdit(items[itemIndex!], {
        ...data,
        score: data.score ? Number(data.score) : null,
      })
      if (changed) {
        form.setValue(
          "items",
          items.map((f, i) => (i === itemIndex ? next : f)),
          { shouldDirty: true },
        )
      }
    } else {
      form.setValue("items", [...form.getValues("items"), data], { shouldDirty: true })
    }
    onClose()
  })

  const isKeyDisabled = disabled || !!item // isChecklistScreen ? disabled : true;

  const dataKey = useMemo(() => {
    const [keyData] = !keyId ? [null] : extractDataKeys([keyId])
    return keyData
  }, [keyId, extractDataKeys])

  const inheritedConfidential = useMemo(() => {
    return !!dataKey?.confidential
  }, [dataKey?.confidential])

  const inheritedConfidentialLabelOnly = useMemo(() => {
    return !!dataKey?.confidentialLabelOnly
  }, [dataKey?.confidentialLabelOnly])

  // Follows the data key. Done on load too, so it does not count as an edit (opening an option must not
  // leave "unsaved changes"); choosing another key marks the form changed on its own.
  useEffect(() => {
    if (!!confidential !== inheritedConfidential) {
      setValue("confidential", inheritedConfidential, { shouldDirty: false })
    }
  }, [confidential, inheritedConfidential, setValue])

  useEffect(() => {
    if (!!confidentialLabelOnly !== inheritedConfidentialLabelOnly) {
      setValue("confidentialLabelOnly", inheritedConfidentialLabelOnly, { shouldDirty: false })
    }
  }, [confidentialLabelOnly, inheritedConfidentialLabelOnly, setValue])

  const renderKeyComponent = ({
    value: key,
    label = "Select key",
    variant = "id",
  }: {
    value: string
    label?: string
    variant?: "key" | "id";
  }) => {
    // const _type = isChecklistScreen ? 'checklist_option' : type;
    const _type = screenType + "_option"

    return (
      <>
      <SelectDataKey
        modal
        value={key}
        placeholder={label}
        disabled={isKeyDisabled}
        filterDataKeys={(k) => {
          if (isChecklistScreen || isMultiSelectScreen || isSingleSelectScreen) {
            const opts = screenDataKey?.options || []
            if (!screenDataKey) return true
            return opts.includes(k.uniqueKey)
          } else {
            return true
          }
        }}
        onChange={([dataKey]) => {
          const label = dataKey?.label || ""
          const key = dataKey?.name || ""

          setValue(variant, key, { shouldDirty: true })
          setValue("keyId", dataKey?.uniqueKey, { shouldDirty: true })
          setValue("label", label, { shouldDirty: true })
          setValue("confidential", !!dataKey?.confidential, { shouldDirty: true })
          setValue("confidentialLabelOnly", !!dataKey?.confidentialLabelOnly, { shouldDirty: true })
          setValue("label", label, { shouldDirty: true })
        }}
      />
      {!!screenDataKey && !isKeyDisabled && (isChecklistScreen || isMultiSelectScreen || isSingleSelectScreen) && (
        <ParentKeyOptionsHint dataKey={screenDataKey} owner="screen" className="mt-1" />
      )}
      {!disabled && !!item?.keyId && <LockedOptionKeyHint className="mt-1" />}
      </>
    )
  }

  const { hasMinMaxFields, maxLabel, minLabel, } = useMemo(() => {
    const hasMinMaxFields = enterValueManually;
    let minLabel = 'Min';
    let maxLabel = 'Max';

    if (enterValueManually) {
      minLabel = 'Min characters (optional)';
      maxLabel = 'Max characters (optional)';
    }

    return {
      hasMinMaxFields,
      minLabel,
      maxLabel,
    };
  }, [enterValueManually]);

  return (
    <>
      <Modal
        open={open}
        title={!item ? "New item" : "Edit item"}
        onOpenChange={(open) => {
          const applyOpenChange = () => {
            if (!open) onClose()
            resetForm(getDefaultValues())
          }
          // Closing with unsaved changes (Esc, clicking outside, Cancel) asks first, in the app's dialog
          if (!open && itemFormIsDirty) {
            confirmDiscard(applyOpenChange, {
              title: "Discard changes?",
              message: "Discard your changes to this item?",
              positiveLabel: "Discard",
              negativeLabel: "Keep editing",
              danger: true,
            })
            return
          }
          applyOpenChange()
        }}
        actions={
          <>
            <span className={cn("text-danger text-xs", disabled && "hidden")}>* Required</span>

            <div className="flex-1" />

            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>

            <Button disabled={disabled} onClick={() => onSave()}>
              Save
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-y-5">
          <div className="flex flex-col gap-y-5">
            {(() => {
              if (isChecklistScreen) {
                return (
                  <>
                    <div>
                      <Label error={!disabled && !label} htmlFor="label">
                        Label *
                      </Label>
                      <Input
                        {...register("label", { disabled: isKeyDisabled, required: true })}
                        name="label"
                        error={!disabled && !label}
                      />
                    </div>

                    <div>
                      <Label error={isKeyDisabled || disabled ? undefined : !key || keyHasError} htmlFor="key">
                        Key *
                      </Label>
                      <Controller
                        control={control}
                        name="key"
                        render={({ field: { value } }) =>
                          renderKeyComponent({
                            value,
                            variant: "key",
                            label: "Select key",
                          })
                        }
                      />
                    </div>

                    <div>
                      <Label htmlFor="summary">Summary</Label>
                      <Input {...register("summary", { disabled, required: false })} name="summary" />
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
                                message: "Change this in the Data Key. Items inherit confidential status automatically.",
                                variant: "info",
                              })
                            }
                          >
                            <Switch id="confidential" checked={inheritedConfidential} disabled />
                            <Label secondary htmlFor="confidential">
                              Confidential
                            </Label>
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
                                message: "Change this in the Data Key. Items inherit confidential status automatically.",
                                variant: "info",
                              })
                            }
                          >
                            <Switch id="confidentialLabelOnly" checked={inheritedConfidentialLabelOnly} disabled />
                            <Label secondary htmlFor="confidentialLabelOnly">
                              Confidential (label only)
                            </Label>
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

                    <div className="flex items-center space-x-2">
                      <Switch
                        id="exclusive"
                        checked={exclusive}
                        disabled={disabled}
                        onCheckedChange={(checked) => setValue("exclusive", checked, { shouldDirty: true })}
                      />
                      <Label secondary htmlFor="exclusive">
                        Disable other items if selected
                      </Label>
                    </div>

                    <div>
                      <Label htmlFor="exclusiveGroup">Exclusive group</Label>
                      <Input {...register("exclusiveGroup", { disabled })} name="exclusiveGroup" />
                      <span className="text-xs text-muted-foreground">
                        Items in the same group cannot be selected together.
                      </span>
                    </div>

                    <Controller
                      control={control}
                      name="forbidWith"
                      render={({ field: { value, onChange } }) => {
                        const selected = Array.isArray(value) ? value : []
                        return (
                          <div>
                            <Label htmlFor="forbidWith">Forbid with</Label>
                            <SelectModal
                              multiple
                              search={{ placeholder: "Search items" }}
                              placeholder="Select items"
                              selected={selected}
                              options={forbidOptions}
                              onSelect={(selectedOptions) => {
                                onChange(selectedOptions.map((option) => `${option.value}`))
                              }}
                            />
                            <span className="text-xs text-muted-foreground">
                              These items cannot be selected together with this option.
                            </span>
                          </div>
                        )
                      }}
                    />
                  </>
                )
              } else if (isProgressScreen) {
                return (
                  <>
                    <div>
                      <Label error={!disabled && !label} htmlFor="label">
                        Label *
                      </Label>
                      <Input
                        {...register("label", { disabled, required: true })}
                        name="label"
                        error={!disabled && !label}
                      />
                    </div>

                    <div className="flex items-center space-x-2">
                      <Switch
                        id="checked"
                        checked={checked}
                        disabled={disabled}
                        onCheckedChange={(checked) => setValue("checked", checked, { shouldDirty: true })}
                      />
                      <Label secondary htmlFor="checked">
                        Mark as checked
                      </Label>
                    </div>
                  </>
                )
              } else {
                return (
                  <>
                    <div className="flex flex-col gap-y-5 sm:gap-y-0 sm:flex-row sm:gap-x-2 sm:items-center">
                      <div>
                        <Label error={isKeyDisabled || disabled ? undefined : !id} htmlFor="id">
                          ID *
                        </Label>
                        <Controller
                          control={control}
                          name="id"
                          render={({ field: { value } }) =>
                            renderKeyComponent({
                              value,
                              variant: "id",
                              label: "Select id",
                            })
                          }
                        />
                      </div>

                      <div className="flex-1">
                        <Label error={!disabled && !label} htmlFor="label">
                          Label *
                        </Label>
                        <Input
                          {...register("label", { disabled, required: true })}
                          name="label"
                          error={!disabled && !label}
                        />
                      </div>
                    </div>

                    {isMultiSelectScreen && rankItems && (
                      <>
                        <div>
                          <Label htmlFor="score">Score</Label>
                          <Input 
                            {...register("score", { disabled, required: false })} 
                            name="score" 
                            type="number"
                          />
                        </div>
                      </>
                    )}

                    {(isMultiSelectScreen || isDiagnosisScreen || isProblemsScreen) && (
                      <>
                        {(isDiagnosisScreen || isProblemsScreen) && (
                          <div>
                            <Label htmlFor="severity_order">Severity Order</Label>
                            <Input
                              {...register("severity_order", { disabled, required: false })}
                              name="severity_order"
                            />
                          </div>
                        )}

                        <div className="flex items-center space-x-2">
                          <Switch
                            id="exclusive"
                            checked={exclusive}
                            disabled={disabled}
                            onCheckedChange={(checked) => setValue("exclusive", checked, { shouldDirty: true })}
                          />
                          <Label secondary htmlFor="exclusive">
                            Disable other items if selected
                          </Label>
                        </div>

                        <div>
                          <Label htmlFor="exclusiveGroup">Exclusive group</Label>
                          <Input {...register("exclusiveGroup", { disabled })} name="exclusiveGroup" />
                          <span className="text-xs text-muted-foreground">
                            Items in the same group cannot be selected together.
                          </span>
                        </div>

                        <Controller
                          control={control}
                          name="forbidWith"
                          render={({ field: { value, onChange } }) => {
                            const selected = Array.isArray(value) ? value : []
                            return (
                              <div>
                                <Label htmlFor="forbidWith">Forbid with</Label>
                                <SelectModal
                                  multiple
                                  search={{ placeholder: "Search items" }}
                                  placeholder="Select items"
                                  selected={selected}
                                  options={forbidOptions}
                                  onSelect={(selectedOptions) => {
                                    onChange(selectedOptions.map((option) => `${option.value}`))
                                  }}
                                />
                                <span className="text-xs text-muted-foreground">
                                  These items cannot be selected together with this option.
                                </span>
                              </div>
                            )
                          }}
                        />

                        <div className="flex items-center space-x-2">
                          <Switch
                            id="enterValueManually"
                            checked={enterValueManually}
                            disabled={disabled}
                            onCheckedChange={(checked) => {
                              setValue("enterValueManually", checked, { shouldDirty: true });
                              setValue('min', checked === item?.enterValueManually ? (item.min || '') : '');
                              setValue('max', checked === item?.enterValueManually ? (item.max || '') : '');
                            }}
                          />
                          <Label secondary htmlFor="enterValueManually">
                            Enter value manually if selected
                          </Label>
                        </div>

                        {enterValueManually && (
                          <div>
                            <Label htmlFor="enterValueManuallyLabel">Manual value label *</Label>
                            <Input
                              {...register("enterValueManuallyLabel", {
                                disabled,
                                validate: (value) => {
                                  if (!enterValueManually) return true
                                  return !!`${value || ""}`.trim() || "Manual value label is required."
                                },
                              })}
                              name="enterValueManuallyLabel"
                              error={!disabled && !!errors.enterValueManuallyLabel}
                              placeholder="e.g. Specify medication"
                            />
                            <span className="text-xs text-muted-foreground">
                              This label is shown on the app textbox when manual entry is enabled.
                            </span>
                            {!!errors.enterValueManuallyLabel && (
                              <span className="text-xs text-destructive">
                                {`${errors.enterValueManuallyLabel.message || ""}`}
                              </span>
                            )}
                          </div>
                        )}

                      </>
                    )}

                    {hasMinMaxFields && (
                      <div className="flex flex-col gap-y-2 md:flex-row md:gap-x-2">
                        <div className="md:flex-1">
                          <Label htmlFor="min">{minLabel}</Label>
                          <Input
                            {...register("min", { disabled, pattern: /^\d+$/ })}
                            name="min"
                          />
                        </div>
                        <div className="md:flex-1">
                          <Label htmlFor="max">{maxLabel}</Label>
                          <Input
                            {...register("max", { disabled, pattern: /^\d+$/ })}
                            name="max"
                          />
                        </div>
                      </div>
                    )}

                    {isEdlizSummaryScreen && (
                      <>
                        <div>
                          <Label htmlFor="type">Type</Label>
                          <div>
                            {isCustomType ? (
                              <Input
                                {...register("type", { disabled, required: true })}
                                name="type"
                                error={!disabled && !type}
                              />
                            ) : (
                              <Select
                                value={type || ""}
                                disabled={disabled}
                                name="type"
                                onValueChange={(value) => {
                                  setValue("type", value, { shouldDirty: true })
                                }}
                              >
                                <SelectTrigger>
                                  <SelectValue placeholder="Select type" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectGroup>
                                    <SelectLabel>Types</SelectLabel>
                                    {types.map((s) => (
                                      <SelectItem key={s.value} value={s.value}>
                                        {s.label}
                                      </SelectItem>
                                    ))}
                                  </SelectGroup>
                                </SelectContent>
                              </Select>
                            )}
                            {!!types.length && (
                              <a
                                href="#"
                                onClick={(e) => {
                                  e.preventDefault()
                                  setValue("type", isCustomType ? itemType || item?.type || "" : "", {
                                    shouldDirty: true,
                                  })
                                  setIsCustomType((prev) => !prev)
                                }}
                                className="text-xs text-primary"
                              >
                                {isCustomType ? "Select existing type" : "Add new type"}
                              </a>
                            )}
                          </div>
                        </div>

                        <div>
                          <Label htmlFor="subType">Sub type</Label>
                          <div>
                            {isCustomSubType ? (
                              <Input {...register("subType", { disabled, required: false })} name="subType" />
                            ) : (
                              <Select
                                value={subType || ""}
                                disabled={disabled}
                                name="subType"
                                onValueChange={(value) => {
                                  setValue("subType", value, { shouldDirty: true })
                                }}
                              >
                                <SelectTrigger>
                                  <SelectValue placeholder="Select sub type" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectGroup>
                                    <SelectLabel>Sub types</SelectLabel>
                                    {subTypes.map((s) => (
                                      <SelectItem key={s.value} value={s.value}>
                                        {s.label}
                                      </SelectItem>
                                    ))}
                                  </SelectGroup>
                                </SelectContent>
                              </Select>
                            )}
                            {!!subTypes.length && (
                              <a
                                href="#"
                                onClick={(e) => {
                                  e.preventDefault()
                                  setValue("subType", isCustomSubType ? item?.subType || "" : "", { shouldDirty: true })
                                  setIsCustomSubType((prev) => !prev)
                                }}
                                className="text-xs text-primary"
                              >
                                {isCustomSubType ? "Select existing sub type" : "Add new sub type"}
                              </a>
                            )}
                          </div>
                        </div>

                        <div>
                          <Label htmlFor="label">Score</Label>
                          <Input {...register("score", { disabled, required: false })} name="score" type="number" />
                        </div>

                        <div className="flex items-center space-x-2">
                          <Switch
                            id="exclusive"
                            checked={exclusive}
                            disabled={disabled}
                            onCheckedChange={(checked) => setValue("exclusive", checked, { shouldDirty: true })}
                          />
                          <Label secondary htmlFor="exclusive">
                            Disable other items if selected
                          </Label>
                        </div>
                      </>
                    )}
                  </>
                )
              }
            })()}
          </div>
        </div>
      </Modal>
    </>
  )
}
