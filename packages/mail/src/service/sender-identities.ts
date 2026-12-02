import { sql } from "@k2b/cloud";
import { audit, toPgUuidArray } from "@k2b/cloud/services";
import { err, fail, isServiceError, ok, type Result } from "@k2b/stdlib";
import { z } from "zod";
import {
  type CreateSenderIdentityInput,
  createSenderIdentityInputSchema,
  type DefaultSenderSetupInput,
  defaultSenderSetupInputSchema,
  type MailAddress,
  type MailComposeFormat,
  type MailPriority,
  parseProviderLimitSnapshot,
  type SenderIdentity,
  type SmtpTransportCapabilities,
  smtpTransportCapabilitiesSchema,
  type UpdateSenderIdentityInput,
} from "../contracts";
import { withShortIdDb } from "../lib/short-id";
import { requireMailboxAccess, requireMailboxPermission } from "./access";
import { normalizeEmailAddress } from "./address-normalization";
import { auditActorFromRequest, type MailRequestContext } from "./auth";
import { queueSenderVerification } from "./commands";
import { resolveRoleFolder } from "./folders";
import { enqueueMailInvalidation, mailLive } from "./live";
import { listMailboxes } from "./mailboxes";
import { attemptSenderVerification } from "./sender-verification";

const internalCreateSenderIdentityInputSchema = createSenderIdentityInputSchema.extend({
  defaultSignatureTemplateId: z.string().uuid().nullable().optional(),
  sentFolderId: z.string().uuid().nullable().optional(),
  draftsFolderId: z.string().uuid().nullable().optional(),
});

type DbIdentity = {
  id: string;
  mailbox_id: string;
  label: string;
  display_name: string;
  from_address: string;
  reply_to: string | null;
  default_cc: MailAddress[] | string;
  default_bcc: MailAddress[] | string;
  default_format: MailComposeFormat;
  default_priority: MailPriority;
  default_delivery_receipt: boolean;
  default_read_receipt: boolean;
  vcard: string | null;
  envelope_sender: string | null;
  default_signature_template_id: string | null;
  automation_policy: "disabled" | "mailbox";
  sent_folder_id: string | null;
  drafts_folder_id: string | null;
  is_default: boolean;
  status: SenderIdentity["status"];
  status_reason: SenderIdentity["statusReason"];
  pending_verification_command_id: string | null;
  transport_host: string | null;
  transport_port: number | null;
  transport_tls_mode: "implicit" | "starttls" | null;
  transport_username: string | null;
  transport_secret_kind: "password" | null;
  transport_secret_is_set: boolean;
  transport_revision: number | null;
  transport_status: "active" | "degraded" | "revoked" | null;
  transport_capabilities: SmtpTransportCapabilities | string | null;
  transport_last_verified_at: Date | string | null;
  transport_last_error_message: string | null;
  mailbox_limit_snapshot: unknown;
  created_at: Date | string;
  updated_at: Date | string;
};

type SqlClient = typeof sql;

/** The verification commands of `si` that wait behind provider work or run now. */
const pendingVerification = (columns: Bun.SQL.Query<unknown>) => sql`
  ${columns}
  FROM mail.commands verification
  WHERE verification.mailbox_id = si.mailbox_id
    AND verification.kind = 'verify_sender_identity'
    AND verification.state IN ('queued', 'executing')
    AND verification.target ->> 'senderIdentityId' = si.id::text
`;

