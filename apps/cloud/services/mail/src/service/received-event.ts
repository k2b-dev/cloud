import { sql } from "@k2b/cloud";
import { toPgUuidArray } from "@k2b/cloud/services/postgres";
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

/** Mail already received this message, recognized by its source, in another conversation. */
export const dropReceivedEventOfKnownSource = async (db: typeof sql, messageId: string): Promise<void> => {
  await db`
    UPDATE mail.message_contents message SET receipt_pending = false
    WHERE message.id = ${messageId}::uuid AND message.receipt_pending AND EXISTS (
      SELECT 1 FROM mail.message_contents known
      WHERE known.mailbox_id = message.mailbox_id AND known.source_hash = message.source_hash AND known.id <> message.id
        AND known.hydration_status = 'complete' AND NOT known.receipt_pending
    )
  `;
};

/** The copies in this folder, of these messages, whose event waits for the text; see `publishOwedReceivedEvent`. */
export const copiesWithWaitingEvent = async (db: typeof sql, folderId: string, messageIds: string[]): Promise<string[]> => {
  const refs = await db<{ id: string }[]>`
    SELECT ref.id
    FROM mail.remote_message_refs ref
    JOIN mail.message_contents m ON m.id = ref.message_id
    WHERE ref.message_id = ANY(${toPgUuidArray(messageIds)}::uuid[]) AND ref.folder_id = ${folderId}::uuid AND ref.stale_at IS NULL
      AND m.receipt_pending AND ${isReceivingFolder(sql`ref.folder_id`)} AND ${mayBeMergedLater()}
  `;
  return refs.map((ref) => ref.id);
};

/** Which of these copies still wait. The others have their text, were given up, or are gone. */
export const stillWaitingCopies = async (db: typeof sql, remoteRefIds: string[]): Promise<Set<string>> => {
  const refs = await db<{ id: string }[]>`
    SELECT ref.id
    FROM mail.remote_message_refs ref
    JOIN mail.message_contents m ON m.id = ref.message_id
    WHERE ref.id = ANY(${toPgUuidArray(remoteRefIds)}::uuid[]) AND m.receipt_pending AND ${mayBeMergedLater()}
  `;
  return new Set(refs.map((ref) => ref.id));
};

const SETTLED_EVENTS_PER_BATCH = 100;

/**
 * Starts the events that `copiesWithWaitingEvent` found waiting and whose text is settled by now,
 * and returns the copies to look at again. Storing a text already starts its event, except in a
 * Mail process of a release before this rule, which runs beside this one during an update or alone
 * after a rollback. A copy keeps its ID when such a process merges its message into another one.
 */
export const settleWaitingEvents = async (db: typeof sql, remoteRefIds: string[]): Promise<string[]> => {
  const waiting = await stillWaitingCopies(db, remoteRefIds);
  const settled = new Set(remoteRefIds.filter((id) => !waiting.has(id)).slice(0, SETTLED_EVENTS_PER_BATCH));
  if (settled.size > 0) {
    const messages = await db<{ message_id: string }[]>`
      SELECT DISTINCT message_id FROM mail.remote_message_refs WHERE id = ANY(${toPgUuidArray([...settled])}::uuid[]) ORDER BY message_id
    `;
    for (const { message_id } of messages) {
      await dropReceivedEventOfKnownSource(db, message_id);
      await publishOwedReceivedEvent(db, message_id);
    }
  }
  return remoteRefIds.filter((id) => !settled.has(id));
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
