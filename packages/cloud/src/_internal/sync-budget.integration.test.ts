import { expect, spyOn } from "bun:test";
import { createSync, type JobConfig, type QueueConfig, type Sync, type Topic } from "@k2b/sync";
import { DiscardPolicy, jetstreamManager, RetentionPolicy } from "@nats-io/jetstream";
import type { NatsConnection } from "@nats-io/transport-node";
import { connectTestNats, testFor, testSyncNamespace } from "../../../../scripts/fixtures/test-infra";
import { syncDefaultMaxBytes, withSyncBudgets } from "./sync-budget";

const integration = testFor("nats");
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const BUDGET = syncDefaultMaxBytes();
/** What Sync 6 gave a job or queue declared without `retention`. */
const SYNC_6_RETENTION = { maxAgeMs: WEEK_MS, maxBytes: 1024 ** 3 };

/** max_bytes and stored bytes of the work and dead-letter streams Sync created for one declaration. */
const streamLimits = async (connection: NatsConnection, namespace: string, id: string) => {
  const manager = await jetstreamManager(connection);
  const streams: { retention: string; maxBytes: number; bytes: number }[] = [];
  for await (const info of manager.streams.list()) {
    const metadata = info.config.metadata;
    if (metadata?.["sync.namespace"] !== namespace || metadata["sync.id"] !== id || info.config.name.startsWith("KV_")) continue;
    streams.push({ retention: info.config.retention, maxBytes: info.config.max_bytes, bytes: info.state.bytes });
  }
  return streams.sort((a, b) => a.retention.localeCompare(b.retention));
};

const createTestSync = (connection: NatsConnection, namespace: string) =>
  createSync({ connection, namespace, application: "budget-test", defaults: { replicas: 1 } });

const openSync = (connection: NatsConnection, namespace: string, budgets = true): Sync => {
  const sync = createTestSync(connection, namespace);
  return budgets ? withSyncBudgets(sync, { connection, namespace }) : sync;
};

const limitsOf = async (connection: NatsConnection, namespace: string, id: string) =>
  (await streamLimits(connection, namespace, id)).map((stream) => stream.maxBytes);

integration(
  "jobs and queues keep the limits they declare, Sync's default included",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-default");
    const sync = openSync(connection, namespace);
    try {
      await sync.ready();
      await sync.job<null>({ id: "plain-job" }).ready();
      await sync.queue<null>({ id: "plain-queue" }).ready();
      await sync.job<null>({ id: "small-payload", maxPayloadBytes: 8_000 }).ready();
      await sync.job<null>({ id: "explicit", retention: { maxAgeMs: WEEK_MS, maxBytes: 2_000_000 } }).ready();
      await sync.queue<null>({ id: "dead-letters", deadLetterRetention: { maxBytes: 1_000_000 } }).ready();

      for (const id of ["plain-job", "plain-queue"]) {
        expect(await limitsOf(connection, namespace, id)).toEqual([BUDGET, BUDGET]);
      }
      expect(await limitsOf(connection, namespace, "small-payload")).toEqual([256 * (8_000 + 4096), 256 * (8_000 + 4096)]);
      expect(await limitsOf(connection, namespace, "explicit")).toEqual([2_000_000, 2_000_000]);
      // Dead letters (limits retention) sort before work (workqueue retention).
      expect(await limitsOf(connection, namespace, "dead-letters")).toEqual([1_000_000, BUDGET]);
    } finally {
      await sync.drain({ timeoutMs: 5_000 });
      await connection.drain();
    }
  },
  30_000,
);