const identityColumns = () => sql`
  si.id,
  si.mailbox_id,
  si.label,
  si.display_name,
  si.from_address,
  si.reply_to,
  si.default_cc,
  si.default_bcc,
  si.default_format,
  si.default_priority,
  si.default_delivery_receipt,
  si.default_read_receipt,
  si.vcard,
  si.envelope_sender,
  (
    SELECT signature_default.template_id
    FROM mail.compose_signature_defaults signature_default
    WHERE signature_default.mailbox_id = si.mailbox_id
      AND signature_default.sender_identity_id = si.id
      AND signature_default.user_id IS NULL
  ) AS default_signature_template_id,
  si.automation_policy,
  si.sent_folder_id,
  si.drafts_folder_id,
  si.is_default,
  si.status,
  CASE
    WHEN si.status IN ('verified', 'disabled') THEN NULL
    WHEN EXISTS (${pendingVerification(sql`SELECT 1`)}) THEN 'verification_pending'
    WHEN si.status = 'rejected' THEN 'provider_rejected'
    WHEN si.sent_folder_id IS NULL AND NOT EXISTS (
      SELECT 1
      FROM mail.sender_identity_bindings identity_binding
      WHERE identity_binding.sender_identity_id = si.id AND identity_binding.saves_sent_automatically
    ) THEN 'sent_folder_missing'
    ELSE 'verification_required'
  END AS status_reason,
  (${pendingVerification(sql`SELECT verification.id`)} ORDER BY verification.created_at DESC, verification.id DESC LIMIT 1)
    AS pending_verification_command_id,
  (SELECT transport.host FROM mail.sender_identity_transports transport WHERE transport.sender_identity_id = si.id) AS transport_host,
  (SELECT transport.port FROM mail.sender_identity_transports transport WHERE transport.sender_identity_id = si.id) AS transport_port,
  (SELECT transport.tls_mode FROM mail.sender_identity_transports transport WHERE transport.sender_identity_id = si.id) AS transport_tls_mode,
  (SELECT transport.username FROM mail.sender_identity_transports transport WHERE transport.sender_identity_id = si.id) AS transport_username,
  (SELECT transport.secret_kind FROM mail.sender_identity_transports transport WHERE transport.sender_identity_id = si.id) AS transport_secret_kind,
  COALESCE((SELECT transport.encrypted_secret IS NOT NULL FROM mail.sender_identity_transports transport WHERE transport.sender_identity_id = si.id), false) AS transport_secret_is_set,
  (SELECT transport.revision FROM mail.sender_identity_transports transport WHERE transport.sender_identity_id = si.id) AS transport_revision,
  (SELECT transport.status FROM mail.sender_identity_transports transport WHERE transport.sender_identity_id = si.id) AS transport_status,
  (SELECT transport.capabilities FROM mail.sender_identity_transports transport WHERE transport.sender_identity_id = si.id) AS transport_capabilities,
  (SELECT transport.last_verified_at FROM mail.sender_identity_transports transport WHERE transport.sender_identity_id = si.id) AS transport_last_verified_at,
  (SELECT transport.last_error_message FROM mail.sender_identity_transports transport WHERE transport.sender_identity_id = si.id) AS transport_last_error_message,
  (
    SELECT connection.limit_snapshot
    FROM mail.provider_connections connection
    WHERE connection.owner_mailbox_id = si.mailbox_id
      AND connection.status = 'active'
    LIMIT 1
  ) AS mailbox_limit_snapshot,
  si.created_at,
  si.updated_at
`;

const parseTransportCapabilities = (value: DbIdentity["transport_capabilities"]): SmtpTransportCapabilities => {
  if (!value) return { dsn: false, size: false, maxMessageBytes: null };
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return smtpTransportCapabilitiesSchema.parse(parsed);
  } catch {
    return { dsn: false, size: false, maxMessageBytes: null };
  }
};

const mailboxTransportCapabilities = (value: unknown): SmtpTransportCapabilities => {
  const smtp = parseProviderLimitSnapshot(value).smtp;
  return {
    dsn: smtp.dsn,
    size: smtp.status === "supported",
    maxMessageBytes: smtp.maxMessageBytes,
  };
};

const mapIdentity = (row: DbIdentity): SenderIdentity => ({
  id: row.id,
  mailboxId: row.mailbox_id,
  label: row.label,
  displayName: row.display_name,
  fromAddress: row.from_address,
  replyTo: row.reply_to,
  defaultCc: typeof row.default_cc === "string" ? (JSON.parse(row.default_cc) as MailAddress[]) : row.default_cc,
  defaultBcc: typeof row.default_bcc === "string" ? (JSON.parse(row.default_bcc) as MailAddress[]) : row.default_bcc,
  defaultFormat: row.default_format,
  defaultPriority: row.default_priority,
  defaultDeliveryReceipt: row.default_delivery_receipt,
  defaultReadReceipt: row.default_read_receipt,
  vcard: row.vcard,
  envelopeSender: row.envelope_sender,
  defaultSignatureTemplateId: row.default_signature_template_id,
  transport: row.transport_host
    ? {
        mode: "custom",
        host: row.transport_host,
        port: row.transport_port,
        tlsMode: row.transport_tls_mode,
        username: row.transport_username,
        secret: { kind: row.transport_secret_kind, isSet: row.transport_secret_is_set },
        revision: row.transport_revision ?? 0,
        status: row.transport_status ?? "revoked",
        capabilities: parseTransportCapabilities(row.transport_capabilities),
        lastVerifiedAt: row.transport_last_verified_at
          ? (row.transport_last_verified_at instanceof Date
              ? row.transport_last_verified_at
              : new Date(row.transport_last_verified_at)
            ).toISOString()
          : null,
        lastError: row.transport_last_error_message,
      }
    : {
        mode: "mailbox",
        host: null,
        port: null,
        tlsMode: null,
        username: null,
        secret: { kind: null, isSet: false },
        revision: 0,
        status: "active",
        capabilities: mailboxTransportCapabilities(row.mailbox_limit_snapshot),
        lastVerifiedAt: null,
        lastError: null,
      },
  authenticationPolicy: { automation: row.automation_policy },
  sentFolderId: row.sent_folder_id,
  draftsFolderId: row.drafts_folder_id,
  isDefault: row.is_default,
  status: row.status,
  statusReason: row.status_reason,
  pendingVerificationCommandId: row.pending_verification_command_id,
  createdAt: (row.created_at instanceof Date ? row.created_at : new Date(row.created_at)).toISOString(),
  updatedAt: (row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at)).toISOString(),
});

