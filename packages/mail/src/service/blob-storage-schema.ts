import type { sql } from "@k2b/cloud";
import { addColumns, createIndexes } from "@k2b/cloud/services/migration-ddl";

// Startup records internal notes at 7. Only explicit bucket activation records 8.
export const OBJECT_STORAGE_VERSION = 8;
export const OBJECT_STORAGE_NAME = "mail_object_storage";

export async function addMailBlobStorage(tx: typeof sql) {
  await addColumns(tx, "mail.message_part_blobs", {
    object_bucket: "text",
    object_id: "uuid",
    object_verified_at: "timestamptz",
    database_copy: "boolean NOT NULL DEFAULT true",
    copy_claim: "uuid",
    copy_after: "timestamptz",
    copy_attempts: "integer NOT NULL DEFAULT 0",
    copy_error: "text",
  });
  await tx`CREATE TABLE IF NOT EXISTS mail.object_transfer (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    id uuid NOT NULL,
    operation text NOT NULL CHECK (operation IN ('copy','verify')),
    state text NOT NULL CHECK (state IN ('running','paused','complete','failed')),
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    stopped_at timestamptz
  )`.simple();
  // A new key enters the queue before any network call. The same transaction
  // that publishes it removes the entry. A lost reply can only leave extra work.
  await tx`CREATE TABLE IF NOT EXISTS mail.object_cleanup (
    object_id uuid PRIMARY KEY,
    bucket_id text NOT NULL,
    upload_id text,
    retired_at timestamptz,
    due_at timestamptz NOT NULL,
    attempts integer NOT NULL DEFAULT 0,
    lease_id uuid,
    last_error text
  )`.simple();
  await createIndexes(tx, "mail.object_cleanup", [{ name: "object_cleanup_due_idx", definition: "(due_at, object_id)" }]);
  await addColumns(tx, "mail.draft_attachment_uploads", {
    object_bucket: "text",
    object_id: "uuid",
    part_bytes: "integer NOT NULL DEFAULT 1048576",
    parts: "jsonb NOT NULL DEFAULT '[]'",
    pending_hash: "text",
  });
  await addColumns(tx, "mail.mailbox_logo_versions", {
    blob_id: "uuid REFERENCES mail.message_part_blobs(id) ON DELETE RESTRICT",
    byte_length: "integer",
    copy_after: "timestamptz",
    copy_claim: "uuid",
    copy_error: "text",
    copy_attempts: "integer NOT NULL DEFAULT 0",
  });
  await tx`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.message_part_blobs'::regclass
        AND conname = 'message_part_blob_location') THEN
      ALTER TABLE mail.message_part_blobs ADD CONSTRAINT message_part_blob_location CHECK (
        (object_id IS NULL AND object_bucket IS NULL AND object_verified_at IS NULL AND (database_copy OR NOT complete))
        OR (object_id IS NOT NULL AND object_bucket IS NOT NULL AND object_verified_at IS NOT NULL AND complete)
      ) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.mailbox_logo_versions'::regclass
        AND conname = 'mailbox_logo_location') THEN
      ALTER TABLE mail.mailbox_logo_versions ALTER COLUMN content DROP NOT NULL,
        ADD CONSTRAINT mailbox_logo_location CHECK (content IS NOT NULL OR
          (blob_id IS NOT NULL AND byte_length IS NOT NULL AND byte_length BETWEEN 1 AND 102400)) NOT VALID;
    END IF;
  END $$`.simple();
}