integration(
  "a start lowers the byte limit of existing job streams in place and keeps their pending work",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-shrink");
    try {
      // Streams as Sync 6 created them for a job without retention.
      const legacy = openSync(connection, namespace, false);
      const legacyJob = legacy.job<{ n: number }>({ id: "work", retention: SYNC_6_RETENTION });
      await legacy.ready();
      for (const n of [1, 2, 3]) await legacyJob.submit({ key: `k${n}`, input: { n } });
      expect(await limitsOf(connection, namespace, "work")).toEqual([1024 ** 3, 1024 ** 3]);
      await legacy.drain({ timeoutMs: 5_000 });

      const current = openSync(connection, namespace);
      await current.ready();
      const seen: number[] = [];
      const worker = await current.job<{ n: number }>({ id: "work" }).process({}, async (context) => {
        seen.push(context.input.n);
      });
      const deadline = Date.now() + 10_000;
      while (seen.length < 3 && Date.now() < deadline) await Bun.sleep(25);
      worker.stop();
      expect(seen.sort()).toEqual([1, 2, 3]);
      expect(await limitsOf(connection, namespace, "work")).toEqual([BUDGET, BUDGET]);
      await current.drain({ timeoutMs: 5_000 });
    } finally {
      await connection.drain();
    }
  },
  30_000,
);

integration(
  "a job or queue stream that holds more than its new limit keeps its old limit instead of failing or discarding work",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-keep");
    const retention = (maxBytes: number) => ({ maxAgeMs: WEEK_MS, maxBytes });
    try {
      const legacy = openSync(connection, namespace, false);
      const legacyQueue = legacy.queue<{ n: number; pad: string }>({
        id: "full",
        retention: retention(4 * 1024 * 1024),
        maxPayloadBytes: 16_000,
      });
      await legacy.ready();
      for (let n = 0; n < 20; n++) await legacyQueue.send({ data: { n, pad: "x".repeat(10_000) } });
      const [, work] = await streamLimits(connection, namespace, "full");
      expect(work?.bytes).toBeGreaterThan(64 * 1024);
      await legacy.drain({ timeoutMs: 5_000 });

      const current = openSync(connection, namespace);
      await current.ready();
      const queue = current.queue<{ n: number; pad: string }>({ id: "full", retention: retention(64 * 1024), maxPayloadBytes: 16_000 });
      await queue.ready();
      // The empty dead-letter stream gets the new limit; the work stream keeps its old one.
      expect(await limitsOf(connection, namespace, "full")).toEqual([64 * 1024, 4 * 1024 * 1024]);
      const seen = new Set<number>();
      const worker = await queue.process({ concurrency: 4 }, async (message) => {
        seen.add(message.data.n);
      });
      const deadline = Date.now() + 10_000;
      while (seen.size < 20 && Date.now() < deadline) await Bun.sleep(25);
      worker.stop();
      expect(seen.size).toBe(20);
      await current.drain({ timeoutMs: 5_000 });
    } finally {
      await connection.drain();
    }
  },
  30_000,
);

integration(
  "a repeated ready() provisions the primitives that failed before instead of skipping them",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-ready");
    const current = openSync(connection, namespace);
    try {
      await current.ready();
      const locks = current.mutex({ id: "locks" });
      const presence = current.ephemeral<string>({ id: "presence", ttlMs: 60_000 });
      // The two requests that look for the buckets get no answer.
      const request = connection.request.bind(connection);
      const unanswered = spyOn(connection, "request").mockImplementation((subject, ...rest) =>
        subject.includes("STREAM.") ? Promise.reject(new Error("timeout")) : request(subject, ...rest),
      );
      await expect(current.ready()).rejects.toThrow("sync.ready() failed: timeout | timeout");
      unanswered.mockRestore();
      await current.ready();
      expect(current.health()).toMatchObject({ state: "ready", driftedResources: 0, pendingResources: 0 });
      expect(await locks.withLock({ resource: "one" }, async () => "held")).toBe("held");
      expect((await presence.snapshot()).entries).toEqual([]);
    } finally {
      await connection.drain();
    }
  },
  30_000,
);

