import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { sql } from "@k2b/cloud";
import { logger, toPgTextArray } from "@k2b/cloud/services";
import { toPgUuidArray } from "@k2b/cloud/services/postgres";
import type { Headers } from "@zone-eu/mailsplit";
import type { TransactionSQL } from "bun";
import { type AttachmentStream, MailParser, type MessageText } from "mailparser";
import sanitizeHtml from "sanitize-html";
import { bodyReferencedContentIds } from "../content-ids";
import { newShortId, withShortIdRetry } from "../lib/short-id";
import { enqueueAttachmentExtractionsForMessage, logAttachmentExtractionEnqueueFailure } from "./attachment-extraction";
import { indexMessageAttachments } from "./attachment-file-index";
import { MAIL_STORAGE_UNAVAILABLE, mailWriteBucket } from "./blob-objects";
import { MAX_IMAP_LITERAL_BYTES } from "./connectors";
import { isMailReceivedSinceSend, isTimelineMessage, refreshConversationTimeline } from "./conversation-timeline";
import { deriveConversationWorkState, isAutomaticSubmission } from "./conversation-work-state";
import { databaseErrorFacts } from "./database-errors";
import { allowedEmailInlineStyles } from "./email-inline-style-policy";
import { type MailActivityChange, mailLive } from "./live";
import { assertMailboxTransportFence, type MailboxTransportFence } from "./mailbox-transport-fence";
import { createBlobReadable, pendingAttachmentBlob, type StoredBlob, storeReadableBlob } from "./message-blobs";
import {
  extractMessageProtocolFacts,
  MAX_MESSAGE_HEADER_BYTES,
  parseMessageProtocolFacts,
  readMessageRootHeaders,
} from "./message-protocol";
import { parseMessageReceiptSource, recordMessageReceipt } from "./message-receipts";
import { lockMessageSource } from "./message-source-lock";
import { assessMessageSourceSize } from "./message-source-size";
import { deriveMessageText, MAX_HYDRATION_HTML_LENGTH } from "./message-text-projection";
import { isMessageTextStored, MAX_HYDRATION_ATTEMPTS } from "./message-text-state";
import { estimateHydrationWorkingSet, withProcessingMemory } from "./processing-memory-budget";
import {
  type DecidedReceivedEvent,
  decideReceivedEvent,
  mayStartReceivedEvents,
  mergedReceivedEvent,
  publishDecidedEvent,
  settleReceivedEvent,
  startReceivedEvent,
  startWaitingReceivedEvents,
} from "./received-event";
import { SEARCH_CHUNK_CHARACTERS, splitSearchText } from "./search-chunks";
import { messageLinkDomains } from "./security-evidence";
import { attachmentsMatchPlan, type FirstTextPlan, firstAttachmentSize, isAnnouncedSize, LARGE_MESSAGE_BYTES } from "./text-first";

type HydratedPart = {
  partPath: string;
  contentType: string;
  charset: string | null;
  transferEncoding: string | null;
  disposition: string | null;
  contentId: string | null;
  filename: string | null;
  /** Null while only the text of the message is here. */
  blob: StoredBlob | null;
  sizeBytes: number;
  attachment: boolean;
};

const log = logger("mail:hydration");

/** The source is larger than Mail loads. */
const MESSAGE_TOO_LARGE = "MESSAGE_TOO_LARGE";

// Match the existing 1 MiB blob buffer in UTF-16 code units. A text[] batch uses at most
// 3 MiB UTF-8 (+ quotes/separators); JSON would expand control characters sixfold.
// Each additional batch stays inside the same body transaction, before it becomes complete.
const SEARCH_WRITE_BATCH_CHUNKS = (1024 * 1024) / SEARCH_CHUNK_CHARACTERS;

/**
 * The code of a JMAP body download that its own lease or job stopped. Hydration restores the claim
 * it held, as for a changed mailbox transport, so the stop uses no attempt of the message.
 */
export const JMAP_HYDRATION_INTERRUPTED = "JMAP_HYDRATION_INTERRUPTED";

/** A message whose hydration failed for good; its envelope still decides the work status. */
export const isTerminalHydrationFailure = (message: {
  hydrationStatus: Bun.SQL.Query<unknown>;
  hydrationAttempt: Bun.SQL.Query<unknown>;
}): Bun.SQL.Query<unknown> => sql`(
  ${message.hydrationStatus} = 'failed'
  AND ${message.hydrationAttempt} >= ${MAX_HYDRATION_ATTEMPTS}
)`;

type ClaimedMessage = {
  id: string;
  mailbox_id: string;
  size_bytes: string | number;
  mime_structure: Record<string, unknown> | string;
  resume_hydration_status: "envelope" | "headers" | "body" | "failed";
  resume_hydration_attempt: number;
  resume_hydration_error_code: string | null;
};

type MessageIdentityProjection = {
  id: string;
  conversation_id: string | null;
  override_conversation_id: string | null;
  jmap: boolean;
};

type VerifiedConversationProjection = {
  conversation_id: string;
  mailbox_id: string;
  work_status: "needs_action" | "waiting" | "done";
  snoozed_until: Date | string | null;
  in_reply_to: string | null;
  reference_ids: string[];
  protocol_facts: Record<string, unknown> | string;
  outbound: boolean;
  loaded: boolean;
  is_latest_verified: boolean;
  status_decided: boolean;
  list_only: boolean;
  received_since_send: boolean;
  message_count: number;
};

type VerifiedDuplicateResult = {
  canonicalMessageId: string | null;
  duplicateFound: boolean;
  /** See `storeMessageText`. */
  mayStartEvents?: boolean;
};

const incomingAllowedTags = [
  "a",
  "b",
  "blockquote",
  "br",
  "code",
  "del",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "li",
  "ol",
  "p",
  "pre",
  "s",
  "span",
  "strong",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
] as const;

const incomingAllowedAttributes: Record<string, string[]> = {
  ...Object.fromEntries(incomingAllowedTags.map((tag) => [tag, ["style"]])),
  a: ["href", "title", "target", "rel", "style"],
  blockquote: ["class", "type", "style"],
  div: ["class", "style"],
  img: ["src", "alt", "title", "width", "height", "data-mail-remote-image", "style"],
  // `bgcolor` is how table-based email layouts colour cells and buttons, often alongside white text.
  table: ["cellpadding", "cellspacing", "width", "align", "border", "bgcolor", "style"],
  td: ["width", "align", "valign", "colspan", "rowspan", "bgcolor", "style"],
  th: ["width", "align", "valign", "colspan", "rowspan", "bgcolor", "style"],
  tr: ["align", "valign", "bgcolor", "style"],
};

const MAX_REMOTE_IMAGE_COUNT = 64;
const MAX_REMOTE_IMAGE_URL_BYTES = 128 * 1024;
const MAX_REMOTE_IMAGE_URL_LENGTH = 8_192;

export type SanitizedRemoteImage = {
  id: string;
  position: number;
  sourceUrl: string;
  sourceHost: string;
};

export type SanitizedIncomingMailHtml = {
  html: string;
  remoteImages: SanitizedRemoteImage[];
};

const normalizedRemoteImageUrl = (value: string): URL | null => {
  if (value.length > MAX_REMOTE_IMAGE_URL_LENGTH) return null;
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || !url.hostname) return null;
    url.hash = "";
    return url;
  } catch {
    return null;
  }
};

export const sanitizeIncomingMailHtmlWithRemoteImages = (html: string): SanitizedIncomingMailHtml => {
  const remoteImages: SanitizedRemoteImage[] = [];
  let remoteUrlBytes = 0;
  const sanitized = sanitizeHtml(html, {
    allowedTags: [...incomingAllowedTags],
    allowedAttributes: incomingAllowedAttributes,
    allowedStyles: allowedEmailInlineStyles(incomingAllowedTags),
    allowedClasses: {
      blockquote: ["gmail_quote", "yahoo_quoted"],
      div: ["gmail_quote", "yahoo_quoted", "moz-cite-prefix"],
    },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: ["cid"] },
    allowProtocolRelative: false,
    transformTags: {
      a: (_tagName, attribs) => ({
        tagName: "a",
        attribs: { ...attribs, target: "_blank", rel: "noopener noreferrer nofollow" },
      }),
      img: (_tagName, attribs) => {
        const source = attribs.src;
        const safeAttributes = { ...attribs };
        delete safeAttributes["data-mail-remote-image"];
        if (!source || source.toLowerCase().startsWith("cid:")) return { tagName: "img", attribs: safeAttributes };
        const url = normalizedRemoteImageUrl(source);
        const sourceUrl = url?.toString();
        const sourceBytes = sourceUrl ? Buffer.byteLength(sourceUrl) : 0;
        delete safeAttributes.src;
        if (
          !url ||
          !sourceUrl ||
          remoteImages.length >= MAX_REMOTE_IMAGE_COUNT ||
          remoteUrlBytes + sourceBytes > MAX_REMOTE_IMAGE_URL_BYTES
        ) {
          return { tagName: "img", attribs: safeAttributes };
        }
        const id = randomUUID();
        remoteUrlBytes += sourceBytes;
        remoteImages.push({
          id,
          position: remoteImages.length,
          sourceUrl,
          sourceHost: url.hostname.toLowerCase(),
        });
        return {
          tagName: "img",
          attribs: { ...safeAttributes, "data-mail-remote-image": id },
        };
      },
    },
  });
  return { html: sanitized, remoteImages };
};

