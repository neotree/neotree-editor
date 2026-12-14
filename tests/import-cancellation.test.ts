import assert from "assert";

// read when the modules load: set them first, then load them
process.env.IMPORT_JOB_MAX_DURATION_MS = "120";
process.env.IMPORT_JOB_STOP_GRACE_MS = "150";

type Cancel = typeof import("../lib/server/import-cancellation");
type Lock = typeof import("../lib/server/content-write-lock");
type Jobs = typeof import("../lib/import-jobs");
let C: Cancel;
let L: Lock;
let J: Jobs;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The import watchdog used to only tell the dialog "taking too long" while the import kept running and kept
 * the editor's write lock. It now stops the import: its loops stop, its transaction rolls back, and an import
 * still waiting for the lock leaves the queue.
 */
async function contextTests() {
    // outside an import nothing is cancelled and nothing throws
    assert.equal(C.currentImportSignal(), undefined);
    assert.equal(C.isImportCancelled(), false);
    C.throwIfImportCancelled();

    // the signal follows the import through awaits and timers, and only that import
    const controller = new AbortController();
    const seen: boolean[] = [];
    const run = C.runCancellable(controller.signal, async () => {
        await sleep(5);
        seen.push(C.currentImportSignal() === controller.signal);
        await new Promise<void>((resolve) => setTimeout(() => { seen.push(C.isImportCancelled()); resolve(); }, 5));
        controller.abort("stopped for the test");
        assert.throws(() => C.throwIfImportCancelled(), (e: any) => e instanceof C.ImportCancelledError && e.message === "stopped for the test");
        return "ran";
    });
    assert.equal(C.currentImportSignal(), undefined, "not visible outside the import");
    assert.equal(await run, "ran");
    assert.deepEqual(seen, [true, false]);

    // without an import, the transaction wrapper runs the body and never touches the transaction
    const untouchable = new Proxy({}, { get() { throw new Error("the transaction was used"); } }) as any;
    assert.equal(await C.withImportCancellation(untouchable, async () => "body"), "body");

    // an import already stopped does not start its transaction body
    const stopped = new AbortController();
    stopped.abort("too late");
    await assert.rejects(
        C.runCancellable(stopped.signal, () => C.withImportCancellation(untouchable, async () => "body")),
        (e: any) => e instanceof C.ImportCancelledError,
    );
}

async function cancelTimingTests() {
    // a fake transaction on backend 4242; the cancel is slow to be sent (a busy pool)
    const fakeTx = { execute: async () => [{ pid: 4242 }] } as any;
    const sent: string[] = [];
    let releaseCancel!: () => void;
    C.setCancelBackendForTests(async (pid) => {
        sent.push(`cancel:${pid}:queued`);
        await new Promise<void>((resolve) => { releaseCancel = resolve; });
        sent.push(`cancel:${pid}:sent`);
    });

    // stopped while the body finishes: the transaction does not commit (return) until the cancel was sent,
    // and then it fails, so it rolls back instead of handing the connection to someone else first
    const controller = new AbortController();
    let settled = "";
    const run = C.runCancellable(controller.signal, () => C.withImportCancellation(fakeTx, async () => {
        controller.abort("stopped for the test");
        return "body done";
    })).then(() => { settled = "committed"; }, (e) => { settled = e instanceof C.ImportCancelledError ? "rolled back" : String(e); });
    await sleep(20);
    assert.equal(settled, "", "it waits for the cancel in flight");
    assert.deepEqual(sent, ["cancel:4242:queued"]);
    releaseCancel();
    await run;
    assert.equal(settled, "rolled back");
    assert.deepEqual(sent, ["cancel:4242:queued", "cancel:4242:sent"], "the cancel landed before the connection was released");

    // a body that failed also waits for the cancel, and its own error stands
    const failing = new AbortController();
    const failed = C.runCancellable(failing.signal, () => C.withImportCancellation(fakeTx, async () => {
        failing.abort("stop");
        throw new Error("canceling statement due to user request");
    })).catch((e) => e.message);
    await sleep(10);
    releaseCancel();
    assert.equal(await failed, "canceling statement due to user request");

    // not stopped: no cancel is sent, the result stands
    sent.length = 0;
    const fine = new AbortController();
    assert.equal(await C.runCancellable(fine.signal, () => C.withImportCancellation(fakeTx, async () => "ok")), "ok");
    fine.abort("after the commit");
    await sleep(5);
    assert.deepEqual(sent, [], "a stop after the commit never cancels the released connection");
}

async function lockTests() {
    // an import waiting for the write lock leaves the queue when stopped; the writers behind it go on
    const order: string[] = [];
    const holder = L.withContentWriteLock({ label: "a long save", maxWaitMs: 5000 }, async () => {
        order.push("holder:start");
        await sleep(60);
        order.push("holder:end");
    });
    const controller = new AbortController();
    const waiting = L.withContentWriteLock({ label: "an import", maxWaitMs: 5000, signal: controller.signal }, async () => {
        order.push("import:ran");
    });
    const behind = L.withContentWriteLock({ label: "a screen save", maxWaitMs: 5000 }, async () => {
        order.push("behind:ran");
    });
    await sleep(10);
    controller.abort("The import was stopped.");
    await assert.rejects(waiting, (e: any) => e?.name === "ImportCancelledError" && /stopped/.test(e.message), "the stopped import leaves the queue");
    await Promise.all([holder, behind]);
    assert.deepEqual(order, ["holder:start", "holder:end", "behind:ran"], "the import never ran; the save behind it did");
    assert.equal(L.getContentWriteHolder(), null);

    // a signal already fired: refused before queueing
    await assert.rejects(
        L.withContentWriteLock({ label: "an import", signal: controller.signal }, async () => "ran"),
        (e: any) => e?.name === "ImportCancelledError",
    );
    assert.equal(L.getContentWriteHolder(), null);

    // a lock granted before the stop is released normally
    const late = new AbortController();
    const result = await L.withContentWriteLock({ label: "an import", signal: late.signal }, async () => {
        late.abort("stopped");
        return "finished";
    });
    assert.equal(result, "finished");
    assert.equal(L.getContentWriteHolder(), null);
}

