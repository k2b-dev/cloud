import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import {
  ConflictError,
  type Job,
  type JobContext,
  type JobProcessOptions,
  type JobSubmit,
  RetentionGapError,
  type Sync,
  type Topic,
  type TopicEvent,
  type TopicPublish,
  type Worker,
} from "@k2b/sync";
import * as Y from "yjs";
import { bindProcessSync, unbindProcessSync } from "../_internal/process-sync";
import { createDoc } from "./documents";
import { MalformedSharedTextEventError, SHARED_TEXT_NAME, toBase64 } from "./events";
import {
  type SharedTextSnapshotRepair,
  type SharedTextSnapshotRequest,
  type SharedTextSnapshotStore,
  type SharedTextStoredState,
  type SharedTextSyncEvent,
  sharedText,
  sharedTextSnapshotJobConfig,
} from "./index";
import type { SharedTextLifecycleEntry, SharedTextLifecycleStore } from "./lifecycle-store";
import { SharedTextSnapshotSaveError } from "./snapshots";

const NOW = new Date("2026-10-19T12:00:00Z");
beforeEach(() => setSystemTime(NOW));
afterEach(() => {
  setSystemTime();
  unbindProcessSync();
});
const cursor = (seq: number) => `s6t.fixture.${seq}`;
const sequence = (value: string) => {
  if (!/^s6t\.fixture\.\d+$/.test(value)) throw new Error("Foreign cursor");
  return Number(value.split(".")[2]);
};
const event = (seq: number, docId = "doc", ageMs = 1000): TopicEvent<SharedTextSyncEvent> => {
  const doc = new Y.Doc();
  doc.clientID = seq;
  try {
    doc.getText(SHARED_TEXT_NAME).insert(0, `text${seq}`);
    return {
      cursor: cursor(seq),
      sequence: seq,
      eventId: `event${seq}`,
      tenantId: docId,
      publishedAt: new Date(NOW.getTime() - ageMs),
      data: {
        kind: "sync",
        payload: toBase64(Y.encodeStateAsUpdate(doc)),
        originNodeId: "test",
        originPeerId: null,
        actor: { kind: "user", id: "writer" },
      },
    };
  } finally {
    doc.destroy();
  }
};
const fixture = (repair?: SharedTextSnapshotRepair, authority?: SharedTextLifecycleStore) => {
  const calls: string[] = [];
  const publications: TopicPublish<SharedTextSyncEvent>[] = [];
  const rows: Array<{ docId: string; cursor: string | null }> = [];
  const states = new Map<string, SharedTextStoredState>();
  states.set("doc", { state: null, cursor: cursor(0), text: null, restoreRevision: "revision" });
  const events = [event(5)];
  const head = { value: cursor(10) };
  const latest = new Map([["doc", cursor(5)]]);
  const loads: string[] = [];
  const saves: Array<Parameters<SharedTextSnapshotStore["save"]>> = [];
  const recoveries: Array<Parameters<SharedTextSnapshotStore["recover"]>> = [];
  const advances: Array<Parameters<SharedTextSnapshotStore["advance"]>> = [];
  const pages: Array<Parameters<SharedTextSnapshotStore["list"]>[0]> = [];
  const replays: Array<NonNullable<Parameters<Topic<SharedTextSyncEvent>["replay"]>[0]>> = [];
  const submitted: JobSubmit<SharedTextSnapshotRequest>[] = [];
  const processors: Array<{
    options: JobProcessOptions<SharedTextSnapshotRequest>;
    handler: (context: JobContext<SharedTextSnapshotRequest>) => Promise<void>;
  }> = [];
  const warnings: unknown[][] = [];
  const infos: unknown[][] = [];
  const lifecycle: unknown[] = [];
  const control: {
    replayError?: Error;
    replayHook?: () => Promise<void>;
    beforePublish?: () => void;
    yielded: number;
    closed: number;
    firstSequence: number;
  } = {
    yielded: 0,
    closed: 0,
    firstSequence: 1,
  };
  const topic = {
    publish: async (input: TopicPublish<SharedTextSyncEvent>) => {
      publications.push(input);
      control.beforePublish?.();
      if (input.expectedAfter !== (latest.get(input.tenantId ?? "") ?? null)) throw new ConflictError("head changed");
      const seq = sequence(head.value) + 1;
      const next = cursor(seq);
      head.value = next;
      latest.set(input.tenantId!, next);
      events.push({ cursor: next, sequence: seq, eventId: next, tenantId: input.tenantId!, publishedAt: NOW, data: input.data });
      return { cursor: next, eventId: next, messageId: next, streamSequence: seq, duplicate: false };
    },
    cursorSequence: sequence,
    cursorAt: cursor,
    head: async () => {
      calls.push("head");
      return head.value;
    },
    latestCursor: async ({ tenantId }: { tenantId?: string } = {}) => {
      calls.push("latest");
      return latest.get(tenantId ?? "") ?? null;
    },
    replay: async function* (options: NonNullable<Parameters<Topic<SharedTextSyncEvent>["replay"]>[0]> = {}) {
      replays.push(options);
      try {
        await control.replayHook?.();
        if (control.replayError) throw control.replayError;
        for (const entry of events) {
          if (
            entry.tenantId !== options.tenantId ||
            entry.sequence <= sequence(options.after ?? cursor(0)) ||
            entry.sequence > sequence(options.until ?? head.value)
          )
            continue;
          control.yielded++;
          yield entry;
        }
      } finally {
        control.closed++;
      }
    },
  };
  const store: SharedTextSnapshotStore = {
    list: async (options) => {
      pages.push(options);
      return rows.filter((row) => !options.after || row.docId > options.after).slice(0, options.limit);
    },
    load: async (docId) => {
      calls.push("load");
      loads.push(docId);
      return states.get(docId) ?? null;
    },
    save: async (...args) => {
      saves.push(args);
    },
    recover: async (...args) => {
      recoveries.push(args);
    },
    advance: async (...args) => {
      advances.push(args);
      return true;
    },
  };
  const worker: Worker = {
    active: 0,
    capacity: 1,
    stop: () => {
      lifecycle.push("stop");
    },
    drain: async (options) => {
      lifecycle.push(options);
    },
    [Symbol.asyncDispose]: async () => {},
  };
  const job: Pick<Job<SharedTextSnapshotRequest>, "process" | "submit"> = {
    submit: async (request) => {
      submitted.push(request);
      return { messageId: "m", streamSequence: 1, duplicate: false, jobId: "j" };
    },
    process: async (options, handler) => {
      processors.push({ options, handler });
      return worker;
    },
  };
  const log = {
    lifecycle: authority,
    admit: async <T>(_id: string, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>) =>
      run(signal ?? new AbortController().signal),
    writer: () => ({ ...writer, extend: async () => true }),
    id: "test.text",
    topic: () => topic,
    firstSequence: async () => control.firstSequence,
  };
  const logger = {
    info: (...args: unknown[]) => {
      infos.push(args);
    },
    warn: (...args: unknown[]) => {
      warnings.push(args);
    },
    error() {},
    debug() {},
  };
  const writer: Pick<import("@k2b/sync").Mutex, "withLock"> = {
    withLock: async (_input, run) => run({ resource: "doc", ownerToken: "test", fence: 1n, expiresAt: new Date(NOW.getTime() + 120_000) }),
  };
  unbindProcessSync();
  bindProcessSync({ mutex: () => ({ ...writer, extend: async () => true }) } as unknown as Sync);
  const pipeline = sharedText.snapshots({ log, store, job: () => job, logger, repair });
  const context = (signal = new AbortController().signal): JobContext<SharedTextSnapshotRequest> => ({
    jobId: "j",
    key: "doc:5",
    input: { docId: "doc", targetCursor: cursor(5), reason: "unload" },
    attempt: 1,
    failureCount: 0,
    signal,
    heartbeat: async () => {},
    resubmit() {},
  });
  const run = async (ctx = context()) => {
    await pipeline.start();
    return processors[0]!.handler(ctx);
  };
  return {
    pipeline,
    publications,
    job,
    log,
    store,
    logger,
    run,
    context,
    calls,
    rows,
    states,
    events,
    head,
    latest,
    loads,
    saves,
    recoveries,
    advances,
    pages,
    replays,
    submitted,
    processors,
    warnings,
    infos,
    lifecycle,
    control,
  };
};

