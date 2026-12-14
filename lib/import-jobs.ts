import { broadcastImportJobComplete } from "@/lib/in-progress";
import { runCancellable } from "@/lib/server/import-cancellation";
import { _countDrafts } from "@/databases/queries/ops";
import logger from "@/lib/logger";

// In-memory job registry for long-running script imports. The app runs as a
// single, persistent Node process (see server/index.js — no cluster mode),
// so this is safe without a shared/external store.
//
// Two things live here:
// - Coalescing: a retried/duplicated request for the same logical import
//   (same user + remote site + scripts + overwrite target) while one is
//   already running joins the in-flight job instead of starting another one,
//   so retries can't create duplicate scripts.
// - A short-lived cache of the last result per logical import, so a
//   near-duplicate request landing just after completion gets the same
//   answer instead of re-running the import.

type ImportJobStatus = "pending" | "done" | "error";

type ImportJob<T = any> = {
    status: ImportJobStatus;
    requestKeys: Set<string>;
    result?: T;
    settledAt?: number;
};

// How long a finished job's result stays cached after it settles. This is a
// dedup window, not an import time limit — it lets a duplicate/retried
// request that lands shortly after completion get the same answer instantly
// instead of re-running the import. It has no effect on jobs still pending.
//
// This MUST comfortably exceed the frontend's fallback re-POST delay
// (scripts-import-modal.tsx's waitForImportCompletion) — otherwise, whenever
// the socket completion event is dropped, the fallback's retry lands after
// this window has already closed and triggers a full duplicate import
// instead of harmlessly reusing the cached result. (Confirmed in production
// logs: a 4-minute fallback + a 2-minute TTL here caused exactly that.)
const COMPLETED_JOB_TTL_MS = 10 * 60 * 1000;

// How long after a job settles we keep its entry in the registry before
// deleting it. Pure memory housekeeping for this in-memory Map (so it
// doesn't grow forever across every import ever run) — unrelated to
// COMPLETED_JOB_TTL_MS above (that's the dedup window; this is cleanup) and
// unrelated to import duration. Must stay comfortably larger than
// COMPLETED_JOB_TTL_MS, or the entry (and the cached result it holds) could
// be deleted before the TTL window it's supposed to serve has even closed.
const JOB_CLEANUP_DELAY_MS = 15 * 60 * 1000;

const parsePositiveInt = (value: string | undefined, fallback: number) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    const normalized = Math.floor(parsed);
    return normalized > 0 ? normalized : fallback;
};

// Safety net: an import still running after this long is stopped (lib/server/import-cancellation.ts): its
// loops stop, the statement running in its transaction is cancelled, the transaction rolls back and this
// editor's write lock is released. It used to only tell the frontend "taking too long" while the import kept
// running, and kept every other save on the editor blocked, until it ended on its own.
const MAX_JOB_DURATION_MS = parsePositiveInt(process.env.IMPORT_JOB_MAX_DURATION_MS, 20 * 60 * 1000);

// After stopping an import, how long to wait for it to actually end (rolled back) before answering anyway.
const STOP_GRACE_MS = parsePositiveInt(process.env.IMPORT_JOB_STOP_GRACE_MS, 60 * 1000);

const minutes = (ms: number) => {
    const m = Math.round(ms / 60000);
    return m >= 1 ? `${m} minute${m === 1 ? '' : 's'}` : `${Math.round(ms / 1000)} seconds`;
};

/** How long an import may run before the watchdog stops it. */
export const IMPORT_JOB_MAX_DURATION_MS = MAX_JOB_DURATION_MS;

/** What the person is told when the watchdog stopped their import (and it did stop). */
export const IMPORT_JOB_STOPPED_MESSAGE = (ms: number) =>
    `The import was stopped because it was still running after ${minutes(ms)}. Nothing was saved: the scripts and data keys are as they were before it started. ` +
    'Try again; if it keeps happening, ask an admin to look at the editor\'s logs.';

/** What the person is told when the watchdog stopped an export: the other editor may still finish it. */
export const IMPORT_JOB_EXPORT_STOPPED_MESSAGE = (ms: number, target = 'The other editor') =>
    `Stopped waiting for the export after ${minutes(ms)}. ${target} may still finish it: check its drafts before trying again.`;

/** When a stopped import did not end within the grace period either (it is stuck outside the database). */
export const IMPORT_JOB_NOT_STOPPED_MESSAGE = (ms: number) =>
    `The import is taking longer than expected (over ${minutes(ms)}) and could not be stopped. It may still be running on the server: check the script for new drafts, and check with an admin before retrying.`;