const mapIdentities = (rows: DbIdentity[]): SenderIdentity[] => rows.map(mapIdentity);

const normalizeAddresses = (addresses: MailAddress[]): MailAddress[] => {
  const normalized = new Map<string, MailAddress>();
  for (const address of addresses) {
    const key = normalizeEmailAddress(address.address) ?? address.address.trim().toLowerCase();
    if (!normalized.has(key)) {
      normalized.set(key, {
        ...(address.name?.trim() ? { name: address.name.trim() } : {}),
        address: key,
      });
    }
  }
  return [...normalized.values()];
};

const setMailboxDefaultSignature = async (params: {
  db: SqlClient;
  mailboxId: string;
  senderIdentityId: string;
  templateId: string | null | undefined;
}): Promise<Result<void>> => {
  if (params.templateId === undefined) return ok();
  if (params.templateId === null) {
    await params.db`
      DELETE FROM mail.compose_signature_defaults
      WHERE mailbox_id = ${params.mailboxId}::uuid
        AND sender_identity_id = ${params.senderIdentityId}::uuid
        AND user_id IS NULL
    `;
    return ok();
  }
  const [template] = await params.db<{ id: string }[]>`
    SELECT id
    FROM mail.compose_templates
    WHERE id = ${params.templateId}::uuid
      AND mailbox_id = ${params.mailboxId}::uuid
      AND kind = 'signature'
      AND scope = 'mailbox'
      AND archived_at IS NULL
    FOR SHARE
  `;
  if (!template) return fail(err.badInput("The selected mailbox signature is not available"));
  await params.db`
    INSERT INTO mail.compose_signature_defaults (
      mailbox_id, sender_identity_id, user_id, template_id, revision, updated_at
    ) VALUES (
      ${params.mailboxId}::uuid,
      ${params.senderIdentityId}::uuid,
      NULL,
      ${template.id}::uuid,
      1,
      now()
    )
    ON CONFLICT (mailbox_id, sender_identity_id) WHERE user_id IS NULL
    DO UPDATE SET
      template_id = EXCLUDED.template_id,
      revision = mail.compose_signature_defaults.revision + 1,
      updated_at = now()
  `;
  return ok();
};

const foldersBelongToMailbox = async (mailboxId: string, folderIds: Array<string | null | undefined>, db: typeof sql): Promise<boolean> => {
  const ids = folderIds.filter((id): id is string => Boolean(id));
  if (ids.length === 0) return true;
  const [row] = await db<{ count: number }[]>`
    SELECT COUNT(*)::int AS count
    FROM mail.folders f
    JOIN mail.remote_resources rr ON rr.id = f.remote_resource_id
    WHERE rr.mailbox_id = ${mailboxId}::uuid
      AND f.id IN (SELECT value::uuid FROM jsonb_array_elements_text(${ids}::jsonb))
  `;
  return row?.count === new Set(ids).size;
};

/** The mailbox's Sent or Drafts folder, or `null` when discovery found none or several without a configured choice. */
const roleFolderId = async (mailboxId: string, role: "sent" | "drafts", db: SqlClient): Promise<string | null> => {
  const folder = await resolveRoleFolder(mailboxId, role, db);
  return folder.ok ? folder.data.id : null;
};

const requireLockedMailboxAdmin = async (context: MailRequestContext, mailboxId: string, db: SqlClient) => {
  const [mailbox] = await db<{ id: string }[]>`
    SELECT id
    FROM mail.mailboxes
    WHERE id = ${mailboxId}::uuid AND deleted_at IS NULL
    FOR UPDATE
  `;
  if (!mailbox) return fail(err.notFound("Mailbox"));
  return requireMailboxPermission(context, mailboxId, "admin", db);
};