test("snapshot job configuration fixes delivery, ordering and retention defaults", () => {
  expect(sharedTextSnapshotJobConfig({ id: "snapshots", retention: { maxAgeMs: 604800000, maxBytes: 1024 } })).toEqual({
    id: "snapshots",
    retention: { maxAgeMs: 604800000, maxBytes: 1024 },
    delivery: { ackWaitMs: 120000, maxAttempts: 20, backoffMs: [5000] },
    ordering: { mode: "partitioned", partitions: 8 },
    terminalRetentionMs: 2592000000,
    deadLetterRetention: { maxBytes: 34603008 },
  });
  expect(
    sharedTextSnapshotJobConfig({
      id: "s",
      retention: { maxAgeMs: 604800000, maxBytes: 1024 },
      terminalRetentionMs: 42,
      deadLetterRetention: { maxBytes: 2048 },
      dedupeWindowMs: 99,
    }),
  ).toMatchObject({ terminalRetentionMs: 42, deadLetterRetention: { maxBytes: 2048 }, dedupeWindowMs: 99 });
});

test("queue coalesces only the same document and sequence; codec preserves application payloads", async () => {
  const f = fixture();
  await f.pipeline.queue({ docId: "doc", targetCursor: cursor(5), reason: "unload" });
  await f.pipeline.queue({ docId: "doc", targetCursor: cursor(6), reason: "unload" });
  expect(f.submitted.map(({ key, coalesce, orderingKey }) => ({ key, coalesce, orderingKey }))).toEqual([
    { key: "doc:5", coalesce: true, orderingKey: "doc" },
    { key: "doc:6", coalesce: true, orderingKey: "doc" },
  ]);
  const inputs: { noteId: string; targetCursor: string; reason: string }[] = [];
  const pipeline = sharedText.snapshots<{ noteId: string; targetCursor: string; reason: string }>({
    ...f,
    job: () => ({
      submit: async (request) => {
        inputs.push(request.input);
        return { messageId: "m", streamSequence: 1, duplicate: false, jobId: "j" };
      },
      process: async (_options, handler) => {
        await handler({ ...f.context(), input: inputs[0]!, resubmit() {} });
        return { active: 0, capacity: 1, stop() {}, drain: async () => {}, [Symbol.asyncDispose]: async () => {} };
      },
    }),
    input: { encode: ({ docId, ...rest }) => ({ noteId: docId, ...rest }), decode: ({ noteId, ...rest }) => ({ docId: noteId, ...rest }) },
  });
  await pipeline.queue({ docId: "doc", targetCursor: cursor(5), reason: "unload" });
  await pipeline.start();
  expect(inputs).toEqual([{ noteId: "doc", targetCursor: cursor(5), reason: "unload" }]);
  expect(f.saves[0]?.[0]).toBe("doc");
  await pipeline.stop();
});

for (const headSeq of [3, 10])
  test(`handler reads load -> head -> latest, saves at max(head ${headSeq}, target 5)`, async () => {
    const f = fixture();
    f.head.value = cursor(headSeq);
    await f.run();
    expect(f.calls).toEqual(["load", "head", "latest"]);
    expect(f.replays).toEqual([{ tenantId: "doc", after: cursor(0), until: cursor(5), signal: expect.any(AbortSignal) }]);
    expect(f.saves).toHaveLength(1);
    expect(f.saves[0]).toEqual([
      "doc",
      {
        state: expect.any(Uint8Array),
        text: "text5",
        cursor: cursor(Math.max(headSeq, 5)),
        restoreRevision: "revision",
        requestedAt: NOW.getTime(),
        actor: null,
        contributors: [{ kind: "user", id: "writer", lastContributedAt: new Date(NOW.getTime() - 1000) }],
      },
    ]);
    await f.pipeline.stop();
  });

