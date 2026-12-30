import { sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import { publishMessageReceived } from "../app-events";
import { isAllMailFolder, isTrashOrJunkFolder } from "./follow-up-scope";

const log = logger("mail:received-event");

type SqlFragment = Bun.SQL.Query<unknown>;

// A copy in All Mail waits for the copy in another folder; Trash and Junk receive nothing.
const isReceivingFolder = (folderId: SqlFragment): SqlFragment =>
  sql`NOT ${isAllMailFolder(folderId)} AND NOT ${isTrashOrJunkFolder(folderId)}`;

/**
 * Whether the mailbox has received this message: its first copy outside All Mail arrived in a folder
 * other than Trash and Junk. References keep every copy a message ever had, so this also holds for
 * a message that was moved, and for one from before the event existed. A message that owes no event
 * is not always a received one: the provider may have put it into Trash or Junk, or it was imported
 * into All Mail alone. Mail that still owes its event was not received yet; ask that separately.
 */
const wasReceived = (messageId: SqlFragment): SqlFragment => sql`(
  SELECT NOT ${isTrashOrJunkFolder(sql`copy.folder_id`)}
  FROM mail.remote_message_refs copy
  WHERE copy.message_id = ${messageId} AND NOT ${isAllMailFolder(sql`copy.folder_id`)}
  ORDER BY copy.first_seen_at, copy.id
  LIMIT 1
) IS TRUE`;

/** Whether a message has or had a copy outside All Mail. */
const wasFiled = (messageId: SqlFragment): SqlFragment => sql`EXISTS (
  SELECT 1 FROM mail.remote_message_refs copy WHERE copy.message_id = ${messageId} AND NOT ${isAllMailFolder(sql`copy.folder_id`)}
)`;

/**
 * Whether two messages owe an event once they become one, asked before their copies do. As in
 * `dropReceivedEventForCopy`, a copy that started none, such as one in Trash, takes the event that
 * a message in All Mail still waits with.
 */
export const oweReceivedEventTogether = (one: SqlFragment, other: SqlFragment): SqlFragment => sql`(
  (${one}.receipt_pending OR NOT ${wasReceived(sql`${one}.id`)})
  AND (${other}.receipt_pending OR NOT ${wasReceived(sql`${other}.id`)})
  AND (
    (${one}.receipt_pending AND (${wasFiled(sql`${one}.id`)} OR NOT ${wasFiled(sql`${other}.id`)}))
    OR (${other}.receipt_pending AND (${wasFiled(sql`${other}.id`)} OR NOT ${wasFiled(sql`${one}.id`)}))
  )
)`;

/** Whether the mailbox received the same source as another message. Two JMAP messages stay two. */
const wasReceivedAsAnotherMessage = () => sql`EXISTS (
  SELECT 1 FROM mail.message_contents known
  WHERE known.mailbox_id = m.mailbox_id AND known.source_hash = m.source_hash AND known.id <> m.id
    AND known.hydration_status = 'complete' AND NOT known.receipt_pending AND ${wasReceived(sql`known.id`)}
    AND NOT EXISTS (SELECT 1 FROM mail.remote_message_refs jmap WHERE jmap.message_id IN (m.id, known.id) AND jmap.remote_id IS NOT NULL)
)`;

/**
 * Publishes the `message.received` event a message still owes (`receipt_pending`), in the caller's
 * transaction and at most once. A message only in All Mail keeps it for its first copy in another
 * folder. `arrivedCopyId`: only the copy that just arrived can start it. `withText`: the message
 * arrives together with its text, which shows whether the mailbox already received the same source
 * as another message. It then starts none.
 *
 * The event names the message's conversation, and every caller stores that first. A message without
 * one, which only damaged data can have, is stored all the same and keeps owing its event: its next
 * copy gives it a conversation and starts the event then.
 */
export const publishOwedReceivedEvent = async (
  db: typeof sql,
  messageId: string,
  { arrivedCopyId = null, withText = false }: { arrivedCopyId?: string | null; withText?: boolean } = {},
): Promise<void> => {
  const [owed] = await db<{ mailbox_id: string; receipt_id: string; known: boolean; without_conversation: boolean }[]>`
    UPDATE mail.message_contents m
    SET receipt_pending = NOT EXISTS (SELECT 1 FROM mail.conversation_messages link WHERE link.message_id = m.id)
    FROM (
      SELECT ref.id
      FROM mail.remote_message_refs ref
      JOIN mail.message_placements placement ON placement.remote_message_ref_id = ref.id AND placement.deleted_at IS NULL
      WHERE ref.message_id = ${messageId}::uuid AND ref.stale_at IS NULL AND ${isReceivingFolder(sql`ref.folder_id`)}
        AND (${arrivedCopyId}::uuid IS NULL OR ref.id = ${arrivedCopyId}::uuid)
      ORDER BY ref.first_seen_at, ref.id
      LIMIT 1
    ) receipt
    WHERE m.id = ${messageId}::uuid AND m.receipt_pending
    RETURNING m.mailbox_id, receipt.id AS receipt_id, ${withText ? wasReceivedAsAnotherMessage() : sql`false`} AS known,
      m.receipt_pending AS without_conversation
  `;
  if (!owed) return;
  if (owed.without_conversation) {
    log.warn("A new message has no conversation, so its event waits", { messageId });
    return;
  }
  if (!owed.known) await publishMessageReceived(db, messageId, owed.mailbox_id, owed.receipt_id);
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
 * message in All Mail still waited with. It leaves the event of a message that arrives in the same
 * transaction and starts it once its text is stored.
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
          AND other.first_seen_at = now() AND ${isReceivingFolder(sql`other.folder_id`)}
      )
  `;
};
