import { sql } from "@k2b/cloud";
import { err, fail, ok } from "@k2b/stdlib";

type SqlFragment = Bun.SQL.Query<unknown>;

const hasText = (message: SqlFragment): SqlFragment => sql`(${message}.plain_text IS NOT NULL OR ${message}.sanitized_html IS NOT NULL)`;

/** Mail wrote this message itself. It has its text and its files from the start, also while nobody received it yet. */
const isOwnOutgoing = (message: SqlFragment): SqlFragment =>
  sql`EXISTS (SELECT 1 FROM mail.outbox_submissions own WHERE own.message_id = ${message}.id)`;

/**
 * Whether the text of a received message is stored. A large message has its text before its
 * attachments, and keeps it while they load or after they failed. Such a message counts like a
 * complete one for everything that needs only its text. `message` is an alias of `mail.message_contents`.
 *
 * An outgoing message is left out until Mail has loaded its copy from the server: a reply that waits
 * for its send time has a text as well, and only the state of its outbox entry says whether it counts.
 */
export const isMessageTextStored = (message: SqlFragment): SqlFragment => sql`(
  ${message}.hydration_status = 'complete' OR (${hasText(message)} AND NOT ${isOwnOutgoing(message)})
)`;

/** Whether the text of a large message can still come before its attachments. */
export const awaitsFirstText = (message: SqlFragment): SqlFragment => sql`(
  ${message}.hydration_status <> 'complete' AND NOT ${hasText(message)} AND NOT ${isOwnOutgoing(message)}
)`;

/**
 * Whether Mail has the content of every attachment of a message. That does not need its original: an
 * outgoing message has the files of its draft, and a message whose original is loaded again keeps
 * its files meanwhile. Without a text, the attachments of a message are not known yet.
 */
export const areAttachmentsStored = (message: SqlFragment): SqlFragment => sql`(
  ${message}.hydration_status = 'complete' OR (
    (${hasText(message)} OR ${isOwnOutgoing(message)}) AND NOT EXISTS (
      SELECT 1 FROM mail.attachments pending
      JOIN mail.message_part_blobs pending_blob ON pending_blob.id = pending.blob_id
      WHERE pending.message_id = ${message}.id AND NOT pending_blob.complete
    )
  )
)`;

/** What a reader learns about the attachments of a message whose text is stored. */
export type MessageAttachmentsState = "complete" | "loading" | "failed" | "too_large";

/**
 * The state of the attachments: `complete` when Mail has them (`areAttachmentsStored`); `loading`
 * until then, including a failed attempt that Mail repeats by itself; `failed` when only a person can
 * start the next attempt; `too_large` when Mail never loads them.
 */
export const messageAttachmentsState = (message: {
  attachmentsStored: boolean;
  hydrationStatus: string;
  hydrationAttempt: number;
  hydrationErrorCode: string | null;
}): MessageAttachmentsState => {
  if (message.attachmentsStored) return "complete";
  if (message.hydrationStatus !== "failed" || message.hydrationAttempt < MAX_HYDRATION_ATTEMPTS) return "loading";
  return message.hydrationErrorCode === "MESSAGE_TOO_LARGE" ? "too_large" : "failed";
};

/**
 * Why the attachments of a message cannot be opened, copied or exported yet. The stable codes let the
 * API, the CLI and agents tell a file that still loads from one that does not exist.
 */
export const attachmentsNotLoaded = (state: Exclude<MessageAttachmentsState, "complete">) =>
  fail(
    {
      loading: {
        code: "ATTACHMENTS_LOADING" as const,
        status: 409 as const,
        message: "The attachments of this message are still loading. Try again in a moment.",
      },
      failed: {
        code: "ATTACHMENTS_LOAD_FAILED" as const,
        status: 409 as const,
        message: "The attachments of this message could not be loaded. Load them again in Mail, then retry.",
      },
      too_large: {
        code: "ATTACHMENTS_TOO_LARGE" as const,
        status: 409 as const,
        message: "The attachments of this message are too large for Mail to load. Only its text is available.",
      },
    }[state],
  );

/**
 * Refuses work that needs every attachment of a message, such as a forward, until Mail has them. A
 * message of another mailbox is not found.
 */
export const requireLoadedAttachments = async (
  { mailboxId, messageId }: { mailboxId: string; messageId: string },
  db: typeof sql = sql,
) => {
  const [message] = await db<
    { attachments_stored: boolean; hydration_status: string; hydration_attempt: number; hydration_error_code: string | null }[]
  >`
    SELECT ${areAttachmentsStored(sql`message`)} AS attachments_stored, message.hydration_status, message.hydration_attempt,
      message.hydration_error_code
    FROM mail.message_contents message
    WHERE message.id = ${messageId}::uuid AND message.mailbox_id = ${mailboxId}::uuid
  `;
  if (!message) return fail(err.notFound("Mail message"));
  const state = messageAttachmentsState({
    attachmentsStored: message.attachments_stored,
    hydrationStatus: message.hydration_status,
    hydrationAttempt: message.hydration_attempt,
    hydrationErrorCode: message.hydration_error_code,
  });
  return state === "complete" ? ok() : attachmentsNotLoaded(state);
};

/** Hydration stops retrying at this attempt count; a permanent failure jumps to it. */
export const MAX_HYDRATION_ATTEMPTS = 5;

/** The status that readers see: a message with its text reads as `body` until it is complete. */
export const readableHydrationStatus = (message: { hydrationStatus: string; textStored: boolean }): string =>
  message.textStored && message.hydrationStatus !== "complete" ? "body" : message.hydrationStatus;