integration(
  "a job or queue whose first use failed is used again with the limits it declared first",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-retry");
    const retention = (maxBytes: number) => ({ maxAgeMs: WEEK_MS, maxBytes });
    const raw = createTestSync(connection, namespace);
    const current = withSyncBudgets(raw, { connection, namespace });
    const declareQueue = raw.queue;
    let failures = 1;
    const flaky = spyOn(raw, "queue").mockImplementation(<T>(config: QueueConfig) => {
      const handle = declareQueue<T>(config);
      return {
        ...handle,
        ready: async () => {
          if (failures-- > 0) throw new Error("NATS is unavailable");
          await handle.ready();
        },
      };
    });
    try {
      const legacy = openSync(connection, namespace, false);
      const legacyQueue = legacy.queue<{ pad: string }>({ id: "retried", retention: retention(4 * 1024 * 1024), maxPayloadBytes: 16_000 });
      await legacy.ready();
      for (let n = 0; n < 20; n++) await legacyQueue.send({ data: { pad: "x".repeat(10_000) } });
      await legacy.drain({ timeoutMs: 5_000 });

      await current.ready();
      const queue = current.queue<{ pad: string }>({ id: "retried", retention: retention(64 * 1024), maxPayloadBytes: 16_000 });
      // The first use keeps the old limit of the full work stream, then fails.
      await expect(queue.ready()).rejects.toThrow("NATS is unavailable");
      // The work stream empties before the next use, whose check would now choose the new limit.
      const manager = await jetstreamManager(connection);
      for await (const info of manager.streams.list()) {
        if (info.config.metadata?.["sync.namespace"] === namespace && info.config.retention === RetentionPolicy.Workqueue) {
          await manager.streams.purge(info.config.name);
        }
      }
      await queue.ready();
      expect(await limitsOf(connection, namespace, "retried")).toEqual([64 * 1024, 4 * 1024 * 1024]);
    } finally {
      flaky.mockRestore();
      await current.drain({ timeoutMs: 5_000 });
      await connection.drain();
    }
  },
  30_000,
);

integration(
  "ready() provisions the jobs and queues declared before it, so controls() lists them",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-ready");
    const sync = openSync(connection, namespace);
    try {
      await sync.ready();
      sync.job<null>({ id: "declared-job" });
      sync.queue<null>({ id: "declared-queue" });
      expect(await limitsOf(connection, namespace, "declared-queue")).toEqual([]);

      await sync.ready();
      expect(await limitsOf(connection, namespace, "declared-job")).toEqual([BUDGET, BUDGET]);
      expect(await limitsOf(connection, namespace, "declared-queue")).toEqual([BUDGET, BUDGET]);
      expect(
        sync
          .controls()
          .map((control) => `${control.kind}:${control.id}`)
          .sort(),
      ).toEqual(["job:declared-job", "queue:declared-queue"]);
    } finally {
      await sync.drain({ timeoutMs: 5_000 });
      await connection.drain();
    }
  },
  30_000,
);

integration(
  "a job first used after another process created its streams gets its limit instead of drifting",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-late");
    const current = openSync(connection, namespace);
    const legacy = openSync(connection, namespace, false);
    try {
      await current.ready();
      await current.job<null>({ id: "first" }).ready();
      // An older release creates the next job at Sync's own limit after this process listed its streams.
      await legacy.job<null>({ id: "later", retention: SYNC_6_RETENTION }).ready();
      expect(await limitsOf(connection, namespace, "later")).toEqual([1024 ** 3, 1024 ** 3]);

      await current.job<null>({ id: "later" }).ready();
      expect(await limitsOf(connection, namespace, "later")).toEqual([BUDGET, BUDGET]);
    } finally {
      await legacy.drain({ timeoutMs: 5_000 });
      await current.drain({ timeoutMs: 5_000 });
      await connection.drain();
    }
  },
  30_000,
);

integration(
  "a declaration repairs streams another process created between the check and the declaration",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-race");
    const raw = createTestSync(connection, namespace);
    const current = withSyncBudgets(raw, { connection, namespace });
    const legacy = openSync(connection, namespace, false);
    const declareJob = raw.job;
    const race = spyOn(raw, "job").mockImplementation(<Input>(config: JobConfig) => {
      const handle = declareJob<Input>(config);
      return {
        ...handle,
        ready: async () => {
          await legacy.job<Input>({ id: config.id, retention: SYNC_6_RETENTION }).ready();
          await handle.ready();
        },
      };
    });
    try {
      await current.ready();
      const job = current.job<{ n: number }>({ id: "raced" });
      await job.ready();
      expect(race).toHaveBeenCalledTimes(1);
      expect(await limitsOf(connection, namespace, "raced")).toEqual([BUDGET, BUDGET]);

      const seen: number[] = [];
      const worker = await job.process({}, async (context) => {
        seen.push(context.input.n);
      });
      await job.submit({ key: "one", input: { n: 1 } });
      const deadline = Date.now() + 10_000;
      while (seen.length < 1 && Date.now() < deadline) await Bun.sleep(25);
      worker.stop();
      expect(seen).toEqual([1]);
    } finally {
      race.mockRestore();
      await legacy.drain({ timeoutMs: 5_000 });
      await current.drain({ timeoutMs: 5_000 });
      await connection.drain();
    }
  },
  30_000,
);