// In Next.js dev mode, server-side modules can be re-evaluated between
// requests (Fast Refresh / module invalidation), which would silently reset
// a plain module-level Map — losing track of an import that's still running
// and causing a later duplicate/retried request to start a second one
// instead of coalescing into the first (see databases/pg/drizzle.ts for the
// same workaround, applied there for the DB client singleton for the same
// reason).
declare global {
    var importJobsByContentKey: Map<string, ImportJob> | undefined;
}

const jobsByContentKey: Map<string, ImportJob> = globalThis.importJobsByContentKey || new Map();

if (process.env.NODE_ENV !== 'production') globalThis.importJobsByContentKey = jobsByContentKey;

// Running jobs by what they do, regardless of the request key: the same person starting the same import
// again while it runs (closed the dialog and retried, a second tab) joins it instead of running a second
// import alongside it.
declare global {
    var importJobsByLogicalKey: Map<string, ImportJob> | undefined;
}
const pendingByLogicalKey: Map<string, ImportJob> = globalThis.importJobsByLogicalKey || new Map();
if (process.env.NODE_ENV !== 'production') globalThis.importJobsByLogicalKey = pendingByLogicalKey;

/** What a poll gets when this server has no record of its job (restarted, or long finished). */
export const IMPORT_JOB_LOST_MESSAGE =
    'This editor has no record of this import any more: it was restarted while the import ran, or the import finished a while ago. ' +
    'An interrupted import does not save anything (it is saved completely or not at all). Check the script for new drafts, then start the import again if needed.';

export function buildImportContentKey(params: {
    requestKey?: string;
    userId?: string | null;
    fromRemoteSiteId?: string | null;
    toRemoteSiteId?: string | null;
    scriptsIds?: (string | null | undefined)[];
    overWriteScriptWithId?: string | null;
    overwriteDataKeys?: boolean;
    overwriteDrugsLibraryItems?: boolean;
    dryRun?: boolean;
    confirmSourceMismatch?: boolean;
    keepTargetOnly?: boolean;
    /** Keys chosen to lower to the source's confidentiality. */
    lowerConfidentiality?: string[];
    /** Options only on this editor chosen for removal. */
    removeTargetOnlyOptions?: string[];
}): string {
    const scriptsIds = Array.from(new Set((params.scriptsIds || []).filter((id): id is string => !!id))).sort();
    // Everything that changes what the import does is part of the key. Without the options, an import
    // re-run with different checkboxes (or the preview followed by the real import) within the cache
    // window got the earlier run's result back and nothing was imported.
    const flag = (value?: boolean) => (value === undefined ? "" : value ? "1" : "0");
    return [
        params.userId || "",
        params.fromRemoteSiteId || "",
        params.toRemoteSiteId || "",
        scriptsIds.join(","),
        params.overWriteScriptWithId || "",
        flag(params.overwriteDataKeys),
        flag(params.overwriteDrugsLibraryItems),
        flag(params.dryRun),
        flag(params.confirmSourceMismatch),
        flag(params.keepTargetOnly),
        Array.from(new Set((params.lowerConfidentiality || []).filter(Boolean))).sort().join(","),
        Array.from(new Set((params.removeTargetOnlyOptions || []).filter(Boolean))).sort().join(","),
        params.requestKey || '',
    ].join("::");
}

/** The content key without the request key: the same import by the same person. */
export function buildImportLogicalKey(params: Parameters<typeof buildImportContentKey>[0]): string {
    return buildImportContentKey({ ...params, requestKey: '' });
}

function scheduleCleanup(contentKey: string, job: ImportJob) {
    setTimeout(() => {
        if (jobsByContentKey.get(contentKey) === job) jobsByContentKey.delete(contentKey);
    }, JOB_CLEANUP_DELAY_MS);
}

// Diagnostic only (for tracing whether a "restart" is actually a second
// independent run vs. the frontend re-polling an in-flight one, and whether
// draft rows are genuinely accumulating): logs the same counts the
// publish/discard banner is driven by (databases/queries/ops/_countDrafts,
// via app/actions/ops.ts's getEditorDetails). Fire-and-forget — never awaited,
// so it can't slow down or block the import itself.
function logDraftCounts(label: string, contentKey: string, requestKey: string) {
    _countDrafts()
        .then((drafts) => {
            logger.log('importJob draft counts', {
                label,
                contentKey,
                requestKey,
                total: drafts.total,
                scripts: drafts.scripts,
                screens: drafts.screens,
                diagnoses: drafts.diagnoses,
                problems: drafts.problems,
            });
        })
        .catch((e: any) => logger.error('importJob draft counts ERROR', e?.message));
}

