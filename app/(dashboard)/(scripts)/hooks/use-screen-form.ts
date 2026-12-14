"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useForm } from "react-hook-form"
import { v4 as uuidv4 } from "uuid"
import axios from "axios"

import { type ScreenFormDataType, useScriptsContext } from "@/contexts/scripts"
import { isEmpty } from "@/lib/isEmpty"
import { useAlertModal } from "@/hooks/use-alert-modal"
import { useAppContext } from "@/contexts/app"
import { useContentViewOnly } from "@/hooks/use-content-lock"
import { defaultPreferences } from "@/constants"
import { useIsLocked } from "@/hooks/use-is-locked"
import { dataContractAlert } from "@/components/data-contract-alert"
import { revertScreenDraft } from "@/app/actions/scripts"
import type { ScriptType } from "@/databases/queries/scripts"

export type UseScreenFormParams = {
  scriptId: string
  script?: ScriptType
  formData?: ScreenFormDataType
}

export function useScreenForm({ formData, scriptId, script }: UseScreenFormParams) {
  const router = useRouter()

  const mounted = useRef(false)
  const [saving, setSaving] = useState(false)

  const { saveScreens } = useScriptsContext()
  const { alert } = useAlertModal()
  const viewOnly = useContentViewOnly("scripts", formData?.scriptId || scriptId)

  const scriptPageHref = useMemo(() => `/script/${scriptId}?section=screens`, [scriptId])
  const isNewScreen = !formData?.screenId
  const generateScreenId = useCallback(
    () => (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : uuidv4()),
    [],
  )

  const getDefaultValues = useCallback(() => {
    return {
      version: formData?.version || 1,
      scriptId: formData?.scriptId || scriptId,
      screenId: formData?.screenId || generateScreenId(),
      type: (formData?.type || "") as ScreenFormDataType["type"],
      sectionTitle: formData?.sectionTitle || "",
      previewTitle: formData?.previewTitle || "",
      previewPrintTitle: formData?.previewPrintTitle || "",
      condition: formData?.condition || "",
      skipToCondition: formData?.skipToCondition || "",
      skipToScreenId: formData?.skipToScreenId || "",
      epicId: formData?.epicId || "",
      storyId: formData?.storyId || "",
      refId: formData?.refId || "",
      refKey: formData?.refKey || "",
      refIdDataKey: formData?.refIdDataKey || "",
      refKeyDataKey: formData?.refKeyDataKey || "",
      step: formData?.step || "",
      actionText: formData?.actionText || "",
      contentText: formData?.contentText || "",
      contentTextImage: formData?.contentTextImage || null,
      title: formData?.title || "",
      title1: formData?.title1 || "",
      title2: formData?.title2 || "",
      title3: formData?.title3 || "",
      title4: formData?.title4 || "",
      text1: formData?.text1 || "",
      text2: formData?.text2 || "",
      text3: formData?.text3 || "",
      image1: formData?.image1 || null,
      image2: formData?.image2 || null,
      image3: formData?.image3 || null,
      instructions: formData?.instructions || "",
      instructions2: formData?.instructions2 || "",
      instructions3: formData?.instructions3 || "",
      instructions4: formData?.instructions4 || "",
      hcwDiagnosesInstructions: formData?.hcwDiagnosesInstructions || "",
      suggestedDiagnosesInstructions: formData?.suggestedDiagnosesInstructions || "",
      hcwProblemsInstructions: formData?.hcwProblemsInstructions || "",
      suggestedProblemsInstructions: formData?.suggestedProblemsInstructions || "",
      notes: formData?.notes || "",
      dataType: formData?.dataType || "",
      key: formData?.key || "",
      keyId: formData?.keyId || "",
      label: formData?.label || "",
      negativeLabel: formData?.negativeLabel || "",
      positiveLabel: formData?.positiveLabel || "",
      timerValue: (formData?.timerValue || "") as ScreenFormDataType["timerValue"],
      multiplier: (formData?.multiplier || "") as ScreenFormDataType["multiplier"],
      minValue: (formData?.minValue || "") as ScreenFormDataType["minValue"],
      maxValue: (formData?.maxValue || "") as ScreenFormDataType["maxValue"],
      exportable: isEmpty(formData?.exportable) ? true : formData?.exportable,
      skippable: isEmpty(formData?.skippable) ? false : formData?.skippable,
      confidential: isEmpty(formData?.confidential) ? false : formData?.confidential,
      confidentialLabelOnly: isEmpty(formData?.confidentialLabelOnly) ? false : formData?.confidentialLabelOnly,
      printable: (isEmpty(formData?.printable) ? null : formData?.printable!) as boolean,
      prePopulate: formData?.prePopulate || [],
      fields: formData?.fields || [],
      items: formData?.items || [],
      drugs: formData?.drugs || [],
      feeds: formData?.feeds || [],
      fluids: formData?.fluids || [],
      reasons: formData?.reasons || [],
      preferences: formData?.preferences || defaultPreferences,
      repeatable: (isEmpty(formData?.repeatable) ? null : formData?.repeatable!) as boolean,
      collectionName: formData?.collectionName || "",
      collectionLabel: formData?.collectionLabel || "",
      tableConfig: formData?.tableConfig || null,
      listStyle: formData?.listStyle || "none",
      printDisplayColumns: formData?.printDisplayColumns || 2,
      rankItems: formData?.rankItems || false,
    } satisfies ScreenFormDataType
  }, [formData, scriptId, generateScreenId])

  const form = useForm({
    defaultValues: getDefaultValues(),
  })

  const {
    formState: { dirtyFields },
    handleSubmit,
  } = form

  // dirtyFields is updated in place: a useMemo on it never sees a later edit. The form re-renders

  // whenever it changes, so read it on every render.

  const formIsDirty = Object.keys(dirtyFields).length > 0

  // The revision of the screen the form's values came from; sent back on save so the server can refuse
  // to overwrite changes made in the meantime.
  const loadedRevision = useRef(formData?.revision)

  // When the stored screen changes (refresh after someone else's save, an import, a data key update)
  // and there are no unsaved edits here, show the new version instead of keeping stale values.
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    if (!formData?.revision || formData.revision === loadedRevision.current) return
    if (formIsDirty) return
    loadedRevision.current = formData.revision
    form.reset(getDefaultValues())
  }, [formData?.revision, formIsDirty, form, getDefaultValues])

  const save = handleSubmit(async (data) => {
    try {
      setSaving(true)

      const screenId = data.screenId || generateScreenId()
      const payloadData = {
        ...data,
        baseRevision: loadedRevision.current,
        screenId,
        timerValue: data.timerValue ? Number(data.timerValue) : null,
        multiplier: data.multiplier ? Number(data.multiplier) : null,
        minValue: data.minValue ? Number(data.minValue) : null,
        maxValue: data.maxValue ? Number(data.maxValue) : null,
      }

      if (!payloadData.scriptId) throw new Error("Screen is missing script reference!")

      // const res = await saveScreens({ data: [payloadData], broadcastAction: true, });

      // TODO: Replace this with server action
      const response = await axios.post("/api/screens/save", { data: [payloadData], broadcastAction: true })
      const res = response.data as Awaited<ReturnType<typeof saveScreens>>

      if (res.errors?.length) throw new Error(res.errors.join(", "))

      // Saved: the current values are the new baseline (no longer "unsaved").
      form.reset(form.getValues())
      router.refresh()
      if (res.dataContract) {
        alert({
          ...dataContractAlert(res.dataContract, res.warnings, { canUndo: !isNewScreen }),
          onClose: () => router.push(scriptPageHref),
          onAction: async () => {
            const undo = await revertScreenDraft({ screenId })
            if (undo.errors?.length) {
              alert({ variant: "error", title: "Error", message: undo.errors.join(", ") })
              return
            }
            router.refresh()
            alert({
              variant: "success",
              message: "Changes to this screen were undone. It is back to its published version.",
              onClose: () => router.push(scriptPageHref),
            })
          },
        })
        return
      }

      alert({
        variant: res.warnings?.length ? "info" : "success",
        title: res.warnings?.length ? "Screen draft saved with warnings" : undefined,
        message: res.warnings?.length
          ? `Screen draft was saved successfully.<br /><br />${res.warnings.map((warning) => `<div class="mb-1 text-sm">${warning}</div>`).join("")}`
          : "Screen draft was saved successfully!",
        onClose: () => router.push(scriptPageHref),
      })
    } catch (e: any) {
      alert({
        title: "Error",
        variant: "error",
        message: "Failed to save draft: " + e.message,
      })
    } finally {
      setSaving(false)
    }
  })

  const isLocked = useIsLocked({
    isDraft: !!formData?.isDraft,
    userId: formData?.draftCreatedByUserId,
  })

  const scriptLockedByUserId = script?.draftCreatedByUserId || script?.itemsChangedByUserId

  const isScriptLocked = useIsLocked({
    isDraft: !!script?.isDraft || !!script?.hasChangedItems,
    userId: scriptLockedByUserId,
  })

  const disabled = useMemo(
    () => saving || viewOnly || isLocked || isScriptLocked,
    [saving, viewOnly, isLocked, isScriptLocked],
  )

  return {
    ...form,
    formIsDirty,
    saving,
    scriptPageHref,
    disabled,
    isLocked,
    isScriptLocked,
    scriptLockedByUserId,
    save,
    getDefaultValues,
  }
}