integration(
  "a topic first used through a hub lowers its existing dead-letter stream to its deadLetterRetention",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-topic");
    const retention = { maxAgeMs: 24 * 60 * 60 * 1000, maxBytes: 4 * 1024 * 1024 };
    const legacy = openSync(connection, namespace, false);
    const current = openSync(connection, namespace);
    const abort = new AbortController();
    const readingHead = Promise.withResolvers<void>();
    const published = Promise.withResolvers<void>();
    const request = connection.request.bind(connection);
    let held = false;
    const requests = spyOn(connection, "request").mockImplementation(async (subject, data, options) => {
      if (!held && subject.startsWith("$JS.API.STREAM.MSG.GET.")) {
        held = true;
        readingHead.resolve();
        await published.promise;
      }
      return request(subject, data, options);
    });
    try {
      // Before deadLetterRetention, the dead-letter stream inherited the event stream's limit.
      await legacy.topic<{ n: number }>({ id: "events", retention, maxPayloadBytes: 16_000 }).ready();
      expect(await limitsOf(connection, namespace, "events")).toEqual([4 * 1024 * 1024, 4 * 1024 * 1024]);

      const topic = current.topic<{ n: number }>({
        id: "events",
        retention,
        deadLetterRetention: { maxBytes: 64 * 1024 },
        maxPayloadBytes: 16_000,
      });
      const seen: number[] = [];
      const tail = (async () => {
        for await (const event of topic.hub().subscribe({ after: topic.cursorAt(0), signal: abort.signal })) {
          seen.push(event.data.n);
          abort.abort();
        }
      })();
      // Hold the hub's head read until the publish finishes: startup can take
      // longer than the old 200 ms sleep without any broker operation failing.
      await readingHead.promise;
      expect((await limitsOf(connection, namespace, "events")).sort((a, b) => a - b)).toEqual([64 * 1024, 4 * 1024 * 1024]);
      await topic.publish({ data: { n: 1 } });
      published.resolve();
      await tail;
      expect(seen).toEqual([1]);
      const limits = await limitsOf(connection, namespace, "events");
      expect(limits.sort((a, b) => a - b)).toEqual([64 * 1024, 4 * 1024 * 1024]);
    } finally {
      published.resolve();
      requests.mockRestore();
      abort.abort();
      await legacy.drain({ timeoutMs: 5_000 });
      await current.drain({ timeoutMs: 5_000 });
      await connection.drain();
    }
  },
  30_000,
);

integration(
  "a topic declared with another event stream limit reports the drift and leaves its streams unchanged",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-topic-log");
    const retention = (maxBytes: number) => ({ maxAgeMs: 24 * 60 * 60 * 1000, maxBytes });
    const legacy = openSync(connection, namespace, false);
    const current = openSync(connection, namespace);
    try {
      await legacy.topic<{ n: number }>({ id: "log", retention: retention(4 * 1024 * 1024), maxPayloadBytes: 16_000 }).ready();

      const topic = current.topic<{ n: number }>({ id: "log", retention: retention(2 * 1024 * 1024), maxPayloadBytes: 16_000 });
      await expect(topic.publish({ data: { n: 1 } })).rejects.toThrow("max_bytes");
      expect(await limitsOf(connection, namespace, "log")).toEqual([4 * 1024 * 1024, 4 * 1024 * 1024]);
    } finally {
      await legacy.drain({ timeoutMs: 5_000 });
      await current.drain({ timeoutMs: 5_000 });
      await connection.drain();
    }
  },
  30_000,
);

