import type { Topic, TopicConfig } from "@k2b/sync";
import type { SQL } from "bun";
import { assertAppEventSize } from "../_internal/app-event-size";
import { lazySync } from "../_internal/process-sync";
import { notifyPgOutbox } from "../_internal/work-wake";
import { type AppEventEnvelope, AppEventEnvelopeSchema } from "../contracts/app-events";
import { sql } from "../runtime/clients";
import { logger } from "../services/logging";
import { createPgOutbox, PgOutboxDeferred } from "../services/outbox";

/**
 * Frozen shared stream. It only buffers events until Core has stored them, and
 * JetStream reserves `maxBytes` on every replica: 256 MiB hold 52,428 envelopes
 * at the 4096-byte limit plus a 1024-byte transport allowance, which also covers
 * the account beside an event. The shared
 * producer budget and thin-envelope outage scenarios are in operations/app-events.
 * Retention passing unseen events becomes a visible gap.
 */
export const appEventTopicConfig = () =>
  ({
    id: "cloud:app-events",
    owner: "cloud",
    retention: { maxAgeMs: 7 * 24 * 3_600_000, maxBytes: 256 * 1024 ** 2 },
    maxPayloadBytes: 8 * 1024,
    deadLetterRetention: { maxBytes: 1024 ** 2 },
  }) satisfies TopicConfig;

/**
 * The event with the account of `publish()` beside it, on its way to Core. Core keeps the account and gives it to nobody
 * who receives the event. A Core of an earlier release drops the field that it does not know and accepts the event.
 */
export type AppEventMessage = AppEventEnvelope & { serviceAccountId?: string };

const topic = lazySync((sync) => sync.topic<AppEventMessage>(appEventTopicConfig()));
export const appEventTopic = (): Topic<AppEventMessage> => topic();

export type AppEventOutboxRow = {
  id: string;
  app_id: string;
  created_at: Date | string;
  attempts: number;
  ordering_key: string;
  payload: AppEventEnvelope;
  /** From `events.outbox_accounts`, beside the row. */
  service_account_id?: string | null;
};

/** The committed row owns identity, source and timestamp, including for SQL writers. */
export const appEventFromOutbox = (row: AppEventOutboxRow): AppEventMessage => {
  const envelope = AppEventEnvelopeSchema.parse({
    ...row.payload,
    id: row.id,
    source: row.app_id,
    time: new Date(row.created_at).toISOString(),
  });
  assertAppEventSize(envelope);
  return row.service_account_id ? { ...envelope, serviceAccountId: row.service_account_id } : envelope;
};

const warned = new Set<string>();
/**
 * Whether this connection may use the table of the accounts. Core makes it when it is updated, and an application with a
 * database role of its own gets its right afterwards. No event waits or fails for that: it goes without its account. So
 * ask before each use, because a refused statement ends the transaction of the application. Nothing is remembered, so a
 * grant counts at once.
 */
export const canUseAppEventAccounts = async (db: SQL, right: "SELECT" | "INSERT", appId: string): Promise<boolean> => {
  const [table] = await db<{ exists: boolean; allowed: boolean | null }[]>`
    SELECT accounts IS NOT NULL AS exists, has_table_privilege(accounts, ${right}) AS allowed
    FROM to_regclass('events.outbox_accounts') AS accounts`;
  if (table?.allowed) return true;
  const problem = table?.exists
    ? "Cloud keeps no service account for app events: the database role of this application needs SELECT and INSERT on events.outbox_accounts, see https://cloud.k2b.dev/en/docs/operations/deployment-upgrades#grant-access-to-separate-database-roles"
    : "Cloud keeps no service account for app events until Cloud Core is updated";
  if (!warned.has(problem)) logger("events:app").warn(problem, { appId });
  warned.add(problem);
  return false;
};

const withAccount = async (row: AppEventOutboxRow): Promise<AppEventOutboxRow> => {
  if (!row.payload.cause || !(await canUseAppEventAccounts(sql, "SELECT", row.app_id))) return row;
  const [account] = await sql<{ service_account_id: string }[]>`
    SELECT service_account_id FROM events.outbox_accounts WHERE event_id = ${row.id}::uuid`;
  return { ...row, service_account_id: account?.service_account_id ?? null };
};

export const appEventOutbox = (appId: string, publish: (row: AppEventOutboxRow) => Promise<unknown>) => {
  let coreKnowsGroups = false;
  /** An earlier Core accepts the event but drops its group for good, so the event waits here until Core is updated. */
  const awaitGroupSupport = async () => {
    if (coreKnowsGroups) return;
    const [core] = await sql<{ ready: boolean }[]>`SELECT EXISTS(SELECT FROM pg_attribute
      WHERE attrelid = to_regclass('events.app_declarations') AND attname = 'event_group' AND NOT attisdropped) AS ready`;
    if (!core?.ready) throw new PgOutboxDeferred("The event has a group: it waits until Cloud Core is updated");
    coreKnowsGroups = true;
  };
  return createPgOutbox<AppEventOutboxRow>({
    table: "events.outbox",
    name: `events:app:${appId}`,
    where: { kind: "event", app_id: appId },
    orderBy: "ordering_key",
    sequence: "seq",
    reconcileIntervalMs: 5_000,
    publish: async (row) => {
      if (row.payload.group) await awaitGroupSupport();
      return publish(await withAccount(row));
    },
  });
};

const dispatchers = new Map<string, (() => void) | null>();
export const registerAppEventPublisher = (appId: string): void => {
  if (!dispatchers.has(appId)) dispatchers.set(appId, null);
};
export const wakeAppEventDelivery = (appId: string): void => {
  const wake = dispatchers.get(appId);
  if (wake) wake();
  else notifyPgOutbox("events.outbox", { kind: "event", app_id: appId });
};

export const startAppEventDelivery = async (appId: string): Promise<(() => Promise<void>) | null> => {
  if (!dispatchers.has(appId)) return null;
  const [installed] = await sql<{ ready: boolean }[]>`
    SELECT to_regprocedure('events.enqueue(uuid,text,text,text,jsonb,text)') IS NOT NULL AS ready
  `;
  if (!installed?.ready) throw new Error(`"${appId}" publishes app events: update Cloud Core first to install events.outbox`);
  const destination = appEventTopic();
  const outbox = appEventOutbox(appId, (row) =>
    destination.publish({
      data: appEventFromOutbox(row),
      orderingKey: row.ordering_key,
      idempotencyKey: row.id,
    }),
  );
  outbox.start();
  dispatchers.set(appId, () => void outbox.notify());
  const log = logger("events:app");
  // runtime-timer: logs stale outbox rows only; publishing goes through the outbox tracker, which quiesce gates.
  const staleCheck = setInterval(() => {
    sql<
      { count: number }[]
    >`SELECT COUNT(*)::int AS count FROM events.outbox WHERE kind = 'event' AND app_id = ${appId} AND created_at < now() - interval '60 seconds'`
      .then(([row]) => {
        if (row && row.count > 0) log.warn("App events wait to be published", { appId, count: row.count });
      })
      .catch((error: unknown) => log.warn("App event outbox check failed", { appId, error }));
  }, 60_000);
  staleCheck.unref();
  return async () => {
    clearInterval(staleCheck);
    dispatchers.set(appId, null);
    await outbox.stop();
  };
};