export const createSenderIdentity = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  input: CreateSenderIdentityInput;
}): Promise<Result<SenderIdentity>> => {
  const parsed = internalCreateSenderIdentityInputSchema.safeParse(params.input);
  if (!parsed.success) return fail(err.badInput(parsed.error.issues[0]?.message ?? "Invalid sender identity"));
  try {
    const result = await sql.begin(async (tx) => {
      const allowed = await requireLockedMailboxAdmin(params.context, params.mailboxId, tx);
      if (!allowed.ok) return allowed;
      // A folder left out takes the mailbox's discovered role folder; an explicit choice, `null` included, stays.
      const sentFolderId =
        parsed.data.sentFolderId === undefined ? await roleFolderId(params.mailboxId, "sent", tx) : parsed.data.sentFolderId;
      const draftsFolderId =
        parsed.data.draftsFolderId === undefined ? await roleFolderId(params.mailboxId, "drafts", tx) : parsed.data.draftsFolderId;
      const fromAddress = normalizeEmailAddress(parsed.data.fromAddress) ?? parsed.data.fromAddress.trim().toLowerCase();
      if (!(await foldersBelongToMailbox(params.mailboxId, [sentFolderId, draftsFolderId], tx))) {
        return fail(err.badInput("Sender identity folder mapping does not belong to this mailbox"));
      }
      const [count] = await tx<{ count: number }[]>`
        SELECT COUNT(*)::int AS count FROM mail.sender_identities WHERE mailbox_id = ${params.mailboxId}::uuid AND status <> 'disabled'
      `;
      const isDefault = parsed.data.isDefault ?? (count?.count ?? 0) === 0;
      if (isDefault) {
        await tx`UPDATE mail.sender_identities SET is_default = false WHERE mailbox_id = ${params.mailboxId}::uuid`;
      }
      const rows = await withShortIdDb(
        tx,
        "senderIdentity",
        (db, shortId) => db<DbIdentity[]>`
        INSERT INTO mail.sender_identities AS si (
          short_id,
          mailbox_id,
          label,
          display_name,
          from_address,
          reply_to,
          default_cc,
          default_bcc,
          default_format,
          default_priority,
          default_delivery_receipt,
          default_read_receipt,
          vcard,
          envelope_sender,
          automation_policy,
          sent_folder_id,
          drafts_folder_id,
          is_default,
          status
        )
        VALUES (
          ${shortId},
          ${params.mailboxId}::uuid,
          ${parsed.data.label},
          ${parsed.data.displayName},
          ${fromAddress},
          ${parsed.data.replyTo ? (normalizeEmailAddress(parsed.data.replyTo) ?? parsed.data.replyTo.trim().toLowerCase()) : null},
          ${normalizeAddresses(parsed.data.defaultCc)}::jsonb,
          ${normalizeAddresses(parsed.data.defaultBcc)}::jsonb,
          ${parsed.data.defaultFormat},
          ${parsed.data.defaultPriority},
          ${parsed.data.defaultDeliveryReceipt},
          ${parsed.data.defaultReadReceipt},
          ${parsed.data.vcard ?? null},
          ${
            parsed.data.envelopeSender
              ? (normalizeEmailAddress(parsed.data.envelopeSender) ?? parsed.data.envelopeSender.trim().toLowerCase())
              : null
          },
          ${"disabled"},
          ${sentFolderId}::uuid,
          ${draftsFolderId}::uuid,
          ${isDefault},
          'unverified'
        )
        RETURNING ${identityColumns()}
      `,
      );
      const [row] = rows;
      if (!row) throw new Error("Sender identity insert returned no row");
      const signature = await setMailboxDefaultSignature({
        db: tx,
        mailboxId: params.mailboxId,
        senderIdentityId: row.id,
        templateId: parsed.data.defaultSignatureTemplateId,
      });
      if (!signature.ok) throw signature.error;
      const [created] = await tx<DbIdentity[]>`
        SELECT ${identityColumns()}
        FROM mail.sender_identities si
        WHERE si.id = ${row.id}::uuid
      `;
      if (!created) throw new Error("Created sender identity could not be reloaded");
      await audit.record(
        {
          action: "mail.sender_identity.create",
          outcome: "allowed",
          actor: auditActorFromRequest(params.context),
          target: { type: "sender_identity", id: created.id, label: created.label },
          requestId: params.context.requestId,
          metadata: {
            mailboxId: params.mailboxId,
            fromAddress: created.from_address,
          },
        },
        tx,
      );
      await enqueueMailInvalidation(tx, { mailboxId: params.mailboxId });
      return ok(mapIdentity(created));
    });
    if (result.ok) mailLive.wake();
    return result;
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "23505") return fail(err.conflict("Sender identity already exists"));
    if (isServiceError(error)) return fail(error);
    return fail(err.internal("Failed to create sender identity"));
  }
};