export const sanitizeIncomingMailHtml = (html: string): string => sanitizeIncomingMailHtmlWithRemoteImages(html).html;

const selectedHeaders = (headers: Headers | null): Record<string, unknown> => {
  if (!headers) return {};
  const names = [
    "message-id",
    "in-reply-to",
    "references",
    "date",
    "from",
    "reply-to",
    "to",
    "cc",
    "bcc",
    "subject",
    "return-path",
    "auto-submitted",
    "precedence",
    "list-id",
    "list-unsubscribe",
    "list-unsubscribe-post",
    "list-post",
    "list-help",
    "list-archive",
    "x-auto-response-suppress",
    "content-type",
    "importance",
    "priority",
    "x-priority",
    "disposition-notification-to",
    "x-spam-flag",
    "x-spam-status",
    "x-spam-score",
    "authentication-results",
    "arc-authentication-results",
    "received-spf",
  ];
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = headers.getFirst(name);
      return value ? [[name, value]] : [];
    }),
  );
};

const findPartPath = (structure: Record<string, unknown>, contentType: string): string | null => {
  if (typeof structure["type"] === "string" && structure["type"].toLowerCase() === contentType) {
    return typeof structure["part"] === "string" ? structure["part"] : null;
  }
  const children = Array.isArray(structure["childNodes"]) ? structure["childNodes"] : [];
  for (const child of children) {
    if (!child || typeof child !== "object") continue;
    const found = findPartPath(child as Record<string, unknown>, contentType);
    if (found) return found;
  }
  return null;
};

// Postgres text and jsonb cannot hold U+0000, and a lone surrogate has no UTF-8 form. Broken mail
// carries both in bodies, headers and file names, and a write that contains one fails the same way
// on every attempt. Mail drops NUL and replaces each lone surrogate with U+FFFD; the stored source
// keeps the original bytes.
const storableText = (value: string): string => value.replaceAll("\u0000", "").toWellFormed();

const storableValue = <T>(value: T): T => {
  if (typeof value === "string") return storableText(value) as T;
  if (Array.isArray(value)) return value.map(storableValue) as T;
  if (value && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [storableText(key), storableValue(entry)])) as T;
  }
  return value;
};

const optionalStorableText = (value: string | null | undefined): string | null => (value ? storableText(value) : null);

const normalizeErrorCode = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z0-9_]{1,80}$/.test(code) ? code : "MIME_HYDRATION_FAILED";
};

const readableFromText = (value: string): Readable => Readable.from([Buffer.from(value, "utf8")]);

const storeMessageSource = async (messageId: string | undefined, source: Readable, expectedSize?: number | null, signal?: AbortSignal) => {
  // Retain at most the header budget and its terminator. For a small message
  // the same bytes feed the MIME parser and receipt reader after S3 verification.
  const limit = MAX_MESSAGE_HEADER_BYTES + 4;
  let prefix: Buffer | undefined;
  let used = 0;
  async function* capture() {
    for await (const chunk of source) {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      if (!(bytes instanceof Uint8Array)) throw new TypeError("Invalid message source");
      if (used < limit) {
        const take = Math.min(limit - used, bytes.byteLength);
        if (!prefix || prefix.length < used + take) {
          const next = Buffer.allocUnsafe(Math.min(limit, Math.max(used + take, (prefix?.length ?? 4096) * 2)));
          prefix?.copy(next, 0, 0, used);
          prefix = next;
        }
        prefix.set(bytes.subarray(0, take), used);
        used += take;
      }
      yield bytes;
    }
  }
  const input = mailWriteBucket() ? Readable.from(capture(), { highWaterMark: 1 }) : source;
  const blob = await storeReadableBlob(input, undefined, signal);
  const verdict = assessMessageSourceSize(blob.byteLength, expectedSize);
  if (verdict.kind === "advisory_mismatch") {
    log.warn("Mail message source size differs from the advertised RFC822.SIZE", {
      messageId,
      expectedSize: verdict.expectedSize,
      byteLength: verdict.byteLength,
    });
  }
  return { blob, prefix: prefix?.subarray(0, used) };
};

const readReceiptSource = async (blob: StoredBlob): Promise<string | null> => {
  if (blob.byteLength > 2 * 1024 * 1024) return null;
  const source = createBlobReadable(blob);
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of source) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    source.destroy();
  }
};

const claimMessage = async (messageId: string, claimId: string): Promise<ClaimedMessage | "complete" | null> => {
  const [claimed] = await sql<ClaimedMessage[]>`
    WITH candidate AS (
      SELECT id, hydration_status, hydration_attempt, hydration_error_code
      FROM mail.message_contents
      WHERE id = ${messageId}::uuid
        AND hydration_status <> 'complete'
        AND hydration_attempt < ${MAX_HYDRATION_ATTEMPTS}
        AND (
          hydration_status <> 'hydrating'
          OR hydration_claimed_at < now() - interval '15 minutes'
        )
      FOR UPDATE
    )
    UPDATE mail.message_contents message
    SET
      hydration_status = 'hydrating',
      hydration_attempt = message.hydration_attempt + 1,
      hydration_claim_id = ${claimId}::uuid,
      hydration_claimed_at = now(),
      hydration_error_code = NULL
    FROM candidate
    WHERE message.id = candidate.id
    RETURNING
      message.id,
      message.mailbox_id,
      message.size_bytes,
      message.mime_structure,
      CASE WHEN candidate.hydration_status = 'hydrating' THEN 'headers' ELSE candidate.hydration_status END AS resume_hydration_status,
      candidate.hydration_attempt AS resume_hydration_attempt,
      candidate.hydration_error_code AS resume_hydration_error_code
  `;
  if (claimed) return claimed;
  const [current] = await sql<{ hydration_status: string }[]>`
    SELECT hydration_status FROM mail.message_contents WHERE id = ${messageId}::uuid
  `;
  if (!current) return null;
  return current.hydration_status === "complete" ? "complete" : null;
};