test("handler uses read/edit's fixed-client fallback state and last contributor timestamps", async () => {
  const f = fixture();
  const initial = { state: null, cursor: null, text: "fallback", restoreRevision: "r" };
  f.states.set("doc", initial);
  const source = createDoc(initial);
  try {
    const vector = Y.encodeStateVector(source);
    source.getText(SHARED_TEXT_NAME).insert(8, "!");
    f.events[0]!.data.payload = toBase64(Y.encodeStateAsUpdate(source, vector));
    f.events.unshift({ ...event(2), data: { ...event(2).data, payload: toBase64(new Uint8Array([0, 0])) } });
    await f.run();
    expect(f.saves[0]?.[1].text).toBe("fallback!");
    expect(f.saves[0]?.[1].contributors).toHaveLength(1);
  } finally {
    source.destroy();
    await f.pipeline.stop();
  }
});

for (const mode of ["covered", "newer", "missing", "no-events"] as const)
  test(`handler skips ${mode} snapshots`, async () => {
    const f = fixture();
    if (mode === "covered" || mode === "newer") f.states.get("doc")!.cursor = cursor(mode === "covered" ? 5 : 6);
    if (mode === "missing") f.states.delete("doc");
    if (mode === "no-events") {
      f.latest.delete("doc");
      f.states.get("doc")!.cursor = cursor(5);
    }
    await f.run();
    expect(f.saves).toHaveLength(0);
    expect(f.replays).toHaveLength(0);
    if (mode === "no-events") expect(f.warnings[0]?.[0]).toBe("Snapshot skipped: no retained events for the note");
    await f.pipeline.stop();
  });

test("start is idempotent, process concurrency is one and stop drains with the ack deadline", async () => {
  const f = fixture();
  await Promise.all([f.pipeline.start(), f.pipeline.start()]);
  expect(f.processors).toHaveLength(1);
  expect(f.processors[0]?.options.concurrency).toBe(1);
  await f.pipeline.stop();
  expect(f.lifecycle).toEqual(["stop", { timeoutMs: 120000 }]);
  await f.pipeline.start();
  expect(f.processors).toHaveLength(2);
  await f.pipeline.stop();
});

for (const failure of ["aborted", "heartbeat", "timer-heartbeat", "missing-target"] as const)
  test(`${failure} throws before save and destroys the replay document`, async () => {
    const f = fixture();
    const abort = new AbortController();
    const ctx = f.context(abort.signal);
    const timer = spyOn(globalThis, "setInterval");
    const destroyed = spyOn(Y.Doc.prototype, "destroy");
    const error = new Error(failure);
    if (failure === "aborted")
      f.control.replayHook = async () => {
        abort.abort(error);
      };
    if (failure === "heartbeat" || failure === "timer-heartbeat")
      ctx.heartbeat = async () => {
        throw error;
      };
    if (failure === "timer-heartbeat")
      f.control.replayHook = async () => {
        const tick = timer.mock.calls[0]?.[0];
        expect(timer.mock.calls[0]?.[1]).toBe(15000);
        if (typeof tick !== "function") throw new Error("Missing heartbeat timer");
        tick();
        await Promise.resolve();
      };
    if (failure === "missing-target") f.events.length = 0;
    try {
      await expect(f.run(ctx)).rejects.toThrow(failure === "missing-target" ? "Snapshot replay did not reach its target" : failure);
      expect(f.saves).toHaveLength(0);
      expect(destroyed).toHaveBeenCalledTimes(1);
    } finally {
      timer.mockRestore();
      destroyed.mockRestore();
      await f.pipeline.stop();
    }
  });

for (const error of [
  new RetentionGapError(cursor(0), cursor(5), cursor(4)),
  new MalformedSharedTextEventError("doc", cursor(5), "bad bytes"),
  new Error("transient"),
])
  test(`${error.name} recovery and failure decision`, async () => {
    const f = fixture();
    f.control.replayError = error;
    const ctx = f.context();
    await expect(f.run(ctx)).rejects.toBe(error);
    if (error instanceof RetentionGapError || error instanceof MalformedSharedTextEventError)
      expect(f.recoveries).toEqual([["doc", error, { signal: ctx.signal }]]);
    else expect(f.recoveries).toEqual([]);
    const decision = await f.processors[0]!.options.onError!({ error, context: ctx });
    expect(decision).toEqual(
      error instanceof RetentionGapError
        ? { action: "dead_letter", reason: "Document history is incomplete; retained updates and pending dependencies were recovered" }
        : error instanceof MalformedSharedTextEventError
          ? {
              action: "dead_letter",
              reason: `Retained event cannot be applied; valid updates and pending dependencies were recovered: ${error.message}`,
            }
          : { action: "retry" },
    );
    expect(f.saves).toHaveLength(0);
    await f.pipeline.stop();
  });

test("a malformed retained payload invokes recovery exactly once", async () => {
  const f = fixture();
  f.events[0]!.data.payload = "invalid base64!";
  await expect(f.run()).rejects.toBeInstanceOf(MalformedSharedTextEventError);
  expect(f.recoveries).toHaveLength(1);
  expect(f.saves).toHaveLength(0);
  await f.pipeline.stop();
});

