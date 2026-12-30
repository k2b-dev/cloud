import type { PageParams, Paginated, ServiceError } from "@k2b/stdlib";
import { z } from "zod";
import { type RequestActor, ServiceAccountSchema, UserSchema } from "./shared";

export const PlatformPermissionSchema = z.enum([
  "mail:send",
  "mail:read",
  "resources:readers",
  "geo:query",
  "accounts:source",
  "accounts:sign-in",
]);
export type PlatformPermission = z.infer<typeof PlatformPermissionSchema>;
export const MailRetentionSchema = z.object({ contentDays: z.int().min(1).max(36500), recordDays: z.int().min(1).max(36500) }).strict();
export type MailRetention = z.infer<typeof MailRetentionSchema> & {
  unreadable?: Partial<Record<"outgoing_mail.content_retention_days" | "outgoing_mail.record_retention_days", boolean>>;
};

export const MailProfileKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
const headerText = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/[\r\n\0]/.test(value), "Header must not contain control characters");
export const MailImapInputSchema = z
  .object({
    host: z
      .string()
      .trim()
      .min(1)
      .max(253)
      .refine((value) => !/[\s/@\0]/.test(value), "Use an IMAP hostname"),
    port: z.int().min(1).max(65535),
    secure: z.boolean(),
    user: z.string().trim().min(1).max(320),
    password: z.string().max(16384).nullable().optional(),
    folder: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((value) => !/[\x00-\x1f\x7f]/.test(value), "Folder must not contain control characters"),
  })
  .strict();
export const MailProfileInputSchema = z
  .object({
    name: headerText,
    fromAddress: z.email().max(320),
    fromName: headerText.nullable(),
    smtpHost: z
      .string()
      .trim()
      .min(1)
      .max(253)
      .refine((value) => !/[\s/@\0]/.test(value), "Use an SMTP hostname"),
    smtpPort: z.int().min(1).max(65535),
    smtpSecure: z.boolean(),
    smtpUser: z.string().max(320).nullable(),
    smtpPassword: z.string().max(16384).nullable().optional(),
    imap: MailImapInputSchema.nullable().optional(),
    pacePerMinute: z.int().min(1).max(6000),
    dailyRecipientLimit: z.int().min(1).max(2147483647).nullable(),
    maxAttachmentBytes: z.int().min(1).max(26214400),
    revision: z.int().min(1).max(2147483647).optional(),
  })
  .strict();
