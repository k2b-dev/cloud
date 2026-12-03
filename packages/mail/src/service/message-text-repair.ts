import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { lazySync, sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import { type AttachmentStream, MailParser, type MessageText } from "mailparser";
import { withLeaseHeartbeat } from "./lease-heartbeat";
import { enqueueMailInvalidation, mailLive } from "./live";
import { createBlobReadable, storeReadableBlob } from "./message-blobs";
import { deriveMessageText, MAX_HYDRATION_HTML_LENGTH, MESSAGE_TEXT_REPAIR_FAILED } from "./message-text-projection";
import { estimateHydrationWorkingSet, withProcessingMemory } from "./processing-memory-budget";
import { splitSearchText } from "./search-chunks";

// Match String.trim(), including non-ASCII whitespace, in the database predicate too.
const whitespace =
  " \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

/** Queries in this module and the detail reader use the same `mc` alias. */
export const missingMessageTextSql = (retry = false) => sql`(
  mc.hydration_status = 'complete' AND mc.source_blob_id IS NOT NULL AND mc.sanitized_html IS NOT NULL
  AND CASE
    WHEN mc.plain_text IS NULL THEN true
    WHEN octet_length(mc.plain_text) = 0 THEN false
    WHEN btrim(substr(mc.plain_text, 1, 64), ${whitespace}) <> '' THEN false
    ELSE btrim(mc.plain_text, ${whitespace}) = ''
  END
  AND (${retry} OR mc.hydration_error_code IS DISTINCT FROM ${MESSAGE_TEXT_REPAIR_FAILED})
)`;

/** Repair only the consumer text projection. Complete messages stay complete, including
 * during parsing and after failure; normal hydration and all its domain effects are excluded. */
const repairTextProjection = async (params: {
  messageId: string;
  retry?: boolean;
  signal?: AbortSignal;
}): Promise<"repaired" | "failed" | "skipped"> => {
  params.signal?.throwIfAborted();
  const [message] = await sql<{ mailbox_id: string; source_blob_id: string; size_bytes: string | number; html_bytes: number }[]>`
    SELECT mc.mailbox_id, mc.source_blob_id, mc.size_bytes, octet_length(mc.sanitized_html) AS html_bytes
    FROM mail.message_contents mc
    WHERE mc.id = ${params.messageId}::uuid AND ${missingMessageTextSql(params.retry)}
  `;
  if (!message) return "skipped";
  let changed = false;
  try {
    const sourceBytes = Number(message.size_bytes);
    await withProcessingMemory(
      {
        // Keep the source allowance for parsing, with headroom over the stored HTML projection.
        weightBytes:
          estimateHydrationWorkingSet({ sourceBytes, htmlBytes: Math.min(MAX_HYDRATION_HTML_LENGTH, 2 * message.html_bytes) }) || 1,
        label: "text-repair",
        signal: params.signal,
      },
      async () => {
        const parser = new MailParser({
          skipHtmlToText: true,
          skipTextToHtml: true,
          skipImageLinks: true,
          maxHtmlLengthToParse: MAX_HYDRATION_HTML_LENGTH,
        });
        const source = createBlobReadable(message.source_blob_id);
        const parsing = pipeline(source, parser, { signal: params.signal });
        // Attach rejection handling immediately; the iterator can be awaiting an attachment.
        void parsing.catch(() => undefined);
        let plain = "";
        let html: string | null = null;
        try {
          for await (const value of parser as AsyncIterable<AttachmentStream | MessageText>) {
            params.signal?.throwIfAborted();
            if (value.type === "attachment") {
              try {
                if (!(value.content instanceof Readable)) throw new TypeError("MIME attachment is not a readable stream");
                // Drain without recreating blobs, attachment resources, links or extraction jobs.
                for await (const _chunk of value.content) params.signal?.throwIfAborted();
              } finally {
                value.release?.();
              }
            } else {
              plain = value.text ?? "";
              html = typeof value.html === "string" ? value.html : null;
            }
          }
          await parsing;
          const text = deriveMessageText(plain, html);
          const blob = text ? await storeReadableBlob(Readable.from([Buffer.from(text)]), Buffer.byteLength(text)) : null;
          params.signal?.throwIfAborted();
          await sql.begin(async (tx) => {
            const [current] = await tx<{ id: string }[]>`
              SELECT mc.id FROM mail.message_contents mc WHERE mc.id = ${params.messageId}::uuid
                AND ${missingMessageTextSql(params.retry)} FOR UPDATE
            `;
            if (!current) return;
            await tx`DELETE FROM mail.message_parts part WHERE part.message_id = ${params.messageId}::uuid
              AND part.content_type = 'text/plain'
              AND NOT EXISTS (SELECT 1 FROM mail.attachments attachment WHERE attachment.part_id = part.id)`;
            if (blob) {
              await tx`INSERT INTO mail.message_parts
                (message_id, part_path, content_type, charset, disposition, size_bytes, blob_id, hydration_status)
                VALUES (${params.messageId}::uuid, 'normalized-plain', 'text/plain', 'utf-8', 'inline',
                  ${blob.byteLength}, ${blob.id}::uuid, 'complete')`;
            }
            await tx`DELETE FROM mail.message_search_chunks WHERE message_id = ${params.messageId}::uuid AND source_kind = 'body'`;
            const chunks = splitSearchText(text);
            for (let position = 0; position < chunks.length; position++) {
              await tx`INSERT INTO mail.message_search_chunks (message_id, mailbox_id, source_kind, position, search_document)
                VALUES (${params.messageId}::uuid, ${message.mailbox_id}::uuid, 'body', ${position},
                  to_tsvector('simple'::regconfig, ${chunks[position]!}))`;
            }
            params.signal?.throwIfAborted();
            const updated = await tx`UPDATE mail.message_contents SET plain_text = ${text}, hydration_error_code = NULL
              WHERE id = ${params.messageId}::uuid`;
            changed = updated.count > 0;
          });
        } finally {
          parser.destroy();
          source.destroy();
          await parsing.catch(() => undefined);
        }
      },
    );
    return changed ? "repaired" : "skipped";
  } catch (error) {
    if (params.signal?.aborted) throw error;
    const updated = await sql`UPDATE mail.message_contents mc SET hydration_error_code = ${MESSAGE_TEXT_REPAIR_FAILED}
      WHERE mc.id = ${params.messageId}::uuid AND ${missingMessageTextSql(params.retry)}`;
    changed = updated.count > 0;
    if (!changed) return "skipped";
    logger("mail:text-repair").warn("Mail text projection repair failed", {
      messageId: params.messageId,
      code: error instanceof Error && "code" in error ? error.code : MESSAGE_TEXT_REPAIR_FAILED,
    });
    return "failed";
  } finally {
    if (changed) {
      await enqueueMailInvalidation(sql, { mailboxId: message.mailbox_id });
      mailLive.wake();
    }
  }
};

// Match the existing hydration claim's fifteen-minute expiry, renewed every minute.
// A separate Sync lease leaves the hydration state and its database invariant untouched.
const TEXT_REPAIR_LEASE_MS = 15 * 60_000;
const textRepairMutex = lazySync((sync) =>
  sync.mutex({ id: "mail:message-text-repair", ttlMs: TEXT_REPAIR_LEASE_MS, retry: { maxAttempts: 1 } }),
);

export const repairMessageText = async (params: Parameters<typeof repairTextProjection>[0]) => {
  params.signal?.throwIfAborted();
  const lock = await textRepairMutex().acquire({ resource: params.messageId });
  if (!lock) return "skipped" as const;
  try {
    return await withLeaseHeartbeat({
      intervalMs: 60_000,
      heartbeat: async () => {
        if (!(await textRepairMutex().extend(lock, { ttlMs: TEXT_REPAIR_LEASE_MS }))) {
          throw new Error("Message text repair lease was lost");
        }
      },
      work: (_assertLeaseActive, leaseSignal) =>
        repairTextProjection({
          ...params,
          signal: params.signal ? AbortSignal.any([params.signal, leaseSignal]) : leaseSignal,
        }),
    });
  } finally {
    await textRepairMutex()
      .release(lock)
      .catch(() => false);
  }
};

/** The existing hydration maintenance command scans a finite snapshot in the same 500-row
 * pages as its pending hydration selection, processing one source at a time under admission. */
export const repairMailboxMessageTexts = async (params: {
  mailboxId: string;
  heartbeat: () => Promise<void>;
  signal?: AbortSignal;
}): Promise<{ textRepaired: number; textFailed: number }> => {
  const [last] = await sql<{ id: string; started_at: string }[]>`SELECT mc.id, now()::text AS started_at FROM mail.message_contents mc
    WHERE mc.mailbox_id = ${params.mailboxId}::uuid AND ${missingMessageTextSql(true)} ORDER BY mc.id DESC LIMIT 1`;
  let after = "00000000-0000-0000-0000-000000000000";
  const result = { textRepaired: 0, textFailed: 0 };
  while (last) {
    params.signal?.throwIfAborted();
    await params.heartbeat();
    const page = await sql<{ id: string }[]>`SELECT mc.id FROM mail.message_contents mc
      WHERE mc.mailbox_id = ${params.mailboxId}::uuid AND mc.id > ${after}::uuid AND mc.id <= ${last.id}::uuid
        AND mc.created_at <= ${last.started_at}::timestamptz
        AND ${missingMessageTextSql(true)} ORDER BY mc.id LIMIT 500`;
    if (!page.length) break;
    for (const message of page) {
      const state = await repairMessageText({ messageId: message.id, retry: true, signal: params.signal });
      if (state === "repaired") result.textRepaired++;
      if (state === "failed") result.textFailed++;
    }
    after = page.at(-1)!.id;
    if (after === last.id) break;
  }
  return result;
};