test("reconcile uses 5000-row keyset pages, 26 heartbeats for 5001 documents, and loads legacy/null cursors", async () => {
  const f = fixture();
  f.head.value = cursor(100);
  f.rows.push(
    ...Array.from({ length: 5001 }, (_, i) => ({
      docId: String(i).padStart(5, "0"),
      cursor: i === 5000 ? "s6t.legacy.95" : i === 4999 ? null : i === 0 ? cursor(10) : cursor(90),
    })),
  );
  f.states.set("04999", { state: null, text: null, cursor: null, restoreRevision: "r" });
  f.states.set("05000", { state: null, text: null, cursor: cursor(95), restoreRevision: "r" });
  f.latest.set("05000", cursor(99));
  f.events.push(event(99, "05000"));
  let heartbeats = 0;
  expect(
    await f.pipeline.reconcile({
      heartbeat: async () => {
        heartbeats++;
      },
    }),
  ).toEqual({ checked: 5001, queued: 1, advanced: 1 });
  expect(f.pages).toEqual([
    { limit: 5000, after: undefined, signal: undefined },
    { limit: 5000, after: "04999", signal: undefined },
  ]);
  expect(heartbeats).toBe(26);
  expect(f.loads).toEqual(["04999", "05000"]);
  expect(f.advances).toEqual([["00000", { from: cursor(10), to: cursor(100), latest: null }]]);
  expect(f.submitted[0]?.input).toEqual({ docId: "05000", targetCursor: cursor(99), reason: "reconcile" });
  expect(f.calls.indexOf("head")).toBeLessThan(f.calls.indexOf("latest"));
});

test("reconcile queues an existing document without a stored cursor and skips a missing one", async () => {
  const f = fixture();
  f.head.value = cursor(100);
  f.rows.push({ docId: "fresh", cursor: null }, { docId: "gone", cursor: null }, { docId: "quiet", cursor: null });
  f.states.set("fresh", { state: null, text: "seed", cursor: null, restoreRevision: "r" });
  f.states.set("quiet", { state: null, text: "seed", cursor: null, restoreRevision: "r" });
  f.latest.set("fresh", cursor(42));
  f.latest.set("gone", cursor(43));
  f.events.push(event(42, "fresh"));
  expect(await f.pipeline.reconcile()).toEqual({ checked: 3, queued: 1, advanced: 0 });
  expect(f.submitted.map((entry) => entry.input)).toEqual([{ docId: "fresh", targetCursor: cursor(42), reason: "reconcile" }]);
  expect(f.advances).toEqual([]);
  expect(f.pipeline.backlog()).toMatchObject({ documents: 1, oldest: { docId: "fresh", sequence: 42, sequenceDistance: 58 } });
});

test("reconcile advances only below the older half and honours a store's rejected advance", async () => {
  const f = fixture();
  f.head.value = cursor(100);
  f.control.firstSequence = 20;
  f.rows.push({ docId: "older", cursor: cursor(59) }, { docId: "half", cursor: cursor(60) }, { docId: "recent", cursor: cursor(80) });
  f.store.advance = async (...args) => {
    f.advances.push(args);
    return false;
  };
  expect(await f.pipeline.reconcile()).toEqual({ checked: 3, queued: 0, advanced: 0 });
  expect(f.advances).toEqual([["older", { from: cursor(59), to: cursor(100), latest: null }]]);
});

test("backlog reports the oldest unsnapshotted update despite its newer stored cursor", async () => {
  const f = fixture();
  f.head.value = cursor(1100);
  f.rows.push({ docId: "a", cursor: cursor(10) }, { docId: "b", cursor: cursor(20) });
  f.latest.set("a", cursor(1000));
  f.latest.set("b", cursor(25));
  f.events.push(event(25, "b", 3 * 60 * 60 * 1000), event(1000, "a", 1000));
  expect(await f.pipeline.reconcile()).toEqual({ checked: 2, queued: 2, advanced: 0 });
  expect(f.pipeline.backlog()?.oldest).toEqual({ docId: "b", sequence: 25, ageMs: 10800000, sequenceDistance: 1075 });
  expect(f.replays.map(({ tenantId }) => tenantId)).toEqual(["a", "b"]);
});

test("backlog stops lookups when remaining stored sequences cannot precede the best event", async () => {
  const f = fixture();
  f.rows.push({ docId: "doc", cursor: cursor(0) }, { docId: "b", cursor: cursor(4) }, { docId: "c", cursor: cursor(6) });
  f.latest.set("b", cursor(8));
  f.latest.set("c", cursor(9));
  f.events.push(event(8, "b"), event(9, "c"));
  expect(await f.pipeline.reconcile()).toEqual({ checked: 3, queued: 3, advanced: 0 });
  expect(f.pipeline.backlog()?.oldest).toEqual({ docId: "doc", sequence: 5, ageMs: 1000, sequenceDistance: 5 });
  expect(f.replays.map(({ tenantId }) => tenantId)).toEqual(["doc"]);
  expect(f.control.closed).toBe(1);
  expect(f.replays[0]?.signal?.aborted).toBe(true);
});

for (const order of ["ascending", "descending", "mixed"] as const)
  for (const bestSequence of [17, 1000])
    test(`backlog bounds ${order} candidates to 16 replays and marks partial only for a possible older update (${bestSequence})`, async () => {
      const f = fixture();
      f.head.value = cursor(1100);
      const storedSequences = Array.from({ length: 20 }, (_, i) => i);
      if (order === "descending") storedSequences.reverse();
      if (order === "mixed") storedSequences.splice(15, 5, 19, 18, 17, 16, 15);
      for (const [index, storedSeq] of storedSequences.entries()) {
        const docId = String(index).padStart(2, "0");
        const eventSeq = storedSeq === 0 ? bestSequence : storedSeq === 16 ? 25 : 1000 + storedSeq;
        f.rows.push({ docId, cursor: cursor(storedSeq) });
        f.latest.set(docId, cursor(eventSeq));
        f.events.push(event(eventSeq, docId));
      }
      let heartbeats = 0;
      expect(
        await f.pipeline.reconcile({
          heartbeat: async () => {
            heartbeats++;
          },
        }),
      ).toEqual({ checked: 20, queued: 20, advanced: 0 });
      expect(f.pipeline.backlog()?.oldest).toEqual({
        docId: String(storedSequences.indexOf(0)).padStart(2, "0"),
        sequence: bestSequence,
        ageMs: 1000,
        sequenceDistance: 1100 - bestSequence,
        ...(bestSequence === 1000 ? { partial: true } : {}),
      });
      expect(f.replays).toHaveLength(16);
      expect(f.replays.map(({ after }) => sequence(after!))).toEqual(Array.from({ length: 16 }, (_, i) => i));
      expect(heartbeats).toBe(16);
      expect(f.control.closed).toBe(16);
      expect(f.replays.every(({ signal }) => signal?.aborted)).toBe(true);
    });