export const listSenderIdentities = async (context: MailRequestContext, mailboxId: string): Promise<Result<SenderIdentity[]>> => {
  const allowed = await requireMailboxAccess(context, mailboxId, "read");
  if (!allowed.ok) return allowed;
  const rows = await sql<DbIdentity[]>`
    SELECT ${identityColumns()}
    FROM mail.sender_identities si
    WHERE si.mailbox_id = ${mailboxId}::uuid AND si.status <> 'disabled'
    ORDER BY si.is_default DESC, lower(si.label), si.id
  `;
  return ok(mapIdentities(rows));
};

/** A sender in a mailbox the caller may write to, for the compose "From" picker across mailboxes. */
export type WritableSenderIdentity = SenderIdentity & { mailboxName: string };

/**
 * The senders of every mailbox in which the caller has mailbox-wide write: the "From" picker offers them, and picking
 * one of another mailbox moves the draft there. Unverified senders are included with their status, disabled ones
 * are not. Ordered by mailbox name, then the default sender, then label. At most the sidebar's 200 mailboxes.
 */
export const listWritableSenderIdentities = async (context: MailRequestContext): Promise<Result<{ items: WritableSenderIdentity[] }>> => {
  const mailboxes = await listMailboxes(context, 200, undefined, undefined, "write");
  if (!mailboxes.ok) return mailboxes;
  // Assigned-only write reaches single conversations, never a new message, so it cannot take a moved draft.
  const writable = mailboxes.data.filter((mailbox) => mailbox.accessScope === "mailbox");
  if (writable.length === 0) return ok({ items: [] });
  const names = new Map(writable.map((mailbox) => [mailbox.id, mailbox.name]));
  const rows = await sql<DbIdentity[]>`
    SELECT ${identityColumns()}
    FROM mail.sender_identities si
    WHERE si.mailbox_id = ANY(${toPgUuidArray([...names.keys()])}::uuid[]) AND si.status <> 'disabled'
  `;
  const items = mapIdentities(rows).map((identity) => ({ ...identity, mailboxName: names.get(identity.mailboxId) ?? "" }));
  items.sort(
    (a, b) =>
      a.mailboxName.localeCompare(b.mailboxName) ||
      a.mailboxId.localeCompare(b.mailboxId) ||
      Number(b.isDefault) - Number(a.isDefault) ||
      a.label.localeCompare(b.label) ||
      a.id.localeCompare(b.id),
  );
  return ok({ items });
};