const mergeVerifiedDuplicate = async (params: {
  db: typeof sql;
  messageId: string;
  sourceHash: string;
}): Promise<VerifiedDuplicateResult> => {
  const event = mergedReceivedEvent(sql`current_message`, sql`candidate`);
  const canonicalIdentities = await params.db<
    { id: string; waits_in_all_mail: boolean; started: boolean; names_merged: boolean; merged_short_id: string }[]
  >`
    SELECT candidate.id, current_message.short_id AS merged_short_id,
      ${event.waitsInAllMail} AS waits_in_all_mail, ${event.started} AS started, ${event.namesMerged} AS names_merged
    FROM mail.message_contents current_message
    JOIN mail.message_contents candidate
      ON candidate.mailbox_id = current_message.mailbox_id
     AND candidate.id <> current_message.id
     AND candidate.source_hash = ${params.sourceHash}
     AND candidate.hydration_status = 'complete'
    WHERE current_message.id = ${params.messageId}::uuid
      -- Two JMAP Email IDs stay two messages, even with the same source: no merge into or out of a
      -- message with a JMAP reference, a stale one included. The projection below checks again
      -- once the candidates are locked.
      AND NOT EXISTS (
        SELECT 1 FROM mail.remote_message_refs ref
        WHERE ref.message_id IN (current_message.id, candidate.id) AND ref.remote_id IS NOT NULL
      )
    ORDER BY EXISTS (
      SELECT 1 FROM mail.conversation_thread_overrides thread_override WHERE thread_override.message_id = candidate.id
    ) DESC, candidate.created_at, candidate.id
    FOR UPDATE OF candidate
  `;
  if (canonicalIdentities.length === 0) return { canonicalMessageId: null, duplicateFound: false };
  const identityIds = [params.messageId, ...canonicalIdentities.map((candidate) => candidate.id)].sort();
  await params.db`
    SELECT message_id
    FROM mail.conversation_messages
    WHERE message_id IN (SELECT value::uuid FROM jsonb_array_elements_text(${identityIds}::jsonb))
    ORDER BY message_id
    FOR UPDATE
  `;
  await params.db`
    SELECT message_id
    FROM mail.conversation_thread_overrides
    WHERE message_id IN (SELECT value::uuid FROM jsonb_array_elements_text(${identityIds}::jsonb))
    ORDER BY message_id
    FOR UPDATE
  `;
  const projections = await params.db<MessageIdentityProjection[]>`
    SELECT
      message.id,
      link.conversation_id,
      thread_override.conversation_id AS override_conversation_id,
      EXISTS (
        SELECT 1 FROM mail.remote_message_refs ref WHERE ref.message_id = message.id AND ref.remote_id IS NOT NULL
      ) AS jmap
    FROM mail.message_contents message
    LEFT JOIN mail.conversation_messages link ON link.message_id = message.id
    LEFT JOIN mail.conversation_thread_overrides thread_override ON thread_override.message_id = message.id
    WHERE message.id IN (SELECT value::uuid FROM jsonb_array_elements_text(${identityIds}::jsonb))
  `;
  const current = projections.find((projection) => projection.id === params.messageId);
  if (!current) return { canonicalMessageId: null, duplicateFound: true };
  // A JMAP reference that a concurrent writer added before the locks above keeps both messages
  // apart, as a normal hydration. Without one, every candidate stays and the result is as before.
  if (current.jmap) return { canonicalMessageId: null, duplicateFound: false };
  const candidates = canonicalIdentities
    .map((candidate) => projections.find((projection) => projection.id === candidate.id))
    .filter((candidate) => !candidate?.jmap);
  if (candidates.length === 0) return { canonicalMessageId: null, duplicateFound: false };

  const currentConversationId = current.override_conversation_id ?? current.conversation_id;
  const canonical = candidates.find((candidate) => {
    if (!candidate) return false;
    const candidateConversationId = candidate.override_conversation_id ?? candidate.conversation_id;
    return !currentConversationId || !candidateConversationId || currentConversationId === candidateConversationId;
  });
  if (!canonical) return { canonicalMessageId: null, duplicateFound: true };

  if (current.override_conversation_id && !canonical.override_conversation_id) {
    await params.db`
      INSERT INTO mail.conversation_thread_overrides (
        message_id, mailbox_id, conversation_id, reason, actor_kind, actor_id, revision, created_at, updated_at
      )
      SELECT
        ${canonical.id}::uuid,
        mailbox_id,
        conversation_id,
        reason,
        actor_kind,
        actor_id,
        revision,
        created_at,
        updated_at
      FROM mail.conversation_thread_overrides
      WHERE message_id = ${params.messageId}::uuid
      ON CONFLICT (message_id) DO NOTHING
    `;
  }
  if (current.conversation_id && !canonical.conversation_id) {
    await params.db`
      INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by, created_at, linked_xid, link_seq)
      SELECT conversation_id, ${canonical.id}::uuid, position, added_by, created_at, linked_xid, link_seq
      FROM mail.conversation_messages
      WHERE message_id = ${params.messageId}::uuid
      ON CONFLICT DO NOTHING
    `;
  }
  await params.db`
    UPDATE mail.conversation_comments
    SET referenced_message_id = ${canonical.id}::uuid
    WHERE referenced_message_id = ${params.messageId}::uuid
  `;
  await params.db`
    UPDATE mail.message_placements
    SET message_id = ${canonical.id}::uuid, updated_at = now()
    WHERE message_id = ${params.messageId}::uuid
  `;
  await params.db`
    UPDATE mail.remote_message_refs
    SET message_id = ${canonical.id}::uuid
    WHERE message_id = ${params.messageId}::uuid
  `;
  await params.db`
    UPDATE mail.drafts
    SET source_message_id = ${canonical.id}::uuid
    WHERE source_message_id = ${params.messageId}::uuid
  `;
  await params.db`
    UPDATE mail.outbox_submissions
    SET message_id = ${canonical.id}::uuid
    WHERE message_id = ${params.messageId}::uuid
  `;
  const remaining = canonicalIdentities.find((identity) => identity.id === canonical.id)!;
  if (remaining.started) await settleReceivedEvent(params.db, canonical.id);
  const [merged] = await params.db<{ may_start_events: boolean }[]>`
    UPDATE mail.message_contents canonical_message
    SET
      source_blob_id = COALESCE(canonical_message.source_blob_id, current_message.source_blob_id),
      source_hash = COALESCE(canonical_message.source_hash, current_message.source_hash),
      receipt_pending = ${remaining.waits_in_all_mail}
    FROM mail.message_contents current_message
    WHERE canonical_message.id = ${canonical.id}::uuid
      AND current_message.id = ${params.messageId}::uuid
    RETURNING ${mayStartReceivedEvents(sql`canonical_message`)} AS may_start_events
  `;
  await params.db`DELETE FROM mail.message_contents WHERE id = ${params.messageId}::uuid`;
  // Agents know the message by this ID, and it goes on naming one that exists.
  if (remaining.names_merged)
    await params.db`UPDATE mail.message_contents SET short_id = ${remaining.merged_short_id} WHERE id = ${canonical.id}::uuid`;
  return { canonicalMessageId: canonical.id, duplicateFound: true, mayStartEvents: merged?.may_start_events === true };
};

