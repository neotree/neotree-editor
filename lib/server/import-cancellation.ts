import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";

import db from "@/databases/pg/drizzle";
import type { DbOrTransaction } from "@/databases/pg/db-client";
import logger from "@/lib/logger";

/**
 * Stopping an import that runs too long (lib/import-jobs.ts's watchdog).
 *
 * The watchdog used to only tell the dialog "this is taking too long" while the import kept running, and kept
 * this editor's write lock, so every other save stayed blocked until it ended on its own. An import now runs
 * with a cancel signal (in async context, so the deep save code can see it without new parameters). When the
 * signal fires:
 *  - loops over screens, keys, chunks and files stop at their next step (throwIfImportCancelled);
 *  - the statement running in the import's transaction is cancelled (pg_cancel_backend), so the transaction
 *    rolls back and the lock is released straight away, even in the middle of a long query;
 *  - an import still waiting for the write lock leaves the queue.
 * Outside an import (an ordinary save) there is no signal and none of this does anything.
 */

type CancelContext = {
    signal: AbortSignal;
};

declare global {
    var neotreeImportCancellation: AsyncLocalStorage<CancelContext> | undefined;
}

// Survives module re-evaluation in development (same reason as databases/pg/drizzle.ts).
const store: AsyncLocalStorage<CancelContext> = globalThis.neotreeImportCancellation || new AsyncLocalStorage<CancelContext>();
globalThis.neotreeImportCancellation = store;

export class ImportCancelledError extends Error {
    constructor(reason?: unknown) {
        super(typeof reason === 'string' && reason ? reason : 'The import was stopped.');
        this.name = 'ImportCancelledError';
    }
}

/** Run `fn` (an import) so that firing `signal` stops it. */
export function runCancellable<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
    return store.run({ signal }, fn);
}

/** The running import's cancel signal, if this code runs inside one. */
export function currentImportSignal(): AbortSignal | undefined {
    return store.getStore()?.signal;
}

export function isImportCancelled() {
    return !!store.getStore()?.signal.aborted;
}

/** A step boundary: throws when the running import has been stopped. */
export function throwIfImportCancelled() {
    const signal = store.getStore()?.signal;
    if (signal?.aborted) throw new ImportCancelledError(signal.reason);
}

// Cancels the statement a backend is running (replaced in tests).
let cancelBackend = async (pid: number): Promise<unknown> => db.execute(sql`select pg_cancel_backend(${pid})`);
export function setCancelBackendForTests(fn: typeof cancelBackend) { cancelBackend = fn; }

/**
 * Let the running import's cancel signal interrupt this transaction: when it fires, the statement this
 * transaction is running is cancelled, which fails the transaction and rolls it back. Call it first thing in
 * the transaction, and await the returned function before the transaction commits.
 *
 * The cancel goes by backend pid, so it must land while this transaction still holds the connection: once
 * it commits, the connection serves someone else and a late cancel would hit their query. The returned
 * function therefore stops listening and waits for a cancel already on its way; if one was sent, it throws,
 * so the transaction rolls back (the import was stopped) instead of committing.
 */
export async function cancelTransactionOnImportStop(tx: DbOrTransaction): Promise<() => Promise<void>> {
    const signal = currentImportSignal();
    if (!signal) return async () => {};
    throwIfImportCancelled();

    const rows = await tx.execute(sql`select pg_backend_pid() as pid`) as unknown as { pid: number }[];
    const pid = Number(rows?.[0]?.pid);
    if (!Number.isFinite(pid)) return async () => {};

    let active = true;
    let pendingCancel: Promise<void> | undefined;
    const onAbort = () => {
        if (!active) return;
        // From another connection: this one is busy with the statement being cancelled.
        pendingCancel = cancelBackend(pid)
            .then(() => logger.log('import cancelled: statement cancelled', { pid }))
            .catch((e: any) => logger.error('import cancel: pg_cancel_backend ERROR', e?.message));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const stopListening = async () => {
        active = false;
        signal.removeEventListener('abort', onAbort);
        if (pendingCancel) {
            await pendingCancel;
            throw new ImportCancelledError(signal.reason);
        }
    };
    // Stopped while the pid was being read: the listener came too late, refuse to go on.
    if (signal.aborted) {
        await stopListening();
        throwIfImportCancelled();
    }

    return stopListening;
}

/**
 * Run an import's transaction body so that stopping the import interrupts it (see
 * cancelTransactionOnImportStop). Before returning, i.e. before the transaction commits, it waits for any
 * cancel in flight, and fails (rolling back) if the import was stopped.
 */
export async function withImportCancellation<T>(tx: DbOrTransaction, fn: () => Promise<T>): Promise<T> {
    const stopListening = await cancelTransactionOnImportStop(tx);
    let result: T;
    try {
        result = await fn();
    } catch (e) {
        // the body failed: still wait for a cancel in flight, so it cannot land after the rollback
        await stopListening().catch(() => {});
        throw e;
    }
    await stopListening();
    return result;
}