export type MailProfileInput = z.infer<typeof MailProfileInputSchema>;
export const MailAppAccessSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("default") }).strict(),
  z.object({ mode: z.literal("selected"), profiles: z.array(MailProfileKeySchema) }).strict(),
]);
export type MailAppAccess = z.infer<typeof MailAppAccessSchema>;
export const MailProfileSchema = z.object({
  key: MailProfileKeySchema,
  name: z.string(),
  from: z.email(),
  default: z.boolean(),
  maxAttachmentBytes: z.int(),
  quota: z.object({ dailyRecipients: z.int().nullable(), usedLast24h: z.int() }),
});
export type MailProfile = z.infer<typeof MailProfileSchema>;
export const MailErrorCodeSchema = z.enum([
  "bad_input",
  "profile_not_allowed",
  "app_not_allowed",
  "profile_required",
  "quota_exceeded",
  "backlog_full",
  "attachments_too_large",
  "attachment_storage_full",
  "profile_removed",
  "attachment_lost",
  "cancelled_by_admin",
  "message_unknown",
  "batch_unknown",
  "message_not_queued",
  "mail_unavailable",
  "mail_not_declared",
  "profile_unknown",
  "profile_exists",
  "profile_is_default",
  "revision_conflict",
  "invalid_profile",
  "smtp_failed",
]);
export type MailErrorCode = z.infer<typeof MailErrorCodeSchema>;
export const MailBounceErrorCodeSchema = z.enum([
  "open_failed",
  "target_blocked",
  "search_failed",
  "apply_failed",
  "save_failed",
  "interrupted",
]);
export type MailBounceErrorCode = z.infer<typeof MailBounceErrorCodeSchema>;
export const AdminMailProfileSchema = MailProfileInputSchema.omit({ smtpPassword: true, revision: true, imap: true }).extend({
  key: MailProfileKeySchema,
  hasPassword: z.boolean(),
  imap: MailImapInputSchema.omit({ password: true }).extend({ hasPassword: z.boolean() }).nullable(),
  bounces: z.object({ checkedAt: z.string().nullable(), error: MailBounceErrorCodeSchema.nullable() }).nullable(),
  isDefault: z.boolean(),
  revision: z.int(),
  createdAt: z.string(),
  updatedAt: z.string(),
  updatedBy: z.string().nullable(),
  appCount: z.int(),
  /**
   * Recipients of this profile's mails in the last 24 hours, cancelled mails left out: the same count as an app's
   * `quota.usedLast24h`, summed over every app that sends through the profile.
   */
  usedLast24h: z.int(),
});
export type AdminMailProfile = z.infer<typeof AdminMailProfileSchema>;
export const AdminMailAppSchema = z.object({
  appId: z.string(),
  name: z.string(),
  registered: z.boolean(),
  declared: z.boolean(),
  mode: z.enum(["default", "selected"]),
  profiles: z.array(z.string()),
  /** Whether the registered app declares `mail:read`; grants in `logApps` only apply with it. */
  readDeclared: z.boolean(),
  /** Other apps whose send log this app may read, besides its own. */
  logApps: z.array(z.string()),
  /** Subset of logApps with explicit content access. Missing on older servers. */
  logContentApps: z.array(z.string()).optional(),
});
export type AdminMailApp = z.infer<typeof AdminMailAppSchema>;
/** Application IDs as registered, like sender access; Core's own mail is never readable by apps. */
export const MailLogAppIdSchema = z.string().min(1);
/** How many other apps' send logs an administrator can let one app read. */
const MAIL_LOG_GRANT_LIMIT = 100;
export const MailLogAccessSchema = z
  .object({
    apps: z.array(MailLogAppIdSchema).max(MAIL_LOG_GRANT_LIMIT),
    contentApps: z.array(MailLogAppIdSchema).max(MAIL_LOG_GRANT_LIMIT).optional(),
  })
  .strict()
  .refine((value) => new Set(value.apps).size === value.apps.length && !value.apps.includes("core"), "Choose distinct apps other than core")
  .refine(
    ({ apps, contentApps = [] }) => new Set(contentApps).size === contentApps.length && contentApps.every((id) => apps.includes(id)),
    "Content apps must be a distinct subset of apps",
  );
export type MailLogAccess = z.infer<typeof MailLogAccessSchema>;

export const MailStatusSchema = z.enum(["queued", "sending", "sent", "failed", "bounced", "cancelled"]);
export type MailStatus = z.infer<typeof MailStatusSchema>;
export type MailAttachment = {
  filename: string;
  contentType: string;
  content: Uint8Array | Blob | ReadableStream<Uint8Array>;
};
const body = z
  .string()
  .refine((value) => !value.includes("\0"), "Body must not contain NUL")
  .max(512 * 1024)
  .refine((value) => new TextEncoder().encode(value).byteLength <= 512 * 1024, "Body exceeds 512 KiB");
