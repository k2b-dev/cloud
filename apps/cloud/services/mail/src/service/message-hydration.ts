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
import { createBlobReadable, type StoredBlob, storeReadableBlob } from "./message-blobs";
import {
  extractMessageProtocolFacts,
  MAX_MESSAGE_HEADER_BYTES,
  parseMessageProtocolFacts,
  readMessageRootHeaders,
} from "./message-protocol";
import { parseMessageReceiptSource, recordMessageReceipt } from "./message-receipts";
import { assessMessageSourceSize } from "./message-source-size";
import { deriveMessageText, MAX_HYDRATION_HTML_LENGTH } from "./message-text-projection";
import { estimateHydrationWorkingSet, withProcessingMemory } from "./processing-memory-budget";
import { publishOwedReceivedEvent, wasReceived } from "./received-event";
import { SEARCH_CHUNK_CHARACTERS, splitSearchText } from "./search-chunks";
import { messageLinkDomains } from "./security-evidence";

type HydratedPart = {
  partPath: string;
  contentType: string;
  charset: string | null;
  transferEncoding: string | null;
  disposition: string | null;
  contentId: string | null;
  filename: string | null;
  blob: StoredBlob;
  attachment: boolean;
};

const log = logger("mail:hydration");

// Hydration stops retrying at this attempt count; a permanent failure jumps to it.
const MAX_HYDRATION_ATTEMPTS = 5;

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
  /** The merged message had not started its `message.received` event yet. */
  owedReceivedEvent?: boolean;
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

/**
 * Lets one transaction at a time store a message with this source, so the second one finds the
 * first and merges. A transaction that stores several messages passes their hashes in one call.
 */
export const lockMessageSource = async (db: typeof sql, mailboxId: string, ...sourceHashes: string[]): Promise<void> => {
  for (const sourceHash of [...new Set(sourceHashes)].sort()) {
    await db`SELECT pg_advisory_xact_lock(hashtextextended(${`${mailboxId}:${sourceHash}`}, 0))`;
  }
};

