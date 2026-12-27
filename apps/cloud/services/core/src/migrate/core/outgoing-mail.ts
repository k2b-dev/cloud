import { sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import { type ConcurrentIndex, type ConcurrentIndexOutcome, ensureConcurrentIndexes } from "@k2b/cloud/services/concurrent-index";
import { addColumns, replaceTrigger } from "@k2b/cloud/services/migration-ddl";
import { ensureSchema } from "@k2b/cloud/services/postgres";
import { decryptValue } from "@k2b/cloud/services/settings/crypto";
import type { SQL } from "bun";
import { ACCESS_MAIL_SOURCES } from "./outgoing-mail-access";

const log = logger("core:outgoing-mail");

/**
 * The send log can hold millions of rows. Even when the index exists, CREATE INDEX waits for the lock
 * that a running concurrent build holds on the table, and new mail would queue behind it, so the
 * catalog is checked first.
 */
const ensureMessagesIndex = async (tx: SQL, name: string, definition: string): Promise<void> => {
  const [index] = await tx<{ present: boolean }[]>`SELECT to_regclass(${`outgoing_mail.${name}`}) IS NOT NULL AS present`;
  if (!index?.present) await tx.unsafe(`CREATE INDEX IF NOT EXISTS ${name} ON outgoing_mail.messages ${definition}`).simple();
};

export const migrate = async (db: SQL = sql): Promise<void> => {
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.outgoing_mail.migrations', 0))`;
    await ensureSchema(tx, "outgoing_mail");
    await tx`CREATE TABLE IF NOT EXISTS outgoing_mail.profiles (
      id UUID PRIMARY KEY, key TEXT NOT NULL UNIQUE CHECK(key ~ '^[a-z0-9][a-z0-9-]{0,62}$'), name TEXT NOT NULL,
      from_address TEXT NOT NULL, from_name TEXT, smtp_host TEXT NOT NULL,
      smtp_port INTEGER NOT NULL CHECK(smtp_port BETWEEN 1 AND 65535), smtp_secure BOOLEAN NOT NULL,
      smtp_user TEXT, smtp_password_encrypted TEXT,
      pace_per_minute INTEGER NOT NULL DEFAULT 60 CHECK(pace_per_minute BETWEEN 1 AND 6000),
      daily_recipient_limit INTEGER CHECK(daily_recipient_limit >= 1),
      max_attachment_bytes INTEGER NOT NULL DEFAULT 15728640 CHECK(max_attachment_bytes BETWEEN 1 AND 26214400),
      next_bulk_slot_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_default BOOLEAN NOT NULL DEFAULT false,
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_by TEXT
    )`.simple();
    await tx`CREATE UNIQUE INDEX IF NOT EXISTS outgoing_mail_one_default ON outgoing_mail.profiles(is_default) WHERE is_default`.simple();
    await tx`CREATE TABLE IF NOT EXISTS outgoing_mail.app_access (
      app_id TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('default','selected')),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_by TEXT
    )`.simple();
    await tx`CREATE TABLE IF NOT EXISTS outgoing_mail.app_profiles (
      app_id TEXT NOT NULL, profile_id UUID NOT NULL REFERENCES outgoing_mail.profiles(id) ON DELETE CASCADE,
      PRIMARY KEY(app_id, profile_id)
    )`.simple();
    await tx`CREATE TABLE IF NOT EXISTS outgoing_mail.messages (
      id UUID PRIMARY KEY, app_id TEXT NOT NULL,
      profile_id UUID REFERENCES outgoing_mail.profiles(id) ON DELETE SET NULL, profile_key TEXT NOT NULL,
      batch_id UUID, lane TEXT NOT NULL CHECK(lane IN ('immediate','bulk')), idempotency_key TEXT,
      ref_scope TEXT, ref_id TEXT, to_addresses TEXT[] NOT NULL, recipient_count INTEGER NOT NULL,
      subject TEXT NOT NULL, text_body TEXT, html_body TEXT, headers JSONB,
      from_name TEXT, reply_to TEXT, message_id_header TEXT NOT NULL UNIQUE,
      attachments JSONB NOT NULL DEFAULT '[]', attachment_refs JSONB,
      status TEXT NOT NULL CHECK(status IN ('queued','sending','sent','failed','bounced','cancelled')),
      error_code TEXT, error_message TEXT, smtp_response TEXT, failures JSONB NOT NULL DEFAULT '[]',
      attempt_count INTEGER NOT NULL DEFAULT 0, next_attempt_at TIMESTAMPTZ, deadline_at TIMESTAMPTZ NOT NULL,
      actor_type TEXT, actor_id TEXT, actor_name TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ, bounced_at TIMESTAMPTZ,
      content_purged_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(app_id, idempotency_key)
    )`.simple();
    await ensureMessagesIndex(tx, "outgoing_mail_messages_ref", "(app_id, ref_scope, ref_id)");
    await ensureMessagesIndex(tx, "outgoing_mail_messages_due", "(status, lane, profile_id, next_attempt_at)");
    await ensureMessagesIndex(tx, "outgoing_mail_messages_quota", "(app_id, profile_id, created_at)");
    await ensureMessagesIndex(tx, "outgoing_mail_messages_log", "(app_id, created_at DESC, id)");
    await ensureMessagesIndex(tx, "outgoing_mail_messages_created", "(created_at, id)");
    const [existing] = await tx<{ count: number }[]>`SELECT count(*)::int AS count FROM outgoing_mail.profiles`;
    if (existing!.count) return;
    const rows = await tx<{ key: string; value: string }[]>`SELECT key, value FROM settings.entries WHERE key LIKE 'mail.noreply.%'`;
    const stored = new Map(rows.map((row) => [row.key, row.value]));
    const read = async (key: string) => {
      const value = stored.get(`mail.noreply.${key}`);
      if (value === undefined) return undefined;
      try {
        return await decryptValue(value);
      } catch {
        console.warn(`[setup] outgoing-mail: ignored undecryptable legacy setting mail.noreply.${key}`);
        return undefined;
      }
    };
    const host = await read("smtp_host");
    if (typeof host !== "string" || !host.trim()) return;
    // Like the former number setting, accept numeric strings; anything outside 1-65535 falls back to its default.
    const storedPort = Number((await read("smtp_port")) ?? 587);
    const port = Number.isInteger(storedPort) && storedPort >= 1 && storedPort <= 65535 ? storedPort : 587;
    const from = await read("from");
    const user = await read("user");
    const decryptedPassword = await read("password");
    if (decryptedPassword !== undefined && typeof decryptedPassword !== "string")
      console.warn("[setup] outgoing-mail: ignored invalid legacy setting mail.noreply.password");
    // Both stores use encryptValue/decryptValue: copy the authenticated ciphertext, never plaintext.
    const password = typeof decryptedPassword === "string" ? (stored.get("mail.noreply.password") ?? null) : null;
    await tx`INSERT INTO outgoing_mail.profiles(id, key, name, from_address, smtp_host, smtp_port, smtp_secure, smtp_user, smtp_password_encrypted, is_default)
      VALUES (${crypto.randomUUID()}::uuid, 'noreply', 'No-reply', ${typeof from === "string" ? from : ""}, ${host}, ${port}, ${port === 465}, ${typeof user === "string" && user ? user : null}, ${password}, true)`;
  });
  // Additive, repeatable step: also runs when the original profile import returns early.
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.outgoing_mail.migrations', 0))`;
    await ensureMessagesIndex(tx, "outgoing_mail_messages_batch", "(batch_id) WHERE batch_id IS NOT NULL");
    await ensureMessagesIndex(
      tx,
      "outgoing_mail_messages_bulk_due",
      "(profile_id, (COALESCE(next_attempt_at, created_at)), id) WHERE status = 'queued' AND lane = 'bulk'",
    );
    await ensureMessagesIndex(tx, "outgoing_mail_messages_bulk_deadline", "(deadline_at) WHERE status = 'queued' AND lane = 'bulk'");
  });
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.outgoing_mail.migrations', 0))`;
    await tx`ALTER TABLE outgoing_mail.profiles
      ADD COLUMN IF NOT EXISTS imap_host TEXT,
      ADD COLUMN IF NOT EXISTS imap_port INTEGER CHECK(imap_port BETWEEN 1 AND 65535),
      ADD COLUMN IF NOT EXISTS imap_secure BOOLEAN,
      ADD COLUMN IF NOT EXISTS imap_user TEXT,
      ADD COLUMN IF NOT EXISTS imap_password_encrypted TEXT,
      ADD COLUMN IF NOT EXISTS imap_folder TEXT,
      ADD COLUMN IF NOT EXISTS imap_uid_validity BIGINT,
      ADD COLUMN IF NOT EXISTS imap_last_uid BIGINT,
      ADD COLUMN IF NOT EXISTS imap_checked_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS imap_error TEXT`.simple();
  });
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.outgoing_mail.migrations', 0))`;
    await tx`CREATE EXTENSION IF NOT EXISTS pg_trgm`.simple();
    await tx`CREATE TABLE IF NOT EXISTS outgoing_mail.app_log_access (
      app_id TEXT NOT NULL, source_app_id TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_by TEXT,
      PRIMARY KEY(app_id, source_app_id), CHECK(app_id <> source_app_id), CHECK(source_app_id <> 'core')
    )`.simple();
    await tx`ALTER TABLE outgoing_mail.app_log_access
      ADD COLUMN IF NOT EXISTS level TEXT NOT NULL DEFAULT 'metadata' CHECK(level IN ('metadata', 'content'))`.simple();
    await tx`CREATE OR REPLACE FUNCTION outgoing_mail.search_text(subject pg_catalog.text, addresses pg_catalog.text[])
      RETURNS pg_catalog.text LANGUAGE sql IMMUTABLE PARALLEL SAFE
      AS $$ SELECT pg_catalog.lower(subject OPERATOR(pg_catalog.||) E'\\n' OPERATOR(pg_catalog.||)
        pg_catalog.array_to_string(addresses, E'\\n')) $$`.simple();
    await tx`CREATE OR REPLACE FUNCTION outgoing_mail.lower_addresses(addresses pg_catalog.text[])
      RETURNS pg_catalog.text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE
      AS $$ SELECT ARRAY(SELECT pg_catalog.lower(address) FROM pg_catalog.unnest(addresses) AS address) $$`.simple();
  });
  await addColumns(db, "outgoing_mail.messages", { carries_access: "BOOLEAN NOT NULL DEFAULT false" });
  // The table itself drops the content of a mail that carries access, so every writer that ends a mail does: delivery,
  // cancelling, recovery, and an application of an earlier version, which stores such a mail without the marker.
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.outgoing_mail.migrations', 0))`;
    await tx
      .unsafe(`CREATE OR REPLACE FUNCTION outgoing_mail.protect_access_mail() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'INSERT' AND NOT NEW.carries_access AND NEW.app_id = 'core'
        AND NEW.idempotency_key ~ '^notification-delivery:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
        NEW.carries_access := EXISTS (
          SELECT 1 FROM notifications.deliveries d JOIN notifications.events e ON e.id = d.event_id
          WHERE d.id = split_part(NEW.idempotency_key, ':', 2)::uuid
            AND e.definition_id IN (${ACCESS_MAIL_SOURCES.map((id) => `'${id}'`).join(", ")})
        );
      END IF;
      IF NEW.carries_access AND NEW.status NOT IN ('queued', 'sending') THEN
        NEW.text_body := NULL;
        NEW.html_body := NULL;
        NEW.headers := NULL;
        NEW.content_purged_at := COALESCE(NEW.content_purged_at, now());
      END IF;
      RETURN NEW;
    END
    $$`)
      .simple();
  });
  await replaceTrigger(
    db,
    "outgoing_mail.messages",
    "outgoing_mail_messages_protect_access",
    "CREATE TRIGGER outgoing_mail_messages_protect_access BEFORE INSERT OR UPDATE OF status, carries_access ON outgoing_mail.messages FOR EACH ROW EXECUTE FUNCTION outgoing_mail.protect_access_mail()",
  );
};

/** Send-log search indexes on recipients and subjects. */
const searchIndexes: ConcurrentIndex[] = [
  {
    name: "outgoing_mail_messages_search",
    table: "outgoing_mail.messages",
    definition: "USING gin (outgoing_mail.search_text(subject, to_addresses) gin_trgm_ops)",
  },
  {
    name: "outgoing_mail_messages_recipients",
    table: "outgoing_mail.messages",
    definition: "USING gin (outgoing_mail.lower_addresses(to_addresses))",
  },
];

/**
 * Builds the send-log search indexes after Core's setup, without blocking new mail or Core's start;
 * searches run without them until they are valid (`ensureConcurrentIndexes`: one build per table across
 * replicas, interrupted builds replaced, never throws).
 */
export const buildSearchIndexes = (db: SQL = sql): Promise<ConcurrentIndexOutcome> =>
  ensureConcurrentIndexes(searchIndexes, { db, log, purpose: "send log search" });