function job(name: string, run: (signal: AbortSignal) => Promise<any>) {
    const params = { userId: "u1", fromRemoteSiteId: "site", scriptsIds: [name] };
    const contentKey = J.buildImportContentKey({ ...params, requestKey: name });
    const start = () => J.startOrJoinImportJob({ requestKey: name, contentKey, logicalKey: J.buildImportLogicalKey(params), run });
    const poll = () => J.startOrJoinImportJob({ requestKey: name, contentKey, logicalKey: J.buildImportLogicalKey(params), resume: true, run });
    return { start, poll };
}

async function watchdogTests() {
    const stopped = J.IMPORT_JOB_STOPPED_MESSAGE(120);
    const notStopped = J.IMPORT_JOB_NOT_STOPPED_MESSAGE(120);

    // an import that checks its step boundaries stops, and the person is told nothing was saved
    let steps = 0;
    const cooperative = job("cooperative", async () => {
        for (;;) {
            C.throwIfImportCancelled();
            steps++;
            await sleep(10);
        }
    });
    assert.equal(cooperative.start().status, "pending");
    await sleep(60);
    assert.equal(cooperative.poll().status, "pending", "still running before the limit");
    await sleep(120);
    const coop = cooperative.poll();
    assert.equal(coop.status, "error");
    assert.deepEqual(coop.result.errors, [stopped]);
    assert.match(stopped, /Nothing was saved/);
    const stepsAtStop = steps;
    await sleep(40);
    assert.equal(steps, stepsAtStop, "it stopped running");

    // an import that fails some other way once stopped (a cancelled statement, a rollback) says "stopped"
    const failing = job("failing", async (signal) => {
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
        return { success: false, errors: ["canceling statement due to user request"] };
    });
    failing.start();
    await sleep(170);
    assert.deepEqual(failing.poll().result.errors, [stopped]);

    // stuck outside the database (ignores the signal): answered after the grace period, saying so
    let release!: () => void;
    const stuck = job("stuck", () => new Promise((resolve) => { release = () => resolve({ success: true }); }));
    stuck.start();
    await sleep(200);
    assert.equal(stuck.poll().status, "pending", "the grace period has not run out");
    await sleep(120);
    const stuckResult = stuck.poll();
    assert.equal(stuckResult.status, "error");
    assert.deepEqual(stuckResult.result.errors, [notStopped]);
    release();
    await sleep(5);
    assert.deepEqual(stuck.poll().result.errors, [notStopped], "a late end does not change the answer given");

    // finished anyway (it was committing when the limit came): its real result stands
    const committed = job("committed", async (signal) => {
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
        return { success: true, info: { scripts: 1 } };
    });
    committed.start();
    await sleep(170);
    const committedResult = committed.poll();
    assert.equal(committedResult.status, "done");
    assert.deepEqual(committedResult.result, { success: true, info: { scripts: 1 } });

    // an export is not rolled back when stopped: its own message stands, or it says the target may still finish
    const exportStopped = J.IMPORT_JOB_EXPORT_STOPPED_MESSAGE(120);
    assert.doesNotMatch(exportStopped, /Nothing was saved/);
    const exportJob = (name: string, run: (signal: AbortSignal) => Promise<any>) => {
        const params = { userId: "u1", fromRemoteSiteId: "site", scriptsIds: [name] };
        const contentKey = J.buildImportContentKey({ ...params, requestKey: name });
        J.startOrJoinImportJob({ requestKey: name, contentKey, stoppedMessage: exportStopped, run });
        return () => J.startOrJoinImportJob({ requestKey: name, contentKey, resume: true, stoppedMessage: exportStopped, run });
    };
    const ownMessage = exportJob("export-own", async (signal) => {
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
        return { success: false, errors: ["Stopped waiting for LIVE: LIVE may still finish the import."] };
    });
    const noMessage = exportJob("export-none", async (signal) => {
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
        throw new Error("aborted");
    });
    await sleep(170);
    assert.deepEqual(ownMessage().result.errors, ["Stopped waiting for LIVE: LIVE may still finish the import."]);
    assert.deepEqual(noMessage().result.errors, [exportStopped]);

    // a quick import is never stopped
    const quick = job("quick", async (signal) => {
        await sleep(20);
        return { success: !signal.aborted };
    });
    quick.start();
    await sleep(200);
    assert.deepEqual(quick.poll().result, { success: true });

    // the code an import calls sees the job's signal without being passed it
    let seenSignal: AbortSignal | undefined;
    let passedSignal: AbortSignal | undefined;
    const contextual = job("contextual", async (signal) => {
        passedSignal = signal;
        await sleep(1);
        seenSignal = C.currentImportSignal();
        return { success: true };
    });
    contextual.start();
    await sleep(20);
    assert.ok(passedSignal && seenSignal === passedSignal);
}

async function main() {
    C = await import("../lib/server/import-cancellation");
    L = await import("../lib/server/content-write-lock");
    J = await import("../lib/import-jobs");
    await contextTests();
    await cancelTimingTests();
    await lockTests();
    await watchdogTests();
    console.log("import cancellation tests passed");
    process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
