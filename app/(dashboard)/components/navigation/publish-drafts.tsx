"use client"

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import axios from "axios"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { ExternalLink } from "lucide-react"

import { useAppContext } from "@/contexts/app"
import { Button } from "@/components/ui/button"
import { useAlertModal } from "@/hooks/use-alert-modal"
import { Loader } from "@/components/loader"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
  DialogClose,
} from "@/components/ui/dialog"
import ucFirst from "@/lib/ucFirst"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Label } from "@/components/ui/label"
import { pendingChangesAPI } from "@/lib/indexed-db"
import type { DataKeyIntegrityPublishDetails } from "@/lib/data-key-integrity"
import {
  isDataKeyIntegrityPublishDetails,
  isConfidentialDowngradeDetails,
  isNuidSearchPublishDetails,
  type NuidSearchPublishDetails,
  isDataContractPublishDetails,
  type PublishDataResponse,
} from "@/lib/publish-data"
import { NuidRelinkDialog } from "./nuid-relink-dialog"
import type { DataContractWarning } from "@/lib/data-contract"
import { dataContractAlert } from "@/components/data-contract-alert"
import { SafeHtml } from "@/components/safe-html"
import { FiAlertTriangle } from "react-icons/fi"
import { cn } from "@/lib/utils"
import { getDataKeyIntegrityRulesHref } from "@/lib/data-key-integrity-rules"
import type { PendingDraftQueueEntry } from "@/app/actions/ops"

type Props = {
  variant: "publish" | "discard"
  /** Publish / discard only these pending-draft-queue entries instead of everything. */
  selectedEntries?: PendingDraftQueueEntry[]
  /** Extra lines shown in the confirmation (e.g. what else goes with the selection). */
  selectionNotes?: string[]
  trigger?: ReactNode
}

// Pending-draft-queue entity types -> the entity types the browser's pending-change log uses.
const pendingChangeEntityTypes: Partial<Record<PendingDraftQueueEntry["entityType"], string>> = {
  script: "script",
  screen: "screen",
  diagnosis: "diagnosis",
  problem: "problem",
  config_key: "configKey",
  drugs_library: "drugsLibraryItem",
  data_key: "dataKey",
  alias: "alias",
}

/** After publishing or discarding a selection, forget only the local change log of those entities. */
async function clearSelectedPendingChanges(entries: PendingDraftQueueEntry[]) {
  for (const entry of entries) {
    const entityType = pendingChangeEntityTypes[entry.entityType]
    const ids = new Set([entry.entityId, entry.draftId, entry.publishedEntityId].filter(Boolean) as string[])
    for (const id of ids) await pendingChangesAPI.clearEntityChanges(id, entityType)
  }
}

/** What the server added to a published selection (a new script, a renamed key, …): forget its local log too. */
async function clearAddedPendingChanges(added: NonNullable<PublishDataResponse["addedEntities"]>) {
  for (const { entityType, ids } of added) {
    const type = pendingChangeEntityTypes[entityType as PendingDraftQueueEntry["entityType"]]
    for (const id of new Set(ids)) await pendingChangesAPI.clearEntityChanges(id, type)
  }
}

type PublishOverrides = { allowConfidentialDowngrade?: boolean; allowDataContractChanges?: boolean }

const scopeOptions = [
  { label: "my changes only", value: "0" },
  // { label: "everything", value: "1" },
]

const DETAILED_SCRIPT_THRESHOLD = 3

const ruleFixHints: Record<string, string> = {
  "missing data key": "Relink to an existing data key.",
  "unlinked match": "Link the reference to its matching data key.",
  "unmanaged reference": "Choose or create the correct managed data key.",
  "invalid script option": "Resync options from the parent data key.",
  "duplicate parent data key": "Use each parent key only once in the script.",
}