for (const failure of ["error", "gap", "empty"] as const)
  test(`backlog stops on the second candidate's ${failure} and reports its unknown age`, async () => {
    const f = fixture();
    f.rows.push({ docId: "doc", cursor: cursor(0) }, { docId: "b", cursor: cursor(1) }, { docId: "c", cursor: cursor(2) });
    f.latest.set("b", cursor(8));
    f.latest.set("c", cursor(9));
    f.events.push(event(9, "c"));
    f.control.replayHook = async () => {
      if (f.replays.length === 2 && failure !== "empty")
        throw failure === "gap" ? new RetentionGapError(cursor(1), cursor(8)) : new Error("second lookup");
    };
    expect(await f.pipeline.reconcile()).toEqual({ checked: 3, queued: 3, advanced: 0 });
    expect(f.pipeline.backlog()?.oldest).toEqual({
      docId: "b",
      sequence: 2,
      ageMs: null,
      sequenceDistance: 9,
      historyGap: failure === "gap",
    });
    expect(f.replays.map(({ tenantId }) => tenantId)).toEqual(["doc", "b"]);
    expect(f.warnings).toEqual([
      [
        "Could not read shared text snapshot backlog history",
        {
          docId: "b",
          error: failure === "empty" ? new Error("Snapshot backlog replay returned no retained event") : expect.any(Error),
        },
      ],
    ]);
    expect(f.control.closed).toBe(2);
    expect(f.replays.every(({ signal }) => signal?.aborted)).toBe(true);
  });

test("backlog counts stale documents and compares first events by sequence, closing each lookup", async () => {
  const f = fixture();
  expect(f.pipeline.backlog()).toBeNull();
  f.rows.push({ docId: "doc", cursor: cursor(0) }, { docId: "behind", cursor: cursor(1) });
  f.latest.set("behind", cursor(8));
  f.latest.set("doc", cursor(6));
  f.events.push(event(6), event(8, "behind", 2000));
  expect(await f.pipeline.reconcile()).toEqual({ checked: 2, queued: 2, advanced: 0 });
  expect(f.pipeline.backlog()).toEqual({
    log: "test.text",
    measuredAt: NOW,
    documents: 2,
    oldest: { docId: "doc", sequence: 5, ageMs: 1000, sequenceDistance: 5 },
  });
  expect(f.replays).toHaveLength(2);
  expect(f.replays[0]).toMatchObject({ tenantId: "doc", after: cursor(0), until: cursor(6) });
  expect(f.replays[1]).toMatchObject({ tenantId: "behind", after: cursor(1), until: cursor(8) });
  expect(f.control.yielded).toBe(2);
  expect(f.control.closed).toBe(2);
  expect(f.replays.every(({ signal }) => signal?.aborted)).toBe(true);
  expect(f.infos.at(-1)).toEqual(["Shared text snapshot backlog", f.pipeline.backlog()]);
  f.rows.length = 0;
  await f.pipeline.reconcile();
  expect(f.pipeline.backlog()).toEqual({ log: "test.text", measuredAt: NOW, documents: 0, oldest: null });
  expect(f.replays).toHaveLength(2);
});

for (const error of [
  new RetentionGapError(cursor(0), cursor(5)),
  new MalformedSharedTextEventError("doc", cursor(5), "bad"),
  new Error("lookup"),
])
  test(`backlog survives ${error.name} with an explicit unknown age`, async () => {
    const f = fixture();
    f.rows.push({ docId: "doc", cursor: cursor(0) });
    f.control.replayError = error;
    expect(await f.pipeline.reconcile()).toEqual({ checked: 1, queued: 1, advanced: 0 });
    expect(f.pipeline.backlog()?.oldest).toEqual({
      docId: "doc",
      sequence: 1,
      ageMs: null,
      sequenceDistance: 10,
      historyGap: error instanceof RetentionGapError,
    });
    expect(f.warnings).toHaveLength(1);
    expect(f.replays).toHaveLength(1);
  });

for (const phase of ["before", "scan", "lookup"] as const)
  test(`reconcile abort at ${phase} preserves the last backlog report`, async () => {
    const f = fixture();
    await f.pipeline.reconcile();
    const previous = f.pipeline.backlog();
    f.rows.push({ docId: "doc", cursor: cursor(0) });
    const abort = new AbortController();
    const error = new Error("cancelled");
    if (phase === "before") abort.abort(error);
    if (phase === "lookup")
      f.control.replayHook = async () => {
        abort.abort(error);
        expect(f.replays.at(-1)?.signal?.aborted).toBe(true);
        throw error;
      };
    await expect(
      f.pipeline.reconcile({
        signal: abort.signal,
        heartbeat: async () => {
          if (phase === "scan") abort.abort(error);
        },
      }),
    ).rejects.toBe(error);
    expect(f.pipeline.backlog()).toBe(previous);
    expect(f.infos.filter(([message]) => message === "Shared text snapshot backlog")).toHaveLength(1);
  });

