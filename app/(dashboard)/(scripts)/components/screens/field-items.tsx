"use client"

import { useMemo, useState } from "react"
import { MoreVertical, EditIcon, TrashIcon, PlusIcon } from "lucide-react"
import { Controller, useForm } from "react-hook-form"
import { v4 as uuidV4 } from "uuid"
import { arrayMoveImmutable } from "array-move"
import { useQueryState } from "nuqs"

import type { ScriptField } from "@/types"
import { DataTable } from "@/components/data-table"
import { useConfirmModal } from "@/hooks/use-confirm-modal"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { type DataKey, useDataKeysCtx } from "@/contexts/data-keys"
import { isNumericQueryValue } from "@/lib/query-state"
import { SelectDataKey } from "@/components/select-data-key"
import { SelectModal } from "@/components/select-modal"
import { useAlertModal } from "@/hooks/use-alert-modal"
import { ConditionEditor } from "@/components/conditional-expression"
import { ConditionalExpressionModal } from "@/components/conditional-expression-modal"
import type { ConditionKey } from "@/lib/conditional-expression"
import { useFieldKeyCollisions } from "@/components/field-key-collisions"
import { ScriptIssueBadge, collisionIssues } from "@/components/script-issues"
import { applyItemEdit } from "@/lib/apply-item-edit"
import { LockedOptionKeyHint, ParentKeyOptionsHint } from "./parent-key-options-hint"

type Item = NonNullable<ScriptField["items"]>[0]

/**
 * Duplicate values inside this one option list.
 *
 * Computed here rather than passed down: the list is all the detector needs,
 * and the author should see the clash on the option that caused it, not only
 * on the field row above it.
 */
function useOptionCollisions(items: Item[], label: string) {
  return useFieldKeyCollisions({
    fields: [{ key: label || "field", label: label || "Field", items }],
    items: [],
    screenTitle: " ",
  })
}

