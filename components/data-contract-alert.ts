import type { AlertModalOptions } from "@/hooks/use-alert-modal";
import type { ContractChange, DataContractWarning } from "@/lib/data-contract";

// Keys, option values and script titles are typed by users: escape them (SafeHtml sanitises too).
const esc = (s: unknown) => `${s ?? ""}`.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function changeText(c: ContractChange) {
    switch (c.kind) {
        case "script_removed":
            return "script removed";
        case "key_removed":
            return "removed: data already collected under this key will stop";
        case "type_changed":
            return `type changed: ${esc(c.detail)}`;
        case "option_removed":
            return `option${c.detail?.includes(",") ? "s" : ""} removed: <b>${esc(c.detail)}</b>`;
        default:
            return esc(c.detail).split(", ").join(" · ");
    }
}

function section(changes: ContractChange[], w: DataContractWarning, heading: string, hint: string, tone: string) {
    if (!changes.length) return "";
    const multipleScripts = new Set(changes.map((c) => c.scriptId)).size > 1;
    const items = changes
        .map(
            (c) => `
        <li class="py-1">
            <b class="${tone}">${esc(c.key || w.scriptTitles[c.scriptId])}</b>: <span>${changeText(c)}</span>
            ${multipleScripts && c.key ? `<span class="text-xs text-muted-foreground">(${esc(w.scriptTitles[c.scriptId])})</span>` : ""}
        </li>`,
        )
        .join("");
    return `
        <div class="mt-4">
            <div class="font-semibold ${tone}">${heading} (${changes.length})</div>
            <div class="text-xs text-muted-foreground mb-1">${hint}</div>
            <ul class="list-disc pl-5 text-sm">${items}</ul>
        </div>`;
}

/**
 * Alert for a save whose changes affect data that devices already collect.
 * Breaking changes show as an error (like a delete warning); rule changes as a warning.
 */
export function dataContractAlert(
    w: DataContractWarning,
    otherWarnings: string[] = [],
    opts: { canUndo?: boolean; publishing?: boolean } = {},
): Partial<AlertModalOptions> {
    const breaking = w.breaking.length > 0;
    const scriptTitle = Object.values(w.scriptTitles).length === 1 ? Object.values(w.scriptTitles)[0] : "";

    return {
        variant: breaking ? "error" : "warning",
        title: breaking ? "This change breaks existing data" : "This change affects how data is collected",
        buttonLabel: opts.canUndo ? "Keep changes" : "I understand",
        ...(opts.canUndo && { actionLabel: "Undo changes to this screen" }),
        message: `
            <div class="text-base">
                ${
                    opts.publishing
                        ? "Publishing will send these changes to devices and the data pipeline, which already collect this data."
                        : `Your draft was saved${scriptTitle ? ` in <b>${esc(scriptTitle)}</b>` : ""}. Compared with the published version, it changes data that devices and the data pipeline already collect, including changes from earlier saves that are not published yet.`
                }
            </div>
            ${section(w.breaking, w, "Breaking changes", "Existing data under these keys loses its meaning.", "text-red-600 dark:text-red-400")}
            ${section(w.rules, w, "Collected differently", "Existing data stays valid, but new data follows different rules.", "text-amber-600 dark:text-amber-400")}
            ${otherWarnings.length ? `<div class="mt-4 text-sm">${otherWarnings.map((m) => `<div class="mb-1">${m}</div>`).join("")}</div>` : ""}
            ${opts.publishing ? "" : `<div class="mt-4 text-xs text-muted-foreground">Nothing reaches devices until you publish.${opts.canUndo ? " Undo puts this screen back to its published version." : ""}</div>`}
        `
            .replace(/\s*\n\s*/g, " ")
            .trim(), // the dialog keeps line breaks (whitespace-pre-line)
    };
}
