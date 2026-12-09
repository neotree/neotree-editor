"use client"

import type React from "react"

import { useCallback, useMemo, useState } from "react"

import type { useScreenForm } from "../../../hooks/use-screen-form"
import type { DrugField } from "@/types"
import { DialogClose } from "@/components/ui/dialog"
import { Modal } from "@/components/modal"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { GetDrugsLibraryItemsResults } from "@/databases/queries/drugs-library"
import { SelectDrug } from "../../../../components/drugs-library/select"

type Props = {
  open?: boolean;
  children: React.ReactNode | ((params: { extraProps: any }) => React.ReactNode)
  disabled?: boolean
  form: ReturnType<typeof useScreenForm>
  types?: { value: string; label: string }[]
  subTypes?: { value: string; label: string }[]
  itemTypeInfo: {
    type: GetDrugsLibraryItemsResults["data"][0]["type"]
    formKey: "drugs" | "feeds" | "fluids"
    title: string
  }
  item?: {
    index: number
    data: DrugField
  }
  onClose?: () => void;
}

export function Item<P = {}>({
  open: openProp,
  children,
  item: itemProp,
  itemTypeInfo: { formKey, type },
  form,
  disabled: disabledProp,
  types = [],
  subTypes = [],
  onClose,
  ...extraProps
}: Props & P) {
  const [selected, setSelected] = useState<null | DrugField>(itemProp?.data || null)
  const [open, setOpen] = useState(false)

  const disabled = useMemo(() => !!disabledProp, [disabledProp])

  const onSave = useCallback(async () => {
    if (selected) {
      const isNew = itemProp?.index === undefined

      if (isNew) {
        form.setValue(formKey, [...form.getValues(formKey), selected], { shouldDirty: true })
      } else {
        form.setValue(
          formKey,
          form.getValues(formKey).map((f, i) => ({
            ...f,
            ...(i !== itemProp.index
              ? null
              : {
                  ...selected,
                }),
          })),
          { shouldDirty: true },
        )
      }
    }
    setOpen(false)
  }, [selected, itemProp, formKey, form])

  return (
    <>
      <Modal
        open={openProp || open}
        title={`Select ${formKey}`}
        trigger={typeof children === "function" ? children({ extraProps }) : children}
        onOpenChange={(open) => {
          setSelected(itemProp?.data || null)
          setOpen(open)
          if (!open) onClose?.();
        }}
        actions={
          <>
            <span className={cn("text-danger text-xs", disabled && "hidden")}>* Required</span>

            <div className="flex-1" />

            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>

            <Button disabled={disabled || !selected} onClick={() => onSave()}>
              Save
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-y-5">
          <div className="flex flex-col gap-y-5">
            <SelectDrug
              type={type}
              disabled={disabled}
              selected={selected?.key ? [selected.key] : []}
              unselectable={form
                .getValues(formKey)
                .map((item) => item.key)
                .filter((s) => s !== selected?.key!)}
              onChange={([key]) => {
                const currentItems = form.getValues(formKey)
                let position = currentItems.length
                  ? Math.max(...currentItems.map((s) => s.position ?? 0)) + 1
                  : 1

                if (itemProp?.data) position = itemProp.data.position

                setSelected(
                  !key
                    ? null
                    : {
                        ...itemProp?.data,
                        key: key.key,
                        position,
                        keyId: key.keyId,
                      },
                )
              }}
            />
          </div>
        </div>
      </Modal>
    </>
  )
}