export const updateSenderIdentity = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  senderIdentityId: string;
  input: UpdateSenderIdentityInput;
}): Promise<Result<SenderIdentity>> => {
  const parsed = { data: params.input };
  let changed = false;
  try {
    const result = await sql.begin(async (tx) => {
      const permission = await requireLockedMailboxAdmin(params.context, params.mailboxId, tx);
      if (!permission.ok) return permission;
      const [current] = await tx<DbIdentity[]>`
        SELECT ${identityColumns()}
        FROM mail.sender_identities si
        WHERE si.id = ${params.senderIdentityId}::uuid
          AND si.mailbox_id = ${params.mailboxId}::uuid
        FOR UPDATE OF si
      `;
      if (!current) return fail(err.notFound("Sender identity"));
      const sentFolderId =
        parsed.data.sentFolderId === undefined
          ? current.sent_folder_id
          : parsed.data.sentFolderId === null
            ? null
            : parsed.data.sentFolderId;
      const draftsFolderId =
        parsed.data.draftsFolderId === undefined
          ? current.drafts_folder_id
          : parsed.data.draftsFolderId === null
            ? null
            : parsed.data.draftsFolderId;
      if ((parsed.data.sentFolderId && !sentFolderId) || (parsed.data.draftsFolderId && !draftsFolderId)) {
        return fail(err.badInput("Sender identity folder mapping does not belong to this mailbox"));
      }
      if (!(await foldersBelongToMailbox(params.mailboxId, [sentFolderId, draftsFolderId], tx))) {
        return fail(err.badInput("Sender identity folder mapping does not belong to this mailbox"));
      }
      const fromAddress = parsed.data.fromAddress
        ? (normalizeEmailAddress(parsed.data.fromAddress) ?? parsed.data.fromAddress.trim().toLowerCase())
        : current.from_address;
      const replyTo =
        parsed.data.replyTo === undefined
          ? current.reply_to
          : parsed.data.replyTo
            ? (normalizeEmailAddress(parsed.data.replyTo) ?? parsed.data.replyTo.trim().toLowerCase())
            : null;
      const envelopeSender =
        parsed.data.envelopeSender === undefined
          ? current.envelope_sender
          : parsed.data.envelopeSender
            ? (normalizeEmailAddress(parsed.data.envelopeSender) ?? parsed.data.envelopeSender.trim().toLowerCase())
            : null;
      const defaultCc =
        parsed.data.defaultCc === undefined
          ? typeof current.default_cc === "string"
            ? (JSON.parse(current.default_cc) as MailAddress[])
            : current.default_cc
          : normalizeAddresses(parsed.data.defaultCc);
      const defaultBcc =
        parsed.data.defaultBcc === undefined
          ? typeof current.default_bcc === "string"
            ? (JSON.parse(current.default_bcc) as MailAddress[])
            : current.default_bcc
          : normalizeAddresses(parsed.data.defaultBcc);
      const providerRelevantChanged =
        fromAddress !== current.from_address ||
        replyTo !== current.reply_to ||
        envelopeSender !== current.envelope_sender ||
        sentFolderId !== current.sent_folder_id ||
        draftsFolderId !== current.drafts_folder_id;
      if (parsed.data.isDefault === true) {
        await tx`
          UPDATE mail.sender_identities
          SET is_default = false
          WHERE mailbox_id = ${params.mailboxId}::uuid AND id <> ${current.id}::uuid
        `;
      }
      if (providerRelevantChanged) {
        await tx`
          UPDATE mail.sender_identity_bindings
          SET revoked_at = COALESCE(revoked_at, now()), last_error_code = 'IDENTITY_CONFIGURATION_CHANGED'
          WHERE sender_identity_id = ${current.id}::uuid AND revoked_at IS NULL
        `;
      }
      const signature = await setMailboxDefaultSignature({
        db: tx,
        mailboxId: params.mailboxId,
        senderIdentityId: current.id,
        templateId: parsed.data.defaultSignatureTemplateId,
      });
      if (!signature.ok) throw signature.error;
      const [updated] = await tx<DbIdentity[]>`
        UPDATE mail.sender_identities si
        SET
          label = ${parsed.data.label ?? current.label},
          display_name = ${parsed.data.displayName ?? current.display_name},
          from_address = ${fromAddress},
          reply_to = ${replyTo},
          default_cc = ${defaultCc}::jsonb,
          default_bcc = ${defaultBcc}::jsonb,
          default_format = ${parsed.data.defaultFormat ?? current.default_format},
          default_priority = ${parsed.data.defaultPriority ?? current.default_priority},
          default_delivery_receipt = ${parsed.data.defaultDeliveryReceipt ?? current.default_delivery_receipt},
          default_read_receipt = ${parsed.data.defaultReadReceipt ?? current.default_read_receipt},
          vcard = ${parsed.data.vcard === undefined ? current.vcard : parsed.data.vcard},
          envelope_sender = ${envelopeSender},
          sent_folder_id = ${sentFolderId}::uuid,
          drafts_folder_id = ${draftsFolderId}::uuid,
          is_default = ${parsed.data.isDefault ?? current.is_default},
          status = CASE WHEN ${providerRelevantChanged} THEN 'unverified' ELSE status END,
          last_provider_rejection = CASE WHEN ${providerRelevantChanged} THEN NULL ELSE last_provider_rejection END
        WHERE si.id = ${current.id}::uuid
        RETURNING ${identityColumns()}
      `;
      if (!updated) return fail(err.internal("Sender identity update returned no row"));
      const [reloaded] = await tx<DbIdentity[]>`
        SELECT ${identityColumns()}
        FROM mail.sender_identities si
        WHERE si.id = ${updated.id}::uuid
      `;
      if (!reloaded) return fail(err.internal("Updated sender identity could not be reloaded"));
      await audit.record(
        {
          action: "mail.sender_identity.update",
          outcome: "allowed",
          actor: auditActorFromRequest(params.context),
          target: { type: "sender_identity", id: reloaded.id, label: reloaded.label },
          requestId: params.context.requestId,
          metadata: {
            mailboxId: params.mailboxId,
            fromAddress: reloaded.from_address,
            providerRelevantChanged,
          },
        },
        tx,
      );
      changed =
        JSON.stringify({ ...mapIdentity(current), updatedAt: null }) !== JSON.stringify({ ...mapIdentity(reloaded), updatedAt: null });
      if (changed) await enqueueMailInvalidation(tx, { mailboxId: params.mailboxId });
      return ok(mapIdentity(reloaded));
    });
    if (result.ok && changed) mailLive.wake();
    return result;
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "23505") return fail(err.conflict("Sender identity already exists"));
    if (isServiceError(error)) return fail(error);
    return fail(err.internal("Failed to update sender identity"));
  }
};