integration(
  "a topic that now keeps its events until pruned changes its event stream in place and keeps every sequence",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-topic-retain");
    const maxBytes = 4 * 1024 * 1024;
    const deadLetterRetention = { maxAgeMs: WEEK_MS, maxBytes: 64 * 1024 };
    const legacy = openSync(connection, namespace, false);
    const current = openSync(connection, namespace);
    try {
      const legacyTopic = legacy.topic<{ n: number }>({
        id: "documents",
        retention: { maxAgeMs: WEEK_MS, maxBytes },
        deadLetterRetention,
        maxPayloadBytes: 16_000,
      });
      const first = await legacyTopic.publish({ tenantId: "doc", data: { n: 1 } });
      for (let n = 2; n <= 20; n++) await legacyTopic.publish({ tenantId: n % 2 ? "doc" : "other", data: { n } });

      const topic = current.topic<{ n: number }>({
        id: "documents",
        whenFull: "reject",
        retention: { maxBytes },
        deadLetterRetention,
        maxPayloadBytes: 16_000,
      });
      const last = await topic.publish({ tenantId: "doc", data: { n: 21 } });
      expect(topic.cursorSequence(last.cursor)).toBe(topic.cursorSequence(first.cursor) + 20);
      const replayed: number[] = [];
      for (const tenantId of ["doc", "other"])
        for await (const event of topic.replay({ tenantId, after: topic.cursorAt(0), until: last.cursor })) replayed.push(event.data.n);
      expect(replayed.sort((a, b) => a - b)).toEqual(Array.from({ length: 21 }, (_, index) => index + 1));

      const manager = await jetstreamManager(connection);
      const streams: Record<string, [string, number, number]> = {};
      for await (const info of manager.streams.list()) {
        if (info.config.metadata?.["sync.namespace"] !== namespace) continue;
        const kind = info.config.subjects.some((subject) => subject.endsWith(".dlq.>")) ? "dlq" : "events";
        streams[kind] = [info.config.discard, info.config.max_age, info.config.max_bytes];
      }
      // Only the event stream changes; the dead letters keep their own policy.
      expect(streams).toEqual({
        events: [DiscardPolicy.New, 0, maxBytes],
        dlq: [DiscardPolicy.Old, WEEK_MS * 1_000_000, 64 * 1024],
      });
    } finally {
      await legacy.drain({ timeoutMs: 5_000 });
      await current.drain({ timeoutMs: 5_000 });
      await connection.drain();
    }
  },
  30_000,
);

integration(
  "a topic that does not opt into keeping events reports an age or discard difference and keeps its stream",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-topic-age");
    const maxBytes = 4 * 1024 * 1024;
    const limits = { deadLetterRetention: { maxAgeMs: WEEK_MS, maxBytes: 64 * 1024 }, maxPayloadBytes: 16_000 };
    const legacy = openSync(connection, namespace, false);
    const current = openSync(connection, namespace);
    try {
      await legacy.topic<{ n: number }>({ id: "aged", retention: { maxAgeMs: WEEK_MS, maxBytes }, ...limits }).ready();
      await legacy.topic<{ n: number }>({ id: "rejecting", retention: { maxAgeMs: WEEK_MS, maxBytes }, ...limits }).ready();
      // Still discards the oldest events and only drops the age.
      const aged = current.topic<{ n: number }>({ id: "aged", retention: { maxBytes }, ...limits });
      await expect(aged.publish({ data: { n: 1 } })).rejects.toThrow("max_age");
      // Rejects when full but keeps a finite age.
      const rejecting = current.topic<{ n: number }>({
        id: "rejecting",
        whenFull: "reject",
        retention: { maxAgeMs: WEEK_MS, maxBytes },
        ...limits,
      });
      await expect(rejecting.publish({ data: { n: 1 } })).rejects.toThrow("discard");
      // Opts in, but its dead letters inherited the old age, which this change does not touch.
      await legacy.topic<{ n: number }>({ id: "inherited", retention: { maxAgeMs: WEEK_MS, maxBytes }, maxPayloadBytes: 16_000 }).ready();
      const inherited = current.topic<{ n: number }>({
        id: "inherited",
        whenFull: "reject",
        retention: { maxBytes },
        deadLetterRetention: { maxBytes },
        maxPayloadBytes: 16_000,
      });
      await expect(inherited.publish({ data: { n: 1 } })).rejects.toThrow("max_age");

      const manager = await jetstreamManager(connection);
      const policies: Record<string, [string, number]> = {};
      for await (const info of manager.streams.list()) {
        const metadata = info.config.metadata;
        if (metadata?.["sync.namespace"] !== namespace) continue;
        const dlq = info.config.subjects.some((subject) => subject.endsWith(".dlq.>"));
        policies[`${metadata["sync.id"]}${dlq ? ":dlq" : ""}`] = [info.config.discard, info.config.max_age];
      }
      const week = WEEK_MS * 1_000_000;
      expect(policies).toEqual({
        aged: [DiscardPolicy.Old, week],
        "aged:dlq": [DiscardPolicy.Old, week],
        rejecting: [DiscardPolicy.Old, week],
        "rejecting:dlq": [DiscardPolicy.Old, week],
        inherited: [DiscardPolicy.Old, week],
        "inherited:dlq": [DiscardPolicy.Old, week],
      });
    } finally {
      await legacy.drain({ timeoutMs: 5_000 });
      await current.drain({ timeoutMs: 5_000 });
      await connection.drain();
    }
  },
  30_000,
);

