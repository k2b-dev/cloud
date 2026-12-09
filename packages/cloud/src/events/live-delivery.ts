import type { Topic, TopicConfig } from "@k2b/sync";
import type { SQL } from "bun";
import type { z } from "zod";
import { lazySync } from "../_internal/process-sync";
import { notifyPgOutbox } from "../_internal/work-wake";
import { sql } from "../runtime/clients";
import { logger } from "../services/logging";
import { createPgOutbox } from "../services/outbox";
import type { LiveEnvelope } from "./live-engine";

export const RECONCILE_INTERVAL_MS = 5_000;
const STALE_CHECK_INTERVAL_MS = 60_000;

/**
 * Core's live topic carries a heartbeat through its outbox, so a follower notices
 * when that stream goes silent (`events/app-access.ts`). Two heartbeats, each
 * waiting for one safety scan, fit into the follower's silence budget.
 */
export const IDENTITY_HEARTBEAT_MS = 20_000;
export const IDENTITY_HEARTBEAT_KEY = "identity.heartbeat";

/**
 * One statement. While one waits in the outbox, also when delivery stops, a
 * replica adds no other. Replicas that write in the same moment can each add
 * one (the check runs under READ COMMITTED), so at most one per Core replica waits.
 */
export const writeIdentityHeartbeat = async (): Promise<void> => {
  const envelope: LiveEnvelope = { v: 1, k: IDENTITY_HEARTBEAT_KEY, d: { type: "identity.heartbeat" } };
  await sql`SELECT events.enqueue(gen_random_uuid(), 'core', 'live', ${IDENTITY_HEARTBEAT_KEY}, ${JSON.stringify(envelope)}::text::jsonb)
    WHERE NOT EXISTS (SELECT 1 FROM events.outbox WHERE app_id = 'core' AND kind = 'live' AND ordering_key = ${IDENTITY_HEARTBEAT_KEY})`;
};

/**
 * The live topic of one application. Frozen: Sync rejects a declaration that
 * differs from the existing stream, so two releases with different values
 * would break each other during a rollout. A change ships under a new id.
 */
export const liveTopicConfig = (appId: string) =>
  ({
    id: `cloud:live:${appId}`,
    owner: "cloud",
    retention: { maxAgeMs: 24 * 3_600_000, maxBytes: 64 * 1024 ** 2 },
    maxPayloadBytes: 40 * 1024,
    deadLetterRetention: { maxBytes: 1024 ** 2 },
  }) satisfies TopicConfig;

type LiveOutboxRow = { id: string; attempts: number; ordering_key: string; payload: LiveEnvelope };

const log = logger("events:live");

const liveTopics = lazySync((sync) => {
  const topics = new Map<string, Topic<LiveEnvelope>>();
  return (appId: string): Topic<LiveEnvelope> => {
    const existing = topics.get(appId);
    if (existing) return existing;
    const topic = sync.topic<LiveEnvelope>(liveTopicConfig(appId));
    topics.set(appId, topic);
    return topic;
  };
});

/** Dispatcher of one application's live rows: ordered per key, deleted once published. */
export const liveOutbox = (appId: string, publish: (row: LiveOutboxRow) => Promise<unknown>) =>
  createPgOutbox<LiveOutboxRow>({
    table: "events.outbox",
    name: `events:live:${appId}`,
    where: { kind: "live", app_id: appId },
    orderBy: "ordering_key",
    sequence: "seq",
    reconcileIntervalMs: RECONCILE_INTERVAL_MS,
    publish,
  });

/** Applications whose live updates this process defines, with the wake of their running dispatcher. */
const dispatchers = new Map<string, (() => void) | null>();

export const liveTopic = (appId: string): Topic<LiveEnvelope> => liveTopics()(appId);

const logStaleRows = async (appId: string): Promise<void> => {
  const [row] = await sql<{ count: number; oldest_seconds: number | null }[]>`
    SELECT COUNT(*)::int AS count, EXTRACT(EPOCH FROM now() - MIN(created_at))::int AS oldest_seconds
    FROM events.outbox
    WHERE kind = 'live' AND app_id = ${appId} AND next_attempt_at <= now() AND created_at < now() - interval '60 seconds'
  `;
  if (row && row.count > 0) log.warn("Live updates wait to be published", { appId, count: row.count, oldestSeconds: row.oldest_seconds });
};