export const disableSenderIdentity = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  senderIdentityId: string;
}): Promise<Result<void>> => {
  try {
    const result = await sql.begin(async (tx) => {
      const permission = await requireLockedMailboxAdmin(params.context, params.mailboxId, tx);
      if (!permission.ok) return permission;
      const [disabled] = await tx<{ id: string; from_address: string }[]>`
        UPDATE mail.sender_identities
        SET status = 'disabled', is_default = false
        WHERE id = ${params.senderIdentityId}::uuid
          AND mailbox_id = ${params.mailboxId}::uuid
          AND status <> 'disabled'
        RETURNING id, from_address
      `;
      if (!disabled) return fail(err.notFound("Sender identity"));
      await tx`
        UPDATE mail.sender_identity_bindings
        SET revoked_at = COALESCE(revoked_at, now()), last_error_code = 'IDENTITY_DISABLED'
        WHERE sender_identity_id = ${disabled.id}::uuid AND revoked_at IS NULL
      `;
      await tx`
        UPDATE mail.sender_identities
        SET is_default = true
        WHERE id = (
          SELECT id FROM mail.sender_identities
          WHERE mailbox_id = ${params.mailboxId}::uuid AND status = 'verified'
          ORDER BY created_at, id LIMIT 1
        )
        AND NOT EXISTS (
          SELECT 1 FROM mail.sender_identities
          WHERE mailbox_id = ${params.mailboxId}::uuid AND is_default AND status <> 'disabled'
        )
      `;
      await audit.record(
        {
          action: "mail.sender_identity.disable",
          outcome: "allowed",
          actor: auditActorFromRequest(params.context),
          target: { type: "sender_identity", id: disabled.id, label: disabled.from_address },
          requestId: params.context.requestId,
          metadata: { mailboxId: params.mailboxId },
        },
        tx,
      );
      await enqueueMailInvalidation(tx, { mailboxId: params.mailboxId });
      return ok();
    });
    if (result.ok) mailLive.wake();
    return result;
  } catch {
    return fail(err.internal("Failed to disable sender identity"));
  }
};

export const setupDefaultSender = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  input: DefaultSenderSetupInput;
}): Promise<Result<SenderIdentity>> => {
  const parsed = defaultSenderSetupInputSchema.safeParse(params.input);
  if (!parsed.success) return fail(err.badInput(parsed.error.issues[0]?.message ?? "Invalid default sender setup"));
  const permission = await requireMailboxPermission(params.context, params.mailboxId, "admin");
  if (!permission.ok) return permission;
  const [binding] = await sql<
    {
      connection_id: string;
      email: string;
      current_verification: boolean;
    }[]
  >`
    SELECT
      binding.connection_id,
      connection.email,
      EXISTS (
        SELECT 1
        FROM mail.sender_identities identity
        JOIN mail.sender_identity_bindings identity_binding ON identity_binding.sender_identity_id = identity.id
        WHERE identity.mailbox_id = ${params.mailboxId}::uuid
          AND lower(identity.from_address) = lower(connection.email)
          AND identity.status = 'verified'
          AND identity_binding.binding_id = binding.id
          AND identity_binding.verified_secret_revision = connection.secret_revision
          AND identity_binding.saves_sent_automatically = ${parsed.data.savesSentAutomatically}
          AND identity_binding.revoked_at IS NULL
      ) AS current_verification
    FROM mail.provider_bindings binding
    JOIN mail.remote_resources resource ON resource.id = binding.remote_resource_id
    JOIN mail.provider_connections connection ON connection.id = binding.connection_id
    WHERE binding.id = ${parsed.data.bindingId}::uuid
      AND resource.mailbox_id = ${params.mailboxId}::uuid
      AND binding.state = 'active'
      AND binding.verified_secret_revision = connection.secret_revision
      AND connection.status = 'active'
      AND connection.encrypted_secret IS NOT NULL
      AND connection.owner_mailbox_id = ${params.mailboxId}::uuid
  `;
  if (!binding) return fail(err.notFound("Active provider binding"));
  const sent = parsed.data.savesSentAutomatically ? null : await resolveRoleFolder(params.mailboxId, "sent");
  if (sent && !sent.ok) return sent;
  const drafts = await resolveRoleFolder(params.mailboxId, "drafts");
  const sentFolderId = sent?.ok ? sent.data.id : null;
  const draftsFolderId = drafts.ok ? drafts.data.id : null;
  const [existing] = await sql<DbIdentity[]>`
    SELECT ${identityColumns()}
    FROM mail.sender_identities si
    WHERE si.mailbox_id = ${params.mailboxId}::uuid
      AND lower(si.from_address) = lower(${binding.email})
      AND si.status <> 'disabled'
    ORDER BY si.is_default DESC, si.created_at, si.id
    LIMIT 1
  `;
  let identity: Result<SenderIdentity>;
  if (existing) {
    identity = await updateSenderIdentity({
      context: params.context,
      mailboxId: params.mailboxId,
      senderIdentityId: existing.id,
      input: {
        ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
        ...(parsed.data.displayName !== undefined ? { displayName: parsed.data.displayName } : {}),
        sentFolderId,
        draftsFolderId,
        isDefault: true,
      },
    });
  } else {
    identity = await createSenderIdentity({
      context: params.context,
      mailboxId: params.mailboxId,
      input: {
        label: parsed.data.label ?? (parsed.data.displayName?.trim() || binding.email),
        displayName: parsed.data.displayName ?? "",
        fromAddress: binding.email,
        defaultCc: [],
        sentFolderId,
        draftsFolderId,
        isDefault: true,
      },
    });
  }
  if (!identity.ok) return identity;
  if (binding.current_verification && identity.data.status === "verified") return identity;
  return verifySenderIdentity({
    context: params.context,
    mailboxId: params.mailboxId,
    senderIdentityId: identity.data.id,
    bindingId: parsed.data.bindingId,
    verificationRecipient: binding.email,
    savesSentAutomatically: parsed.data.savesSentAutomatically,
  });
};

