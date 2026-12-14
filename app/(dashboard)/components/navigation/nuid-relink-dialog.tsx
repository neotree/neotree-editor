"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { ArrowRight, CheckCircle2, ExternalLink, Link2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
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
import { relinkNuidSearchFields, type RelinkNuidSearchFieldsResult } from "@/app/actions/nuid-relink"
import type { NuidSearchPublishDetails } from "@/lib/publish-data"

const plural = (count: number, singular: string, pluralForm = `${singular}s`) => `${count} ${count === 1 ? singular : pluralForm}`

const nuidPageHref = (scriptId: string) => `/script/${scriptId}?nuidSearchField=0`

const fieldName = (f: { key: string; label: string }) => (f.label && f.key && f.label !== f.key ? `${f.label} (${f.key})` : f.label || f.key || "Unnamed field")

const UNRESOLVED_REASON: Record<string, string> = {
  no_match: "No library key matches.",
  ambiguous: "Several library keys match.",
  no_name: "No key name.",
}

type Props = {
  details: NuidSearchPublishDetails | null
  onClose: () => void
  /** Publish again, after the relink. */
  onPublish: () => void
}

/**
 * A publish stopped by NUID Search fields. Fields linked to no key of this library (often an id
 * another editor's import left behind) that have exactly one library key of their name and kind
 * can be linked here in one go; anything else is listed with a link to fix it on the script.
 */
