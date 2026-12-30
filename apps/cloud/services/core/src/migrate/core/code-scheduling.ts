import { sql } from "@k2b/cloud";
import { addColumns } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

/** Durable admission, outbox and fleet telemetry. No ownership lives in a Core process. */
export async function migrate(db: SQL = sql): Promise<void> {
  await addColumns(db, "code.runs", { event_service_account_id: "UUID" });
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.code.scheduling.migrate',0))`;
    await tx`ALTER TABLE code.codes ADD COLUMN IF NOT EXISTS last_dispatched_at TIMESTAMPTZ`;
    await tx`ALTER TABLE code.runs ADD COLUMN IF NOT EXISTS deadline_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS runner_instance_id UUID,
      ADD COLUMN IF NOT EXISTS effect_started BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS schedule_key TEXT, ADD COLUMN IF NOT EXISTS wake_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS event_subject_key TEXT, ADD COLUMN IF NOT EXISTS event_sequence BIGINT`;
    await tx`ALTER TABLE code.calls DROP CONSTRAINT IF EXISTS calls_state_check`;
    await tx`ALTER TABLE code.calls ADD CONSTRAINT calls_state_check CHECK(state IN ('running','succeeded','failed','uncertain'))`;
    await tx`CREATE INDEX IF NOT EXISTS runs_dispatch ON code.runs(code_id,created_at,id) WHERE state='queued'`;
    await tx`CREATE INDEX IF NOT EXISTS runs_running_code ON code.runs(code_id) WHERE state='running'`;
    await tx`CREATE INDEX IF NOT EXISTS runs_leases ON code.runs(lease_expires_at,id) WHERE state='running'`;
    await tx`CREATE INDEX IF NOT EXISTS runs_schedule ON code.runs(schedule_key) WHERE state IN ('queued','running')`;
    await tx`CREATE INDEX IF NOT EXISTS runs_event_order ON code.runs(code_id,event_subject_key,event_sequence)
      WHERE trigger='event' AND state IN ('queued','running')`;
    // Manual and event receipts outlive run details; schedule receipts expire with broker ticks. Neither stores input or results.
    await tx`CREATE TABLE IF NOT EXISTS code.run_requests (
      code_id TEXT NOT NULL REFERENCES code.codes(id) ON DELETE CASCADE,
      request_key TEXT NOT NULL CHECK(octet_length(request_key)<=256), run_id UUID NOT NULL,
      PRIMARY KEY(code_id,request_key)
    )`;
    await tx`ALTER TABLE code.run_requests ADD COLUMN IF NOT EXISTS request_digest TEXT, ADD COLUMN IF NOT EXISTS tick_at TIMESTAMPTZ`;
    await tx`UPDATE code.runs r SET scheduled_at=q.tick_at FROM code.run_requests q
      WHERE q.run_id=r.id AND q.tick_at IS NOT NULL AND r.scheduled_at IS NULL`;
    await tx`CREATE INDEX IF NOT EXISTS run_requests_tick_retention ON code.run_requests(tick_at) WHERE tick_at IS NOT NULL`;
    await tx`CREATE INDEX IF NOT EXISTS runs_wake ON code.runs(wake_at,id) WHERE state='queued'`;
    await tx`CREATE INDEX IF NOT EXISTS codes_dispatch_owner ON code.codes(owner_kind,owner_user_id,owner_type,owner_id,owner_app_id)`;
    await tx`CREATE TABLE IF NOT EXISTS code.run_outbox (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), sequence BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
      run_id UUID NOT NULL UNIQUE REFERENCES code.runs(id) ON DELETE CASCADE,
      attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      claimed_until TIMESTAMPTZ, last_error TEXT
    )`;
    await tx`CREATE INDEX IF NOT EXISTS run_outbox_busy ON code.run_outbox(run_id,sequence)
      WHERE claimed_until IS NOT NULL OR attempts>0`;
    await tx`CREATE TABLE IF NOT EXISTS code.runner_instances (
      instance_id UUID PRIMARY KEY, free_slots INTEGER NOT NULL CHECK(free_slots>=0),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await tx`CREATE OR REPLACE FUNCTION code.wake_run() RETURNS TRIGGER AS $$
      BEGIN
        IF NEW.state='queued' THEN
          INSERT INTO code.run_outbox(run_id) VALUES(NEW.id) ON CONFLICT DO NOTHING;
        END IF;
        IF TG_OP='UPDATE' AND OLD.state='running' AND NEW.state<>'running' THEN
          -- Consumed busy tickets must be replaced as soon as owner/Code capacity becomes available.
          INSERT INTO code.run_outbox(run_id)
            SELECT r.id FROM code.runs r JOIN code.codes c ON c.id=r.code_id
            JOIN code.codes owner ON owner.id=NEW.code_id WHERE r.state='queued'
              AND (c.state='active' OR (c.state='paused' AND c.pause_reason='manual' AND r.trigger='path'))
              AND r.version_id=c.active_version_id
              AND ROW(c.owner_kind,c.owner_user_id,c.owner_type,c.owner_id,c.owner_app_id)
                IS NOT DISTINCT FROM ROW(owner.owner_kind,owner.owner_user_id,owner.owner_type,owner.owner_id,owner.owner_app_id)
            ORDER BY r.created_at,r.id LIMIT 1 ON CONFLICT DO NOTHING;
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`;
    await tx`CREATE OR REPLACE TRIGGER wake_run AFTER INSERT OR UPDATE OF state ON code.runs
      FOR EACH ROW EXECUTE FUNCTION code.wake_run()`;
  });
}
