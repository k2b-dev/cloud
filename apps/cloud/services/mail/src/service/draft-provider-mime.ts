import type { Readable } from "node:stream";
import MailComposer from "nodemailer/lib/mail-composer";
import { z } from "zod";
import { mailAddressSchema } from "../contracts";
import { sha256Json } from "./canonical";
import { mailMarkdownHtml } from "./compose-renderer";

/** Longest header value a MIME line contract accepts (RFC 5322 line limit). */
const MAX_MIME_LINE_CHARS = 998;
/** Most recent References entries kept in an outgoing MIME message. */
const MAX_MIME_REFERENCES = 500;
/** Attachments one draft can carry, shared by the provider projection and the send path. */
export const MAX_DRAFT_ATTACHMENTS = 200;

/**
 * References and In-Reply-To come from remote headers and are unbounded, so they are clamped instead
 * of rejected: a thread the user did not compose must never make a draft unprojectable or unsendable.
 * Keeping the most recent references preserves threading for every mail client that reads them.
 */
export const mimeReferencesSchema = z
  .array(z.string())
  .transform((references) => references.filter((reference) => reference.length <= MAX_MIME_LINE_CHARS).slice(-MAX_MIME_REFERENCES));
export const mimeMessageIdSchema = z
  .string()
  .nullable()
  .transform((value) => (value && value.length <= MAX_MIME_LINE_CHARS ? value : null));

const draftProviderAttachmentSchema = z
  .object({
    id: z.string().uuid(),
    blobId: z.string().uuid(),
    filename: z.string().min(1).max(255),
    contentType: z.string().min(1).max(255),
    byteLength: z.number().int().nonnegative(),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const draftProviderContentSchema = z
  .object({
    revision: z.number().int().positive(),
    senderIdentityId: z.string().uuid(),
    from: z.object({ name: z.string().max(200), address: z.string().email().max(320) }).strict(),
    replyTo: z.string().email().max(320).nullable(),
    to: z.array(mailAddressSchema).max(200),
    cc: z.array(mailAddressSchema).max(200),
    bcc: z.array(mailAddressSchema).max(200),
    subject: z.string().max(998),
    body: z.string().max(2 * 1024 * 1024),
    format: z.enum(["plain", "markdown"]),
    inReplyTo: mimeMessageIdSchema,
    references: mimeReferencesSchema,
    attachments: z.array(draftProviderAttachmentSchema).max(MAX_DRAFT_ATTACHMENTS),
  })
  .strict();

export type DraftProviderContent = z.infer<typeof draftProviderContentSchema>;

const formatAddress = (address: { name?: string | null; address: string }) => ({
  name: address.name?.trim() ?? "",
  address: address.address,
});

export const draftProviderFingerprint = (content: DraftProviderContent): string =>
  sha256Json({
    senderIdentityId: content.senderIdentityId,
    from: content.from,
    replyTo: content.replyTo,
    to: content.to,
    cc: content.cc,
    bcc: content.bcc,
    subject: content.subject,
    body: content.body,
    format: content.format,
    inReplyTo: content.inReplyTo,
    references: content.references,
    attachments: content.attachments.map((attachment) => ({
      filename: attachment.filename,
      contentType: attachment.contentType,
      byteLength: attachment.byteLength,
      contentHash: attachment.contentHash,
    })),
  });

export const draftProviderMessageId = (snapshotId: string): string => `<cloud-draft-${snapshotId}@cloud.invalid>`;

/** The HTML part of a Markdown draft's copy. A body that cannot be read as Markdown goes with its text part alone. */
const draftHtml = (content: DraftProviderContent): string | undefined => {
  if (content.format !== "markdown") return undefined;
  try {
    return mailMarkdownHtml(content.body);
  } catch {
    return undefined;
  }
};

export const buildDraftProviderMimeStream = (params: {
  snapshotId: string;
  draftId: string;
  content: DraftProviderContent;
  fingerprint: string;
  messageId: string;
  date: Date;
  openAttachment: (blobId: string) => Readable;
}): Readable => {
  const composer = new MailComposer({
    from: formatAddress(params.content.from),
    replyTo: params.content.replyTo ?? undefined,
    to: params.content.to.map(formatAddress),
    cc: params.content.cc.map(formatAddress),
    bcc: params.content.bcc.map(formatAddress),
    subject: params.content.subject,
    // Import removes one transport line ending from every provider copy (`removeMimeTransportLineEnding`).
    // Adding it here keeps Cloud's own copy identical on the way back, also for a body that ends in a line
    // break; otherwise the sync took the copy for an outside edit and raised the revision under the composer.
    text: `${params.content.body}\n`,
    html: draftHtml(params.content),
    messageId: params.messageId,
    date: params.date,
    inReplyTo: params.content.inReplyTo ?? undefined,
    references: params.content.references,
    headers: {
      "X-Cloud-Draft-ID": params.draftId,
      "X-Cloud-Draft-Revision": String(params.content.revision),
      "X-Cloud-Draft-Snapshot": params.snapshotId,
      "X-Cloud-Draft-Fingerprint": params.fingerprint,
      "X-Cloud-Draft-Format": params.content.format,
    },
    attachments: params.content.attachments.map((attachment) => ({
      filename: attachment.filename,
      contentType: attachment.contentType,
      content: params.openAttachment(attachment.blobId),
    })),
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const compiled = composer.compile();
  compiled.keepBcc = true;
  return compiled.createReadStream();
};