export function startOrJoinImportJob<T>({
    requestKey,
    contentKey,
    logicalKey,
    resume,
    stoppedMessage,
    run,
}: {
    requestKey: string;
    contentKey: string;
    /** Same import by the same person (buildImportLogicalKey): joins it while it runs. */
    logicalKey?: string;
    /** A poll for a job already started: never starts one (it would run the import a second time). */
    resume?: boolean;
    /**
     * For work that runs on another editor (exports): what to say when the watchdog stops this job.
     * Nothing here is rolled back then — the other editor may still finish — so the run's own errors
     * (if it returned any) are kept, and this is the fallback. Without it, a stopped job is a local
     * import that was rolled back, and the person is told nothing was saved.
     */
    stoppedMessage?: string;
    /** The import. `signal` fires when the watchdog stops it (it is also available to the code it calls). */
    run: (signal: AbortSignal) => Promise<T>;
}): { status: ImportJobStatus; result?: T } {
    const existing = jobsByContentKey.get(contentKey);

    if (existing && (existing.status === "pending" || (Date.now() - (existing.settledAt || 0)) < COMPLETED_JOB_TTL_MS)) {
        existing.requestKeys.add(requestKey);
        logger.log('importJob joined existing job (not a restart)', { contentKey, requestKey, status: existing.status });
        return { status: existing.status, result: existing.result };
    }

    const running = logicalKey ? pendingByLogicalKey.get(logicalKey) : undefined;
    if (running && running.status === "pending") {
        running.requestKeys.add(requestKey);
        jobsByContentKey.set(contentKey, running);
        logger.log('importJob joined the same import already running', { logicalKey, requestKey });
        return { status: "pending" };
    }

    if (resume) {
        logger.log('importJob poll for an unknown job', { contentKey, requestKey });
        return { status: "error", result: { success: false, errors: [IMPORT_JOB_LOST_MESSAGE] } as T };
    }

    // This is a genuinely new run — no matching in-flight or recently-settled
    // job was found for this contentKey. Log the draft counts *before* any
    // work starts, so repeated "restarts" can be compared against each other.
    logDraftCounts('new run starting', contentKey, requestKey);

    const job: ImportJob<T> = {
        status: "pending",
        requestKeys: new Set([requestKey]),
    };
    jobsByContentKey.set(contentKey, job);
    if (logicalKey) pendingByLogicalKey.set(logicalKey, job);

    let settled = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const finalize = (status: "done" | "error", result: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        clearTimeout(graceTimer);
        job.status = status;
        job.result = result;
        job.settledAt = Date.now();
        if (logicalKey && pendingByLogicalKey.get(logicalKey) === job) pendingByLogicalKey.delete(logicalKey);
        // Signal only — no result payload goes over the socket (see
        // broadcastImportJobComplete's comment in lib/in-progress.ts). The
        // frontend fetches the actual result over the authenticated HTTP
        // endpoint once it receives this.
        job.requestKeys.forEach((key) => {
            broadcastImportJobComplete(key);
        });
        logDraftCounts(`run settled (${status})`, contentKey, requestKey);
        scheduleCleanup(contentKey, job);
    };

    const watchdog = setTimeout(() => {
        logger.error('importJob watchdog: stopping the import', { contentKey, requestKey, afterMs: MAX_JOB_DURATION_MS });
        controller.abort(IMPORT_JOB_STOPPED_MESSAGE(MAX_JOB_DURATION_MS));
        // It should end (rolled back) within moments; if it does not, answer anyway and say so.
        graceTimer = setTimeout(() => {
            logger.error('importJob watchdog: the import did not stop', { contentKey, requestKey });
            finalize("error", { success: false, errors: [IMPORT_JOB_NOT_STOPPED_MESSAGE(MAX_JOB_DURATION_MS)] } as T);
        }, STOP_GRACE_MS);
    }, MAX_JOB_DURATION_MS);

    // Whatever it failed with once stopped (a cancelled statement, a rolled-back save...), the person is told
    // it was stopped. If it finished anyway (it was committing when the limit came), its real result stands.
    // A remote export is not rolled back when stopped: keep what the run itself said, or say it may still finish.
    const failedResult = (result: any) => !result || result.success === false || !!result.errors?.length;
    const stoppedErrors = (result?: any): string[] => {
        if (!stoppedMessage) return [IMPORT_JOB_STOPPED_MESSAGE(MAX_JOB_DURATION_MS)];
        return result?.errors?.length ? result.errors : [stoppedMessage];
    };
    runCancellable(controller.signal, () => run(controller.signal))
        .then((result) => {
            if (controller.signal.aborted && failedResult(result)) {
                finalize("error", { ...(result as any), success: false, errors: stoppedErrors(result) } as T);
                return;
            }
            finalize("done", result);
        })
        .catch((e: any) => finalize("error", {
            success: false,
            errors: controller.signal.aborted ? stoppedErrors() : [e?.message || "Import failed"],
        } as T));

    return { status: "pending" };
}