test("backlog finds the oldest update across pages and uses the final head without extra head or latest lookups", async () => {
  const f = fixture();
  f.rows.push(
    ...Array.from({ length: 5001 }, (_, i) => ({ docId: String(i).padStart(5, "0"), cursor: cursor(i === 0 ? 20 : i === 5000 ? 10 : 95) })),
  );
  f.latest.set("00000", cursor(30));
  f.latest.set("05000", cursor(80));
  f.events.push(event(30, "00000"), event(70, "05000", 5000), event(80, "05000"));
  const list = f.store.list;
  f.store.list = async (options) => {
    f.head.value = cursor(options.after ? 200 : 100);
    return list(options);
  };
  expect(await f.pipeline.reconcile()).toEqual({ checked: 5001, queued: 2, advanced: 0 });
  expect(f.pipeline.backlog()?.oldest).toEqual({ docId: "00000", sequence: 30, ageMs: 1000, sequenceDistance: 170 });
  expect(f.calls.filter((call) => call === "head")).toHaveLength(2);
  expect(f.calls.filter((call) => call === "latest")).toHaveLength(5001);
  expect(f.replays.map(({ tenantId }) => tenantId)).toEqual(["05000", "00000"]);
  expect(f.control.yielded).toBe(2);
});

test("repair publishes insertion-only changes at the captured tenant head before the snapshot", async () => {
  const f = fixture({ maxLength: 100, plan: (text) => [{ from: text.length, to: text.length, insert: "!" }] });
  await f.run();
  expect(f.publications).toHaveLength(1);
  expect(f.publications[0]).toMatchObject({ tenantId: "doc", expectedAfter: cursor(5) });
  expect(f.publications[0]!.data.actor).toBeUndefined();
  expect(f.saves[0]![1]).toMatchObject({ text: "text5!", cursor: cursor(11), actor: null, restoreRevision: "revision" });
  expect(f.saves[0]![1].contributors).toEqual([{ kind: "user", id: "writer", lastContributedAt: new Date(NOW.getTime() - 1000) }]);
  const reader = new Y.Doc();
  try {
    for (const entry of f.events) Y.applyUpdate(reader, Buffer.from(entry.data.payload, "base64"));
    expect(reader.getText(SHARED_TEXT_NAME).toString()).toBe("text5!");
  } finally {
    reader.destroy();
  }
});

test("repair conflicts never project the stale plan and retry reparses current text", async () => {
  let race = true;
  const observed: string[] = [];
  const f = fixture({
    maxLength: 100,
    plan: (text) => {
      observed.push(text);
      if (race) {
        race = false;
        f.events.push(event(11));
        f.latest.set("doc", cursor(11));
        f.head.value = cursor(11);
      }
      return [{ from: text.length, to: text.length, insert: "!" }];
    },
  });
  await expect(f.run()).rejects.toBeInstanceOf(ConflictError);
  expect(f.saves).toEqual([]);
  await f.run();
  expect(observed[1]).toContain("text11");
  expect(f.saves[0]![1].text).toContain("text11");
  expect(f.saves[0]![1].text.endsWith("!")).toBe(true);
  expect(f.publications[1]!.expectedAfter).toBe(cursor(11));
});

test("repair can settle an already saved document or a document without retained events", async () => {
  for (const latest of [cursor(5), null]) {
    const f = fixture({
      maxLength: 100,
      plan: (text) => (text.endsWith("!") ? [] : [{ from: text.length, to: text.length, insert: "!" }]),
    });
    f.states.set("doc", { state: null, cursor: cursor(10), text: "saved", restoreRevision: "revision" });
    if (latest === null) f.latest.delete("doc");
    await f.run();
    // Even a covered snapshot checks the retained tail before attempting repair.
    expect(f.replays).toHaveLength(latest ? 1 : 0);
    expect(f.publications[0]!.expectedAfter).toBe(latest);
    expect(f.saves[0]![1].text).toBe("saved!");
    const input = f.saves[0]![1];
    f.states.set("doc", { state: input.state, text: input.text, cursor: input.cursor, restoreRevision: input.restoreRevision });
    await f.run();
    expect(f.publications).toHaveLength(1);
    expect(f.saves).toHaveLength(1);
  }
});

test("repair refuses destructive, oversized or split-Unicode plans before publication", async () => {
  for (const plan of [
    () => [{ from: 0, to: 1, insert: "" }],
    () => [{ from: 0, to: 0, insert: "x".repeat(101) }],
    () => [{ from: 1, to: 1, insert: "!" }],
  ]) {
    const f = fixture({ maxLength: 100, plan });
    f.latest.delete("doc");
    f.states.set("doc", { state: null, cursor: null, text: "😀", restoreRevision: "r" });
    await expect(f.run()).rejects.toBeInstanceOf(RangeError);
    expect(f.publications).toEqual([]);
    expect(f.saves).toEqual([]);
  }
});

test("repair is skipped while pending dependencies are preserved in the snapshot", async () => {
  const f = fixture({
    maxLength: 100,
    plan: () => {
      throw new Error("Must not repair pending state");
    },
  });
  const writer = new Y.Doc();
  try {
    writer.clientID = 444;
    const text = writer.getText(SHARED_TEXT_NAME);
    text.insert(0, "base");
    const vector = Y.encodeStateVector(writer);
    text.insert(4, "late");
    f.events[0]!.data.payload = toBase64(Y.encodeStateAsUpdate(writer, vector));
    await f.run();
    expect(f.publications).toEqual([]);
    const saved = new Y.Doc();
    try {
      Y.applyUpdate(saved, f.saves[0]![1].state);
      expect(saved.store.pendingStructs).not.toBeNull();
      Y.applyUpdate(saved, Y.encodeStateAsUpdate(writer));
      expect(saved.getText(SHARED_TEXT_NAME).toString()).toBe("baselate");
    } finally {
      saved.destroy();
    }
  } finally {
    writer.destroy();
  }
});

