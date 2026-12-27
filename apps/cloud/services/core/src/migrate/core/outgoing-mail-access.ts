import { sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import { toPgTextArray, toPgUuidArray } from "@k2b/cloud/services/postgres";
import type { SQL } from "bun";

const log = logger("core:outgoing-mail");

/**
 * The notifications whose mail carried access before a sender declared it. Mail that is stored from now on has the
 * sender's declaration, so a new notification does not belong here.
 */
export const ACCESS_MAIL_SOURCES = [
  "core.magicLink",
  "core.loginLink",
  "core.passwordReset",
  "core.freeIpaWelcome",
  "accounts.loginLink",
  "accounts.freeIpaWelcome",
] as const;

const RECEIPT = "outgoing-mail-access-v1";
const BATCH = 1_000;

/**
 * Marks the stored mail that carries access, once per installation. The table's trigger then removes the content of
 * finished mail at once and of waiting mail when it is sent or given up; the log entries stay. Runs after the trigger
 * exists, which marks every later mail itself.
 */
export const migrate = async (db: SQL = sql): Promise<void> => {
  const [receipt] = await db`SELECT 1 FROM settings.migrations WHERE name = ${RECEIPT}`;
  if (receipt) return;
  const stored = await db<{ id: string; readable: boolean }[]>`
    SELECT m.id, m.content_purged_at IS NULL AS readable
    FROM notifications.events e
    JOIN notifications.deliveries d ON d.event_id = e.id AND d.channel = 'email'
    JOIN outgoing_mail.messages m ON m.app_id = 'core' AND m.idempotency_key = 'notification-delivery:' || d.id::text
    WHERE e.definition_id = ANY(${toPgTextArray([...ACCESS_MAIL_SOURCES])}::text[]) AND NOT m.carries_access`;
  log.info("Removing the content of stored mail that carries access", {
    mails: stored.length,
    withContent: stored.filter((mail) => mail.readable).length,
  });
  for (let start = 0; start < stored.length; start += BATCH) {
    const ids = stored.slice(start, start + BATCH).map((mail) => mail.id);
    await db`UPDATE outgoing_mail.messages SET carries_access = true, updated_at = now()
      WHERE id = ANY(${toPgUuidArray(ids)}::uuid[]) AND NOT carries_access`;
  }
  await db`INSERT INTO settings.migrations(name) VALUES (${RECEIPT}) ON CONFLICT DO NOTHING`;
};