const mergeVerifiedDuplicate = async (params: {
  db: typeof sql;
  messageId: string;
  sourceHash: string;
}): Promise<VerifiedDuplicateResult> => {
  // Whether the mailbox received either message, asked before the copies of both become one's.
  const canonicalIdentities = await params.db<{ id: string; received: boolean; current_received: boolean }[]>`
    SELECT candidate.id,
      NOT candidate.receipt_pending AND ${wasReceived(sql`candidate.id`)} AS received,
      NOT current_message.receipt_pending AND ${wasReceived(sql`current_message.id`)} AS current_received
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
  // The remaining message owes the event of both, unless the mailbox received one of them.
  const received = canonicalIdentities.some((identity) => identity.received || identity.current_received);
  await params.db`
    UPDATE mail.message_contents canonical_message
    SET
      source_blob_id = COALESCE(canonical_message.source_blob_id, current_message.source_blob_id),
      source_hash = COALESCE(canonical_message.source_hash, current_message.source_hash),
      receipt_pending = NOT ${received}::boolean AND (canonical_message.receipt_pending OR current_message.receipt_pending)
    FROM mail.message_contents current_message
    WHERE canonical_message.id = ${canonical.id}::uuid
      AND current_message.id = ${params.messageId}::uuid
  `;
  const [merged] = await params.db<{ receipt_pending: boolean }[]>`
    DELETE FROM mail.message_contents WHERE id = ${params.messageId}::uuid RETURNING receipt_pending
  `;
  return { canonicalMessageId: canonical.id, duplicateFound: true, owedReceivedEvent: merged?.receipt_pending === true };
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
      message.hydration_status = 'complete' AS loaded,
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
            ${isTimelineMessage({ id: sql`newer_message.id`, hydrationStatus: sql`newer_message.hydration_status` })}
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

/** Applies the work-state transition of messages whose hydration just failed for the last time. */
const applyTerminalHydrationFailureTransitions = async (db: TransactionSQL, messageIds: string[]): Promise<MailActivityChange[]> => {
  if (messageIds.length === 0) return [];
  await lockMessageConversations(db, messageIds);
  const events: MailActivityChange[] = [];
  for (const messageId of [...messageIds].sort()) {
    try {
      const event = await db.savepoint(async (sp) => {
        const change = await applyVerifiedConversationTransition({ db: sp, messageId });
        await publishOwedReceivedEvent(sp, messageId);
        return change;
      });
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

/**
 * Counts a fetch that the provider answered without the message source as one hydration
 * attempt. Folder reconciliation usually retires the reference of a deleted message first; a
 * message the provider keeps listing without a source uses up its attempts and ends as failed.
 * Returns the messages whose attempt was counted.
 */
export const recordMissingMessageSources = async (messageIds: string[], transportFence: MailboxTransportFence): Promise<string[]> => {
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
        hydration_error_code = 'MESSAGE_SOURCE_MISSING',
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
  for (const message of recorded) {
    if (message.hydration_attempt < MAX_HYDRATION_ATTEMPTS) continue;
  }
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
  for (const message of released) {
    if (message.hydration_attempt < MAX_HYDRATION_ATTEMPTS) continue;
  }
  return released.map((message) => ({ id: message.id, mailbox_id: message.mailbox_id }));
};

const isMimeNode = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const parseMimeStructure = (value: unknown): Record<string, unknown> => {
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

/** What Mail keeps of a message's source, read and converted before the transaction that stores it. */
export type MessageTextContent = {
  source: StoredBlob;
  parts: HydratedPart[];
  plainText: string;
  sanitizedHtml: string | null;
  remoteImages: ReturnType<typeof sanitizeIncomingMailHtmlWithRemoteImages>["remoteImages"];
  selectedHeaders: ReturnType<typeof selectedHeaders>;
  protocolFacts: ReturnType<typeof extractMessageProtocolFacts>;
  receipt: ReturnType<typeof parseMessageReceiptSource>;
};

/**
 * Stores a message's source and parts as blobs and derives its text. It writes nothing that a
 * person sees: `storeMessageText` does, and blobs that no message takes are cleaned up later.
 */
export const readMessageText = async (params: {
  source: Readable;
  mimeStructure: Record<string, unknown>;
  /** Only names the message in a log line; a message that is not stored yet has none. */
  messageId?: string;
  expectedSize?: number | null;
  signal?: AbortSignal;
  onSourceStored?: (source: StoredBlob) => Promise<void>;
}): Promise<MessageTextContent> => {
  const parser = new MailParser({
    skipHtmlToText: false,
    skipTextToHtml: true,
    skipImageLinks: true,
    maxHtmlLengthToParse: MAX_HYDRATION_HTML_LENGTH,
    checksumAlgo: "sha256",
  });
  const parts: HydratedPart[] = [];
  let plainText = "";
  let originalHtml: string | null = null;
  let attachmentIndex = 0;
  let parseSource: Readable | null = null;
  let parsePipeline: Promise<void> | null = null;
  try {
    const { blob: storedSource, prefix } = await storeMessageSource(params.messageId, params.source, params.expectedSize, params.signal);
    await params.onSourceStored?.(storedSource);

    const headers = await readMessageRootHeaders(prefix ? Readable.from([prefix]) : createBlobReadable(storedSource));
    const complete = prefix?.length === storedSource.byteLength ? prefix : undefined;
    parseSource = complete ? Readable.from([complete]) : createBlobReadable(storedSource);
    parsePipeline = pipeline(parseSource, parser);
    for await (const value of parser as AsyncIterable<AttachmentStream | MessageText>) {
      if (value.type === "attachment") {
        const attachment = value as AttachmentStream & { partId?: string };
        attachmentIndex += 1;
        try {
          const blob = await storeReadableBlob(attachment.content as Readable, attachment.size || null, params.signal);
          parts.push({
            partPath: optionalStorableText(attachment.partId) || `attachment-${attachmentIndex}`,
            contentType: optionalStorableText(attachment.contentType) || "application/octet-stream",
            charset: null,
            transferEncoding: null,
            disposition: optionalStorableText(attachment.contentDisposition) || "attachment",
            contentId: optionalStorableText(attachment.contentId),
            filename: optionalStorableText(attachment.filename),
            blob,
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

    plainText = deriveMessageText(plainText, originalHtml);

    if (plainText) {
      const blob = await storeReadableBlob(readableFromText(plainText), Buffer.byteLength(plainText), params.signal);
      parts.push({
        partPath: findPartPath(params.mimeStructure, "text/plain") ?? "normalized-plain",
        contentType: "text/plain",
        charset: "utf-8",
        transferEncoding: null,
        disposition: "inline",
        contentId: null,
        filename: null,
        blob,
        attachment: false,
      });
    }
    if (originalHtml) {
      const blob = await storeReadableBlob(readableFromText(originalHtml), Buffer.byteLength(originalHtml), params.signal);
      parts.push({
        partPath: findPartPath(params.mimeStructure, "text/html") ?? "original-html",
        contentType: "text/html",
        charset: "utf-8",
        transferEncoding: null,
        disposition: "inline",
        contentId: null,
        filename: null,
        blob,
        attachment: false,
      });
    }

    const protocolFacts = storableValue(extractMessageProtocolFacts((name) => headers.getFirst(name)));
    const receiptSource =
      protocolFacts.deliveryStatus || /(?:^|;)\s*report-type\s*=\s*["']?disposition-notification\b/iu.test(protocolFacts.contentType ?? "")
        ? complete && complete.length <= 2 * 1024 * 1024
          ? complete.toString("utf8")
          : await readReceiptSource(storedSource)
        : null;
    const receipt = receiptSource ? storableValue(parseMessageReceiptSource(receiptSource)) : null;
    const sanitized = originalHtml ? sanitizeIncomingMailHtmlWithRemoteImages(originalHtml) : null;
    return {
      source: storedSource,
      parts,
      plainText,
      sanitizedHtml: sanitized?.html ?? null,
      remoteImages: sanitized?.remoteImages ?? [],
      selectedHeaders: storableValue(selectedHeaders(headers)),
      protocolFacts,
      receipt,
    };
  } finally {
    // A caller's memory reservation lasts until a failed parser has stopped consuming its source.
    parser.destroy();
    parseSource?.destroy();
    await parsePipeline?.catch(() => undefined);
  }
};

/**
 * Stores the text of a message in the caller's transaction, for a message that arrives with its
 * text and for one whose text is loaded later. A message whose source Mail already holds is merged
 * into that one, and `canonicalMessageId` names it.
 *
 * Every transaction that stores or gives up a text locks in this order, so none waits for another
 * in a circle: remote resource, folder, mailbox, source hash, message, conversation (by ID), and
 * then what hangs on them. The caller holds the locks through the mailbox and checked that nothing
 * else stored this message's text.
 */
export const storeMessageText = async (
  tx: TransactionSQL,
  { messageId, mailboxId, text }: { messageId: string; mailboxId: string; text: MessageTextContent },
): Promise<{ canonicalMessageId: string | null; hasAttachments: boolean; activity: boolean }> => {
  const duplicate = await mergeVerifiedDuplicate({ db: tx, messageId, sourceHash: text.source.contentHash });
  if (duplicate.canonicalMessageId) {
    if (duplicate.owedReceivedEvent) await publishOwedReceivedEvent(tx, duplicate.canonicalMessageId);
    return { canonicalMessageId: duplicate.canonicalMessageId, hasAttachments: false, activity: false };
  }
  const hasAttachments = text.parts.some((part) => part.attachment);
  const replaceProjection = async (db: typeof sql): Promise<void> => {
    const searchChunks = splitSearchText(text.plainText);
    const incoming = text.parts.map((part) => ({
      id: randomUUID(),
      part_path: part.partPath,
      content_type: part.contentType,
      charset: part.charset,
      transfer_encoding: part.transferEncoding,
      disposition: part.disposition,
      content_id: part.contentId,
      filename: part.filename,
      size_bytes: part.blob.byteLength,
      blob_id: part.blob.id,
      checksum: part.blob.contentHash,
      short_id: part.attachment ? newShortId() : null,
    }));
    // Each projection is a set, not one round trip per MIME part, search chunk or image.
    // Dependencies on DELETE RETURNING make replacement precede unique-key inserts;
    // attachment FKs consume the inserted part IDs rather than rereading the snapshot.
    await db`
      WITH incoming AS (
        SELECT * FROM jsonb_to_recordset(${incoming}::jsonb) AS part(
          id uuid, part_path text, content_type text, charset text, transfer_encoding text,
          disposition text, content_id text, filename text, size_bytes bigint, blob_id uuid,
          checksum text, short_id text
        )
      ), removed_parts AS (
        DELETE FROM mail.message_parts WHERE message_id = ${messageId}::uuid RETURNING id
      ), inserted_parts AS (
        INSERT INTO mail.message_parts (id, message_id, part_path, content_type, charset,
          transfer_encoding, disposition, content_id, filename, size_bytes, blob_id, hydration_status)
        SELECT part.id, ${messageId}::uuid, part.part_path, part.content_type, part.charset,
          part.transfer_encoding, part.disposition, part.content_id, part.filename, part.size_bytes, part.blob_id, 'complete'
        FROM incoming part CROSS JOIN (SELECT count(*) FROM removed_parts) removed
        RETURNING id
      ), attachments AS (
        INSERT INTO mail.attachments (short_id, message_id, part_id, filename, content_type,
          disposition, content_id, checksum, size_bytes, blob_id)
        SELECT part.short_id, ${messageId}::uuid, part.id, part.filename, part.content_type,
          part.disposition, part.content_id, part.checksum, part.size_bytes, part.blob_id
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
        DELETE FROM mail.message_remote_images WHERE message_id = ${messageId}::uuid RETURNING id
      )
      INSERT INTO mail.message_remote_images (id, message_id, position, source_url, source_host)
      SELECT image.id, ${messageId}::uuid, image.position, image."sourceUrl", image."sourceHost"
      FROM jsonb_to_recordset(${text.remoteImages}::jsonb)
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
  await tx`
    UPDATE mail.message_contents
    SET
      -- Empty text after successful HTML conversion is a known empty body, not an unloaded one.
      plain_text = ${text.plainText || (text.sanitizedHtml !== null ? "" : null)},
      sanitized_html = ${text.sanitizedHtml},
      selected_headers = selected_headers || ${text.selectedHeaders}::jsonb,
      protocol_facts = ${text.protocolFacts}::jsonb,
      source_hash = ${text.source.contentHash},
      hydration_status = 'complete',
      hydration_error_code = NULL,
      hydration_claim_id = NULL,
      hydration_claimed_at = NULL,
      hydrated_at = now()
    WHERE id = ${messageId}::uuid
  `;
  if (hasAttachments) {
    // Which parts the stored body shows in place, by the reader's rule.
    const shown = bodyReferencedContentIds(
      text.sanitizedHtml,
      text.parts.filter((part) => part.attachment).map((part) => part.contentId),
    );
    await indexMessageAttachments(tx, messageId, { contentIds: shown, linkDomains: messageLinkDomains(text.sanitizedHtml) });
  }
  const workStateEvent = duplicate.duplicateFound ? null : await applyVerifiedConversationTransition({ db: tx, messageId });
  const receiptEvent =
    duplicate.duplicateFound || !text.receipt
      ? null
      : await recordMessageReceipt({ db: tx, mailboxId, reportMessageId: messageId, receipt: text.receipt });
  await publishOwedReceivedEvent(tx, messageId);
  return { canonicalMessageId: null, hasAttachments, activity: Boolean(workStateEvent || receiptEvent) };
};

