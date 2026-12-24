import { sql } from "@k2b/cloud";
import { addColumns, createIndexes } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";
/** Credential-free authoring work shares dispatch, capacity and wakeups with production runs. */
export async function migrate(db: SQL = sql) {
  await db.begin(async (tx) => {
    await tx`CREATE TABLE IF NOT EXISTS code.jobs(
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),kind TEXT NOT NULL CHECK(kind IN('check','test','simulate')),
      owner_id UUID NOT NULL,state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN('queued','running','succeeded','failed','cancelled')),
      input TEXT,input_bytes INTEGER NOT NULL,output_bytes INTEGER NOT NULL,result JSONB,
      generation INTEGER NOT NULL DEFAULT 0,lease_key_hash TEXT,runner_instance_id UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),deadline_at TIMESTAMPTZ NOT NULL,
      lease_expires_at TIMESTAMPTZ)`;
    await tx`CREATE INDEX IF NOT EXISTS jobs_pending ON code.jobs(created_at,id) WHERE state='queued'`;
    await tx`CREATE INDEX IF NOT EXISTS jobs_owner ON code.jobs(owner_id) WHERE state IN('queued','running')`;
    // Only jobs executing a saved version carry this identity; draft checks/tests remain independent.
    await addColumns(tx, "code.jobs", { version_id: "UUID REFERENCES code.versions(id) ON DELETE CASCADE" });
    await createIndexes(tx, "code.jobs", [
      { name: "jobs_version_pending", definition: "(version_id) WHERE state IN('queued','running') AND version_id IS NOT NULL" },
    ]);
    await tx`ALTER TABLE code.jobs DROP CONSTRAINT IF EXISTS jobs_kind_check`;
    await tx`ALTER TABLE code.jobs ADD CONSTRAINT jobs_kind_check CHECK(kind IN('check','test','simulate','chat'))`;
    await tx`ALTER TABLE code.jobs ADD COLUMN IF NOT EXISTS conversation_id UUID, ADD COLUMN IF NOT EXISTS turn_id UUID,
      ADD COLUMN IF NOT EXISTS calls_limit INTEGER, ADD COLUMN IF NOT EXISTS call_bytes INTEGER`;
    await tx`CREATE TABLE IF NOT EXISTS code.job_calls(
      id UUID PRIMARY KEY,job_id UUID NOT NULL REFERENCES code.jobs(id) ON DELETE CASCADE,
      generation INTEGER NOT NULL,operation TEXT NOT NULL,input TEXT,
      state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN('pending','delivering','done')),result TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp())`;
    await tx`CREATE INDEX IF NOT EXISTS job_calls_job ON code.job_calls(job_id,state)`;
    await tx`CREATE TABLE IF NOT EXISTS code.dispatch_turn(singleton BOOLEAN PRIMARY KEY CHECK(singleton),job_last BOOLEAN NOT NULL DEFAULT FALSE)`;
    await tx`INSERT INTO code.dispatch_turn(singleton) VALUES(TRUE) ON CONFLICT DO NOTHING`;
    await tx`CREATE TABLE IF NOT EXISTS code.job_outbox(
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),sequence BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
      job_id UUID NOT NULL UNIQUE REFERENCES code.jobs(id) ON DELETE CASCADE,
      attempts INTEGER NOT NULL DEFAULT 0,next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),claimed_until TIMESTAMPTZ,last_error TEXT)`;
    await tx`CREATE OR REPLACE FUNCTION code.wake_job() RETURNS TRIGGER AS $$ BEGIN
      IF NEW.state='queued' THEN INSERT INTO code.job_outbox(job_id) VALUES(NEW.id) ON CONFLICT DO NOTHING;
      ELSIF TG_OP='UPDATE' AND OLD.state='running' AND NEW.state<>'running' THEN
        INSERT INTO code.job_outbox(job_id) SELECT id FROM code.jobs WHERE state='queued' ORDER BY created_at,id LIMIT 1 ON CONFLICT DO NOTHING;
      END IF;
      RETURN NEW; END $$ LANGUAGE plpgsql`;
    await tx`CREATE OR REPLACE TRIGGER wake_job AFTER INSERT OR UPDATE OF state ON code.jobs FOR EACH ROW EXECUTE FUNCTION code.wake_job()`;
  });
}
