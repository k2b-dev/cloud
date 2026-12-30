import { sql } from "@k2b/cloud";
import { publishMessageReceived } from "../app-events";
import { isAllMailFolder, isTrashOrJunkFolder } from "./follow-up-scope";

type SqlFragment = Bun.SQL.Query<unknown>;

// A copy in All Mail waits for the copy in another folder; Trash and Junk receive nothing.
const isReceivingFolder = (folderId: SqlFragment): SqlFragment =>
  sql`NOT ${isAllMailFolder(folderId)} AND NOT ${isTrashOrJunkFolder(folderId)}`;

/**
 * Whether the text of message `m` may still prove that Mail already holds the message. Only a
 * message with the same Message-ID, or for a message without one the same subject, can have the
 * same source. Mail never merges a JMAP message.
 */
const mayBeMergedLater = () => sql`(
  m.hydration_status <> 'complete'
  AND NOT (m.hydration_status = 'failed' AND m.hydration_attempt >= 5)
  AND NOT EXISTS (SELECT 1 FROM mail.remote_message_refs jmap WHERE jmap.message_id = m.id AND jmap.remote_id IS NOT NULL)
  AND CASE
    WHEN m.message_id IS NOT NULL THEN EXISTS (
      SELECT 1 FROM mail.message_contents twin
      WHERE twin.mailbox_id = m.mailbox_id AND twin.message_id IS NOT NULL AND lower(twin.message_id) = lower(m.message_id) AND twin.id <> m.id
    )
    WHEN m.normalized_subject <> '' THEN EXISTS (
      SELECT 1 FROM mail.message_contents twin
      WHERE twin.mailbox_id = m.mailbox_id AND twin.normalized_subject <> '' AND twin.normalized_subject = m.normalized_subject
        AND twin.message_id IS NULL AND twin.id <> m.id
    )
    ELSE true
  END
)`;

/**
 * Publishes the `message.received` event a message still owes (`receipt_pending`), in the caller's
 * transaction and at most once. The event waits while the message is only in All Mail, and while
 * its text is missing and may prove it a copy of a message Mail already holds: the copy is merged
 * away then, and an event must not name a message that is gone. Storing the text, and giving it
 * up, therefore call this too.
 */
export const publishOwedReceivedEvent = async (db: typeof sql, messageId: string): Promise<void> => {
  const [owed] = await db<{ mailbox_id: string; receipt_id: string }[]>`
    UPDATE mail.message_contents m
    SET receipt_pending = false
    FROM (
      SELECT ref.id
      FROM mail.remote_message_refs ref
      JOIN mail.message_placements placement ON placement.remote_message_ref_id = ref.id AND placement.deleted_at IS NULL
      WHERE ref.message_id = ${messageId}::uuid AND ref.stale_at IS NULL AND ${isReceivingFolder(sql`ref.folder_id`)}
      ORDER BY ref.first_seen_at, ref.id
      LIMIT 1
    ) receipt
    WHERE m.id = ${messageId}::uuid AND m.receipt_pending AND NOT ${mayBeMergedLater()}
    RETURNING m.mailbox_id, receipt.id AS receipt_id
  `;
  if (owed) await publishMessageReceived(db, messageId, owed.mailbox_id, owed.receipt_id);
};

/** A new incoming message owes its event, unless the provider delivered it to Trash or Junk. */
export const oweReceivedEvent = async (db: typeof sql, messageId: string, folderId: string): Promise<void> => {
  await db`
    UPDATE mail.message_contents SET receipt_pending = true
    WHERE id = ${messageId}::uuid AND NOT ${isTrashOrJunkFolder(sql`${folderId}::uuid`)}
  `;
};

/**
 * A copy that starts no event, such as one from older mail or one in Trash, also takes the event a
 * message in All Mail still waited with. It leaves the event of a message that already has a copy
 * in another folder.
 */
export const dropReceivedEventForCopy = async (
  db: typeof sql,
  params: { messageId: string; folderId: string; remoteRefId: string; captureWorkflowTriggers: boolean },
): Promise<void> => {
  await db`
    UPDATE mail.message_contents
    SET receipt_pending = false
    WHERE id = ${params.messageId}::uuid AND receipt_pending
      AND NOT ${isAllMailFolder(sql`${params.folderId}::uuid`)}
      AND (NOT ${params.captureWorkflowTriggers}::boolean OR ${isTrashOrJunkFolder(sql`${params.folderId}::uuid`)})
      AND NOT EXISTS (
        SELECT 1 FROM mail.remote_message_refs other
        WHERE other.message_id = ${params.messageId}::uuid AND other.id <> ${params.remoteRefId}::uuid
          AND ${isReceivingFolder(sql`other.folder_id`)}
      )
  `;
};