const safeHeader = z.string().refine((value) => !/[\r\n\0]/.test(value), "Header must not contain control characters");
const allowedHeaders = new Set([
  "list-id",
  "list-unsubscribe",
  "list-unsubscribe-post",
  "in-reply-to",
  "references",
  "auto-submitted",
  "precedence",
]);
export const MailHeadersSchema = z.record(z.string(), safeHeader).refine((headers) => {
  let bytes = 0;
  const seen = new Set<string>();
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (!/^[\x21-\x39\x3B-\x7E]+$/.test(name) || seen.has(lower)) return false;
    seen.add(lower);
    if (!(lower.startsWith("x-") && !lower.startsWith("x-cloud-")) && !allowedHeaders.has(lower)) return false;
    bytes += new TextEncoder().encode(`${name}: ${value}\r\n`).byteLength;
  }
  return bytes <= 8192;
}, "Invalid mail headers or headers exceed 8 KiB");
const referenceText = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => !value.includes("\0"), "Reference must not contain NUL");
const ref = z.object({ scope: referenceText, id: referenceText }).strict();
const mailAddress = z.email({ pattern: z.regexes.html5Email }).max(320);
export const MailMessageSchema = z
  .object({
    to: z.array(mailAddress).min(1).max(50),
    subject: safeHeader.max(998),
    text: body,
    html: body.optional(),
    fromName: safeHeader.max(998).optional(),
    replyTo: mailAddress.optional(),
    attachments: z
      .array(
        z
          .object({
            filename: safeHeader.min(1).max(998),
            contentType: safeHeader.min(1).max(998),
            content: z.custom<MailAttachment["content"]>(
              (value) => value instanceof Uint8Array || value instanceof Blob || value instanceof ReadableStream,
            ),
          })
          .strict(),
      )
      .max(20)
      .optional(),
    headers: MailHeadersSchema.optional(),
    profile: MailProfileKeySchema.optional(),
    ref: ref.optional(),
    actor: z
      .custom<RequestActor>((value) => {
        if (!value || typeof value !== "object" || !("kind" in value)) return false;
        if (value.kind === "user" && "user" in value) return UserSchema.safeParse(value.user).success;
        return (
          value.kind === "service_account" && "serviceAccount" in value && ServiceAccountSchema.safeParse(value.serviceAccount).success
        );
      })
      .optional(),
    key: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => !value.includes("\0"), "Key must not contain NUL")
      .optional(),
  })
  .strict();
export type MailMessage = z.infer<typeof MailMessageSchema>;
export const MailBatchSchema = z
  .array(MailMessageSchema)
  .min(1)
  .max(1000)
  .refine((messages) => {
    const keys = messages.flatMap((message) => (message.key === undefined ? [] : [message.key]));
    return new Set(keys).size === keys.length;
  }, "Duplicate outgoing mail keys in a batch");
export const MailFilterSchema = z
  .object({
    ref: ref.partial({ id: true }).optional(),
    ids: z.array(z.uuid()).max(100).optional(),
    batchId: z.uuid().optional(),
    status: z.array(MailStatusSchema).max(6).optional(),
    since: z.iso.datetime({ offset: true }).optional(),
    /** Exclusive upper bound on `createdAt`. */
    until: z.iso.datetime({ offset: true }).optional(),
    /**
     * Apps whose records to read; omitted means only the calling app. Others need `mail:read` and an
     * administrator grant. Holds everything `mail.readableApps()` returns: the caller and every grant.
     */
    apps: z
      .array(MailLogAppIdSchema)
      .min(1)
      .max(MAIL_LOG_GRANT_LIMIT + 1)
      .refine((apps) => new Set(apps).size === apps.length, "Choose distinct apps")
      .optional(),
    /**
     * Case-insensitive substring of a recipient address or the subject. Three letters or digits in a row
     * give the trigram index something to look up; without them every record would be a candidate.
     */
    q: z
      .string()
      .refine((value) => !/[\x00-\x1f\x7f]/.test(value), "Search must not contain control characters")
      .trim()
      .max(200)
      .regex(/[\p{L}\p{N}]{3}/u, "Search needs three letters or digits in a row")
      .optional(),
    /** One recipient address, matched exactly but case-insensitively. */
    recipient: z.string().trim().pipe(mailAddress).optional(),
  })
  .strict();