const loadIdentity = async (mailboxId: string, senderIdentityId: string): Promise<Result<SenderIdentity>> => {
  const [row] = await sql<DbIdentity[]>`
    SELECT ${identityColumns()}
    FROM mail.sender_identities si
    WHERE si.id = ${senderIdentityId}::uuid AND si.mailbox_id = ${mailboxId}::uuid
  `;
  return row ? ok(mapIdentity(row)) : fail(err.notFound("Sender identity"));
};

/**
 * Sends a verification message through the binding and marks the identity verified when the
 * provider accepts it. When provider work such as a folder sync holds the mailbox, the
 * verification is not refused: it waits as a durable `verify_sender_identity` command in the
 * mailbox's provider lease line, and the identity names it in `pendingVerificationCommandId`
 * until it ran; an identity that is not verified yet also reports `verification_pending`.
 */
export const verifySenderIdentity = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  senderIdentityId: string;
  bindingId: string;
  verificationRecipient: string;
  savesSentAutomatically: boolean;
  locale?: string;
}): Promise<Result<SenderIdentity>> => {
  const recipient = params.verificationRecipient.trim().toLowerCase();
  if (!/^.+@.+\..+$/.test(recipient) || recipient.length > 320) return fail(err.badInput("Invalid verification recipient"));
  const allowed = await requireMailboxPermission(params.context, params.mailboxId, "admin");
  if (!allowed.ok) return allowed;
  const request = {
    mailboxId: params.mailboxId,
    senderIdentityId: params.senderIdentityId,
    bindingId: params.bindingId,
    verificationRecipient: recipient,
    savesSentAutomatically: params.savesSentAutomatically,
    locale: params.locale ?? null,
  };
  // The identity names the queued command even when it ended before this read, so the client
  // still follows its outcome instead of taking the identity's state for the verification's.
  const queue = async (): Promise<Result<SenderIdentity>> => {
    const queued = await queueSenderVerification({ context: params.context, request });
    if (!queued.ok) return queued;
    const identity = await loadIdentity(params.mailboxId, params.senderIdentityId);
    return identity.ok ? ok({ ...identity.data, pendingVerificationCommandId: queued.data.id }) : identity;
  };
  const current = await loadIdentity(params.mailboxId, params.senderIdentityId);
  // A verification already waiting goes first; the same request joins it.
  if (current.ok && current.data.pendingVerificationCommandId) return queue();
  const attempt = await attemptSenderVerification(request, {
    authorize: (db) => requireMailboxPermission(params.context, params.mailboxId, "admin", db),
    auditActor: auditActorFromRequest(params.context),
    requestId: params.context.requestId ?? null,
  });
  if (attempt.acquired) {
    return attempt.value.ok ? loadIdentity(params.mailboxId, attempt.value.data.senderIdentityId) : attempt.value;
  }
  return queue();
};