export const hydrateMessageFromSource = async (params: {
  messageId: string;
  source: Readable;
  expectedSize?: number | null;
  claimId?: string;
  transportFence?: MailboxTransportFence;
  signal?: AbortSignal;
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
          hydration_error_code = 'MESSAGE_TOO_LARGE',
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
    throw Object.assign(new Error("Message source is too large to hydrate"), { code: "MESSAGE_TOO_LARGE" });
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

  try {
    const sourceBytes = Math.max(Number(claimed.size_bytes), params.expectedSize ?? 0);
    return await withProcessingMemory(
      {
        weightBytes: estimateHydrationWorkingSet({ sourceBytes, htmlBytes: hydrationHtmlBytes(claimed.mime_structure, sourceBytes) }) || 1,
        label: "hydration",
        signal: AbortSignal.any([...(params.signal ? [params.signal] : []), sourceFailed.signal]),
      },
      async () => {
        if (sourceError) throw sourceError;
        const text = await readMessageText({
          messageId: params.messageId,
          source: params.source,
          mimeStructure: parseMimeStructure(claimed.mime_structure),
          expectedSize: params.expectedSize,
          signal: params.signal,
          onSourceStored: async (storedSource) => {
            processing.sourceBlob = storedSource;
            await sql.begin(async (tx) => {
              if (params.transportFence) await assertMailboxTransportFence(params.transportFence, tx);
              const [current] = await tx<{ id: string }[]>`
                UPDATE mail.message_contents
                SET source_blob_id = ${storedSource.id}::uuid, source_hash = ${storedSource.contentHash}
                WHERE id = ${params.messageId}::uuid AND hydration_status = 'hydrating'
                  AND hydration_claim_id = ${claimId}::uuid
                RETURNING id
              `;
              if (!current) throw Object.assign(new Error("Message hydration claim was lost"), { code: "HYDRATION_CLAIM_LOST" });
            });
          },
        });
        const sourceHash = text.source.contentHash;
        const stored = await sql.begin(async (tx) => {
          if (params.transportFence) await assertMailboxTransportFence(params.transportFence, tx);
          await lockMessageSource(tx, claimed.mailbox_id, sourceHash);
          const [current] = await tx<{ id: string }[]>`
            SELECT id
            FROM mail.message_contents
            WHERE id = ${params.messageId}::uuid
              AND hydration_status = 'hydrating'
              AND hydration_claim_id = ${claimId}::uuid
            FOR UPDATE
          `;
          if (!current) throw Object.assign(new Error("Message hydration claim was lost"), { code: "HYDRATION_CLAIM_LOST" });
          return storeMessageText(tx, { messageId: params.messageId, mailboxId: claimed.mailbox_id, text });
        });
        if (stored.activity) mailLive.wake();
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
    const restored = ["MAILBOX_TRANSPORT_CHANGED", JMAP_HYDRATION_INTERRUPTED, MAIL_STORAGE_UNAVAILABLE].includes(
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
      if (failed && failed.hydration_attempt >= MAX_HYDRATION_ATTEMPTS) {
      }
    }
    throw error;
  } finally {
    params.source.off("error", onSourceError);
  }
};
