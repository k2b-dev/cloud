import { addColumns, createIndexes } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

export async function defineTransferSchema(db: SQL): Promise<void> {
  await db`CREATE TABLE IF NOT EXISTS grids.v2_transfer_owners (
    owner text PRIMARY KEY, last_served_at timestamptz NOT NULL DEFAULT 'epoch'
  )`.simple();
  await db`
    CREATE TABLE IF NOT EXISTS grids.v2_transfers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner text NOT NULL,
      subject jsonb NOT NULL,
      actor_id text,
      actor_user_id uuid,
      request_key uuid NOT NULL,
      kind text NOT NULL CHECK (kind IN ('export','import')),
      source_base_id uuid,
      target_base_id uuid,
      name text NOT NULL,
      file_name text NOT NULL,
      max_bytes bigint NOT NULL CHECK (max_bytes > 0),
      expected_bytes bigint,
      bytes bigint NOT NULL DEFAULT 0,
      input_chunks integer NOT NULL DEFAULT 0,
      output_chunks integer NOT NULL DEFAULT 0,
      status text NOT NULL CHECK (status IN ('uploading','queued','running','ready','failed','cancelled','expired')),
      stage text NOT NULL DEFAULT 'upload' CHECK (stage IN ('upload','snapshot','validate','install','publish','done')),
      attempt integer NOT NULL DEFAULT 1,
      recoveries integer NOT NULL DEFAULT 0,
      reserved_bytes bigint NOT NULL DEFAULT 0,
      dispatched_at timestamptz,
      queue_failed_at timestamptz,
      checks jsonb NOT NULL DEFAULT '[]',
      error text,
      candidate text,
      run_token uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      UNIQUE(owner,request_key)
    )
  `.simple();
  // The import core can deploy first. Older intents have no recoverable actor UID;
  // preserve their known user identity rather than inventing an actor from their owner.
  await addColumns(db, "grids.v2_transfers", {
    actor_id: "text",
    recoveries: "integer NOT NULL DEFAULT 0",
    reserved_bytes: "bigint NOT NULL DEFAULT 0",
    dispatched_at: "timestamptz",
    queue_failed_at: "timestamptz",
  });
  await db`INSERT INTO grids.v2_transfer_owners(owner) SELECT DISTINCT owner FROM grids.v2_transfers
    ON CONFLICT(owner) DO NOTHING`;
  await createIndexes(db, "grids.v2_transfer_owners", [{ name: "v2_transfer_owners_fair", definition: "(last_served_at,owner)" }]);
  await db`
    CREATE TABLE IF NOT EXISTS grids.v2_transfer_chunks (
      transfer_id uuid NOT NULL REFERENCES grids.v2_transfers(id) ON DELETE CASCADE,
      side text NOT NULL CHECK (side IN ('input','output')),
      part integer NOT NULL CHECK (part >= 0),
      body bytea NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 1048576),
      PRIMARY KEY(transfer_id,side,part)
    )
  `.simple();
  // The core retained input even after publication. Count those bytes until expiry;
  // imports published by the new worker have no input chunks and stay unreserved.
  await db`UPDATE grids.v2_transfers t SET reserved_bytes=greatest(1048576,
      CASE WHEN kind='export' AND status<>'ready' THEN max_bytes
        WHEN kind='export' THEN bytes ELSE expected_bytes END)
    WHERE reserved_bytes=0 AND expires_at>now() AND status<>'expired'
      AND (kind='export' OR status<>'ready' OR EXISTS (
        SELECT 1 FROM grids.v2_transfer_chunks c WHERE c.transfer_id=t.id AND c.side='input'))`;
  await createIndexes(db, "grids.v2_transfers", [
    { name: "v2_transfers_pending", definition: "(updated_at,id) WHERE status IN ('queued','running')" },
    { name: "v2_transfers_owner", definition: "(owner,created_at DESC,id DESC)" },
    { name: "v2_transfers_expiry", definition: "(expires_at,id) WHERE status <> 'expired'" },
    { name: "v2_transfers_owner_pending", definition: "(owner,created_at,id) WHERE status IN ('uploading','queued','running')" },
    {
      name: "v2_transfers_owner_budget",
      definition: "(owner,expires_at) INCLUDE (status,reserved_bytes) WHERE reserved_bytes>0 AND status<>'expired'",
    },
    { name: "v2_transfers_source", definition: "(source_base_id,id) WHERE kind = 'export'" },
    {
      name: "v2_transfers_private_target",
      definition: "(target_base_id,expires_at) WHERE kind = 'import' AND status IN ('uploading','queued','running','failed','cancelled')",
    },
    { name: "v2_transfers_owner_pending", definition: "(owner,created_at,id) WHERE status IN ('uploading','queued','running')" },
  ]);
}