export type MailFilter = z.infer<typeof MailFilterSchema>;
export const MailRecordSchema = z.object({
  id: z.uuid(),
  /** The app that sent the record. */
  appId: z.string(),
  batchId: z.uuid().optional(),
  profile: z.string(),
  ref: ref.optional(),
  to: z.array(z.string()),
  subject: z.string(),
  text: z.string().optional(),
  attachments: z.array(z.object({ filename: z.string(), contentType: z.string(), size: z.int().nonnegative(), sha256: z.string() })),
  status: MailStatusSchema,
  error: z.string().optional(),
  failures: z.array(z.object({ recipient: z.string(), reason: z.string(), at: z.string() })),
  attempts: z.int(),
  actor: z.object({ id: z.string(), name: z.string() }).optional(),
  createdAt: z.string(),
  sentAt: z.string().optional(),
  contentPurgedAt: z.string().optional(),
});
export type MailRecord = z.infer<typeof MailRecordSchema>;
const historyPerson = z.object({ id: z.string(), name: z.string().optional(), avatarHash: z.string().optional() });
export const AdminMailRecordSchema = MailRecordSchema.omit({ text: true }).extend({
  errorCode: z.string().optional(),
  response: z.string().optional(),
  /** The mail lets its reader into an account. Its content is never shown, and is removed once the mail is sent or given up. */
  carriesAccess: z.boolean().optional(),
  /** Who sent it, for the shared display of who did something (`historyActorLabel`). Absent for mail of an app itself. */
  sentBy: z
    .object({
      person: historyPerson.nullable(),
      account: historyPerson.extend({ deleted: z.literal(true).optional() }).nullable(),
    })
    .optional(),
});
export type AdminMailRecord = z.infer<typeof AdminMailRecordSchema>;
/** Extends the shared offset-page shape with stable keyset navigation. */
export type MailPageParams = PageParams & { cursor?: string };
export type MailPage<T = MailRecord> = Paginated<T> & { nextCursor?: string };
export const MailPageParamsSchema = z
  .object({ page: z.int().min(1).optional(), perPage: z.int().min(1).max(100).optional(), cursor: z.string().max(1024).optional() })
  .strict();
export const AdminMailFilterSchema = MailFilterSchema.omit({ apps: true }).extend({
  app: z.string().min(1).optional(),
  profile: MailProfileKeySchema.optional(),
  /** Administrators search a recipient substring. */
  recipient: z.string().max(320).optional(),
});
export type AdminMailFilter = z.infer<typeof AdminMailFilterSchema>;
/**
 * What a failed `mail.send` or `mail.enqueue` proves.
 *
 * - `not_accepted`: the call recorded no message and never will. Except for `bad_input` and `mail_not_declared`, which come
 *   before the key lookup, the same holds for earlier calls with the same `key` that have returned.
 * - `unknown`: a message may be recorded. Repeat the call with the same `key`; it returns the record or settles the outcome.
 */
export type MailAcceptance = "not_accepted" | "unknown";
export type MailServiceError = ServiceError<MailErrorCode> & {
  limit?: number;
  used?: number;
  requested?: number;
  /** Set on every error of `mail.send` and `mail.enqueue`. Only `mail_unavailable` can be `unknown`. */
  acceptance?: MailAcceptance;
};
export const MailAcceptWithinSchema = z.int().min(1).max(2_147_483_647).optional();
export type MailEnqueueOptions = {
  /**
   * The longest the whole call may take until the mail is accepted, in whole milliseconds: access and quota checks,
   * attachment uploads, and waits for database locks. A call that ends before it sent its COMMIT is `not_accepted`.
   */
  acceptWithinMs?: number;
};
export type MailSendOptions = MailEnqueueOptions & {
  /** Ends only the wait for delivery after the mail was accepted. */
  signal?: AbortSignal;
};

/** One audited read; no HTML, headers, or attachment bytes. */
export type MailContent = { purged: true; contentPurgedAt: string } | { purged: false; text: string | null; attachmentNames: string[] };
/** Pass a currently authenticated server context, never browser JSON or a stored actor snapshot. */
export type MailContentContext = { actor: RequestActor; requestId?: string };