export function NuidRelinkDialog({ details: openDetails, onClose, onPublish }: Props) {
  const [includeElsewhere, setIncludeElsewhere] = useState(false)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<RelinkNuidSearchFieldsResult | null>(null)
  // what was last shown, so the dialog doesn't empty out while it animates closed
  const [details, setDetails] = useState<NuidSearchPublishDetails | null>(openDetails)

  useEffect(() => {
    if (!openDetails) return
    setDetails(openDetails)
    setIncludeElsewhere(false)
    setResult(null)
  }, [openDetails])

  const elsewhereFields = useMemo(() => (details?.elsewhere || []).reduce((sum, s) => sum + s.relinkable, 0), [details])
  const toRelink = (details?.relinkable || 0) + (includeElsewhere ? elsewhereFields : 0)
  const unresolved = useMemo(
    () => (details?.scripts || []).flatMap((s) => s.unresolved.map((u) => ({ ...u, scriptId: s.scriptId, title: s.title }))),
    [details],
  )
  // errors that are not about a missing link (a stale label, a role…) still need the author
  const otherErrors = useMemo(
    () => (details?.errors || []).filter((e) => !/isn't in this library|is not linked to a Data Key library key/.test(e)),
    [details],
  )

  const relink = async () => {
    if (!details) return
    try {
      setRunning(true)
      setResult(await relinkNuidSearchFields({ scope: details.scope, includePublished: includeElsewhere }))
    } finally {
      setRunning(false)
    }
  }

  const done = !!result?.success
  const stillBlocked = done && (result.remainingErrors.length > 0 || unresolved.length > 0 || otherErrors.length > 0)

  return (
    <AlertDialog open={!!openDetails} onOpenChange={(open) => { if (!open && !running) onClose() }}>
      <AlertDialogContent className="flex max-h-[85dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
        {running && <Loader overlay />}
        <AlertDialogHeader className="shrink-0 border-b border-border px-6 py-5">
          <AlertDialogTitle>Publish blocked</AlertDialogTitle>
          <AlertDialogDescription>
            {done
              ? "The fields are linked in your drafts. Nothing has been published yet."
              : <>{plural(details?.errors.length || 0, "NUID Search field")} can&apos;t be used by the app. Nothing was published.</>}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-6 py-5">
          {!!result && !result.success && (
            <div className="rounded-md border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-700 dark:text-red-300">
              Nothing was changed. {result.errors?.join(" ")}
            </div>
          )}

          {done && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 p-4 text-sm text-emerald-900 dark:text-emerald-100">
              <div className="flex items-center gap-2 font-medium">
                <CheckCircle2 className="h-4 w-4" />
                Linked {plural(result.relinked, "field")} in {plural(result.scripts.length, "script")}
              </div>
              <p className="mt-1 leading-6">
                {stillBlocked ? "Fix the fields below, then publish again." : "You can publish now."}
              </p>
              {!!result.remainingErrors.length && (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-red-700 dark:text-red-300">
                  {result.remainingErrors.slice(0, 10).map((e, i) => <li key={`${i}-${e}`}>{e}</li>)}
                  {result.remainingErrors.length > 10 && <li>&hellip;and {result.remainingErrors.length - 10} more</li>}
                </ul>
              )}
            </div>
          )}

          {!done && !!details?.relinkable && (
            <section className="rounded-lg border border-border">
              <div className="flex items-start gap-3 border-b border-border px-4 py-3">
                <Link2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <div className="space-y-1">
                  <div className="font-medium">{plural(details.relinkable, "field")} can be linked for you</div>
                  <p className="text-sm text-muted-foreground">
                    Each points to a data key that isn&apos;t in this library, and matches exactly one key here by name and type.
                  </p>
                </div>
              </div>
              <div className="divide-y divide-border">
                {details.scripts.filter((s) => s.relinked.length).map((script) => (
                  <div key={script.scriptId} className="px-4 py-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">{script.title}</span>
                      <Button asChild variant="ghost" size="sm" className="h-7 text-xs">
                        <Link href={nuidPageHref(script.scriptId)} target="_blank" rel="noreferrer">
                          NUID Search page
                          <ExternalLink className="ml-1.5 h-3.5 w-3.5" />
                        </Link>
                      </Button>
                    </div>
                    <div className="space-y-1.5">
                      {script.relinked.map((r, i) => (
                        <div key={`${script.scriptId}-${i}`} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                          <span className="font-medium">{fieldName(r)}</span>
                          <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                          <span>{r.key}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              {!!details.elsewhere.length && (
                <div className="border-t border-border bg-muted/40 px-4 py-3">
                  <div className="flex items-start gap-2">
                    <Checkbox
                      id="nuid-relink-elsewhere"
                      checked={includeElsewhere}
                      onCheckedChange={(checked) => setIncludeElsewhere(checked === true)}
                      className="mt-0.5"
                    />
                    <div className="space-y-1">
                      <Label htmlFor="nuid-relink-elsewhere" className="cursor-pointer text-sm font-medium">
                        Also link {plural(elsewhereFields, "field")} the same way in {plural(details.elsewhere.length, "other published script")}
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        They would block the next publish that changes them. They become your drafts.
                      </p>
                      <details className="text-xs">
                        <summary className="cursor-pointer text-primary">Which scripts</summary>
                        <ul className="mt-1 list-disc pl-5">
                          {details.elsewhere.map((s) => (
                            <li key={s.scriptId}>
                              <Link href={nuidPageHref(s.scriptId)} target="_blank" rel="noreferrer" className="hover:underline">{s.title}</Link>
                              <span className="text-muted-foreground"> &mdash; {plural(s.relinkable, "field")}</span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {!done && !details?.relinkable && (
            <p className="text-sm text-muted-foreground">
              None of these can be linked automatically. Fix them on each script&apos;s NUID Search page.
            </p>
          )}

          {(!!unresolved.length || !!otherErrors.length) && (
            <section className="rounded-lg border border-amber-200 dark:border-amber-800">
              <div className="border-b border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-sm font-medium text-amber-950 dark:text-amber-100">
                To fix yourself ({unresolved.length + otherErrors.length})
              </div>
              <ul className="divide-y divide-border text-xs">
                {unresolved.map((u, i) => (
                  <li key={`u-${i}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                    <span>
                      <span className="font-medium">{u.title}</span>: {fieldName(u)}. {UNRESOLVED_REASON[u.reason]}
                    </span>
                    <Link href={nuidPageHref(u.scriptId)} target="_blank" rel="noreferrer" className="inline-flex items-center text-primary hover:underline">
                      Fix <ExternalLink className="ml-1 h-3 w-3" />
                    </Link>
                  </li>
                ))}
                {otherErrors.map((e, i) => <li key={`e-${i}`} className="px-4 py-2">{e}</li>)}
              </ul>
            </section>
          )}

          {!!details?.othersDrafts?.length && (
            <p className="text-xs leading-5 text-muted-foreground">
              Not changed: {details.othersDrafts.map((s) => s.title).join(", ")} {details.othersDrafts.length === 1 ? "has" : "have"} another user&apos;s unpublished changes. They can fix {details.othersDrafts.length === 1 ? "it" : "them"} the same way when they publish.
            </p>
          )}

          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">Full message</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {(details?.errors || []).map((e, i) => <li key={`${i}-${e}`}>{e}</li>)}
            </ul>
          </details>
        </div>

        <AlertDialogFooter className="shrink-0 border-t border-border px-6 py-3">
          <AlertDialogCancel onClick={onClose} disabled={running}>Close</AlertDialogCancel>
          {done ? (
            <Button onClick={() => { onClose(); onPublish() }} variant={stillBlocked ? "outline" : "default"}>
              Publish again
            </Button>
          ) : (
            !!details?.relinkable && (
              <Button onClick={relink} disabled={running || !toRelink}>
                Link {plural(toRelink, "field")}
              </Button>
            )
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