/** Derives work state from a loaded message or a terminal failure's envelope. */
const applyVerifiedConversationTransition = async (params: { db: typeof sql; messageId: string }): Promise<MailActivityChange | null> => {
  // Lock mailbox, then conversation, as keeps, merges and command creation do.
  // KEY SHARE satisfies the activity foreign key without blocking other hydration.
  await params.db`
    SELECT mailbox.id
    FROM mail.conversation_messages link
    JOIN mail.conversations conversation ON conversation.id = link.conversation_id
    JOIN mail.mailboxes mailbox ON mailbox.id = conversation.mailbox_id
    WHERE link.message_id = ${params.messageId}::uuid
    FOR KEY SHARE OF mailbox
  `;
  const [lockedConversation] = await params.db<{ id: string }[]>`
    SELECT conversation.id
    FROM mail.message_contents message
    JOIN mail.conversation_messages link ON link.message_id = message.id
    JOIN mail.conversations conversation ON conversation.id = link.conversation_id
    WHERE message.id = ${params.messageId}::uuid
    FOR UPDATE OF conversation
  `;
  if (!lockedConversation) return null;

  const [projection] = await params.db<VerifiedConversationProjection[]>`
    SELECT
      conversation.id AS conversation_id,
      conversation.mailbox_id,
      conversation.work_status,
      conversation.snoozed_until,
      link.status_covered IS TRUE AS status_decided,
      link.added_by = 'list' AS list_only,
      message.in_reply_to,
      message.reference_ids,
      message.protocol_facts,
      ${isMessageTextStored(sql`message`)} AS loaded,
      EXISTS (
        SELECT 1
        FROM mail.message_addresses sender
        JOIN mail.sender_identities identity
          ON identity.mailbox_id = conversation.mailbox_id
         AND lower(identity.from_address) = sender.normalized_email
        WHERE sender.message_id = message.id AND sender.role = 'from'
      ) AS outbound,
      NOT EXISTS (
        SELECT 1
        FROM mail.conversation_messages newer_link
        JOIN mail.message_contents newer_message ON newer_message.id = newer_link.message_id
        WHERE newer_link.conversation_id = conversation.id
          AND newer_link.added_by <> 'list'
          AND (
            ${isTimelineMessage({ id: sql`newer_message.id`, textStored: isMessageTextStored(sql`newer_message`) })}
            OR ${isTerminalHydrationFailure({
              hydrationStatus: sql`newer_message.hydration_status`,
              hydrationAttempt: sql`newer_message.hydration_attempt`,
            })}
          )
          AND (newer_message.internal_date, newer_message.id) > (message.internal_date, message.id)
          -- A reply someone chose to send before Mail stored this message was written without it.
          AND NOT EXISTS (
            SELECT 1
            FROM mail.outbox_submissions newer_send
            WHERE newer_send.message_id = newer_message.id
              AND newer_send.created_at < message.created_at
          )
      ) AS is_latest_verified,
      ${isMailReceivedSinceSend(sql`message.id`)} AS received_since_send,
      (
        SELECT COUNT(*)::int
        FROM mail.conversation_messages conversation_link
        WHERE conversation_link.conversation_id = conversation.id
      ) AS message_count
    FROM mail.message_contents message
    JOIN mail.conversation_messages link ON link.message_id = message.id
    JOIN mail.conversations conversation ON conversation.id = link.conversation_id
    WHERE message.id = ${params.messageId}::uuid
  `;
  if (!projection) return null;

  const protocolFacts = parseMessageProtocolFacts(
    typeof projection.protocol_facts === "string" ? JSON.parse(projection.protocol_facts) : projection.protocol_facts,
  );
  // The provider's copy of a reply Mail sent does not answer mail that arrived after someone chose
  // Send, so it leaves that mail needing action, as the confirmed send did. For an unhydrated link,
  // the latest decision that covers it or changes its status or snooze wins: Done, Waiting, or a
  // future snooze keeps it covered; Needs action, reopening, or clearing a snooze releases it only
  // when the status or snooze changes. A no-op release is not a decision because it does not move
  // the revision that fences older automation steps.
  const transition =
    projection.is_latest_verified &&
    !projection.list_only &&
    !projection.status_decided &&
    !(projection.outbound && projection.received_since_send)
      ? deriveConversationWorkState(projection.work_status, {
          direction: projection.outbound ? "outbound" : "inbound",
          intent:
            projection.outbound && (projection.in_reply_to || projection.reference_ids.length > 0) ? "observed_reply" : "observed_message",
          automatic: isAutomaticSubmission(protocolFacts.autoSubmitted),
        })
      : { workStatus: projection.work_status, clearSnooze: false };
  const nextWorkStatus = transition.workStatus;
  const nextSnoozedUntil = transition.clearSnooze ? null : projection.snoozed_until;
  const changed =
    projection.work_status !== nextWorkStatus ||
    (projection.snoozed_until ? new Date(projection.snoozed_until).toISOString() : null) !==
      (nextSnoozedUntil ? new Date(nextSnoozedUntil).toISOString() : null);
  const bumpRevision = (projection.loaded && projection.message_count > 1) || changed;
  await refreshConversationTimeline(params.db, projection.conversation_id);
  const [updated] = await params.db<{ revision: string | number }[]>`
    UPDATE mail.conversations
    SET
      work_status = ${nextWorkStatus},
      snoozed_until = ${nextSnoozedUntil},
      revision = revision + CASE WHEN ${bumpRevision} THEN 1 ELSE 0 END
    WHERE id = ${projection.conversation_id}::uuid
    RETURNING revision
  `;
  if (!updated) throw new Error("Conversation work-state update returned no row");
  // A workflow that this message triggered tells this revision apart from other changes.
  if (bumpRevision) {
    await params.db`
      UPDATE mail.conversation_messages SET hydrated_revision = ${updated.revision}
      WHERE message_id = ${params.messageId}::uuid
    `;
  }
  if (!changed || !projection.is_latest_verified) return null;

  const [activity] = await params.db<{ id: string | number }[]>`
    INSERT INTO mail.activity_events (
      mailbox_id, conversation_id, actor_kind, action, outcome, target_type, target_id, metadata
    ) VALUES (
      ${projection.mailbox_id}::uuid,
      ${projection.conversation_id}::uuid,
      'system',
      'conversation.work_state_changed',
      'reconciled',
      'conversation',
      ${projection.conversation_id}::uuid,
      ${{
        messageId: params.messageId,
        before: {
          workStatus: projection.work_status,
          snoozedUntil: projection.snoozed_until ? new Date(projection.snoozed_until).toISOString() : null,
        },
        after: {
          workStatus: nextWorkStatus,
          snoozedUntil: nextSnoozedUntil ? new Date(nextSnoozedUntil).toISOString() : null,
        },
      }}::jsonb
    )
    RETURNING id
  `;
  if (!activity) throw new Error("Conversation work-state activity insert returned no row");
  return {
    mailboxId: projection.mailbox_id,
    conversationId: projection.conversation_id,
    reason: projection.outbound ? "outbound" : "inbound",
    targetId: params.messageId,
    activityId: String(activity.id),
  };
};

// Locks the conversations of these messages in ID order, so batches of terminal failures cannot deadlock each other.
export const lockMessageConversations = async (db: typeof sql, messageIds: string[]): Promise<void> => {
  if (messageIds.length === 0) return;
  await db`
    SELECT id FROM mail.mailboxes
    WHERE id IN (
      SELECT conversation.mailbox_id
      FROM mail.conversations conversation
      JOIN mail.conversation_messages link ON link.conversation_id = conversation.id
      WHERE link.message_id = ANY(${toPgUuidArray(messageIds)}::uuid[])
    )
    ORDER BY id FOR KEY SHARE
  `;
  await db`
    SELECT id FROM mail.conversations
    WHERE id IN (
      SELECT conversation_id FROM mail.conversation_messages WHERE message_id = ANY(${toPgUuidArray(messageIds)}::uuid[])
    )
    ORDER BY id FOR UPDATE
  `;
};

/**
 * Applies the work-state transition of messages whose hydration just failed for the last time. A
 * message whose text is stored had its transition with the text.
 */
const applyTerminalHydrationFailureTransitions = async (db: TransactionSQL, failedIds: string[]): Promise<MailActivityChange[]> => {
  if (failedIds.length === 0) return [];
  const withoutText = await db<{ id: string }[]>`
    SELECT message.id FROM mail.message_contents message
    WHERE message.id = ANY(${toPgUuidArray(failedIds)}::uuid[]) AND NOT ${isMessageTextStored(sql`message`)}
  `;
  const messageIds = withoutText.map((message) => message.id);
  if (messageIds.length === 0) return [];
  await lockMessageConversations(db, messageIds);
  const events: MailActivityChange[] = [];
  for (const messageId of [...messageIds].sort()) {
    try {
      const event = await db.savepoint(async (sp) => applyVerifiedConversationTransition({ db: sp, messageId }));
      if (event) events.push(event);
    } catch (error) {
      // `cld mail repair hydration` retries the message and its transition.
      log.error("Mail could not set the work status for a message it cannot load", {
        messageId,
        error,
      });
    }
  }
  return events;
};

/** A message that Mail gave up on no longer waits for its text. Called after the commit. */
const startEventsOfGivenUpMessages = async (messages: { mailbox_id: string; hydration_attempt: number }[]): Promise<void> => {
  const givenUp = messages.filter((message) => message.hydration_attempt >= MAX_HYDRATION_ATTEMPTS);
  for (const mailboxId of new Set(givenUp.map((message) => message.mailbox_id))) await startWaitingReceivedEvents(mailboxId);
};

/**
 * Counts a fetch that the provider answered without the message source as one hydration
 * attempt. Folder reconciliation usually retires the reference of a deleted message first; a
 * message the provider keeps listing without a source uses up its attempts and ends as failed.
 * Returns the messages whose attempt was counted.
 */
export const recordMissingMessageSources = (messageIds: string[], transportFence: MailboxTransportFence): Promise<string[]> =>
  countHydrationAttempt(messageIds, transportFence, { code: "MESSAGE_SOURCE_MISSING" });

/**
 * Counts an attempt to fetch only the text of a large message, when no download of the whole message
 * can follow that would count: Mail lost its turn, or the message is too large to load.
 */
export const recordFailedFirstText = (
  messageId: string,
  transportFence: MailboxTransportFence,
  failure: { code: string; tooLarge: boolean },
): Promise<string[]> =>
  countHydrationAttempt([messageId], transportFence, {
    code: failure.code,
    ...(failure.tooLarge ? { lastCode: MESSAGE_TOO_LARGE } : {}),
  });