integration(
  "a topic whose dead letters hold more than their new limit keeps its old event stream",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-topic-retain-full");
    const maxBytes = 4 * 1024 * 1024;
    const legacy = openSync(connection, namespace, false);
    const current = openSync(connection, namespace);
    try {
      const legacyTopic = legacy.topic<{ pad: string }>({
        id: "documents",
        retention: { maxAgeMs: WEEK_MS, maxBytes },
        deadLetterRetention: { maxAgeMs: WEEK_MS, maxBytes: 1024 * 1024 },
        maxPayloadBytes: 16_000,
      });
      const worker = await legacyTopic.process({ consumer: "fails", start: "earliest", delivery: { maxAttempts: 1 } }, async () => {
        throw new Error("dead-letter this event");
      });
      for (let n = 0; n < 8; n++) await legacyTopic.publish({ data: { pad: "x".repeat(10_000) } });
      const deadline = Date.now() + 10_000;
      while ((await legacyTopic.deadLetters.list({ limit: 8 })).length < 8 && Date.now() < deadline) await Bun.sleep(50);
      await worker.drain();

      const topic = current.topic<{ pad: string }>({
        id: "documents",
        whenFull: "reject",
        retention: { maxBytes },
        deadLetterRetention: { maxAgeMs: WEEK_MS, maxBytes: 32 * 1024 },
        maxPayloadBytes: 16_000,
      });
      await expect(topic.publish({ data: { pad: "y" } })).rejects.toThrow("discard");
      const manager = await jetstreamManager(connection);
      const streams: Record<string, [string, number, number]> = {};
      for await (const info of manager.streams.list()) {
        if (info.config.metadata?.["sync.namespace"] !== namespace) continue;
        const kind = info.config.subjects.some((subject) => subject.endsWith(".dlq.>")) ? "dlq" : "events";
        streams[kind] = [info.config.discard, info.config.max_age, info.config.max_bytes];
      }
      expect(streams).toEqual({
        events: [DiscardPolicy.Old, WEEK_MS * 1_000_000, maxBytes],
        dlq: [DiscardPolicy.Old, WEEK_MS * 1_000_000, 1024 * 1024],
      });
    } finally {
      await legacy.drain({ timeoutMs: 5_000 });
      await current.drain({ timeoutMs: 5_000 });
      await connection.drain();
    }
  },
  30_000,
);