/** Starts delivery for an application with registered publishers; shared with live sockets and access invalidations. */
export const startLiveDelivery = async (appId: string): Promise<(() => Promise<void>) | null> => {
  if (!dispatchers.has(appId)) return null;
  const [installed] = await sql<{ ready: boolean }[]>`
    SELECT to_regprocedure('events.enqueue(uuid,text,text,text,jsonb,text)') IS NOT NULL AS ready
  `;
  if (!installed?.ready) {
    throw new Error(
      `"${appId}" writes live updates to events.outbox, which does not exist. Update Cloud Core first: its migration creates the outbox.`,
    );
  }
  const topic = liveTopics()(appId);
  const outbox = liveOutbox(appId, (row) => topic.publish({ data: row.payload, orderingKey: row.ordering_key, idempotencyKey: row.id }));
  outbox.start();
  dispatchers.set(appId, () => void outbox.notify());
  // runtime-timer: serves open live connections (request side); quiesce stops background work only.
  const staleCheck = setInterval(() => {
    logStaleRows(appId).catch((error) =>
      log.warn("Live outbox check failed", { appId, error: error instanceof Error ? error.message : String(error) }),
    );
  }, STALE_CHECK_INTERVAL_MS);
  staleCheck.unref();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  if (appId === "core") {
    const beat = () =>
      void writeIdentityHeartbeat().catch((error) =>
        log.warn("Identity heartbeat failed", { error: error instanceof Error ? error.message : String(error) }),
      );
    // A restarted Core is heard at once, not one interval later.
    beat();
    // runtime-timer: followers of Core's topic watch this heartbeat for the identity changes open connections need.
    heartbeat = setInterval(beat, IDENTITY_HEARTBEAT_MS);
    heartbeat.unref();
  }
  return async () => {
    clearInterval(heartbeat);
    clearInterval(staleCheck);
    dispatchers.set(appId, null);
    await outbox.stop();
  };
};

/** Transactional publisher using the application's existing live topic and outbox. */
export const defineLivePublisher = <const Event extends z.ZodType>(definition: { appId: string; event: Event }) => {
  const { appId, event } = definition;
  if (!dispatchers.has(appId)) dispatchers.set(appId, null);
  return {
    /** Best-effort, committed observations over NATS, without an outbox write.
     * Call only after the owning transaction commits. Reconnects recover from
     * the authorized snapshot; this is not a durable effect delivery mechanism.
     * Use a separate key and channel for data with stricter read permissions.
     */
    publishTransient: async (input: { key: string; data: z.input<Event>; idempotencyKey?: string }): Promise<void> => {
      const data: unknown = JSON.parse(JSON.stringify(input.data));
      event.parse(data);
      await liveTopics()(appId).publish({
        data: { v: 1, k: input.key, d: data },
        orderingKey: input.key,
        idempotencyKey: input.idempotencyKey,
      });
    },
    /**
     * Writes one update in `tx`, the transaction that makes the change: a
     * rollback writes nothing, a commit publishes it at least once. Data above
     * 32 KiB becomes a reload hint for `key`; `data` must not hold anything a
     * reader of `key` may not see. `access: true` announces that who may read
     * `key` changed, in a row of its own before the data: every replica checks
     * its subscribers of `key` again before it delivers the data, and its
     * collections right after.
     */
    publish: async (
      tx: SQL,
      input: { key: string; data: z.input<Event>; access?: true } | { key: string; data?: undefined; access: true },
    ): Promise<void> => {
      // Store the JSON form of the input, and validate exactly that form here:
      // the browser parses it, and data that does not survive JSON fails this write.
      const data: unknown = input.data === undefined ? undefined : JSON.parse(JSON.stringify(input.data));
      if (data !== undefined) event.parse(data);
      const enqueue = (envelope: LiveEnvelope) =>
        tx`SELECT events.enqueue(${crypto.randomUUID()}::uuid, ${appId}, 'live', ${input.key}, ${JSON.stringify(envelope)}::text::jsonb)`;
      // The access change is a row of its own, so data too large for the outbox cannot drop it.
      if (input.access) await enqueue({ v: 1, k: input.key, a: true });
      if (data !== undefined) await enqueue({ v: 1, k: input.key, d: data });
    },
    /** Publishes committed updates now instead of within the next safety scan. Call it after the commit. */
    wake: (): void => {
      const wake = dispatchers.get(appId);
      if (wake) wake();
      else notifyPgOutbox("events.outbox", { kind: "live", app_id: appId });
    },
    /** The topic head. Read it before loading the snapshot it belongs to. */
    cursor: (): Promise<string> => liveTopics()(appId).head(),
  };
};