const countHydrationAttempt = async (
  messageIds: string[],
  transportFence: MailboxTransportFence,
  { code, lastCode = code }: { code: string; lastCode?: string },
): Promise<string[]> => {
  const { recorded, events } = await sql.begin(async (tx) => {
    await assertMailboxTransportFence(transportFence, tx);
    // Keeping a conversation locks it before it retries the conversation's failed messages, so the
    // conversations of messages on their last attempt are locked before their rows.
    const lastAttempts = await tx<{ id: string }[]>`
      SELECT id FROM mail.message_contents
      WHERE id = ANY(${toPgUuidArray(messageIds)}::uuid[])
        AND hydration_status IN ('envelope', 'headers', 'body', 'failed')
        AND hydration_attempt = ${MAX_HYDRATION_ATTEMPTS - 1}
    `;
    await lockMessageConversations(
      tx,
      lastAttempts.map((message) => message.id),
    );
    const recorded = await tx<{ id: string; mailbox_id: string; hydration_attempt: number }[]>`
      UPDATE mail.message_contents
      SET
        hydration_attempt = hydration_attempt + 1,
        hydration_error_code = CASE WHEN hydration_attempt + 1 >= ${MAX_HYDRATION_ATTEMPTS} THEN ${lastCode} ELSE ${code} END,
        hydration_status = CASE WHEN hydration_attempt + 1 >= ${MAX_HYDRATION_ATTEMPTS} THEN 'failed' ELSE hydration_status END
      WHERE id = ANY(${toPgUuidArray(messageIds)}::uuid[])
        AND hydration_status IN ('envelope', 'headers', 'body', 'failed')
        AND hydration_attempt < ${MAX_HYDRATION_ATTEMPTS}
      RETURNING id, mailbox_id, hydration_attempt
    `;
    const events = await applyTerminalHydrationFailureTransitions(
      tx,
      recorded.filter((message) => message.hydration_attempt >= MAX_HYDRATION_ATTEMPTS).map((message) => message.id),
    );
    return { recorded, events };
  });
  if (events.length > 0) mailLive.wake();
  await startEventsOfGivenUpMessages(recorded);
  return recorded.map((message) => message.id);
};

/**
 * Ends the hydration claims whose worker stopped before it saved, such as a process that was
 * killed mid-download: a running hydration renews its claim every minute, so one that nobody
 * renewed for 15 minutes is no longer worked on. The interrupted try counts as one failed
 * attempt, so the body is retried like any other failure and a claim on its last attempt ends
 * as failed. Returns the released messages.
 */
export const releaseExpiredHydrationClaims = async (): Promise<{ id: string; mailbox_id: string }[]> => {
  // `message_contents_hydration_claim_idx` covers the claims. Each running job holds at most one,
  // so a stopped process leaves at most as many as it ran jobs.
  const { released, events } = await sql.begin(async (tx) => {
    const released = await tx<{ id: string; mailbox_id: string; hydration_attempt: number }[]>`
      UPDATE mail.message_contents
      SET
        hydration_status = 'failed',
        hydration_error_code = 'HYDRATION_INTERRUPTED',
        hydration_claim_id = NULL,
        hydration_claimed_at = NULL
      WHERE hydration_status = 'hydrating'
        AND hydration_claimed_at < now() - interval '15 minutes'
      RETURNING id, mailbox_id, hydration_attempt
    `;
    const events = await applyTerminalHydrationFailureTransitions(
      tx,
      released.filter((message) => message.hydration_attempt >= MAX_HYDRATION_ATTEMPTS).map((message) => message.id),
    );
    return { released, events };
  });
  if (events.length > 0) mailLive.wake();
  await startEventsOfGivenUpMessages(released);
  return released.map((message) => ({ id: message.id, mailbox_id: message.mailbox_id }));
};

const isMimeNode = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const parseMimeStructure = (value: unknown): Record<string, unknown> => {
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  return isMimeNode(parsed) ? parsed : {};
};

// IMAP BODYSTRUCTURE sizes describe encoded bytes, an upper bound for base64/QP HTML. Every HTML
// node counts, attachments included: MailParser can take HTML from a multipart subtree marked as
// an attachment into the body, and counting one HTML attachment too many only reserves more.
export const hydrationHtmlBytes = (structure: unknown, sourceBytes: number): number => {
  let root: Record<string, unknown>;
  try {
    root = parseMimeStructure(structure);
  } catch {
    return sourceBytes;
  }
  if (typeof root.type !== "string") return sourceBytes;
  let total = 0;
  let missing = false;
  const visit = (value: unknown): void => {
    if (!isMimeNode(value)) return;
    if (String(value.type).toLowerCase() === "text/html") {
      if (typeof value.size === "number" && Number.isFinite(value.size) && value.size >= 0) {
        total += value.size;
      } else missing = true;
    }
    if (Array.isArray(value.childNodes)) for (const child of value.childNodes) visit(child);
  };
  visit(root);
  return missing ? sourceBytes : total;
};

/** What Mail keeps of a message, read and converted before the transaction that stores it. */
export type MessageTextContent = (
  | { source: StoredBlob; pendingBlobId: null }
  /** The text of a large message. Its attachments name this blob until they are loaded. */
  | { source: null; pendingBlobId: string }
) & {
  parts: HydratedPart[];
  plainText: string;
  sanitizedHtml: string | null;
  remoteImages: ReturnType<typeof sanitizeIncomingMailHtmlWithRemoteImages>["remoteImages"];
  selectedHeaders: ReturnType<typeof selectedHeaders>;
  protocolFacts: ReturnType<typeof extractMessageProtocolFacts>;
  receipt: ReturnType<typeof parseMessageReceiptSource>;
};

type AttachmentContent = Pick<HydratedPart, "blob" | "sizeBytes" | "transferEncoding">;

/**
 * Asked before each step that converts or cleans the text of a message. After the first `false` no
 * further step starts, and the read fails.
 */
type MayConvert = () => boolean;

/**
 * Reads the text and the attachments of a message with the one parser that decides what a person
 * sees, for a whole source and for the copy without attachments that comes first.
 */
const readMessageParts = async (params: {
  source: Readable;
  mimeStructure: Record<string, unknown>;
  readAttachment: (attachment: AttachmentStream, index: number) => Promise<AttachmentContent>;
  signal?: AbortSignal;
  mayConvert?: MayConvert;
}): Promise<Pick<MessageTextContent, "parts" | "plainText" | "sanitizedHtml" | "remoteImages">> => {
  const mayConvert = params.mayConvert ?? (() => true);
  const assertMayConvert = (): void => {
    if (!mayConvert()) throw Object.assign(new Error("The text of the message is left to a later read"), { code: "TEXT_READ_STOPPED" });
  };
  const parser = new MailParser({
    skipHtmlToText: false,
    skipTextToHtml: true,
    skipImageLinks: true,
    // The parser reads this right before it converts each HTML part, and skips a longer one.
    get maxHtmlLengthToParse() {
      return mayConvert() ? MAX_HYDRATION_HTML_LENGTH : 0;
    },
    checksumAlgo: "sha256",
  });
  const parts: HydratedPart[] = [];
  let plainText = "";
  let originalHtml: string | null = null;
  let attachmentIndex = 0;
  let parsePipeline: Promise<void> | null = null;
  const addText = async (contentType: "text/plain" | "text/html", content: string, fallbackPath: string): Promise<void> => {
    const blob = await storeReadableBlob(readableFromText(content), Buffer.byteLength(content), params.signal);
    // The server names the part of the text and the parser those of the files. When they divide the
    // message differently, both can mean the same path, and a path names one part.
    const announced = findPartPath(params.mimeStructure, contentType);
    const taken = parts.some(({ partPath }) => partPath === announced);
    parts.push({
      partPath: announced === null || taken ? fallbackPath : announced,
      contentType,
      charset: "utf-8",
      transferEncoding: null,
      disposition: "inline",
      contentId: null,
      filename: null,
      blob,
      sizeBytes: blob.byteLength,
      attachment: false,
    });
  };
  try {
    parsePipeline = pipeline(params.source, parser);
    for await (const value of parser as AsyncIterable<AttachmentStream | MessageText>) {
      if (value.type === "attachment") {
        const attachment = value as AttachmentStream & { partId?: string };
        attachmentIndex += 1;
        try {
          parts.push({
            ...(await params.readAttachment(attachment, attachmentIndex - 1)),
            partPath: optionalStorableText(attachment.partId) || `attachment-${attachmentIndex}`,
            contentType: optionalStorableText(attachment.contentType) || "application/octet-stream",
            charset: null,
            disposition: optionalStorableText(attachment.contentDisposition) || "attachment",
            contentId: optionalStorableText(attachment.contentId),
            filename: optionalStorableText(attachment.filename),
            attachment: true,
          });
        } finally {
          attachment.release?.();
        }
      } else {
        plainText = storableText(value.text ?? "");
        originalHtml = typeof value.html === "string" ? storableText(value.html) : null;
      }
    }
    await parsePipeline;

    assertMayConvert();
    plainText = deriveMessageText(plainText, originalHtml);
    if (plainText) await addText("text/plain", plainText, "normalized-plain");
    if (originalHtml) await addText("text/html", originalHtml, "original-html");
    assertMayConvert();
    const sanitized = originalHtml ? sanitizeIncomingMailHtmlWithRemoteImages(originalHtml) : null;
    return { parts, plainText, sanitizedHtml: sanitized?.html ?? null, remoteImages: sanitized?.remoteImages ?? [] };
  } finally {
    // A caller's memory reservation lasts until a failed parser has stopped consuming its source.
    parser.destroy();
    params.source.destroy();
    await parsePipeline?.catch(() => undefined);
  }
};