export function FieldItems({
  items = [],
  disabled,
  fieldType,
  dataKey,
  allowCustomKey = false,
  hideManualEntry = false,
  conditionKeys = [],
  extraConditionKeys = [],
  conditionKeysLoading,
  onChange,
}: {
  disabled: boolean
  items: Item[]
  fieldType: string
  dataKey?: DataKey | null
  allowCustomKey?: boolean
  hideManualEntry?: boolean
  conditionKeys?: ConditionKey[]
  extraConditionKeys?: ConditionKey[]
  conditionKeysLoading?: boolean
  onChange: (items: Item[]) => void
}) {
  const optionCollisions = useOptionCollisions(items, `${dataKey?.name || ""}`)

  const { confirm } = useConfirmModal()
  const [currentItem, setCurrentItem] = useQueryState("fieldItem", {
    defaultValue: "",
    clearOnDefault: true,
  })

  const currentItemIndex =
    currentItem === "new"
      ? -1
      : null
  const activeItem =
    currentItem === "new"
      ? null
      : items.find((item) => item.itemId === currentItem)
        || (isNumericQueryValue(currentItem) ? items[Number(currentItem)] || null : null)
  const resolvedCurrentItemIndex = currentItem === "new"
    ? -1
    : (() => {
        const indexById = items.findIndex((item) => item.itemId === currentItem)
        if (indexById >= 0) return indexById
        return isNumericQueryValue(currentItem) ? Number(currentItem) : null
      })()
  const showForm = currentItem === "new" || !!activeItem

  return (
    <>
      {showForm && (
        <Form
          fieldDataKey={dataKey}
          fieldType={fieldType}
          item={activeItem}
          allItems={items}
          onClose={() => {
            setCurrentItem("")
          }}
          hideManualEntry={hideManualEntry}
          allowCustomKey={allowCustomKey}
          conditionKeys={conditionKeys}
          extraConditionKeys={extraConditionKeys}
          conditionKeysLoading={conditionKeysLoading}
          onChange={(data) => {
            if (currentItem === "new") {
              onChange([...items, data])
            } else if (resolvedCurrentItemIndex !== null && resolvedCurrentItemIndex >= 0) {
              // Saving an option unchanged must not mark the field as edited.
              const { next, changed } = applyItemEdit(items[resolvedCurrentItemIndex], data)
              if (!changed) return
              onChange(items.map((item, i) => (i === resolvedCurrentItemIndex ? next : item)))
            }
          }}
        />
      )}

      <div>
        <DataTable
          sortable
          title="Options"
          data={items.map((item) => [
            item.value,
            item.label,
            item.exclusive ? "✓" : "✕",
            item.enterValueManually ? "✓" : "✕",
            item.enterValueManuallyLabel || "",
            item.exclusiveGroup || "",
            item.forbidWith?.length ? `${item.forbidWith.length}` : "",
            item.condition || "",
            "",
          ])}
          onSort={(oldIndex: number, newIndex: number) => {
            const sorted = arrayMoveImmutable([...items], oldIndex, newIndex)
            onChange(sorted)
          }}
          headerActions={
            disabled ? null : (
              <Button variant="ghost" onClick={() => setCurrentItem("new")}>
                <PlusIcon className="h-4 w-4 mr-2" /> Add
              </Button>
            )
          }
          columns={[
            {
              name: "Key",
            },
            {
              name: "Label",
              cellRenderer({ rowIndex }) {
                const item = items[rowIndex]
                const issues = collisionIssues(optionCollisions.forFieldOptionIndex(0, rowIndex))
                return (
                  <span className="inline-flex items-center gap-x-2">
                    <span>{item?.label}</span>
                    {!!issues.length && <ScriptIssueBadge issues={issues} />}
                  </span>
                )
              },
            },
            {
              name: "Exclusive",
              align: "center",
              cellClassName: fieldType !== "multi_select" ? "hidden" : "",
            },
            {
              name: "Enter Value Manually",
              align: "center",
              cellClassName: hideManualEntry ? "hidden" : "",
            },
            {
              name: "Manual Value Label",
              cellClassName: hideManualEntry ? "hidden" : "",
            },
            {
              name: "Exclusive Group",
              cellClassName: fieldType !== "multi_select" ? "hidden" : "",
            },
            {
              name: "Forbid With",
              align: "center",
              cellClassName: fieldType !== "multi_select" ? "hidden" : "",
            },
            {
              name: "Conditional expression",
              cellRenderer({ rowIndex }) {
                const condition = `${items[rowIndex]?.condition || ""}`.trim()
                if (!condition) return <span className="text-muted-foreground">None</span>
                return <span className="font-mono text-xs">{condition}</span>
              },
            },
            {
              name: "",
              align: "right",
              cellRenderer({ rowIndex }) {
                const item = items[rowIndex]

                if (!item || disabled) return null

                return (
                  <>
                    <DropdownMenu>
                      <DropdownMenuTrigger>
                        <MoreVertical className="h-4 w-4" />
                      </DropdownMenuTrigger>

                      <DropdownMenuContent>
                        <DropdownMenuItem onClick={() => setTimeout(() => setCurrentItem(items[rowIndex]?.itemId || `${rowIndex}`), 0)}>
                          <EditIcon className="h-4 w-4 mr-2" /> Edit
                        </DropdownMenuItem>

                        <DropdownMenuItem
                          className="text-destructive"
                          onClick={() =>
                            setTimeout(() => {
                              confirm(() => onChange(items.filter((_, i) => i !== rowIndex)), {
                                title: "Delete option",
                                message: "Are you sure?",
                              })
                            }, 0)
                          }
                        >
                          <TrashIcon className="h-4 w-4 mr-2" /> Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                )
              },
            },
          ]}
        />
      </div>
    </>
  )
}

