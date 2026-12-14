"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Link2Icon } from "lucide-react";

import { getLinkedListNotices, type LinkedListNotice } from "@/app/actions/linked-option-lists";
import { linkedMemberKey, type LinkedOptionListMember } from "@/lib/linked-option-lists";

/**
 * Shown above a list that is linked with others (NEOAPP-1606): changes here spread to them, and it warns when
 * this list is missing options the others have, or (CDS lists) has rows without a conditional expression.
 * Renders nothing for a list that isn't linked.
 */
export function LinkedListNoticeBanner({ member, className, refreshKey }: {
    member: LinkedOptionListMember | null
    className?: string
    /** Changes whenever the list may have changed (e.g. after a save), to re-check. */
    refreshKey?: unknown
}) {
    const key = member ? linkedMemberKey(member) : ""
    const [notice, setNotice] = useState<LinkedListNotice | null>(null)

    useEffect(() => {
        let cancelled = false
        setNotice(null)
        if (member) getLinkedListNotices([member]).then((res) => { if (!cancelled) setNotice(res[key] || null) })
        return () => { cancelled = true }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, refreshKey])

    if (!notice) return null

    return (
        <div className={`rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-100 ${className || ""}`}>
            <div className="flex items-start gap-2">
                <Link2Icon className="mt-0.5 size-4 shrink-0" />
                <div className="space-y-1">
                    <div>
                        Linked in <Link href="/data-keys/linked-lists" className="font-medium underline-offset-4 hover:underline">{notice.groupName}</Link>{" "}
                        with {notice.others.length === 1 ? `"${notice.others[0]}"` : `${notice.others.length} other lists`}. Adding or removing an
                        option here does the same there, as drafts.
                    </div>
                    {!!notice.missingOptions.length && (
                        <div className="text-destructive">
                            Doesn&apos;t match: missing {notice.missingOptions.join(", ")}.
                        </div>
                    )}
                    {!!notice.emptyExpressionOptions.length && (
                        <div className="text-amber-700 dark:text-amber-400">
                            No conditional expression yet, so never suggested: {notice.emptyExpressionOptions.join(", ")}.
                        </div>
                    )}
                </div>
            </div>
        </div>
    )
}