const readHeaderFacts = (headers: Headers): Pick<MessageTextContent, "selectedHeaders" | "protocolFacts"> => ({
  selectedHeaders: storableValue(selectedHeaders(headers)),
  protocolFacts: storableValue(extractMessageProtocolFacts((name) => headers.getFirst(name))),
});

/**
 * Reads a stored source: it stores its parts as blobs and derives its text. It writes nothing that a
 * person sees: `storeMessageText` does, and blobs that no message takes are cleaned up later.
 */
const readStoredSource = async (params: {
  source: Awaited<ReturnType<typeof storeMessageSource>>;
  mimeStructure: Record<string, unknown>;
  signal?: AbortSignal;
  mayConvert?: MayConvert;
}): Promise<MessageTextContent> => {
  const { blob: storedSource, prefix } = params.source;
  const headers = await readMessageRootHeaders(prefix ? Readable.from([prefix]) : createBlobReadable(storedSource));
  const complete = prefix?.length === storedSource.byteLength ? prefix : undefined;
  const content = await readMessageParts({
    source: complete ? Readable.from([complete]) : createBlobReadable(storedSource),
    mimeStructure: params.mimeStructure,
    readAttachment: async (attachment) => {
      const blob = await storeReadableBlob(attachment.content as Readable, attachment.size || null, params.signal);
      return { blob, sizeBytes: blob.byteLength, transferEncoding: null };
    },
    signal: params.signal,
    mayConvert: params.mayConvert,
  });
  const facts = readHeaderFacts(headers);
  const receiptSource =
    facts.protocolFacts.deliveryStatus ||
    /(?:^|;)\s*report-type\s*=\s*["']?disposition-notification\b/iu.test(facts.protocolFacts.contentType ?? "")
      ? complete && complete.length <= 2 * 1024 * 1024
        ? complete.toString("utf8")
        : await readReceiptSource(storedSource)
      : null;
  const receipt = receiptSource ? storableValue(parseMessageReceiptSource(receiptSource)) : null;
  return { source: storedSource, pendingBlobId: null, ...content, ...facts, receipt };
};

/** Stores the source of a message and reads it. */
export const readMessageText = async (params: {
  source: Readable;
  mimeStructure: Record<string, unknown>;
  signal?: AbortSignal;
  mayConvert?: MayConvert;
}): Promise<MessageTextContent> =>
  readStoredSource({
    source: await storeMessageSource(undefined, params.source, undefined, params.signal),
    mimeStructure: params.mimeStructure,
    signal: params.signal,
    mayConvert: params.mayConvert,
  });

/**
 * Reads the text of a large message from its copy with empty attachments (`readWithoutLargeFiles`), or
 * returns null when the parser does not find the attachments that the server announced. A delivery
 * receipt is read from the whole message only.
 */
export const readFirstText = async (params: {
  source: Buffer;
  plan: FirstTextPlan;
  mimeStructure: Record<string, unknown>;
  signal?: AbortSignal;
  mayConvert?: MayConvert;
}): Promise<MessageTextContent | null> => {
  const headers = await readMessageRootHeaders(Readable.from([params.source]));
  const content = await readMessageParts({
    source: Readable.from([params.source]),
    mimeStructure: params.mimeStructure,
    readAttachment: async (attachment, index) => {
      attachment.content.resume();
      const announced = params.plan.attachments[index];
      return { blob: null, sizeBytes: announced ? firstAttachmentSize(announced) : 0, transferEncoding: announced?.encoding || null };
    },
    signal: params.signal,
    mayConvert: params.mayConvert,
  });
  const attachments = content.parts.filter((part) => part.attachment).map((part) => part.partPath);
  if (!attachmentsMatchPlan(params.plan, attachments)) return null;
  return { source: null, pendingBlobId: await pendingAttachmentBlob(), ...content, ...readHeaderFacts(headers), receipt: null };
};

/** The same HTML twice differs only in the IDs its remote images got. */
const withoutRemoteImageIds = (html: string | null): string | null =>
  html?.replaceAll(/ data-mail-remote-image="[0-9a-f-]{36}"/g, " data-mail-remote-image") ?? null;

type ListedAttachment = {
  id: string;
  short_id: string;
  part_path: string;
  filename: string | null;
  content_type: string;
  disposition: string | null;
  content_id: string | null;
  transfer_encoding: string | null;
  size_bytes: number;
};

/**
 * The files that were listed with the first text, by part path, or none when a single one of them is
 * not certainly the file that the whole message has in its place. Then every file gets a new ID, and
 * an ID that somebody noted meanwhile finds nothing instead of another file.
 */
const sameAttachments = (listed: ListedAttachment[], parts: HydratedPart[]): Map<string, { id: string; shortId: string }> => {
  const byPath = new Map(listed.map((attachment) => [attachment.part_path, attachment]));
  const files = parts.filter((part) => part.attachment);
  const same =
    files.length === listed.length &&
    files.every((file) => {
      const first = byPath.get(file.partPath);
      return (
        first !== undefined &&
        first.filename === file.filename &&
        first.content_type === file.contentType &&
        first.disposition === file.disposition &&
        first.content_id === file.contentId &&
        isAnnouncedSize({ encoding: first.transfer_encoding ?? "", firstBytes: Number(first.size_bytes), bytes: file.sizeBytes })
      );
    });
  return new Map(same ? listed.map(({ part_path, id, short_id }) => [part_path, { id, shortId: short_id }]) : []);
};

/**
 * Prepares a message whose text a person may already read for its whole content. Its attachments keep
 * their IDs, and an unchanged text keeps its remote images, so nothing on the screen changes place.
 */
const replaceFirstText = async (
  tx: TransactionSQL,
  messageId: string,
  text: MessageTextContent,
): Promise<{ attachments: Map<string, { id: string; shortId: string }>; keepsHtml: string | null }> => {
  const [stored] = await tx<{ sanitized_html: string | null; image_urls: string[] }[]>`
    SELECT sanitized_html, COALESCE((
      SELECT jsonb_agg(image.source_url ORDER BY image.position) FROM mail.message_remote_images image WHERE image.message_id = message.id
    ), '[]'::jsonb) AS image_urls
    FROM mail.message_contents message WHERE id = ${messageId}::uuid
  `;
  const listed = await tx<ListedAttachment[]>`
    SELECT attachment.id, attachment.short_id, part.part_path, attachment.filename, attachment.content_type,
      attachment.disposition, attachment.content_id, part.transfer_encoding, attachment.size_bytes
    FROM mail.attachments attachment
    JOIN mail.message_parts part ON part.id = attachment.part_id
    WHERE attachment.message_id = ${messageId}::uuid
  `;
  // Its own statement: the unique IDs below are free only once their rows are gone.
  await tx`DELETE FROM mail.message_parts WHERE message_id = ${messageId}::uuid`;
  const html = stored?.sanitized_html ?? null;
  const sameImages =
    stored?.image_urls.length === text.remoteImages.length &&
    text.remoteImages.every((image, index) => stored.image_urls[index] === image.sourceUrl);
  return {
    attachments: sameAttachments(listed, text.parts),
    keepsHtml: html !== null && sameImages && withoutRemoteImageIds(html) === withoutRemoteImageIds(text.sanitizedHtml) ? html : null,
  };
};

/**
 * Stores the text of a message in the caller's transaction, for a message that arrives with its
 * text and for one whose text is loaded later. A message whose source Mail already holds is merged
 * into that one, and `canonicalMessageId` names it. `arrives`: the message appears with this
 * commit. Its `message.received` event starts here if nothing else can show that it is a copy.
 * `mayStartEvents`: after its commit, the caller asks for `startWaitingReceivedEvents`.
 *
 * A text without a source is that of a large message: it counts like the text of a complete message,
 * and its attachments are listed without their bytes. `tooLarge` says that Mail never loads them. The
 * call that later stores the whole message passes `replacesFirstText`: what the text decided, such as
 * the work status, stays as it is.
 *
 * Every transaction that stores or gives up a text locks in this order, so none waits for another
 * in a circle: remote resource, folder, mailbox, source hash, message, conversation (by ID), and
 * then what hangs on them. The caller holds the locks through the mailbox and checked that nothing
 * else stored this message's text.
 */
export const storeMessageText = async (
  tx: TransactionSQL,
  {
    messageId,
    mailboxId,
    text,
    arrives = false,
    tooLarge = false,
    replacesFirstText = false,
  }: {
    messageId: string;
    mailboxId: string;
    text: MessageTextContent;
    arrives?: boolean;
    tooLarge?: boolean;
    replacesFirstText?: boolean;
  },
): Promise<{ canonicalMessageId: string | null; hasAttachments: boolean; activity: boolean; mayStartEvents: boolean }> => {
  const { source, pendingBlobId } = text;
  const [left] = replacesFirstText
    ? await tx<{ conversation_id: string }[]>`SELECT conversation_id FROM mail.conversation_messages WHERE message_id = ${messageId}::uuid`
    : [];
  const duplicate = source
    ? await mergeVerifiedDuplicate({ db: tx, messageId, sourceHash: source.contentHash })
    : { canonicalMessageId: null, duplicateFound: false };
  if (duplicate.canonicalMessageId) {
    // The message counted for its conversation with its text and is gone now.
    if (left) await refreshConversationTimeline(tx, left.conversation_id);
    if (arrives) await startReceivedEvent(tx, duplicate.canonicalMessageId);
    return {
      canonicalMessageId: duplicate.canonicalMessageId,
      hasAttachments: false,
      activity: false,
      mayStartEvents: duplicate.mayStartEvents === true,
    };
  }
  const hasAttachments = text.parts.some((part) => part.attachment);
  const first = replacesFirstText ? await replaceFirstText(tx, messageId, text) : null;
  const sanitizedHtml = first?.keepsHtml ?? text.sanitizedHtml;
  const keepsImages = first !== null && first.keepsHtml !== null;
  const replaceProjection = async (db: typeof sql): Promise<void> => {
    const searchChunks = splitSearchText(text.plainText);
    const incoming = text.parts.map((part) => ({
      id: randomUUID(),
      attachment_id: part.attachment ? (first?.attachments.get(part.partPath)?.id ?? randomUUID()) : null,
      part_path: part.partPath,
      content_type: part.contentType,
      charset: part.charset,
      transfer_encoding: part.transferEncoding,
      disposition: part.disposition,
      content_id: part.contentId,
      filename: part.filename,
      size_bytes: part.sizeBytes,
      blob_id: part.blob?.id ?? null,
      checksum: part.blob?.contentHash ?? null,
      short_id: part.attachment ? (first?.attachments.get(part.partPath)?.shortId ?? newShortId()) : null,
    }));
    // Each projection is a set, not one round trip per MIME part, search chunk or image.
    // Dependencies on DELETE RETURNING make replacement precede unique-key inserts;
    // attachment FKs consume the inserted part IDs rather than rereading the snapshot.
    await db`
      WITH incoming AS (
        SELECT * FROM jsonb_to_recordset(${incoming}::jsonb) AS part(
          id uuid, attachment_id uuid, part_path text, content_type text, charset text, transfer_encoding text,
          disposition text, content_id text, filename text, size_bytes bigint, blob_id uuid,
          checksum text, short_id text
        )
      ), removed_parts AS (
        DELETE FROM mail.message_parts WHERE message_id = ${messageId}::uuid RETURNING id
      ), inserted_parts AS (
        INSERT INTO mail.message_parts (id, message_id, part_path, content_type, charset,
          transfer_encoding, disposition, content_id, filename, size_bytes, blob_id, hydration_status)
        SELECT part.id, ${messageId}::uuid, part.part_path, part.content_type, part.charset,
          part.transfer_encoding, part.disposition, part.content_id, part.filename, part.size_bytes, part.blob_id,
          CASE WHEN part.blob_id IS NULL THEN 'pending' ELSE 'complete' END
        FROM incoming part CROSS JOIN (SELECT count(*) FROM removed_parts) removed
        RETURNING id
      ), attachments AS (
        INSERT INTO mail.attachments (id, short_id, message_id, part_id, filename, content_type,
          disposition, content_id, checksum, size_bytes, blob_id)
        SELECT part.attachment_id, part.short_id, ${messageId}::uuid, part.id, part.filename, part.content_type,
          part.disposition, part.content_id, part.checksum, part.size_bytes, COALESCE(part.blob_id, ${pendingBlobId}::uuid)
        FROM incoming part JOIN inserted_parts inserted ON inserted.id = part.id
        WHERE part.short_id IS NOT NULL
      ), removed_search AS (
        DELETE FROM mail.message_search_chunks WHERE message_id = ${messageId}::uuid AND source_kind = 'body'
        RETURNING id
      ), search AS (
        INSERT INTO mail.message_search_chunks (message_id, mailbox_id, position, search_document)
        SELECT ${messageId}::uuid, ${mailboxId}::uuid, chunk.ordinality - 1,
          to_tsvector('simple'::regconfig, chunk.text)
        FROM unnest(${toPgTextArray(searchChunks.slice(0, SEARCH_WRITE_BATCH_CHUNKS))}::text[]) WITH ORDINALITY AS chunk(text, ordinality)
        CROSS JOIN (SELECT count(*) FROM removed_search) removed
      ), removed_images AS (
        DELETE FROM mail.message_remote_images WHERE message_id = ${messageId}::uuid AND NOT ${keepsImages} RETURNING id
      )
      INSERT INTO mail.message_remote_images (id, message_id, position, source_url, source_host)
      SELECT image.id, ${messageId}::uuid, image.position, image."sourceUrl", image."sourceHost"
      FROM jsonb_to_recordset(${keepsImages ? [] : text.remoteImages}::jsonb)
        AS image(id uuid, position integer, "sourceUrl" text, "sourceHost" text)
      CROSS JOIN (SELECT count(*) FROM removed_images) removed
    `;
    for (let offset = SEARCH_WRITE_BATCH_CHUNKS; offset < searchChunks.length; offset += SEARCH_WRITE_BATCH_CHUNKS) {
      await db`
        INSERT INTO mail.message_search_chunks (message_id, mailbox_id, position, search_document)
        SELECT ${messageId}::uuid, ${mailboxId}::uuid, ${offset} + chunk.ordinality - 1,
          to_tsvector('simple'::regconfig, chunk.text)
        FROM unnest(${toPgTextArray(searchChunks.slice(offset, offset + SEARCH_WRITE_BATCH_CHUNKS))}::text[])
          WITH ORDINALITY AS chunk(text, ordinality)
      `;
    }
  };
  if (hasAttachments) {
    await withShortIdRetry(["attachment"], () => tx.savepoint(replaceProjection));
  } else await replaceProjection(tx);
  const [decided] = await tx<DecidedReceivedEvent[]>`${decideReceivedEvent(
    (columns) => sql`
    UPDATE mail.message_contents message
    SET
      -- Empty text after successful HTML conversion is a known empty body, not an unloaded one.
      -- A first text is never NULL either, because its presence tells that the text is here, and it stays the same later.
      plain_text = ${text.plainText || (sanitizedHtml !== null || !source || replacesFirstText ? "" : null)},
      sanitized_html = ${sanitizedHtml},
      selected_headers = selected_headers || ${text.selectedHeaders}::jsonb,
      protocol_facts = ${text.protocolFacts}::jsonb,
      source_hash = ${source?.contentHash ?? null},
      hydration_status = ${source ? "complete" : tooLarge ? "failed" : "body"},
      hydration_attempt = CASE WHEN ${tooLarge} THEN ${MAX_HYDRATION_ATTEMPTS} ELSE hydration_attempt END,
      hydration_error_code = ${tooLarge ? MESSAGE_TOO_LARGE : null},
      hydration_claim_id = NULL,
      hydration_claimed_at = NULL,
      hydrated_at = CASE WHEN ${source !== null} THEN now() ELSE hydrated_at END
    WHERE id = ${messageId}::uuid
    RETURNING ${columns}
  `,
  )}`;
  // The index of files names only what can be opened.
  if (hasAttachments && source) {
    // Which parts the stored body shows in place, by the reader's rule.
    const shown = bodyReferencedContentIds(
      sanitizedHtml,
      text.parts.filter((part) => part.attachment).map((part) => part.contentId),
    );
    await indexMessageAttachments(tx, messageId, { contentIds: shown, linkDomains: messageLinkDomains(sanitizedHtml) });
  }
  const workStateEvent =
    duplicate.duplicateFound || replacesFirstText ? null : await applyVerifiedConversationTransition({ db: tx, messageId });
  const receiptEvent =
    duplicate.duplicateFound || !text.receipt
      ? null
      : await recordMessageReceipt({ db: tx, mailboxId, reportMessageId: messageId, receipt: text.receipt });
  const mayStartEvents = await publishDecidedEvent(tx, decided);
  return {
    canonicalMessageId: null,
    hasAttachments,
    activity: Boolean(workStateEvent || receiptEvent),
    mayStartEvents,
  };
};

export const hydrateMessageFromSource = async (params: {
  messageId: string;
  source: Readable;
  expectedSize?: number | null;
  claimId?: string;
  transportFence?: MailboxTransportFence;
  signal?: AbortSignal;
  /** Runs once the whole source is stored, before it is read. From then on the provider is not needed. */
  onSourceStored?: () => Promise<void>;
}): Promise<{ status: "hydrated" | "already_complete" | "deduplicated"; sourceHash?: string; canonicalMessageId?: string }> => {
  const claimId = params.claimId ?? randomUUID();
  const claimed = await claimMessage(params.messageId, claimId);
  if (claimed === "complete") {
    params.source.destroy();
    return { status: "already_complete" };
  }
  if (!claimed) {
    params.source.destroy();
    throw Object.assign(new Error("Message hydration is already running or the message does not exist"), {
      code: "HYDRATION_NOT_CLAIMED",
    });
  }

  // A source the connector cannot even fetch must not be parsed into memory.
  if (Number(claimed.size_bytes) > MAX_IMAP_LITERAL_BYTES) {
    params.source.destroy();
    const events = await sql.begin(async (tx) => {
      const updated = await tx<{ id: string }[]>`
        UPDATE mail.message_contents
        SET
          hydration_status = 'failed',
          hydration_error_code = ${MESSAGE_TOO_LARGE},
          hydration_attempt = ${MAX_HYDRATION_ATTEMPTS},
          hydration_claim_id = NULL,
          hydration_claimed_at = NULL
        WHERE id = ${params.messageId}::uuid AND hydration_claim_id = ${claimId}::uuid
        RETURNING id
      `;
      return applyTerminalHydrationFailureTransitions(
        tx,
        updated.map((message) => message.id),
      );
    });
    if (events.length > 0) mailLive.wake();
    await startWaitingReceivedEvents(claimed.mailbox_id);
    throw Object.assign(new Error("Message source is too large to hydrate"), { code: MESSAGE_TOO_LARGE });
  }

  const processing: { sourceBlob?: StoredBlob } = {};
  const sourceFailed = new AbortController();
  let sourceError: Error | undefined;
  const onSourceError = (error: Error): void => {
    sourceError ??= error;
    sourceFailed.abort(sourceError);
    if (!params.source.destroyed) params.source.destroy(sourceError);
  };
  // ImapFlow can emit an error without ending its download stream while admission waits.
  params.source.on("error", onSourceError);

  const storeSource = async (): Promise<Awaited<ReturnType<typeof storeMessageSource>>> => {
    if (sourceError) throw sourceError;
    const stored = await storeMessageSource(params.messageId, params.source, params.expectedSize, params.signal);
    processing.sourceBlob = stored.blob;
    await sql.begin(async (tx) => {
      if (params.transportFence) await assertMailboxTransportFence(params.transportFence, tx);
      const [current] = await tx<{ id: string }[]>`
        UPDATE mail.message_contents
        SET source_blob_id = ${stored.blob.id}::uuid, source_hash = ${stored.blob.contentHash}
        WHERE id = ${params.messageId}::uuid AND hydration_status = 'hydrating'
          AND hydration_claim_id = ${claimId}::uuid
        RETURNING id
      `;
      if (!current) throw Object.assign(new Error("Message hydration claim was lost"), { code: "HYDRATION_CLAIM_LOST" });
    });
    await params.onSourceStored?.();
    return stored;
  };

  try {
    const sourceBytes = Math.max(Number(claimed.size_bytes), params.expectedSize ?? 0);
    // Storing a source needs one buffer, however long it takes. A large one is stored first, so it
    // does not keep the memory that reads other messages for as long as its download runs.
    const storedFirst = sourceBytes > LARGE_MESSAGE_BYTES ? await storeSource() : null;
    return await withProcessingMemory(
      {
        weightBytes: estimateHydrationWorkingSet({ sourceBytes, htmlBytes: hydrationHtmlBytes(claimed.mime_structure, sourceBytes) }) || 1,
        label: "hydration",
        signal: AbortSignal.any([...(params.signal ? [params.signal] : []), sourceFailed.signal]),
      },
      async () => {
        const text = await readStoredSource({
          source: storedFirst ?? (await storeSource()),
          mimeStructure: parseMimeStructure(claimed.mime_structure),
          signal: params.signal,
        });
        const sourceHash = processing.sourceBlob?.contentHash;
        if (!sourceHash) throw new Error("Message source was not stored");
        const stored = await sql.begin(async (tx) => {
          if (params.transportFence) await assertMailboxTransportFence(params.transportFence, tx);
          await lockMessageSource(tx, claimed.mailbox_id, sourceHash);
          const [current] = await tx<{ has_first_text: boolean }[]>`
            SELECT ${isMessageTextStored(sql`message_contents`)} AS has_first_text
            FROM mail.message_contents
            WHERE id = ${params.messageId}::uuid
              AND hydration_status = 'hydrating'
              AND hydration_claim_id = ${claimId}::uuid
            FOR UPDATE
          `;
          if (!current) throw Object.assign(new Error("Message hydration claim was lost"), { code: "HYDRATION_CLAIM_LOST" });
          return storeMessageText(tx, {
            messageId: params.messageId,
            mailboxId: claimed.mailbox_id,
            text,
            replacesFirstText: current.has_first_text,
          });
        });
        if (stored.activity) mailLive.wake();
        if (stored.mayStartEvents) await startWaitingReceivedEvents(claimed.mailbox_id, stored.canonicalMessageId ?? params.messageId);
        if (stored.canonicalMessageId) return { status: "deduplicated", sourceHash, canonicalMessageId: stored.canonicalMessageId };
        if (stored.hasAttachments) {
          await enqueueAttachmentExtractionsForMessage(params.messageId).catch((error) => {
            logAttachmentExtractionEnqueueFailure(params.messageId, error);
          });
        }
        return { status: "hydrated", sourceHash };
      },
    );
  } catch (error) {
    error = sourceError ?? error;
    params.source.destroy();
    // A changed transport, or a JMAP download its own lease or job stopped, leaves the message as it was.
    const restored = ["MAILBOX_TRANSPORT_CHANGED", JMAP_HYDRATION_INTERRUPTED, MAIL_STORAGE_UNAVAILABLE, "SYNC_BUSY"].includes(
      normalizeErrorCode(error),
    );
    if (restored) {
      await sql`
        UPDATE mail.message_contents
        SET
          source_blob_id = CASE
            WHEN source_blob_id = ${processing.sourceBlob?.id ?? null}::uuid THEN NULL
            ELSE source_blob_id
          END,
          source_hash = CASE
            WHEN source_blob_id = ${processing.sourceBlob?.id ?? null}::uuid THEN NULL
            ELSE source_hash
          END,
          hydration_status = ${claimed.resume_hydration_status},
          hydration_attempt = ${claimed.resume_hydration_attempt},
          hydration_error_code = ${claimed.resume_hydration_error_code},
          hydration_claim_id = NULL,
          hydration_claimed_at = NULL
        WHERE id = ${params.messageId}::uuid AND hydration_claim_id = ${claimId}::uuid
      `;
    } else {
      log.warn("Mail message hydration failed", {
        messageId: params.messageId,
        code: normalizeErrorCode(error),
        ...databaseErrorFacts(error),
      });
      const { failed, events } = await sql
        .begin(async (tx) => {
          await tx`SELECT id FROM mail.mailboxes WHERE id = ${claimed.mailbox_id}::uuid FOR KEY SHARE`;
          const [failed] = await tx<{ mailbox_id: string; hydration_attempt: number }[]>`
            UPDATE mail.message_contents
            SET
              hydration_status = 'failed',
              hydration_error_code = ${normalizeErrorCode(error)},
              hydration_claim_id = NULL,
              hydration_claimed_at = NULL
            WHERE id = ${params.messageId}::uuid AND hydration_claim_id = ${claimId}::uuid
            RETURNING mailbox_id, hydration_attempt
          `;
          const events =
            failed && failed.hydration_attempt >= MAX_HYDRATION_ATTEMPTS
              ? await applyTerminalHydrationFailureTransitions(tx, [params.messageId])
              : [];
          return { failed, events };
        })
        .catch(() => ({ failed: undefined, events: [] }));
      if (events.length > 0) mailLive.wake();
      if (failed) await startEventsOfGivenUpMessages([failed]);
    }
    throw error;
  } finally {
    params.source.off("error", onSourceError);
  }
};