integration(
  "processes that start together change an old event stream once and lose no concurrent event",
  async () => {
    const namespace = testSyncNamespace("budget-topic-race");
    const maxBytes = 4 * 1024 * 1024;
    const deadLetterRetention = { maxAgeMs: WEEK_MS, maxBytes: 64 * 1024 };
    const declaration = { id: "documents", deadLetterRetention, maxPayloadBytes: 16_000 };
    const connections = await Promise.all([1, 2, 3].map(() => connectTestNats({ ignoreClusterUpdates: true })));
    const [legacyConnection, ...currentConnections] = connections as [NatsConnection, NatsConnection, NatsConnection];
    const legacy = openSync(legacyConnection, namespace, false);
    const current = currentConnections.map((connection) => openSync(connection, namespace));
    try {
      const legacyTopic = legacy.topic<{ n: number }>({ ...declaration, retention: { maxAgeMs: WEEK_MS, maxBytes } });
      await legacyTopic.publish({ data: { n: 0 } });
      const topics = current.map((sync) => sync.topic<{ n: number }>({ ...declaration, whenFull: "reject", retention: { maxBytes } }));
      // An instance of the older release keeps publishing while both new processes start.
      let published = 1;
      let stop = false;
      const writer = (async () => {
        while (!stop) await legacyTopic.publish({ data: { n: published++ } });
      })();
      await Promise.all(topics.map((topic) => topic.ready()));
      stop = true;
      await writer;
      const [first, second] = topics as [Topic<{ n: number }>, Topic<{ n: number }>];
      const a = await first.publish({ data: { n: published++ } });
      const b = await second.publish({ data: { n: published++ } });
      const replayed: number[] = [];
      for await (const event of first.replay({ after: first.cursorAt(0), until: b.cursor })) replayed.push(event.data.n);
      expect(replayed).toEqual(Array.from({ length: published }, (_, index) => index));
      expect(first.cursorSequence(b.cursor)).toBe(first.cursorSequence(a.cursor) + 1);

      const manager = await jetstreamManager(legacyConnection);
      const changed = [];
      for await (const info of manager.streams.list())
        if (info.config.metadata?.["sync.namespace"] === namespace && !info.config.subjects.some((subject) => subject.endsWith(".dlq.>")))
          changed.push([info.config.discard, info.config.max_age, info.state.first_seq]);
      expect(changed).toEqual([[DiscardPolicy.New, 0, 1]]);
    } finally {
      await legacy.drain({ timeoutMs: 5_000 });
      for (const sync of current) await sync.drain({ timeoutMs: 5_000 });
      for (const connection of connections) await connection.drain();
    }
  },
  30_000,
);

integration(
  "a topic dead-letter stream that holds more than its new limit keeps it, and the declaration reports the drift",
  async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("budget-topic-full");
    const retention = { maxAgeMs: 24 * 60 * 60 * 1000, maxBytes: 4 * 1024 * 1024 };
    const legacy = openSync(connection, namespace, false);
    const current = openSync(connection, namespace);
    try {
      const legacyTopic = legacy.topic<{ pad: string }>({ id: "failing", retention, maxPayloadBytes: 16_000 });
      const worker = await legacyTopic.process({ consumer: "fails", start: "earliest", delivery: { maxAttempts: 1 } }, async () => {
        throw new Error("dead-letter this event");
      });
      for (let n = 0; n < 8; n++) await legacyTopic.publish({ data: { pad: "x".repeat(10_000) } });
      const deadline = Date.now() + 10_000;
      while ((await legacyTopic.deadLetters.list({ limit: 8 })).length < 8 && Date.now() < deadline) await Bun.sleep(50);
      await worker.drain();
      const before = await streamLimits(connection, namespace, "failing");
      const held = Math.max(...before.map((stream) => stream.bytes));
      expect(held).toBeGreaterThan(32 * 1024);

      const topic = current.topic<{ pad: string }>({
        id: "failing",
        retention,
        deadLetterRetention: { maxBytes: 32 * 1024 },
        maxPayloadBytes: 16_000,
      });
      await expect(topic.publish({ data: { pad: "y" } })).rejects.toThrow("max_bytes");
      expect(await limitsOf(connection, namespace, "failing")).toEqual([4 * 1024 * 1024, 4 * 1024 * 1024]);
      expect(Math.max(...(await streamLimits(connection, namespace, "failing")).map((stream) => stream.bytes))).toBe(held);
    } finally {
      await legacy.drain({ timeoutMs: 5_000 });
      await current.drain({ timeoutMs: 5_000 });
      await connection.drain();
    }
  },
  30_000,
);
