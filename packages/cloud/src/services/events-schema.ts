/** Platform-owned events schema. Core and the public test installer share this DDL. */
import type { TransactionSQL } from "bun";
import { addColumns, createIndexes } from "./migration-ddl";
import { ensureSchema } from "./postgres";

/** Run in the owning migration transaction; applications use events/testing instead. */
export const migrateEventsSchema = async (tx: TransactionSQL): Promise<void> => {
  // Core replicas may start together during a rollout.
  await tx`SELECT pg_advisory_xact_lock(hashtext('cloud.events.migrate'))`;
  await ensureSchema(tx, "events");
  await tx`
    CREATE TABLE IF NOT EXISTS events.outbox (
      seq             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id              UUID NOT NULL UNIQUE,
      app_id          TEXT NOT NULL CHECK (char_length(app_id) BETWEEN 1 AND 80),
      kind            TEXT NOT NULL CHECK (kind IN ('event', 'live', 'code_owner_deleted')),
      ordering_key    TEXT NOT NULL CHECK (char_length(ordering_key) BETWEEN 1 AND 600),
      coalesce_key    TEXT CHECK (coalesce_key IS NULL OR (kind = 'live' AND char_length(coalesce_key) <= 700)),
      payload         JSONB NOT NULL
                      CHECK (octet_length(payload::text) <= CASE kind WHEN 'event' THEN 4096 ELSE 33792 END),
      attempts        INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      claimed_until   TIMESTAMPTZ,
      last_error      TEXT CHECK (last_error IS NULL OR char_length(last_error) <= 1000),
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  // The account of an app event stays beside the payload: the size limit is for what the application published, and an
  // application or a Core of an earlier release reads the same payload as before.
  await addColumns(tx, "events.outbox", { service_account_id: "UUID" });
  await tx`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='events.outbox'::regclass
      AND conname='outbox_kind_check' AND pg_get_constraintdef(oid) LIKE '%code_owner_deleted%') THEN
      ALTER TABLE events.outbox DROP CONSTRAINT outbox_kind_check;
      ALTER TABLE events.outbox ADD CONSTRAINT outbox_kind_check CHECK(kind IN ('live','event','code_owner_deleted'));
    END IF;
  END $$`.simple();
  // Unreleased main images claimed through these two.
  await tx`DROP INDEX IF EXISTS events.idx_events_outbox_claim, events.idx_events_outbox_order, events.idx_events_outbox_key, events.idx_events_outbox_due, events.idx_events_outbox_deadline`.simple();
  // A claim walks one application's rows in seq order and probes each key for a claimed row or
  // one waiting for a retry, so its cost follows the batch, not the backlog or its statistics.
  await createIndexes(tx, "events.outbox", [
    { name: "idx_events_outbox_sequence", definition: "(kind, app_id, seq)" },
    { name: "idx_events_outbox_busy", definition: "(kind, app_id, ordering_key) WHERE claimed_until IS NOT NULL OR attempts > 0" },
    { name: "idx_events_outbox_coalesce", definition: "(app_id, coalesce_key) WHERE coalesce_key IS NOT NULL", unique: true },
  ]);
  // Deadline invalidations are future-dated in this same outbox. Due rows must
  // remain cheap to claim while many long-lived session expiries are pending.
  // The composite expression is intentional: ordinary key probes cannot use
  // this index's app/kind prefix and accidentally scan every future deadline.
  await createIndexes(tx, "events.outbox", [
    { name: "idx_events_outbox_wake", definition: "((ARRAY[app_id, kind]), (GREATEST(claimed_until, next_attempt_at)))" },
  ]);
  // The only write path, for the TypeScript API and for application SQL triggers.
  // A coalesce key joins live rows of one transaction: the last payload wins, the first seq stays.
  await tx`
    CREATE OR REPLACE FUNCTION events.enqueue(
      p_id UUID, p_app_id TEXT, p_kind TEXT, p_ordering_key TEXT, p_payload JSONB, p_coalesce TEXT DEFAULT NULL
    ) RETURNS VOID LANGUAGE sql AS $$
      INSERT INTO events.outbox (id, app_id, kind, ordering_key, coalesce_key, payload)
      VALUES (p_id, p_app_id, p_kind, p_ordering_key,
              CASE WHEN p_coalesce IS NULL THEN NULL ELSE pg_current_xact_id()::text || ':' || p_coalesce END,
              CASE WHEN p_kind = 'live' AND octet_length(p_payload::text) > 32768
                   THEN jsonb_build_object('v', 1, 'k', p_ordering_key, 'r', true)
                   ELSE p_payload END)
      ON CONFLICT (app_id, coalesce_key) WHERE coalesce_key IS NOT NULL
      DO UPDATE SET payload = EXCLUDED.payload
    $$
  `.simple();
};