function Form({
  item,
  allItems,
  fieldType,
  fieldDataKey,
  allowCustomKey,
  hideManualEntry,
  conditionKeys = [],
  extraConditionKeys = [],
  conditionKeysLoading,
  onClose,
  onChange,
}: {
  item: null | Item
  allItems: Item[]
  fieldType: string
  fieldDataKey?: DataKey | null
  allowCustomKey?: boolean
  hideManualEntry?: boolean
  conditionKeys?: ConditionKey[]
  extraConditionKeys?: ConditionKey[]
  conditionKeysLoading?: boolean
  onClose: () => void
  onChange: (item: Item) => void
}) {
  const { extractDataKeys } = useDataKeysCtx()
  const { alert } = useAlertModal()

  const {
    control,
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors },
  } = useForm<Item>({
    defaultValues: {
      ...item,
      enterValueManually: item?.enterValueManually || false,
      enterValueManuallyLabel: item?.enterValueManuallyLabel || "",
      exclusive: item?.exclusive || false,
      exclusiveGroup: item?.exclusiveGroup || "",
      forbidWith: item?.forbidWith || [],
      itemId: item?.itemId || uuidV4(),
      label: item?.label || "",
      label2: item?.label2 || "",
      value: item?.value || "",
      keyId: item?.keyId,
      condition: item?.condition || "",
      min: item?.min || '',
      max: item?.max || '',
    },
  })
  const enterValueManually = watch("enterValueManually")
  const [conditionHasErrors, setConditionHasErrors] = useState(false)

  const forbidOptions = useMemo(() => {
    const currentItemId = item?.itemId
    return (allItems || [])
      .filter((option) => option?.itemId && option.itemId !== currentItemId)
      .map((option) => ({
        value: option.itemId,
        label: option.label || option.value || option.itemId,
      }))
  }, [allItems, item?.itemId])

  const onSave = handleSubmit(async (data) => {
    const manualLabel = `${data.enterValueManuallyLabel || ""}`.trim()

    if (!hideManualEntry && data.enterValueManually && !manualLabel) {
      alert({
        title: "Manual value label required",
        message: "Add a label for the manual entry textbox before saving this option.",
        variant: "error",
      })
      return
    }

    if (conditionHasErrors) {
      alert({
        title: "Fix the option condition",
        message: "This option's condition has an error. Correct it, or clear it to always show the option.",
        variant: "error",
      })
      return
    }

    const payload = {
      ...data,
      enterValueManually: hideManualEntry ? false : data.enterValueManually,
      enterValueManuallyLabel: !hideManualEntry && data.enterValueManually ? manualLabel : "",
      condition: `${data.condition || ""}`.trim(),
    }
    onChange(payload)
    onClose()
  });

  const isKeyDisabled = !!item;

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
      <Sheet open modal onOpenChange={onClose}>
        <SheetContent hideCloseButton side="right" className={"p-0 m-0 flex flex-col"}>
          <SheetHeader className="flex flex-row items-center py-2 px-4 border-b border-b-border text-left sm:text-left">
            <SheetTitle>{item ? "Edit" : "New"} option</SheetTitle>
            <SheetDescription className="hidden"></SheetDescription>
          </SheetHeader>

          <div className="flex-1 flex flex-col py-2 px-0 gap-y-4 overflow-y-auto">
            <div className="px-4 space-y-2">
              <Label htmlFor="value">Key *</Label>
              <Controller
                control={control}
                name="value"
                rules={{ required: "Key is required." }}
                render={({ field: { value, onChange } }) => {
                  return (
                    <>
                      <SelectDataKey
                        value={`${value || ""}`}
                        disabled={isKeyDisabled}
                        placeholder={allowCustomKey ? "Select existing key" : "Select key"}
                        onChange={([item]) => {
                          onChange(item.name)
                          setValue("keyId", item?.uniqueKey, { shouldDirty: true })
                          setValue("label", item.label || "", { shouldDirty: true })
                        }}
                        filterDataKeys={(k) => {
                          const opts = fieldDataKey?.options || []
                          if (!fieldDataKey) return true
                          return opts.includes(k.uniqueKey)
                        }}
                      />
                      {!!fieldDataKey && !isKeyDisabled && (
                        <ParentKeyOptionsHint dataKey={fieldDataKey} owner="field" />
                      )}
                      {!!item?.keyId && <LockedOptionKeyHint />}
                      {allowCustomKey && (
                        <Input
                          id="value"
                          value={`${value || ""}`}
                          placeholder="Or enter a new key"
                          error={!!errors.value}
                          onChange={(event) => {
                            onChange(event.target.value)
                            setValue("keyId", undefined, { shouldDirty: true })
                          }}
                        />
                      )}
                    </>
                  )
                }}
              />
              {!!errors.value && <p className="text-xs text-destructive">{`${errors.value.message || ""}`}</p>}
            </div>

            <div className="px-4">
              <Label htmlFor="label">Label *</Label>
              <Input
                disabled={false}
                {...register("label", {
                  required: true,
                  disabled: isKeyDisabled,
                })}
              />
            </div>

            <div className="px-4">
              <Label htmlFor="condition">Conditional expression <ConditionalExpressionModal /></Label>
              <Controller
                control={control}
                name="condition"
                render={({ field: { value, onChange } }) => (
                  <ConditionEditor
                    id="condition"
                    value={`${value || ""}`}
                    initialValue={`${item?.condition || ""}`}
                    onChange={onChange}
                    keys={conditionKeys}
                    extraKeys={extraConditionKeys}
                    keysLoading={conditionKeysLoading}
                    onValidityChange={setConditionHasErrors}
                    rows={2}
                    placeholder="e.g. $PHC = 'Bua'"
                  />
                )}
              />
              <span className="text-xs text-muted-foreground">
                Leave empty to always offer this option. Otherwise it is offered only while the expression is true.
              </span>
            </div>

            {fieldType === "multi_select" && (
              <>
                <Controller
                  control={control}
                  name="exclusive"
                  render={({ field: { value, onChange } }) => {
                    return (
                      <div className="px-4 flex items-center space-x-2">
                        <Switch id="exclusive" checked={value} onCheckedChange={() => onChange(!value)} />
                        <Label secondary htmlFor="exclusive">
                          Disable other items if selected
                        </Label>
                      </div>
                    )
                  }}
                />

                <div className="px-4">
                  <Label htmlFor="exclusiveGroup">Exclusive group</Label>
                  <Input disabled={false} {...register("exclusiveGroup", { disabled: false })} />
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
                      <div className="px-4">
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
            )}

            {!hideManualEntry && (
              <Controller
                control={control}
                name="enterValueManually"
                render={({ field: { value, onChange } }) => {
                  return (
                    <div className="px-4 flex items-center space-x-2">
                      <Switch 
                        id="enterValueManually" 
                        checked={value} 
                        onCheckedChange={() => {
                          const v = !value;
                          onChange(v);
                          setValue('min', v === item?.enterValueManually ? (item.min || '') : '');
                          setValue('max', v === item?.enterValueManually ? (item.max || '') : '');
                        }} 
                      />
                      <Label secondary htmlFor="enterValueManually">
                        Enter value manually if selected
                      </Label>
                    </div>
                  )
                }}
              />
            )}

            {!hideManualEntry && enterValueManually && (
              <div className="px-4">
                <Label htmlFor="enterValueManuallyLabel">Manual value label *</Label>
                <Input
                  {...register("enterValueManuallyLabel", {
                    validate: (value) => {
                      if (!enterValueManually) return true
                      return !!`${value || ""}`.trim() || "Manual value label is required."
                    },
                  })}
                  error={!!errors.enterValueManuallyLabel}
                  placeholder="e.g. Specify medication"
                />
                <span className="text-xs text-muted-foreground">
                  This label is shown on the app textbox when manual entry is enabled.
                </span>
                {!!errors.enterValueManuallyLabel && (
                  <span className="text-xs text-destructive">{`${errors.enterValueManuallyLabel.message || ""}`}</span>
                )}
              </div>
            )}

            {hasMinMaxFields && (
              <div className="px-4 flex flex-col gap-y-2 md:flex-row md:gap-x-2">
                <div className="md:flex-1">
                  <Label htmlFor="min">{minLabel}</Label>
                  <Input
                    {...register("min", { pattern: /^\d+$/ })}
                    name="min"
                  />
                </div>
                <div className="md:flex-1">
                  <Label htmlFor="max">{maxLabel}</Label>
                  <Input
                    {...register("max", { pattern: /^\d+$/ })}
                    name="max"
                  />
                </div>
              </div>
            )}

          </div>

          <div className="border-t border-t-border px-4 py-2 flex gap-x-2 items-center">
            <i className="text-sm text-destructive">* Required</i>

            <div className="ml-auto" />

            <SheetClose asChild>
              <Button variant="ghost" onClick={() => onClose()}>
                Cancel
              </Button>
            </SheetClose>

            <Button onClick={() => onSave()}>Save</Button>
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}