test("a repair accepted across a store-only restore cannot delete restored text or create missing dependencies on retry", async () => {
  for (const replacement of [false, true]) {
    const original = new Y.Doc({ gc: false }),
      current = new Y.Doc({ gc: false }),
      unrelated = new Y.Doc();
    original.clientID = 101;
    current.clientID = 202;
    unrelated.clientID = 303;
    try {
      original.getText(SHARED_TEXT_NAME).insert(0, "TOKEN keep");
      const oldVersion = Y.encodeStateAsUpdate(original);
      Y.applyUpdate(current, oldVersion);
      current.getText(SHARED_TEXT_NAME).delete(0, 5);
      unrelated.getText(SHARED_TEXT_NAME).insert(0, "RESTORED");
      const restoredState = replacement ? Y.encodeStateAsUpdate(unrelated) : oldVersion;
      const restoredText = replacement ? "RESTORED" : "TOKEN keep";
      const f = fixture({ maxLength: 100, plan: (text) => [{ from: text.length, to: text.length, insert: "!" }] });
      f.states.set("doc", { state: Y.encodeStateAsUpdate(current), text: " keep", cursor: cursor(10), restoreRevision: "old" });
      f.control.beforePublish = () => {
        f.control.beforePublish = undefined;
        // Restore advances the store lineage, but deliberately not the tenant head.
        f.states.set("doc", { state: restoredState, text: restoredText, cursor: cursor(10), restoreRevision: "restored" });
      };
      const originalSave = f.store.save;
      const save = spyOn(f.store, "save").mockImplementation(async (id, input) => {
        if (f.states.get(id)!.restoreRevision !== input.restoreRevision) throw new Error("restored during repair");
        await originalSave(id, input);
      });
      try {
        await expect(f.run()).rejects.toThrow("restored during repair");
        expect(f.publications[0]!.data.restoreRevision).toBe("old");
        expect(f.saves).toEqual([]);
        await f.run();
        expect(f.saves[0]![1]).toMatchObject({ text: `${restoredText}!`, restoreRevision: "restored" });
        expect(f.publications[1]!.data.restoreRevision).toBe("restored");
        const reader = new Y.Doc();
        try {
          Y.applyUpdate(reader, f.saves[0]![1].state);
          expect(reader.store.pendingStructs).toBeNull();
          expect(reader.store.pendingDs).toBeNull();
        } finally {
          reader.destroy();
        }
      } finally {
        save.mockRestore();
      }
    } finally {
      original.destroy();
      current.destroy();
      unrelated.destroy();
    }
  }
});

test("a rejected app save identifies the definite failure and preserves its cause", async () => {
  const f = fixture();
  const error = new Error("save refused");
  f.store.save = async () => {
    throw error;
  };
  const failure = await f.pipeline.flushNow("doc").catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(SharedTextSnapshotSaveError);
  expect(failure).toHaveProperty("cause", error);
});

for (const error of [
  new DOMException("save timed out", "TimeoutError"),
  new DOMException("save aborted", "AbortError"),
  Object.assign(new Error("connection reset"), { code: "ECONNRESET" }),
])
  test(`an uncertain app save is not classified as a definite rejection: ${error.name} ${error.message}`, async () => {
    const f = fixture();
    f.store.save = async () => {
      throw error;
    };
    await expect(f.pipeline.flushNow("doc")).rejects.toBe(error);
  });

test("an aborted flush does not classify a late save rejection as definite", async () => {
  const f = fixture();
  const abort = new AbortController();
  const error = new Error("save refused after cancellation");
  f.store.save = async () => {
    abort.abort();
    throw error;
  };
  await expect(f.pipeline.flushNow("doc", { signal: abort.signal })).rejects.toBe(error);
});

test("flush-now returns only committed state covering the latest accepted cursor", async () => {
  const f = fixture();
  f.store.save = async (id, input) => {
    f.states.set(id, { ...input });
  };
  const stored = await f.pipeline.flushNow("doc", { restoreRevision: "revision", targetCursor: cursor(5) });
  expect(stored?.text).toBe("text5");
  expect(stored?.cursor).toBe(cursor(10));
  expect(stored?.state).toBeInstanceOf(Uint8Array);
  expect(f.submitted).toEqual([]);
});

test("flush-now refuses a skipped write, changed generation and uncovered requested cursor", async () => {
  const f = fixture();
  await expect(f.pipeline.flushNow("doc")).rejects.toThrow("did not persist");
  await expect(f.pipeline.flushNow("doc", { restoreRevision: "replacement" })).rejects.toThrow("generation changed");
  f.store.save = async (id, input) => {
    f.states.set(id, { ...input });
  };
  await expect(f.pipeline.flushNow("doc", { targetCursor: cursor(11) })).rejects.toThrow("did not persist");
});

test("a snapshot repair cannot overwrite a restore fence while its SQL transaction is pending", async () => {
  const f = fixture({ maxLength: 100, plan: () => [{ from: 0, to: 0, insert: "repair" }] });
  f.events[0]!.data = { kind: "freeze", payload: "", restoreRevision: "next:opaque", originNodeId: "restore-node", originPeerId: null };
  await expect(f.run()).rejects.toThrow("GENERATION_CHANGED");
  expect(f.publications).toHaveLength(0);
  expect(f.saves).toHaveLength(0);
  // A rolled-back restore compensates the marker with the committed revision.
  f.events[0]!.data.restoreRevision = "revision";
  await f.run();
  expect(f.saves[0]![1].text).toBe("repair");
});

for (const state of ["frozen", "closed"] as const)
  test(`snapshot repair respects a durable ${state} authority after its log marker was pruned`, async () => {
    const authority: SharedTextLifecycleStore = {
      get: async () => ({
        revision: 1,
        value:
          state === "frozen"
            ? { state, expiresAt: NOW.getTime() + 60_000, freezeCursor: cursor(10), restoreRevision: "revision" }
            : { state, freezeCursor: cursor(10), closeCursor: cursor(11), restoreRevision: "revision" },
      }),
      put: async () => {
        throw new Error("Cannot change an active boundary");
      },
    };
    const f = fixture({ maxLength: 100, plan: () => [{ from: 0, to: 0, insert: "repair" }] }, authority);
    f.states.set("doc", { state: new Uint8Array([0, 0]), text: "", cursor: cursor(10), restoreRevision: "revision" });
    f.events.length = 0;
    f.latest.delete("doc");
    await f.run();
    expect(f.publications).toHaveLength(0);
    expect(f.saves).toHaveLength(0);
  });

