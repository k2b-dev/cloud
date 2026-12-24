import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import type { MailboxComposeLogo } from "../contracts";
import { readStoredBlobPrefix } from "./message-blobs";
import type { OutboundDraftSnapshot } from "./outbound-mime";

type SqlClient = typeof sql;
export type DbMailboxLogo = {
  id: string;
  content: Buffer;
  content_type: "image/png" | "image/jpeg";
  pixel_width: number;
  pixel_height: number;
  display_width: number;
  alt_text: string;
  sha256: string;
  created_at: Date | string;
};

export const mailboxLogoSha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
export const mailboxLogoContentId = (versionId: string, senderEmail: string): string => {
  const domain = senderEmail.split("@")[1]?.toLowerCase() ?? "";
  // The snapshot accepts at most 255 characters: "logo." and a UUID leave 213 for "@" and the domain.
  return `logo.${versionId}@${/^[a-z0-9.-]{1,213}$/.test(domain) ? domain : "mail.invalid"}`;
};
export const mailboxLogoDataUrl = (row: DbMailboxLogo): string =>
  `data:${row.content_type};base64,${Buffer.from(row.content).toString("base64")}`;
export const mapMailboxLogo = (row: DbMailboxLogo | null): MailboxComposeLogo => ({
  logo: row
    ? {
        versionId: row.id,
        contentType: row.content_type,
        pixelWidth: row.pixel_width,
        pixelHeight: row.pixel_height,
        displayWidth: row.display_width,
        altText: row.alt_text,
        byteLength: row.content.byteLength,
        sha256: row.sha256,
        dataUrl: mailboxLogoDataUrl(row),
        createdAt: new Date(row.created_at).toISOString(),
      }
    : null,
});

export type StoredMailboxLogo = Omit<DbMailboxLogo, "content"> & { content: Buffer | null; blob_id: string | null; byte_length: number };

const damagedLogo = () =>
  Object.assign(new Error("The frozen mailbox logo is unavailable or damaged"), { code: "INLINE_LOGO_UNAVAILABLE" });

async function logoBytes(row: Pick<StoredMailboxLogo, "content" | "blob_id" | "sha256" | "byte_length">): Promise<Buffer> {
  if (row.byte_length < 1 || row.byte_length > 102400) throw damagedLogo();
  let bytes = row.content;
  if (row.blob_id) {
    const read = await readStoredBlobPrefix(row.blob_id, row.byte_length);
    if (read.truncated) throw damagedLogo();
    bytes = Buffer.from(read.bytes);
  }
  if (!bytes || bytes.byteLength !== row.byte_length || mailboxLogoSha256(bytes) !== row.sha256) throw damagedLogo();
  return Buffer.from(bytes);
}

/** Send transactions lock only the version. They never fetch content from S3. */
export const currentMailboxLogoMetadata = async (db: SqlClient, mailboxId: string, lock: boolean): Promise<StoredMailboxLogo | null> => {
  const [row] = await db<StoredMailboxLogo[]>`
    SELECT version.id,version.content_type,version.pixel_width,version.pixel_height,version.display_width,version.alt_text,
      version.sha256,version.created_at,version.blob_id,coalesce(version.byte_length,octet_length(version.content)) as byte_length,
      CASE WHEN version.blob_id IS NULL THEN version.content END AS content
    FROM mail.mailboxes mailbox
    JOIN mail.mailbox_logo_versions version ON version.id = mailbox.logo_version_id AND version.mailbox_id = mailbox.id
    WHERE mailbox.id=${mailboxId}::uuid AND mailbox.deleted_at IS NULL
    ${lock ? db`FOR KEY SHARE OF version` : db``}
  `;
  return row ?? null;
};

export const currentMailboxLogo = async (mailboxId: string): Promise<DbMailboxLogo | null> => {
  const row = await currentMailboxLogoMetadata(sql, mailboxId, false);
  return row ? { ...row, content: await logoBytes(row) } : null;
};

/** Never substitute today's logo for a queued message's frozen bytes. */
export const loadInlineLogoContent = async (inlineLogo: OutboundDraftSnapshot["inlineLogo"]): Promise<Buffer | null> => {
  if (!inlineLogo) return null;
  const [row] = await sql<Pick<StoredMailboxLogo, "content" | "blob_id" | "content_type" | "sha256" | "byte_length">[]>`
    SELECT CASE WHEN blob_id IS NULL THEN content END AS content,blob_id,content_type,sha256,coalesce(byte_length,octet_length(content)) AS byte_length
    FROM mail.mailbox_logo_versions WHERE id=${inlineLogo.versionId}::uuid
  `;
  if (!row || row.content_type !== inlineLogo.contentType || row.byte_length !== inlineLogo.byteLength || row.sha256 !== inlineLogo.sha256)
    throw damagedLogo();
  return logoBytes(row);
};

export const deleteUnusedMailboxLogoVersions = async (
  params: { mailboxId?: string; limit: number },
  db: SqlClient = sql,
): Promise<number> => {
  if (!Number.isSafeInteger(params.limit) || params.limit < 1) throw new Error("Logo cleanup limit must be a positive integer");
  // command-runtime's claimOutbox only rebuilds in scheduled/undo_window, unknown,
  // sent_sync_pending and needs_attention (Sent-copy retries), with sending/accepted
  // active during work. Operator retries cannot retry send commands. Keep uncertain
  // states; these final outcomes cannot build MIME again. A pending Sent copy
  // always retains its logo, even if an operator has reconciled its delivery.
  const rows = await db<{ id: string }[]>`
    DELETE FROM mail.mailbox_logo_versions WHERE id IN (
      SELECT version.id FROM mail.mailbox_logo_versions version
      WHERE (${params.mailboxId ?? null}::uuid IS NULL OR version.mailbox_id = ${params.mailboxId ?? null}::uuid)
        AND NOT EXISTS (SELECT 1 FROM mail.mailboxes mailbox WHERE mailbox.logo_version_id = version.id)
        AND NOT EXISTS (
          SELECT 1 FROM mail.outbox_submissions outbox WHERE outbox.inline_logo_version_id = version.id
            AND (outbox.state NOT IN ('sent', 'failed', 'cancelled', 'reconciled_accepted', 'reconciled_unsent') OR outbox.sent_copy_pending)
        )
      ORDER BY version.created_at, version.id
      LIMIT ${params.limit} FOR UPDATE OF version SKIP LOCKED
    ) RETURNING id
  `;
  return rows.length;
};