function pluralize(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`
}

function getRuleCounts(details: DataKeyIntegrityPublishDetails) {
  const counts = new Map<string, number>()
  details.scripts.forEach((script) => {
    script.issues.forEach((issue) => {
      counts.set(issue.ruleLabel, (counts.get(issue.ruleLabel) || 0) + 1)
    })
  })

  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label, count]) => ({ label, count }))
}

export function PublishDrafts({ variant, selectedEntries, selectionNotes, trigger: customTrigger }: Props) {
  const { alert } = useAlertModal()
  const pathname = usePathname()
  const [loading, setLoading] = useState(false)
  const [scope, setScope] = useState<"0" | "1">("0")
  const [publishBlockingErrors, setPublishBlockingErrors] = useState<string[]>([])
  const [publishBlockingDetails, setPublishBlockingDetails] = useState<DataKeyIntegrityPublishDetails | null>(null)
  const [publishBlockingModalOpen, setPublishBlockingModalOpen] = useState(false)

  const [confidentialDowngradeKeys, setConfidentialDowngradeKeys] = useState<{ dataKeyId: string; name: string }[]>([])
  const [confidentialDowngradeErrors, setConfidentialDowngradeErrors] = useState<string[]>([])
  const [confidentialDowngradeModalOpen, setConfidentialDowngradeModalOpen] = useState(false)

  const [nuidSearchDetails, setNuidSearchDetails] = useState<NuidSearchPublishDetails | null>(null)

  // Publish stops when it changes data devices already collect; the publisher can cancel, discard or confirm.
  const [dataContractWarning, setDataContractWarning] = useState<DataContractWarning | null>(null)
  // What the publisher already confirmed in this publish, kept when retrying after another check stops it.
  const acceptedOverrides = useRef<PublishOverrides>({})

  const { publishData: _publishData, discardDrafts: _discardDrafts, authenticatedUser } = useAppContext()
  const isCreatingDataKey = pathname === "/data-keys/new"

  const isSelection = !!selectedEntries
  const selectionCount = selectedEntries?.length || 0
  const selectionLabel = `${selectionCount} selected ${selectionCount === 1 ? "change" : "changes"}`
  // An admin acting on someone else's drafts must ask for everyone's scope; the selection still limits it.
  const requestScope = selectedEntries
    ? (selectedEntries.some((entry) => entry.createdByUserId !== authenticatedUser?.userId) ? 1 : 0)
    : Number(scope)
  const clearLocalChanges = useCallback(async () => {
    if (selectedEntries) await clearSelectedPendingChanges(selectedEntries)
    else await pendingChangesAPI.clearAllChanges()
  }, [selectedEntries])

  // Discarding also restores data keys queued for deletion — surface that so
  // the choice is informed rather than discovered later.
  const [pendingDeletionKeys, setPendingDeletionKeys] = useState<{ createdByUserId: string | null }[]>([])

  const fetchPendingDeletions = useCallback(async () => {
    try {
      const response = await axios.get<{ data: { createdByUserId: string | null }[] }>("/api/data-keys/pending-deletion")
      setPendingDeletionKeys(response.data?.data || [])
    } catch {
      // non-critical — the info line just stays hidden
    }
  }, [])

  const pendingDeletionCount = scope === "1"
    ? pendingDeletionKeys.length
    : pendingDeletionKeys.filter((key) => key.createdByUserId === authenticatedUser?.userId).length

  const closePublishBlockingModal = useCallback(() => {
    setPublishBlockingModalOpen(false)
    setPublishBlockingErrors([])
    setPublishBlockingDetails(null)
  }, [])

  const closeConfidentialDowngradeModal = useCallback(() => {
    setConfidentialDowngradeModalOpen(false)
    setConfidentialDowngradeKeys([])
    setConfidentialDowngradeErrors([])
  }, [])

  useEffect(() => {
    closePublishBlockingModal()
    closeConfidentialDowngradeModal()
    setNuidSearchDetails(null)
  }, [pathname, closePublishBlockingModal, closeConfidentialDowngradeModal])

  const publishData = useCallback(async (overrides?: PublishOverrides) => {
    // A new publish starts with nothing confirmed; a retry keeps what was already confirmed.
    acceptedOverrides.current = overrides ? { ...acceptedOverrides.current, ...overrides } : {}
    try {
      setLoading(true)

      // const res = await _publishData();

      // TODO: Replace this with server action
      const response = await axios.post("/api/ops/publish-data", {
        scope: requestScope,
        entryIds: selectedEntries?.map((entry) => entry.id),
        ...acceptedOverrides.current,
      } satisfies Parameters<typeof _publishData>[0])
      const res = response.data as Awaited<ReturnType<typeof _publishData>>

      if (res.errors) {
        const confidentialDowngradeDetails = isConfidentialDowngradeDetails(res.blockingDetails)
          ? res.blockingDetails
          : null
        const blockingDetails = isDataKeyIntegrityPublishDetails(res.blockingDetails)
          ? res.blockingDetails
          : null

        if (isDataContractPublishDetails(res.blockingDetails)) {
          setDataContractWarning(res.blockingDetails.dataContract)
        } else if (confidentialDowngradeDetails) {
          setConfidentialDowngradeKeys(confidentialDowngradeDetails.confidentialDowngrades)
          setConfidentialDowngradeErrors(res.errors)
          setConfidentialDowngradeModalOpen(true)
        } else if (blockingDetails && !isCreatingDataKey) {
          setPublishBlockingErrors(res.errors)
          setPublishBlockingDetails(blockingDetails)
          setPublishBlockingModalOpen(true)
        } else if (isNuidSearchPublishDetails(res.blockingDetails)) {
          setNuidSearchDetails(res.blockingDetails.nuidSearch)
        } else {
          alert({
            variant: "error",
            title: "Failed to publish changes",
            message: res.errors.map((error) => `<div class="mb-1 text-sm text-danger">${error}</div>`).join(""),
          })
        }
      } else {
        await clearLocalChanges()
        if (isSelection && res.addedEntities?.length) await clearAddedPendingChanges(res.addedEntities)

        const published = isSelection ? `${selectionLabel} published successfully` : "Data published successfully"
        alert({
          variant: res.warnings?.length ? "info" : "success",
          title: res.warnings?.length ? "Published with warnings" : "Success",
          message: res.warnings?.length
            ? `${published}.<br /><br />${res.warnings.map((warning) => `<div class="mb-1 text-sm">${warning}</div>`).join("")}`
            : `${published}!`,
          onClose: () => window.location.reload(),
        })
      }
    } catch (e: any) {
      alert({
        variant: "error",
        title: "Error",
        message: e.message,
      })
    } finally {
      setLoading(false)
    }
  }, [requestScope, selectedEntries, isSelection, selectionLabel, clearLocalChanges, alert, isCreatingDataKey])

  const discardDrafts = useCallback(async () => {
    try {
      setLoading(true)

      // const res = await _discardDrafts();

      // TODO: Replace this with server action
      const response = await axios.post("/api/ops/discard-drafts", {
        scope: requestScope,
        entryIds: selectedEntries?.map((entry) => entry.id),
      } satisfies Parameters<typeof _discardDrafts>[0])
      const res = response.data as Awaited<ReturnType<typeof _discardDrafts>>

      if (res.errors) {
        alert({
          variant: "error",
          title: "Failed to discard changes",
          message: res.errors.map((e) => `<div class="mb-1 text-sm text-danger">${e}</div>`).join(""),
        })
      } else {
        await clearLocalChanges()

        alert({
          variant: "success",
          title: "Success",
          message: isSelection ? `${selectionLabel} discarded successfully!` : "Data discarded successfully!",
          onClose: () => window.location.reload(),
        })
      }
    } catch (e: any) {
      alert({
        variant: "error",
        title: "Error",
        message: e.message,
      })
    } finally {
      setLoading(false)
    }
  }, [requestScope, selectedEntries, isSelection, selectionLabel, clearLocalChanges, alert])

  const trigger = customTrigger ? customTrigger :
    variant === "discard" ? (
      <Button variant="destructive" className="h-auto text-xs px-2 py-1">
        Discard changes
      </Button>
    ) : (
      <Button className="h-auto text-xs px-4 py-1">Publish</Button>
    )
  const validationRulesHref = publishBlockingDetails?.scripts?.[0]?.scriptId
    ? getDataKeyIntegrityRulesHref(publishBlockingDetails.scripts[0].scriptId)
    : null
  const primaryRegistryHref = publishBlockingDetails?.scripts?.[0]?.registryHref || null
  const ruleCounts = publishBlockingDetails ? getRuleCounts(publishBlockingDetails) : []
  const blocksOnlyNewIssues = !!publishBlockingDetails?.summary?.some((line) => line.toLowerCase().includes("block new issues only"))

  return (
    <>
      <NuidRelinkDialog
        details={nuidSearchDetails}
        onClose={() => setNuidSearchDetails(null)}
        onPublish={() => publishData()}
      />

      <AlertDialog
        open={publishBlockingModalOpen && !isCreatingDataKey}
        onOpenChange={(open) => {
          if (!open) closePublishBlockingModal()
          else setPublishBlockingModalOpen(true)
        }}
      >
        <AlertDialogContent className="flex max-h-[85dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
          <AlertDialogHeader className="shrink-0 border-b border-border px-6 py-5">
            <AlertDialogTitle>Publish blocked</AlertDialogTitle>
            <AlertDialogDescription>
              Review the blocking data key issues, fix them in the registry, then publish again.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5">
            {!publishBlockingDetails ? (
              <div className="space-y-3">
                {publishBlockingErrors.map((error, index) => (
                  <div
                    key={`${index}-${error}`}
                    className="rounded-md border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm leading-6 text-red-700 dark:text-red-300"
                  >
                    {error}
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="space-y-1">
                      <div className="font-medium text-red-950 dark:text-red-100">
                        Fix {pluralize(publishBlockingDetails.totalIssues, "blocking issue")} in {pluralize(publishBlockingDetails.totalScripts, "script")}
                      </div>
                      <p className="text-sm leading-6 text-red-800 dark:text-red-200">
                        {blocksOnlyNewIssues
                          ? "Only newly introduced blocking issues are stopping this publish."
                          : "These blocking issues must be resolved before this publish can continue."}
                      </p>
                    </div>

                    {primaryRegistryHref && (
                      <Button asChild size="sm">
                        <Link href={primaryRegistryHref} target="_blank" rel="noreferrer" onClick={closePublishBlockingModal}>
                          Review blocking issues
                          <ExternalLink className="ml-2 h-4 w-4" />
                        </Link>
                      </Button>
                    )}
                  </div>

                  {!!ruleCounts.length && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {ruleCounts.slice(0, 4).map((rule) => (
                        <span
                          key={rule.label}
                          className="rounded-full border border-red-200 dark:border-red-800 bg-white dark:bg-background px-2.5 py-1 text-xs font-medium text-red-800 dark:text-red-200"
                          title={ruleFixHints[rule.label]}
                        >
                          {rule.count} {rule.label}{rule.count === 1 ? "" : "s"}
                        </span>
                      ))}
                      {ruleCounts.length > 4 && (
                        <span className="rounded-full border border-red-200 dark:border-red-800 bg-white dark:bg-background px-2.5 py-1 text-xs font-medium text-red-800 dark:text-red-200">
                          +{ruleCounts.length - 4} more
                        </span>
                      )}
                    </div>
                  )}

                  {!!ruleCounts.length && (
                    <div className="mt-3 space-y-1 text-xs leading-5 text-red-800 dark:text-red-200">
                      {ruleCounts.slice(0, 3).map((rule) => (
                        <div key={`hint-${rule.label}`}>
                          <span className="font-medium capitalize">{rule.label}:</span>{" "}
                          {ruleFixHints[rule.label] || "Open the registry and review the affected reference."}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-3">
                  {publishBlockingDetails.scripts.map((script) => {
                    const showDetailedIssues = script.totalIssues <= DETAILED_SCRIPT_THRESHOLD

                    return (
                      <div key={script.scriptId} className="rounded-lg border border-border bg-background">
                        <div className="flex flex-col gap-3 border-b border-b-border px-4 py-3 sm:flex-row sm:items-start sm:justify-between">
                          <div className="space-y-1">
                            <div className="font-medium">{script.scriptTitle}</div>
                            <div className="text-sm text-muted-foreground">
                              {script.totalIssues} blocking issue{script.totalIssues === 1 ? "" : "s"}
                            </div>
                          </div>

                          <div className="flex flex-wrap gap-2">
                            <Button asChild variant="outline" size="sm">
                              <Link href={script.scriptHref} target="_blank" rel="noreferrer" onClick={closePublishBlockingModal}>
                                Open script
                                <ExternalLink className="ml-2 h-4 w-4" />
                              </Link>
                            </Button>

                            <Button asChild variant="outline" size="sm">
                              <Link href={script.registryHref} target="_blank" rel="noreferrer" onClick={closePublishBlockingModal}>
                                Review issues
                                <ExternalLink className="ml-2 h-4 w-4" />
                              </Link>
                            </Button>
                          </div>
                        </div>

                        {showDetailedIssues ? (
                          <div className="space-y-3 px-4 py-3">
                            {script.issues.map((issue, index) => (
                              <div key={`${script.scriptId}-${index}-${issue.displayName}`} className="rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3">
                                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                                  <div className="space-y-1">
                                    <div className="text-sm font-medium text-amber-950 dark:text-amber-100">{issue.displayName}</div>
                                    <div className="text-xs uppercase tracking-wide text-amber-700 dark:text-amber-300">{issue.ruleLabel}</div>
                                    <div className="text-sm leading-6 text-amber-900 dark:text-amber-100">{issue.reason}</div>
                                    <div className="text-xs text-amber-800 dark:text-amber-200">Location: {issue.location}</div>
                                  </div>

                                  <Button asChild variant="ghost" size="sm" className="justify-start sm:justify-center">
                                    <Link href={issue.usageHref} target="_blank" rel="noreferrer" onClick={closePublishBlockingModal}>
                                      Open usage
                                      <ExternalLink className="ml-2 h-4 w-4" />
                                    </Link>
                                  </Button>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="px-4 py-3 text-sm text-muted-foreground">
                            Too many issues to show here. Review the focused registry view for the blocking list.
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>

          <AlertDialogFooter className="shrink-0 border-t border-border px-6 py-3">
            {validationRulesHref && (
              <Button asChild variant="outline">
                <Link href={validationRulesHref} target="_blank" rel="noreferrer" onClick={closePublishBlockingModal}>
                  View validation rules
                  <ExternalLink className="ml-2 h-4 w-4" />
                </Link>
              </Button>
            )}
            <AlertDialogCancel onClick={closePublishBlockingModal}>
              Close
            </AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={confidentialDowngradeModalOpen}
        onOpenChange={(open) => {
          if (!open) closeConfidentialDowngradeModal()
          else setConfidentialDowngradeModalOpen(true)
        }}
      >
        <AlertDialogContent className="flex max-h-[85dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
          <AlertDialogHeader className="shrink-0 border-b border-border px-6 py-5">
            <AlertDialogTitle>Publish blocked — confidentiality downgrade</AlertDialogTitle>
            <AlertDialogDescription>
              {pluralize(confidentialDowngradeKeys.length, "data key")} in this publish would lose confidentiality protection. Choose how to proceed.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5">
            <div className="space-y-3">
              <div className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 p-4">
                <div className="font-medium text-red-950 dark:text-red-100">Affected data keys</div>
                <ul className="mt-2 list-inside list-disc text-sm text-red-800 dark:text-red-200">
                  {confidentialDowngradeKeys.map((key) => (
                    <li key={key.dataKeyId}>{key.name}</li>
                  ))}
                </ul>
              </div>

              <div className="space-y-2">
                {confidentialDowngradeErrors.map((error, index) => (
                  <div
                    key={`${index}-${error}`}
                    className="rounded-md border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm leading-6 text-red-700 dark:text-red-300"
                  >
                    {error}
                  </div>
                ))}
              </div>
            </div>
          </div>

          <AlertDialogFooter className="shrink-0 border-t border-border px-6 py-3">
            <AlertDialogCancel onClick={closeConfidentialDowngradeModal}>
              Cancel
            </AlertDialogCancel>
            <Button
              variant="destructive"
              onClick={() => {
                closeConfidentialDowngradeModal()
                discardDrafts()
              }}
            >
              Discard changes
            </Button>
            <Button
              onClick={() => {
                closeConfidentialDowngradeModal()
                publishData({ allowConfidentialDowngrade: true })
              }}
            >
              Allow downgrade & publish
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {!!dataContractWarning &&
        (() => {
          const breaking = dataContractWarning.breaking.length > 0
          const { title, message } = dataContractAlert(dataContractWarning, [], { publishing: true })
          return (
            <AlertDialog
              open
              onOpenChange={(open) => {
                if (!open) setDataContractWarning(null)
              }}
            >
              <AlertDialogContent className="flex max-h-[85dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
                <AlertDialogHeader className="shrink-0 border-b border-border px-6 py-4">
                  <AlertDialogTitle
                    className={cn(breaking ? "text-red-600 dark:text-red-400" : "text-amber-600 dark:text-amber-400")}
                  >
                    {title}
                  </AlertDialogTitle>
                  <AlertDialogDescription className="sr-only">
                    Changes to data that devices already collect
                  </AlertDialogDescription>
                </AlertDialogHeader>

                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-4 flex gap-x-4">
                  <FiAlertTriangle
                    className={cn(
                      "min-w-12 min-h-12 w-12 h-12",
                      breaking ? "text-red-600 dark:text-red-400" : "text-amber-500 dark:text-amber-400",
                    )}
                  />
                  <SafeHtml className="flex-1 whitespace-pre-line" html={message} />
                </div>

                <AlertDialogFooter className="shrink-0 border-t border-border px-6 py-3">
                  <AlertDialogCancel onClick={() => setDataContractWarning(null)}>Cancel</AlertDialogCancel>
                  <Button
                    variant="destructive"
                    onClick={() => {
                      setDataContractWarning(null)
                      discardDrafts()
                    }}
                  >
                    Discard my changes
                  </Button>
                  <Button
                    onClick={() => {
                      setDataContractWarning(null)
                      publishData({ allowDataContractChanges: true })
                    }}
                  >
                    Publish anyway
                  </Button>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )
        })()}

      <Dialog
        onOpenChange={(open) => {
          if (open && variant === "discard" && !isSelection) fetchPendingDeletions()
        }}
      >
        <DialogTrigger asChild>{trigger}</DialogTrigger>
        <DialogContent>
          {loading && <Loader overlay />}

          <DialogHeader>
            <DialogTitle>{isSelection ? `${ucFirst(variant)} ${selectionLabel}` : `${ucFirst(variant)} data`}</DialogTitle>
            <DialogDescription>
              {isSelection
                ? `Only the changes below are ${variant === "discard" ? "discarded" : "published"}. Everything else stays in the queue.`
                : ""}
            </DialogDescription>
          </DialogHeader>

          {selectedEntries ? (
            <div className="space-y-3">
              <ul className="max-h-48 list-inside list-disc overflow-y-auto text-sm">
                {selectedEntries.map((entry) => (
                  <li key={entry.id}>
                    {entry.title} <span className="text-muted-foreground">({entry.action})</span>
                  </li>
                ))}
              </ul>
              {selectionNotes?.map((note) => (
                <div
                  key={note}
                  className="rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-900 dark:text-amber-100"
                >
                  {note}
                </div>
              ))}
            </div>
          ) : (
          <div>
            <RadioGroup
              defaultValue={scopeOptions[0].value}
              onValueChange={(value) => setScope(value as typeof scope)}
              className="flex flex-col gap-y-4"
            >
              {scopeOptions.map((t) => (
                <div key={t.value} className="flex items-center space-x-2">
                  <RadioGroupItem value={t.value} id={t.value} />
                  <Label secondary htmlFor={t.value}>
                    {ucFirst(variant)} {t.label}
                  </Label>
                </div>
              ))}
            </RadioGroup>
            <Link href="/changelogs/pending" className="mt-4 inline-block text-sm text-primary underline-offset-4 hover:underline">
              Choose which changes to {variant}&hellip;
            </Link>
          </div>
          )}

          {variant === "discard" && !isSelection && pendingDeletionCount > 0 && (
            <div className="rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-900 dark:text-amber-100">
              {pendingDeletionCount} data key{pendingDeletionCount === 1 ? "" : "s"} queued for deletion will be restored.
            </div>
          )}

          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>

            <Button
              variant={variant === "discard" ? "destructive" : undefined}
              onClick={variant === "discard" ? discardDrafts : () => publishData()}
            >
              {isSelection ? `${ucFirst(variant)} selected` : `${ucFirst(variant)} data`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