test("a no-op snapshot repair preserves an expired freeze token", async () => {
  let reads = 0;
  const authority: SharedTextLifecycleStore = {
    get: async () => {
      reads++;
      return {
        revision: 1,
        value: { state: "frozen", expiresAt: NOW.getTime() - 1, freezeCursor: cursor(10), restoreRevision: "revision" },
      };
    },
    put: async () => {
      throw new Error("No edit must invalidate the token");
    },
  };
  const f = fixture({ maxLength: 100, plan: () => [] }, authority);
  await f.run();
  expect(reads).toBe(0);
  expect(f.publications).toHaveLength(0);
  expect(f.saves).toHaveLength(1);
});

for (const covered of [false, true])
  for (const boundary of ["frozen", "closed", "unavailable"] as const)
    test(`repair post-check ${boundary} preserves the pre-repair snapshot (${covered ? "covered" : "uncovered"})`, async () => {
      let entry: SharedTextLifecycleEntry | null = null;
      let unavailable = false;
      const authority: SharedTextLifecycleStore = {
        get: async () => {
          if (unavailable) throw new Error("lifecycle unavailable");
          return entry;
        },
        put: async () => {
          throw new Error("No lifecycle write expected");
        },
      };
      const f = fixture({ maxLength: 100, plan: () => [{ from: 0, to: 0, insert: "repair" }] }, authority);
      if (covered) {
        f.states.set("doc", { state: new Uint8Array([0, 0]), text: "", cursor: cursor(10), restoreRevision: "revision" });
        f.events.length = 0;
        f.latest.delete("doc");
      }
      f.control.beforePublish = () => {
        if (boundary === "unavailable") unavailable = true;
        else
          entry = {
            revision: 1,
            value:
              boundary === "closed"
                ? { state: "closed", freezeCursor: cursor(10), closeCursor: cursor(11), restoreRevision: "revision" }
                : { state: "frozen", expiresAt: NOW.getTime() + 60_000, freezeCursor: cursor(10), restoreRevision: "revision" },
          };
      };
      if (boundary === "unavailable") await expect(f.run()).rejects.toThrow("lifecycle unavailable");
      else await f.run();
      expect(f.publications).toHaveLength(1);
      expect(f.saves).toHaveLength(covered || boundary === "unavailable" ? 0 : 1);
      if (f.saves.length) {
        const saved = f.saves[0]![1];
        const doc = createDoc(saved);
        try {
          expect(saved.text).toBe("text5");
          expect(doc.getText(SHARED_TEXT_NAME).toString()).toBe("text5");
          expect(saved.cursor).toBe(cursor(10));
        } finally {
          doc.destroy();
        }
      }
      // The published update is retained, not silently deleted; a later replay
      // can cover it normally while the lifecycle fence prevents another repair.
      expect(f.events.at(-1)?.data.kind).toBe("sync");
      if (boundary !== "unavailable") {
        f.control.beforePublish = undefined;
        await f.run();
        expect(f.publications).toHaveLength(1); // The fence prevents another repair.
        expect(f.saves.at(-1)?.[1].text).toBe(`repair${covered ? "" : "text5"}`);
        expect(f.saves.at(-1)?.[1].cursor).toBe(cursor(11));
      }
    });

test("an uncovered synchronous gap never invokes domain recovery", async () => {
  const f = fixture();
  const error = new RetentionGapError(cursor(1), cursor(5), cursor(4));
  f.control.replayError = error;
  await expect(f.pipeline.flushNow("doc")).rejects.toBe(error);
  expect(f.recoveries).toEqual([]);
  expect(f.saves).toEqual([]);
});

test("a queued snapshot with a missing uncovered target requires recovery instead of silently skipping", async () => {
  const f = fixture();
  f.latest.delete("doc");
  await expect(f.run()).rejects.toBeInstanceOf(RetentionGapError);
  expect(f.recoveries).toHaveLength(1);
  expect(f.saves).toEqual([]);
});

test("background replay retries from newly proven coverage instead of quarantining covered history", async () => {
  const f = fixture();
  const error = new RetentionGapError(cursor(1), cursor(5), cursor(4));
  f.control.replayError = error;
  f.control.replayHook = async () => {
    f.states.get("doc")!.cursor = cursor(4);
    f.control.replayHook = async () => {
      f.control.replayError = undefined;
    };
  };
  await f.run();
  expect(f.saves).toHaveLength(1);
  expect(f.saves[0]![1].cursor).toBe(cursor(10));
});

test("recovered incomplete history is never mistaken for concurrent snapshot coverage", async () => {
  const f = fixture();
  const error = new RetentionGapError(cursor(1), cursor(5), cursor(4));
  f.control.replayError = error;
  f.store.recover = async () => {
    f.states.set("doc", { ...f.states.get("doc")!, cursor: cursor(10) });
  };
  await expect(f.run()).rejects.toBe(error);
  expect(f.saves).toEqual([]);
});

test("a second coverage race preserves the retention error so the freeze owner can release its token", async () => {
  const f = fixture();
  f.latest.set("doc", cursor(9));
  const first = new RetentionGapError(cursor(1), cursor(5), cursor(4));
  const second = new RetentionGapError(cursor(5), cursor(7), cursor(6));
  let calls = 0;
  f.control.replayHook = async () => {
    calls++;
    f.states.set("doc", { ...f.states.get("doc")!, cursor: cursor(calls === 1 ? 4 : 6) });
    f.control.replayError = calls === 1 ? first : second;
  };
  await expect(f.pipeline.flushNow("doc")).rejects.toBe(second);
  expect(f.recoveries).toEqual([]);
  expect(f.saves).toEqual([]);
});
