import { sql } from "@k2b/cloud";
import { capabilityIdempotencyConflict } from "@k2b/cloud/contracts";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "@k2b/cloud/server";
import { logger, serviceAccounts, toPgTextArray } from "@k2b/cloud/services";
import { SharedTextBoundaryError } from "@k2b/cloud/shared-text";
import { err, fail, isServiceError, ok, type Result } from "@k2b/stdlib";
import { ConflictError, CursorMismatchError } from "@k2b/sync";
import { convert } from "html-to-text";
import * as Y from "yjs";
import { z } from "zod";
import type { DraftQuoteSource } from "../contracts";
import {
  type ActorRef,
  type ConversationDraftSummary,
  type CreateDeliveryRecoveryDraftInput,
  createDeliveryRecoveryDraftInputSchema,
  type DeriveDraftFromMessageInput,
  type DraftAttachment,
  type DraftContentInput,
  type DraftDeliveryClass,
  type DraftEditableContent,
  type DraftEditableContentInput,
  type DraftFolderPage,
  type DraftIntent,
  type DraftRecoveryCopy,
  type DraftSeedOrigin,
  deriveDraftFromMessageInputSchema,
  draftContentInputSchema,
  draftEditableContentInputSchema,
  MAX_DRAFT_ATTACHMENT_BYTES,
  type MailAddress,
  type MailDraft,
  type MailDraftSeed,
  type MailPriority,
  type MaterializeDraftSeedInput,
} from "../contracts";
import {
  type DraftQuarantineInspection,
  type DraftQuarantineRecovery,
  type DraftQuarantineRecoveryInput,
  draftQuarantineRecoverySchema,
} from "../draft-quarantine-contracts";
import { createDraftDocument, readDraftDocument as draftDocumentContent } from "../lib/draft-document";
import { withShortIdDb } from "../lib/short-id";
import { deriveReplyAddressObjects } from "../reply-recipients";
import type { MailQuickSearchField } from "../search-url";
import {
  conversationVisibleTo,
  draftVisibleTo,
  requireDraftAccess,
  requireMailboxAccess,
  requireMailboxPermission,
  requireVisibleConversation,
  requireVisibleMessages,
} from "./access";
import { attachmentMimeOrder } from "./attachment-order";
import { actorRefFromRequest, callerOf, type MailRequestContext, onlyForPeople } from "./auth";
import { readableMailObject } from "./blob-objects";
import { sha256Json } from "./canonical";
import { codeAuthorLabels } from "./code-author-labels";
import { composeFormattingWarnings, removeOrphanComposeSegmentMarks } from "./compose-renderer";
import { requireSelectableSignature, resolveDefaultSignatureTemplateId } from "./compose-templates";
import { applyConversationReferenceToReplySubjectInTransaction } from "./conversation-reference";
import { humanDraftEditor, refreshDraftAdoption, requireDraftContentWrite } from "./draft-adoption";
import {
  draftDocumentStreamFull,
  isDraftDocumentStreamFull,
  lockDraftDocumentCoverage,
  mailDraftDocumentLog,
  withDraftDocumentCommit,
} from "./draft-document-log";
import { withDraftDocumentReplacement } from "./draft-document-replacement";
import { recordDraftDocumentRevision } from "./draft-document-revision";
import { lockDraftDocumentInTransaction, readDraftDocument as readSharedDraftDocument } from "./draft-documents";
import { newDraftEditMode } from "./draft-edit-mode";
import { proveQuarantinedDraftHistory } from "./draft-quarantine-proof";
import { retireDraftInTransaction } from "./draft-retirement";
import { legacySignature, publicDraftContent, resolveDraftSignature, validateIdentity } from "./draft-validation";
import { mailLimitFailure } from "./limit-errors";
import { lockConversationReplyDraft, replyDraftOccupied } from "./reply-draft-box";

export { resolveDraftSignature, validateIdentity } from "./draft-validation";
export { hasDraftCreationContent } from "./reply-draft-box";

import { requireDraftLeaseAvailable, withOwnedDraftLease } from "./draft-leases";
import { MAX_DRAFT_ATTACHMENTS } from "./draft-provider-mime";
import {
  enqueueDraftProjection,
  enqueueDraftProjectionSnapshot,
  queueDraftProjectionInTransaction,
  retireDraftProjectionInTransaction,
} from "./draft-provider-projection";
import { enqueueMailInvalidation, mailLive } from "./live";
import { requireLoadedAttachments } from "./message-text-state";
import { stripMailSubjectPrefixes } from "./message-threading";
import type { AttachmentDownload } from "./messages";
import { assessMessages, attachmentsBlocked, sourceMessageLinksDisabled } from "./security";

const InternalIdSchema = z.string().uuid();
/**
 * An ID field that fails the internal UUID check carries a public ID the API boundary did not resolve, so the
 * person sees the localized missing-resource message instead of a schema detail such as "Invalid UUID".
 */
const draftInputError = (error: z.ZodError, fallback: string) =>
  error.issues.some((issue) => issue.code === "invalid_format" && issue.format === "uuid" && String(issue.path.at(-1)).endsWith("Id"))
    ? err.notFound("Mail resource")
    : err.badInput(error.issues[0]?.message ?? fallback);
const quoteHashContent = <T extends { quoteSource?: DraftQuoteSource | null }>(content: T) => {
  const { quoteSource, ...rest } = content;
  return quoteSource ? { ...rest, quoteSource } : rest;
};
// Every saved body keeps only complete signature segments, so marks left by a hand edit do not pile up.
const savedDraftBodySchema = draftEditableContentInputSchema.shape.body.transform(removeOrphanComposeSegmentMarks);
const internalDraftEditableContentSchema = draftEditableContentInputSchema.extend({
  senderIdentityId: InternalIdSchema,
  signatureTemplateId: InternalIdSchema.nullable().optional(),
  body: savedDraftBodySchema,
});
const internalDraftContentSchema = draftContentInputSchema.extend({
  senderIdentityId: InternalIdSchema,
  signatureTemplateId: InternalIdSchema.nullable().optional(),
  body: savedDraftBodySchema,
  conversationId: InternalIdSchema.nullable().optional(),
  sourceMessageId: InternalIdSchema.nullable().optional(),
});
const internalDeriveDraftFromMessageInputSchema = deriveDraftFromMessageInputSchema.extend({ senderIdentityId: InternalIdSchema });
const internalCreateDeliveryRecoveryDraftInputSchema = createDeliveryRecoveryDraftInputSchema;
const internalDraftSeedOriginSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("compose"), input: internalDraftContentSchema }).strict(),
  z
    .object({
      kind: z.literal("derive"),
      messageId: InternalIdSchema,
      input: internalDeriveDraftFromMessageInputSchema.omit({ idempotencyKey: true }),
    })
    .strict(),
]);
const internalMaterializeDraftSeedInputSchema = z
  .object({
    idempotencyKey: z.string().uuid(),
    origin: internalDraftSeedOriginSchema,
    draft: internalDraftEditableContentSchema,
  })
  .strict();

type DraftActor = Extract<ActorRef, { kind: "user" | "service_account" | "workflow" | "system" }>;
type MutableActor = Extract<DraftActor, { kind: "user" | "service_account" }>;
const log = logger("mail:drafts");

/** Writes that take content from a person or agent report what the email renderer removes from the body. */
const withFormattingWarnings = (result: Result<MailDraft>): Result<MailDraft> =>
  result.ok ? ok({ ...result.data, formattingWarnings: composeFormattingWarnings(result.data.body, result.data.format) }) : result;

export const wakeDraftProjection = async <T extends Pick<MailDraft, "id" | "creationOutcome">>(result: Result<T>): Promise<Result<T>> => {
  if (!result.ok) return result;
  // The committed activity already queued the mailbox event. Readers of Drafts
  // should see it even while the provider projection is still pending.
  if (result.data.creationOutcome === "created") mailLive.wake();
  try {
    await enqueueDraftProjection(result.data.id);
  } catch (error) {
    log.warn("Immediate draft projection enqueue failed; the reconciliation sweep will retry it", {
      draftId: result.data.id,
      error,
    });
  }
  return result;
};

type DbDraft = {
  id: string;
  short_id: string;
  mailbox_id: string;
  conversation_id: string | null;
  lifecycle_conversation_id?: string | null;
  intent: DraftIntent;
  source_message_id: string | null;
  derived_from_message_id: string | null;
  derivation_kind: MailDraft["derivationKind"];
  sender_identity_id: string;
  signature_template_id: string | null;
  quote_source: DraftQuoteSource | null;
  author_kind: DraftActor["kind"];
  author_id: string | null;
  adopted_at: Date | string | null;
  suggested_by: string | null;
  last_editor_kind: DraftActor["kind"];
  last_editor_id: string | null;
  last_editor_display_name?: string;
  to_addresses: MailDraft["to"] | string;
  cc_addresses: MailDraft["cc"] | string;
  bcc_addresses: MailDraft["bcc"] | string;
  subject: string;
  body_markdown: string;
  body_format: MailDraft["format"];
  priority: MailPriority;
  request_delivery_receipt: boolean;
  request_read_receipt: boolean;
  delivery_class: DraftDeliveryClass;
  revision: string | number;
  edit_mode: "lock" | "shared";
  doc_generation: string | number;
  rest_source_draft_id: string | null;
  state: MailDraft["state"];
  attachments: DraftAttachment[] | string;
  recovery_counts: { total: number; refused: number } | string;
  consolidated_count: number;
  created_at: Date | string;
  updated_at: Date | string;
};

type DbRecoveryCopy = {
  id: string;
  draft_id: string;
  base_revision: string | number;
  content: DraftEditableContent | string;
  creator_kind: DraftActor["kind"];
  creator_id: string | null;
  has_attachment_snapshot: boolean;
  refused_device_input: boolean;
  opened_draft_id: string | null;
  created_at: Date | string;
  restored_at: Date | string | null;
  resulting_revision: string | number | null;
};

type DbConversationDraftSummary = {
  id: string;
  short_id: string;
  intent: DraftIntent;
  subject: string;
  body_preview_source: string;
  created_by_display_name: string;
  suggestion: boolean;
  updated_at: Date | string;
};

const DRAFT_BODY_PREVIEW_SOURCE_LENGTH = 1_024;
const DRAFT_BODY_PREVIEW_LENGTH = 240;

const draftColumns = (context: MailRequestContext) => {
  const actor = mutableActor(context);
  return sql`
  d.id,
  d.short_id,
  d.mailbox_id,
  d.conversation_id,
  d.intent,
  d.consolidated_count,
  d.source_message_id,
  d.derived_from_message_id,
  d.derivation_kind,
  d.sender_identity_id,
  CASE WHEN d.quote_source THEN jsonb_build_object('locale', d.quote_locale, 'timeZone', d.quote_time_zone) ELSE NULL END AS quote_source,
  (SELECT template.id FROM mail.compose_templates template
    WHERE template.id = d.signature_template_id AND template.archived_at IS NULL) AS signature_template_id,
  d.author_kind,
  d.author_id,
  d.adopted_at,
  CASE WHEN d.author_kind = 'service_account' AND d.adopted_at IS NULL THEN COALESCE(
    (SELECT NULLIF(author_account.name, '') FROM auth.service_accounts author_account WHERE author_account.id = d.author_id),
    'Former service account'
  ) END AS suggested_by,
  d.last_editor_kind,
  d.last_editor_id,
  d.to_addresses,
  d.cc_addresses,
  d.bcc_addresses,
  d.subject,
  d.body_markdown,
  d.body_format,
  d.priority,
  d.request_delivery_receipt,
  d.request_read_receipt,
  d.delivery_class,
  d.revision,
  d.edit_mode,
  d.doc_generation,
  (SELECT source.short_id FROM mail.draft_document_rests rest JOIN mail.drafts source ON source.id = rest.source_draft_id WHERE rest.rest_draft_id = d.id) AS rest_source_draft_id,
  d.state,
  COALESCE(
    (
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', attachment.id,
          'filename', attachment.filename,
          'contentType', attachment.content_type,
          'byteLength', attachment.byte_length,
          'contentHash', attachment.content_hash,
          'position', attachment.position,
          'createdAt', to_char(attachment.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ) ORDER BY attachment.position, attachment.id
      )
      FROM mail.draft_attachments attachment
      WHERE attachment.draft_id = d.id AND attachment.removed_at IS NULL
    ),
    '[]'::jsonb
  ) AS attachments,
  (
    SELECT jsonb_build_object(
      'total', COUNT(*)::int,
      'refused', (COUNT(*) FILTER (WHERE recovery.refused_device_input
        AND ${actor ? sql`(recovery.creator_kind, recovery.creator_id) IN ${ownActors(actor)}` : sql`FALSE`}))::int
    )
    FROM mail.draft_recovery_copies recovery
    WHERE recovery.draft_id = d.id AND recovery.restored_at IS NULL
  ) AS recovery_counts,
  d.created_at,
  d.updated_at
`;
};

const recoveryColumns = () => sql`
  recovery.id,
  recovery.draft_id,
  recovery.base_revision,
  recovery.content,
  recovery.creator_kind,
  recovery.creator_id,
  recovery.has_attachment_snapshot,
  recovery.refused_device_input,
  recovery.opened_draft_id,
  recovery.created_at,
  recovery.restored_at,
  recovery.resulting_revision
`;

const parseArray = <T>(value: T[] | string): T[] => (typeof value === "string" ? (JSON.parse(value) as T[]) : value);
const parseRecord = <T>(value: T | string): T => (typeof value === "string" ? (JSON.parse(value) as T) : value);
const toIso = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString();
const draftBodyPreview = (value: string): string => value.replace(/\s+/gu, " ").trim().slice(0, DRAFT_BODY_PREVIEW_LENGTH);
const reusableMessageBody = (plainText: string | null, sanitizedHtml: string | null): string => {
  if (plainText?.trim()) return plainText.trimEnd();
  if (!sanitizedHtml) return "";
  try {
    return convert(sanitizedHtml, {
      wordwrap: false,
      selectors: [{ selector: "a", options: { hideLinkHrefIfSameAsText: true } }],
    }).trimEnd();
  } catch {
    return "";
  }
};

const mutableActor = (context: MailRequestContext): MutableActor | null => {
  const actor = actorRefFromRequest(context);
  return actor.kind === "user" || actor.kind === "service_account" ? actor : null;
};

const actorId = (actor: MutableActor): string => (actor.kind === "user" ? actor.userId : actor.serviceAccountId);

/** Whose drafts and copies belong to this actor, as `(kind, id)`: a person and the programs with all their rights share them. */
const ownActors = (actor: MutableActor) => serviceAccounts.ownActorsSql({ kind: actor.kind, id: actorId(actor) });

/** Two sign-ins can have used the same key before they shared their drafts. Then each still gets its own one. */
const ownDraftFirst = (actor: MutableActor) => sql`d.author_id = ${actorId(actor)}::uuid DESC`;

/** Repeated requests wait for each other, also when they come from the browser and a program of the same person. */
const lockOwner = async (actor: MutableActor, db: typeof sql): Promise<string> => {
  const [owner] = await serviceAccounts.ownActors({ kind: actor.kind, id: actorId(actor) }, db);
  return `${owner.kind}:${owner.id}`;
};

const actorFromColumns = (kind: DraftActor["kind"], id: string | null): DraftActor =>
  kind === "user"
    ? { kind, userId: id! }
    : kind === "service_account"
      ? { kind, serviceAccountId: id!, delegatedUserId: null }
      : kind === "workflow"
        ? { kind, workflowVersionId: id! }
        : { kind: "system" };

const conflict = (message: string): Result<never> => fail({ code: "CONFLICT", message, status: 409 });
/** A refused revision write names the draft's current revision, so a client can reread and retry. */
const revisionConflict = (message: string, revision: number): Result<never> => fail({ code: "CONFLICT", message, status: 409, revision });

const mapDraft = (row: DbDraft): MailDraft => ({
  id: row.id,
  mailboxId: row.mailbox_id,
  conversationId: row.lifecycle_conversation_id ?? row.conversation_id,
  intent: row.intent,
  sourceMessageId: row.source_message_id,
  derivedFromMessageId: row.derived_from_message_id,
  derivationKind: row.derivation_kind,
  senderIdentityId: row.sender_identity_id,
  signatureTemplateId: row.signature_template_id,
  quoteSource: row.quote_source,
  to: parseArray(row.to_addresses),
  cc: parseArray(row.cc_addresses),
  bcc: parseArray(row.bcc_addresses),
  subject: row.subject,
  body: row.body_markdown,
  format: row.body_format,
  priority: row.priority,
  requestDeliveryReceipt: row.request_delivery_receipt,
  requestReadReceipt: row.request_read_receipt,
  attachments: parseArray(row.attachments),
  suggestion: row.author_kind === "service_account" && row.adopted_at === null,
  suggestedBy: row.suggested_by,
  createdBy: actorFromColumns(row.author_kind, row.author_id),
  lastEditedBy: actorFromColumns(row.last_editor_kind, row.last_editor_id),
  lastEditedByDisplayName:
    row.last_editor_display_name ??
    (row.last_editor_kind === "user"
      ? "User"
      : row.last_editor_kind === "service_account"
        ? "Service account"
        : row.last_editor_kind === "workflow"
          ? "Workflow"
          : "Mail provider"),
  recoveryCopyCount: parseRecord(row.recovery_counts).total,
  refusedRecoveryCopyCount: parseRecord(row.recovery_counts).refused,
  consolidatedCount: row.consolidated_count,
  revision: Number(row.revision),
  editMode: row.edit_mode,
  generation: String(row.doc_generation),
  restSourceDraftId: row.rest_source_draft_id ?? null,
  state: row.state,
  deliveryClass: row.delivery_class,
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const mapRecoveryCopy = (row: DbRecoveryCopy & { own: boolean }): DraftRecoveryCopy => ({
  id: row.id,
  draftId: row.draft_id,
  baseRevision: Number(row.base_revision),
  content: parseRecord(row.content),
  createdBy: actorFromColumns(row.creator_kind, row.creator_id),
  own: row.own,
  createdAt: toIso(row.created_at),
  restoredAt: row.restored_at ? toIso(row.restored_at) : null,
  resultingRevision: row.resulting_revision === null ? null : Number(row.resulting_revision),
  refusedDeviceInput: row.refused_device_input,
  openedDraftId: row.opened_draft_id,
});

const mergeDefaultCc = (params: { to: MailAddress[]; cc: MailAddress[]; bcc: MailAddress[]; defaultCc: MailAddress[] }): MailAddress[] => {
  const blocked = new Set([...params.to, ...params.bcc].map((recipient) => recipient.address.trim().toLowerCase()));
  const merged = new Map<string, MailAddress>();
  for (const recipient of [...params.cc, ...params.defaultCc]) {
    const address = recipient.address.trim();
    const key = address.toLowerCase();
    if (blocked.has(key) || merged.has(key)) continue;
    merged.set(key, {
      ...(recipient.name?.trim() ? { name: recipient.name.trim() } : {}),
      address,
    });
  }
  return [...merged.values()];
};

const mergeDefaultBcc = (params: {
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  defaultBcc: MailAddress[];
}): MailAddress[] => {
  const blocked = new Set([...params.to, ...params.cc].map((recipient) => recipient.address.trim().toLowerCase()));
  const merged = new Map<string, MailAddress>();
  for (const recipient of [...params.bcc, ...params.defaultBcc]) {
    const address = recipient.address.trim();
    const key = address.toLowerCase();
    if (blocked.has(key) || merged.has(key)) continue;
    merged.set(key, {
      ...(recipient.name?.trim() ? { name: recipient.name.trim() } : {}),
      address,
    });
  }
  return [...merged.values()];
};

const resolveDraftContext = async (params: {
  mailboxId: string;
  input: DraftContentInput;
  db: typeof sql;
}): Promise<Result<{ conversationId: string | null; intent: DraftIntent; sourceMessageId: string | null }>> => {
  const conversationId = params.input.conversationId ?? null;
  const intent = params.input.intent ?? (conversationId ? "reply" : "new");
  if (intent === "new") {
    if (conversationId || params.input.sourceMessageId) {
      return fail(err.badInput("A new-message draft cannot reference a conversation or source message"));
    }
    return ok({ conversationId: null, intent, sourceMessageId: null });
  }
  if (!conversationId) return fail(err.badInput(`${intent} drafts require a conversation`));
  const sourceMessageId = params.input.sourceMessageId ?? null;

  const [source] = await params.db<{ message_id: string }[]>`
    SELECT conversation_message.message_id
    FROM mail.conversation_messages conversation_message
    JOIN mail.conversations conversation ON conversation.id = conversation_message.conversation_id
    JOIN mail.message_contents message ON message.id = conversation_message.message_id
    WHERE conversation_message.conversation_id = ${conversationId}::uuid
      AND conversation.mailbox_id = ${params.mailboxId}::uuid
      AND (${sourceMessageId}::uuid IS NULL OR conversation_message.message_id = ${sourceMessageId}::uuid)
    ORDER BY conversation_message.position DESC, message.internal_date DESC, message.id DESC
    LIMIT 1
    FOR SHARE OF conversation, message
  `;
  if (!source) return fail(err.badInput("The draft source message does not belong to the selected conversation"));
  return ok({ conversationId, intent, sourceMessageId: source.message_id });
};

const resolveInitialReplyRecipients = async (params: {
  db: typeof sql;
  mailboxId: string;
  sourceMessageId: string;
  intent: Extract<DraftIntent, "reply" | "reply_all">;
}): Promise<Result<{ to: MailDraft["to"]; cc: MailDraft["cc"] }>> => {
  const [addresses, identities] = await Promise.all([
    params.db<{ role: "from" | "reply_to" | "to" | "cc"; display_name: string | null; email: string }[]>`
      SELECT role, display_name, email
      FROM mail.message_addresses
      WHERE message_id = ${params.sourceMessageId}::uuid
        AND role IN ('from', 'reply_to', 'to', 'cc')
      ORDER BY role, position
    `,
    params.db<{ from_address: string; reply_to: string | null }[]>`
      SELECT from_address, reply_to
      FROM mail.sender_identities
      WHERE mailbox_id = ${params.mailboxId}::uuid
        AND status = 'verified'
      ORDER BY id
    `,
  ]);
  const byRole = (role: "from" | "reply_to" | "to" | "cc") =>
    addresses.filter((row) => row.role === role).map((row) => ({ name: row.display_name, address: row.email }));
  const recipients = deriveReplyAddressObjects(
    { from: byRole("from"), replyTo: byRole("reply_to"), to: byRole("to"), cc: byRole("cc") },
    params.intent,
    identities.map((identity) => ({ fromAddress: identity.from_address, replyTo: identity.reply_to })),
  );
  return ok(recipients);
};

/** Shared by creation and mode changes; source content owns the reply/forward subject. */
const deriveReplyMode = async (params: {
  db: typeof sql;
  mailboxId: string;
  sourceMessageId: string;
  intent: Exclude<DraftIntent, "new">;
}): Promise<Result<{ to: MailAddress[]; cc: MailAddress[]; subject: string }>> => {
  const [source] = await params.db<{ subject: string }[]>`SELECT subject FROM mail.message_contents
    WHERE id = ${params.sourceMessageId}::uuid AND mailbox_id = ${params.mailboxId}::uuid`;
  if (!source) return fail(err.notFound("Message"));
  const base = stripMailSubjectPrefixes(source.subject);
  const recipients =
    params.intent === "forward"
      ? ok({ to: [] as MailAddress[], cc: [] as MailAddress[] })
      : await resolveInitialReplyRecipients({ ...params, intent: params.intent });
  return recipients.ok ? ok({ ...recipients.data, subject: `${params.intent === "forward" ? "Fwd" : "Re"}: ${base}` }) : recipients;
};

const insertActivity = async (params: {
  db: typeof sql;
  mailboxId: string;
  conversationId: string | null;
  actor: MutableActor;
  action: string;
  targetType: string;
  targetId: string;
  metadata: Record<string, unknown>;
}): Promise<void> => {
  await params.db`
    INSERT INTO mail.activity_events (
      mailbox_id, conversation_id, actor_kind, actor_id, action, outcome, target_type, target_id, metadata
    ) VALUES (
      ${params.mailboxId}::uuid,
      ${params.conversationId}::uuid,
      ${params.actor.kind},
      ${actorId(params.actor)}::uuid,
      ${params.action},
      'confirmed',
      ${params.targetType},
      ${params.targetId}::uuid,
      ${params.metadata}::jsonb
    )
  `;
};

const copyForwardAttachments = async (params: {
  db: typeof sql;
  mailboxId: string;
  draftId: string;
  sourceMessageId: string;
  forwarded: boolean;
}): Promise<Result<number>> => {
  // The attachments of a message whose links a policy turns off stay closed: a forward or copy leaves them out.
  const blocked = await sourceMessageLinksDisabled(params.sourceMessageId, params.db);
  if (!blocked.ok) return blocked;
  if (blocked.data) return ok(0);
  const loaded = await requireLoadedAttachments({ mailboxId: params.mailboxId, messageId: params.sourceMessageId }, params.db);
  if (!loaded.ok) return loaded;
  const [invalid] = await params.db<{ invalid: boolean }[]>`
    SELECT EXISTS (
      SELECT 1
      FROM mail.attachments attachment
      LEFT JOIN mail.message_part_blobs blob ON blob.id = attachment.blob_id
      WHERE attachment.message_id = ${params.sourceMessageId}::uuid
        AND (blob.id IS NULL OR blob.complete = false OR blob.byte_length > ${MAX_DRAFT_ATTACHMENT_BYTES})
    ) AS invalid
  `;
  if (invalid?.invalid) {
    return fail(err.badInput("One or more original attachments cannot be forwarded"));
  }

  const source = await params.db<
    { blob_id: string; filename: string; content_type: string; byte_length: string | number; content_hash: string; position: number }[]
  >`
    SELECT
      attachment.blob_id,
      left(COALESCE(NULLIF(attachment.filename, ''), 'attachment'), 255) AS filename,
      left(COALESCE(NULLIF(attachment.content_type, ''), 'application/octet-stream'), 255) AS content_type,
      blob.byte_length,
      blob.content_hash,
      (row_number() OVER (ORDER BY ${attachmentMimeOrder()}) - 1)::int AS position
    FROM mail.attachments attachment
    JOIN mail.message_parts part ON part.id = attachment.part_id
    JOIN mail.message_part_blobs blob ON blob.id = attachment.blob_id AND blob.complete = true
    WHERE attachment.message_id = ${params.sourceMessageId}::uuid
      AND (NOT ${params.forwarded} OR NOT EXISTS (SELECT 1 FROM mail.draft_attachments existing
        WHERE existing.draft_id = ${params.draftId}::uuid AND existing.removed_at IS NULL
          AND existing.copied_source_message_id = ${params.sourceMessageId}::uuid AND existing.content_hash = blob.content_hash))
    ORDER BY ${attachmentMimeOrder()}
  `;
  const [next] = await params.db<{ position: number }[]>`SELECT coalesce(max(position), -1)::int + 1 AS position
    FROM mail.draft_attachments WHERE draft_id = ${params.draftId}::uuid`;
  for (const attachment of source) {
    await withShortIdDb(
      params.db,
      "draftAttachment",
      (db, shortId) => db`
      INSERT INTO mail.draft_attachments (
        short_id, draft_id, blob_id, filename, content_type, byte_length, content_hash, position, forwarded_source_message_id, copied_source_message_id
      ) VALUES (
        ${shortId}, ${params.draftId}::uuid, ${attachment.blob_id}::uuid, ${attachment.filename},
        ${attachment.content_type}, ${attachment.byte_length}, ${attachment.content_hash}, ${(next?.position ?? 0) + Number(attachment.position)}, ${params.forwarded ? params.sourceMessageId : null}::uuid, ${params.sourceMessageId}::uuid
      )
    `,
    );
  }
  return ok(source.length);
};

/** The copies of a source message's attachments into a draft, for tests of what they leave out. */
export const __test = {
  copyForwardAttachments: (params: Parameters<typeof copyForwardAttachments>[0]) => copyForwardAttachments(params),
  prepareSourceAttachments: (...params: Parameters<typeof prepareSourceAttachments>) => prepareSourceAttachments(...params),
  storeRecoveryCopy: (params: Parameters<typeof storeRecoveryCopy>[0]) => storeRecoveryCopy(params),
};

const storeRecoveryCopy = async (params: {
  db: typeof sql;
  draftId: string;
  baseRevision: number;
  content: DraftEditableContent;
  actor: MutableActor;
  includeAttachments?: boolean;
  refusedDeviceInput?: true;
}): Promise<void> => {
  // Attachment snapshots and refused device text have separate provenance.
  // A marker upgrade must never take another snapshot of today's attachments.
  if (params.includeAttachments && params.refusedDeviceInput)
    throw new Error("Recovery attachment snapshots and refused input must be stored separately");
  const contentHash = sha256Json(quoteHashContent(params.content));
  const [stored] = await params.db<{ id: string }[]>`
    INSERT INTO mail.draft_recovery_copies (
      draft_id, base_revision, content, content_hash, creator_kind, creator_id, has_attachment_snapshot, refused_device_input
    ) VALUES (
      ${params.draftId}::uuid,
      ${params.baseRevision},
      ${params.content}::jsonb,
      ${contentHash},
      ${params.actor.kind},
      ${actorId(params.actor)}::uuid,
      ${params.includeAttachments ?? false}, ${params.refusedDeviceInput ?? false}
    )
    ON CONFLICT (draft_id, base_revision, creator_kind, creator_id, content_hash) DO UPDATE
      SET has_attachment_snapshot = mail.draft_recovery_copies.has_attachment_snapshot OR EXCLUDED.has_attachment_snapshot,
        refused_device_input = mail.draft_recovery_copies.refused_device_input OR EXCLUDED.refused_device_input
      WHERE (EXCLUDED.has_attachment_snapshot AND NOT mail.draft_recovery_copies.has_attachment_snapshot)
        OR (EXCLUDED.refused_device_input AND NOT mail.draft_recovery_copies.refused_device_input)
    RETURNING id
  `;
  if (stored && params.includeAttachments)
    await params.db`
      INSERT INTO mail.draft_recovery_attachments (
        recovery_copy_id, blob_id, filename, content_type, byte_length, content_hash, position, copied_source_message_id
      )
      SELECT ${stored.id}::uuid, blob_id, filename, content_type, byte_length, content_hash, position, copied_source_message_id
      FROM mail.draft_attachments WHERE draft_id = ${params.draftId}::uuid AND removed_at IS NULL
    `;
};

type PreparedComposeDraft = {
  conversationId: string | null;
  intent: DraftIntent;
  sourceMessageId: string | null;
  content: DraftEditableContent;
  attachments: DraftAttachment[];
};

type CopiedDraftAttachment = {
  blob_id: string;
  filename: string;
  content_type: string;
  byte_length: string;
  content_hash: string;
  position: number;
  copied_source_message_id: string | null;
};

const sourceAttachmentPreviews = async (db: typeof sql, sourceMessageId: string | null): Promise<DraftAttachment[]> => {
  if (!sourceMessageId) return [];
  const rows = await db<
    Array<{
      id: string;
      filename: string;
      content_type: string;
      byte_length: string | number;
      content_hash: string;
      position: string | number;
      created_at: Date | string;
    }>
  >`
    SELECT
      attachment.id,
      left(COALESCE(NULLIF(attachment.filename, ''), 'attachment'), 255) AS filename,
      left(COALESCE(NULLIF(attachment.content_type, ''), 'application/octet-stream'), 255) AS content_type,
      blob.byte_length,
      blob.content_hash,
      (row_number() OVER (ORDER BY ${attachmentMimeOrder()}) - 1)::int AS position,
      attachment.created_at
    FROM mail.attachments attachment
    JOIN mail.message_parts part ON part.id = attachment.part_id
    JOIN mail.message_part_blobs blob ON blob.id = attachment.blob_id AND blob.complete = true
    WHERE attachment.message_id = ${sourceMessageId}::uuid
    ORDER BY ${attachmentMimeOrder()}
  `;
  return rows.map((row) => ({
    id: row.id,
    filename: row.filename,
    contentType: row.content_type,
    byteLength: Number(row.byte_length),
    contentHash: row.content_hash,
    position: Number(row.position),
    createdAt: toIso(row.created_at),
  }));
};

/**
 * A draft must never hold more attachments or bytes than the provider projection and the send path
 * can carry, otherwise it becomes unprojectable and unsendable after the fact.
 */
export const draftAttachmentCapacity = (totals: { count: number; bytes: number }): Result<void> => {
  if (totals.count > MAX_DRAFT_ATTACHMENTS) return fail(mailLimitFailure("draftAttachmentCount", MAX_DRAFT_ATTACHMENTS));
  if (totals.bytes > MAX_DRAFT_ATTACHMENT_BYTES) return fail(mailLimitFailure("draftAttachmentsTotal", MAX_DRAFT_ATTACHMENT_BYTES));
  return ok();
};

const prepareSourceAttachments = async (
  db: typeof sql,
  mailboxId: string,
  sourceMessageId: string | null,
): Promise<Result<DraftAttachment[]>> => {
  if (!sourceMessageId) return ok([]);
  // as copyForwardAttachments: a source whose links a policy turns off brings no attachments
  const blocked = await sourceMessageLinksDisabled(sourceMessageId, db);
  if (!blocked.ok) return blocked;
  if (blocked.data) return ok([]);
  const loaded = await requireLoadedAttachments({ mailboxId, messageId: sourceMessageId }, db);
  if (!loaded.ok) return loaded;
  const [invalid] = await db<{ invalid: boolean }[]>`
    SELECT EXISTS (
      SELECT 1
      FROM mail.attachments attachment
      LEFT JOIN mail.message_part_blobs blob ON blob.id = attachment.blob_id
      WHERE attachment.message_id = ${sourceMessageId}::uuid
        AND (blob.id IS NULL OR blob.complete = false OR blob.byte_length > ${MAX_DRAFT_ATTACHMENT_BYTES})
    ) AS invalid
  `;
  if (invalid?.invalid) return fail(err.badInput("One or more original attachments cannot be forwarded"));
  const previews = await sourceAttachmentPreviews(db, sourceMessageId);
  const capacity = draftAttachmentCapacity({
    count: previews.length,
    bytes: previews.reduce((total, attachment) => total + attachment.byteLength, 0),
  });
  return capacity.ok ? ok(previews) : capacity;
};

const prepareComposeDraftInTransaction = async (params: {
  db: typeof sql;
  context: MailRequestContext;
  mailboxId: string;
  input: DraftContentInput;
  applyRecipientDefaults?: boolean;
}): Promise<Result<PreparedComposeDraft>> => {
  const parsed = internalDraftContentSchema.safeParse(params.input);
  if (!parsed.success) return fail(draftInputError(parsed.error, "Invalid draft"));
  const [mailbox] = await params.db<{ id: string }[]>`
    SELECT id FROM mail.mailboxes
    WHERE id = ${params.mailboxId}::uuid AND deleted_at IS NULL
    FOR SHARE
  `;
  if (!mailbox) return fail(err.notFound("Mailbox"));
  const allowed = await requireMailboxAccess(params.context, params.mailboxId, "write", params.db);
  if (!allowed.ok) return allowed;
  if (allowed.data.scope === "assigned") {
    const intent = parsed.data.intent ?? (parsed.data.conversationId ? "reply" : "new");
    if (intent === "new") return fail(err.forbidden("New conversations require mailbox-wide write access"));
    if (!parsed.data.conversationId) return fail(err.notFound("Conversation"));
    const visible = await requireVisibleConversation(allowed.data, parsed.data.conversationId, params.db);
    if (!visible.ok) return visible;
    const source = await requireVisibleMessages(allowed.data, parsed.data.sourceMessageId ? [parsed.data.sourceMessageId] : [], params.db);
    if (!source.ok) return source;
  }
  const identity = await validateIdentity({
    mailboxId: params.mailboxId,
    senderIdentityId: parsed.data.senderIdentityId,
    db: params.db,
  });
  if (!identity.ok) return identity;
  const draftContext = await resolveDraftContext({
    mailboxId: params.mailboxId,
    input: parsed.data,
    db: params.db,
  });
  if (!draftContext.ok) return draftContext;
  const visibleSource = await requireVisibleMessages(
    allowed.data,
    draftContext.data.sourceMessageId ? [draftContext.data.sourceMessageId] : [],
    params.db,
  );
  if (!visibleSource.ok) return visibleSource;
  let signatureTemplateId = parsed.data.signatureTemplateId;
  if (signatureTemplateId === undefined) {
    signatureTemplateId = await resolveDefaultSignatureTemplateId({
      db: params.db,
      context: params.context,
      mailboxId: params.mailboxId,
      senderIdentityId: parsed.data.senderIdentityId,
    });
  } else if (signatureTemplateId !== null) {
    const signature = await requireSelectableSignature(params.db, params.context, params.mailboxId, signatureTemplateId);
    if (!signature.ok) return signature;
  }
  const mode =
    draftContext.data.intent === "new"
      ? ok({ to: parsed.data.to, cc: parsed.data.cc, subject: parsed.data.subject })
      : await deriveReplyMode({
          db: params.db,
          mailboxId: params.mailboxId,
          sourceMessageId: draftContext.data.sourceMessageId!,
          intent: draftContext.data.intent,
        });
  if (!mode.ok) return mode;
  const initialSubject =
    draftContext.data.intent === "reply" || draftContext.data.intent === "reply_all"
      ? await applyConversationReferenceToReplySubjectInTransaction({
          db: params.db,
          mailboxId: params.mailboxId,
          conversationId: draftContext.data.conversationId!,
          subject: parsed.data.subject || mode.data.subject,
        })
      : parsed.data.subject || mode.data.subject;
  const initialRecipients = draftContext.data.intent === "forward" ? { to: parsed.data.to, cc: parsed.data.cc } : mode.data;
  const initialCc =
    params.applyRecipientDefaults === false
      ? initialRecipients.cc
      : mergeDefaultCc({
          to: initialRecipients.to,
          cc: initialRecipients.cc,
          bcc: parsed.data.bcc,
          defaultCc: identity.data.defaultCc,
        });
  const initialContent = internalDraftEditableContentSchema.safeParse({
    senderIdentityId: parsed.data.senderIdentityId,
    to: initialRecipients.to,
    cc: initialCc,
    bcc:
      params.applyRecipientDefaults === false
        ? parsed.data.bcc
        : mergeDefaultBcc({
            to: initialRecipients.to,
            cc: initialCc,
            bcc: parsed.data.bcc,
            defaultBcc: identity.data.defaultBcc,
          }),
    subject: initialSubject,
    body: parsed.data.body,
    signatureTemplateId,
    quoteSource: parsed.data.quoteSource,
    format: parsed.data.format ?? identity.data.defaultFormat,
    priority: parsed.data.priority ?? identity.data.defaultPriority,
    requestDeliveryReceipt: parsed.data.requestDeliveryReceipt ?? identity.data.defaultDeliveryReceipt,
    requestReadReceipt: parsed.data.requestReadReceipt ?? identity.data.defaultReadReceipt,
  });
  if (!initialContent.success) {
    return fail(err.badInput(initialContent.error.issues[0]?.message ?? "Invalid draft"));
  }
  const attachments =
    parsed.data.includeSourceAttachments === true ||
    (draftContext.data.intent === "forward" && parsed.data.includeSourceAttachments !== false)
      ? await prepareSourceAttachments(params.db, params.mailboxId, draftContext.data.sourceMessageId)
      : ok([]);
  if (!attachments.ok) return attachments;
  return ok({
    ...draftContext.data,
    content: initialContent.data,
    attachments: attachments.data,
  });
};

const insertComposeDraftInTransaction = async (params: {
  db: typeof sql;
  context: MailRequestContext;
  mailboxId: string;
  actor: MutableActor;
  prepared: PreparedComposeDraft;
  content: DraftEditableContent;
  adopted?: true;
  refusedDeviceInput?: true;
  rejectOccupiedContent?: boolean;
  rejectDifferentContent?: boolean;
  materializationKey?: string;
  materializationRequestHash?: string;
  activity?: { action: "draft.copied"; metadata: Record<string, unknown> };
  copiedAttachments?: CopiedDraftAttachment[];
}): Promise<Result<MailDraft>> => {
  const editMode = await newDraftEditMode(params.db, params.mailboxId);
  const identity = await validateIdentity({
    mailboxId: params.mailboxId,
    senderIdentityId: params.content.senderIdentityId,
    db: params.db,
  });
  if (!identity.ok) return identity;
  const rememberRequest = async (draft: MailDraft): Promise<Result<MailDraft>> => {
    if (params.actor.kind === "service_account" && params.materializationKey && params.materializationRequestHash) {
      // The key lookup only accepts this actor's own drafts, so a row it did not return maps the key to another
      // account's draft (written before suggestions were per author) and is replaced.
      await params.db`INSERT INTO mail.draft_suggestion_requests
        (mailbox_id, service_account_id, idempotency_key, request_hash, draft_id)
        VALUES (${params.mailboxId}::uuid, ${actorId(params.actor)}::uuid, ${params.materializationKey}::uuid,
          ${params.materializationRequestHash}, ${draft.id}::uuid)
        ON CONFLICT (mailbox_id, service_account_id, idempotency_key)
        DO UPDATE SET request_hash = EXCLUDED.request_hash, draft_id = EXCLUDED.draft_id`;
    }
    return ok(draft);
  };
  if (params.prepared.intent !== "new" && params.prepared.conversationId) {
    const occupied = await lockConversationReplyDraft(params.db, params.prepared.conversationId);
    const [existing] = occupied
      ? await params.db<
          DbDraft[]
        >`SELECT ${draftColumns(params.context)} FROM mail.drafts d WHERE d.id = ${occupied.id}::uuid AND d.origin = 'user'`
      : [];
    if (existing) {
      const access = await requireDraftAccess(params.context, params.mailboxId, existing.id, "write", params.db);
      if (!access.ok) return access;
      if (params.rejectOccupiedContent) return fail(replyDraftOccupied(existing, params.prepared.intent));
      if (params.rejectDifferentContent) {
        const storedDraft = mapDraft(existing);
        const stored = internalDraftEditableContentSchema.strip().parse(storedDraft);
        const incoming = internalDraftEditableContentSchema.strip().parse(params.content);
        // Legacy bodies can still contain the selected signature as a marked segment. Compare editable
        // content after the same signature normalization used by writes, not against that stored segment.
        const storedSignature = await resolveDraftSignature({
          db: params.db,
          context: params.context,
          mailboxId: params.mailboxId,
          stored: storedDraft,
          body: stored.body,
          requested: undefined,
        });
        if (!storedSignature.ok) return storedSignature;
        const incomingSignature = await resolveDraftSignature({
          db: params.db,
          context: params.context,
          mailboxId: params.mailboxId,
          stored: storedDraft,
          body: incoming.body,
          requested: incoming.signatureTemplateId,
        });
        if (!incomingSignature.ok) return incomingSignature;
        if (
          (await sha256Json(quoteHashContent({ ...stored, ...storedSignature.data }))) !==
          (await sha256Json(quoteHashContent({ ...incoming, ...incomingSignature.data })))
        )
          return fail(replyDraftOccupied(existing, params.prepared.intent));
      }
      const adopted = await refreshDraftAdoption({ db: params.db, mailboxId: params.mailboxId, draftId: existing.id });
      const suggestionRequest = params.actor.kind === "service_account" && !humanDraftEditor(params.context) && !params.adopted;
      const ownSuggestion = existing.author_kind === "service_account" && existing.author_id === actorId(params.actor) && adopted === null;
      if (params.adopted) {
        await storeRecoveryCopy({
          db: params.db,
          draftId: existing.id,
          baseRevision: Number(existing.revision),
          content: params.content,
          actor: params.actor,
          refusedDeviceInput: params.refusedDeviceInput,
        });
        await enqueueMailInvalidation(params.db, { mailboxId: params.mailboxId, conversationId: existing.conversation_id });
      }
      const draft = {
        ...mapDraft({ ...existing, adopted_at: adopted }),
        creationOutcome: suggestionRequest && !ownSuggestion ? ("suggestion_skipped" as const) : ("existing" as const),
      };
      return ownSuggestion ? rememberRequest(draft) : ok(draft);
    }
  }
  const rows = await withShortIdDb(
    params.db,
    "draft",
    (db, shortId) => db<DbDraft[]>`
    INSERT INTO mail.drafts AS d (
      edit_mode, short_id, mailbox_id, conversation_id, intent, source_message_id, sender_identity_id,
      author_kind, author_id, adopted_at, last_editor_kind, last_editor_id,
      to_addresses, cc_addresses, bcc_addresses, subject, body_markdown, body_format,
      priority, request_delivery_receipt, request_read_receipt,
      materialization_key, materialization_request_hash, signature_template_id, quote_source, quote_locale, quote_time_zone
    ) VALUES (
      ${editMode}, ${shortId},
      ${params.mailboxId}::uuid,
      ${params.prepared.conversationId}::uuid,
      ${params.prepared.intent},
      ${params.prepared.sourceMessageId}::uuid,
      ${params.content.senderIdentityId}::uuid,
      ${params.actor.kind},
      ${actorId(params.actor)}::uuid,
      CASE WHEN ${humanDraftEditor(params.context)} OR ${params.adopted === true} THEN now() ELSE NULL END,
      ${params.actor.kind},
      ${actorId(params.actor)}::uuid,
      ${params.content.to}::jsonb,
      ${params.content.cc}::jsonb,
      ${params.content.bcc}::jsonb,
      ${params.content.subject},
      ${params.content.body},
      ${params.content.format},
      ${params.content.priority},
      ${params.content.requestDeliveryReceipt},
      ${params.content.requestReadReceipt},
      ${params.materializationKey ?? null},
      ${params.materializationRequestHash ?? null},
      ${params.content.signatureTemplateId ?? null}::uuid, ${params.content.quoteSource !== null}, ${params.content.quoteSource?.locale ?? "en"}, ${params.content.quoteSource?.timeZone ?? "UTC"}
    )
    RETURNING ${draftColumns(params.context)}
  `,
  );
  const [row] = rows;
  if (!row) return fail(err.internal("Draft insert returned no row"));
  let attachmentCount = 0;
  if (params.prepared.attachments.length > 0 && params.prepared.sourceMessageId) {
    const copied = await copyForwardAttachments({
      db: params.db,
      mailboxId: params.mailboxId,
      draftId: row.id,
      sourceMessageId: params.prepared.sourceMessageId,
      forwarded: params.prepared.intent === "forward",
    });
    if (!copied.ok) return copied;
    attachmentCount = copied.data;
  }
  // Independent rows share immutable content-addressed bytes, as for forwarded messages and recovery copies.
  for (const attachment of params.copiedAttachments ?? []) {
    await withShortIdDb(
      params.db,
      "draftAttachment",
      (db, shortId) => db`
      INSERT INTO mail.draft_attachments
        (short_id, draft_id, blob_id, filename, content_type, byte_length, content_hash, position, copied_source_message_id)
      VALUES (${shortId}, ${row.id}::uuid, ${attachment.blob_id}::uuid, ${attachment.filename},
        ${attachment.content_type}, ${attachment.byte_length}::bigint, ${attachment.content_hash}, ${attachment.position},
        ${attachment.copied_source_message_id}::uuid)
    `,
    );
    attachmentCount += 1;
  }
  const [created] = await params.db<DbDraft[]>`
    SELECT ${draftColumns(params.context)}
    FROM mail.drafts d
    WHERE d.id = ${row.id}::uuid
  `;
  if (!created) return fail(err.internal("Created draft could not be loaded"));
  await insertActivity({
    db: params.db,
    mailboxId: params.mailboxId,
    conversationId: params.prepared.conversationId,
    actor: params.actor,
    action: params.activity?.action ?? "draft.created",
    targetType: "draft",
    targetId: row.id,
    metadata: {
      revision: Number(created.revision),
      intent: params.prepared.intent,
      sourceMessageId: params.prepared.sourceMessageId,
      attachmentCount,
      ...params.activity?.metadata,
    },
  });
  await queueDraftProjectionInTransaction({ db: params.db, draftId: row.id });
  return rememberRequest({ ...mapDraft(created), creationOutcome: "created" });
};

export const createDraft = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  input: DraftContentInput;
  rejectOccupiedContent?: boolean;
}): Promise<Result<MailDraft>> => {
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft author is invalid"));
  try {
    const result = await sql.begin(async (tx) => {
      const prepared = await prepareComposeDraftInTransaction({
        ...params,
        db: tx,
      });
      if (!prepared.ok) return prepared;
      return insertComposeDraftInTransaction({
        db: tx,
        context: params.context,
        mailboxId: params.mailboxId,
        actor,
        prepared: prepared.data,
        content: prepared.data.content,
        rejectOccupiedContent: params.rejectOccupiedContent,
      });
    });
    return withFormattingWarnings(await wakeDraftProjection(result));
  } catch (error) {
    log.error("Failed to create draft", { mailboxId: params.mailboxId, error });
    return fail(err.internal("Failed to create draft"));
  }
};

/** Copy a readable draft into a new message owned by the caller, without editing the source. */
export const copyDraftAsNew = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  targetMailboxId: string;
  idempotencyKey: string;
}): Promise<Result<MailDraft>> => {
  if (!z.uuid().safeParse(params.idempotencyKey).success) return fail(err.badInput("Invalid idempotency key"));
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft author is invalid"));
  try {
    const result = await sql.begin(async (db) => {
      const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "read", db);
      if (!allowed.ok) return fail(err.notFound("Draft"));
      const target = await requireMailboxAccess(params.context, params.targetMailboxId, "write", db);
      if (!target.ok) return target;
      if (target.data.scope === "assigned") return fail(err.forbidden("New conversations require mailbox-wide write access"));
      const requestHash = await sha256Json({
        kind: "copy",
        sourceMailboxId: params.mailboxId,
        sourceDraftId: params.draftId,
        targetMailboxId: params.targetMailboxId,
      });
      // Serialize copies across targets as well, so reusing a take-over key for another mailbox conflicts.
      const owner = await lockOwner(actor, db);
      const copyLockKey = [owner, "draft-copy", params.idempotencyKey].join(":");
      await db`SELECT pg_advisory_xact_lock(hashtextextended(${copyLockKey}, 0))`;
      // Share the ordinary compose lock and columns: another materialization cannot claim this target/key.
      const lockKey = [params.targetMailboxId, owner, "materialization", params.idempotencyKey].join(":");
      await db`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
      const [existing] = await db<(DbDraft & { request_hash: string })[]>`
        SELECT ${draftColumns(params.context)}, d.materialization_request_hash AS request_hash
        FROM mail.drafts d
        WHERE (d.author_kind, d.author_id) IN ${ownActors(actor)}
          AND d.materialization_key = ${params.idempotencyKey}
        ORDER BY d.mailbox_id = ${params.targetMailboxId}::uuid DESC, ${ownDraftFirst(actor)}
        LIMIT 1
      `;
      if (existing) {
        if (existing.request_hash !== requestHash)
          return fail(capabilityIdempotencyConflict("Draft copy idempotency key conflicts with a different request"));
        // The key names a copy made into this target. A copy that has since moved elsewhere is no longer that answer:
        // the retry gets a conflict without its content, and access is checked where the draft really is.
        if (existing.mailbox_id !== params.targetMailboxId)
          return fail(capabilityIdempotencyConflict("Draft copy idempotency key no longer names a draft in this mailbox"));
        const access = await requireDraftAccess(params.context, existing.mailbox_id, existing.id, "write", db);
        return access.ok ? ok(mapDraft(existing)) : access;
      }
      const [source] = await db<(DbDraft & { doc_seq: string | null; doc_history_complete: boolean })[]>`
        SELECT ${draftColumns(params.context)}, d.doc_seq, d.doc_history_complete
        FROM mail.drafts d
        WHERE d.id = ${params.draftId}::uuid AND d.mailbox_id = ${params.mailboxId}::uuid AND d.origin = 'user'
        FOR UPDATE OF d
      `;
      if (!source) return fail(err.notFound("Draft"));
      if (source.edit_mode === "shared") {
        // Reading through the shared editor can seed a legacy document. Copying must leave every source
        // field intact, so require its SQL projection to cover the latest accepted edits without seeding it.
        const topic = mailDraftDocumentLog.topic();
        const head = await topic.latestCursor({ tenantId: params.draftId });
        if (!source.doc_history_complete || (head && topic.cursorSequence(head) > Number(source.doc_seq ?? 0)))
          return conflict("The draft's latest changes are awaiting durable storage. Retry before copying this revision.");
      }
      const [sender] = await db<{ id: string }[]>`
        SELECT id FROM mail.sender_identities
        WHERE mailbox_id = ${params.targetMailboxId}::uuid AND status = 'verified'
        ORDER BY is_default DESC, lower(label), id LIMIT 1
      `;
      if (!sender) return fail(err.badInput("A verified sender identity is required"));
      const content = mapDraft(source);
      const prepared = await prepareComposeDraftInTransaction({
        db,
        context: params.context,
        mailboxId: params.targetMailboxId,
        applyRecipientDefaults: false,
        input: {
          senderIdentityId: sender.id,
          intent: "new",
          to: content.to,
          cc: content.cc,
          bcc: content.bcc,
          subject: content.subject,
          body: content.body,
          format: content.format,
          signatureTemplateId: null,
          quoteSource: null,
        },
      });
      if (!prepared.ok) return prepared;
      const [totals] = await db<{ count: number; bytes: string; invalid: boolean }[]>`
        SELECT count(*)::int AS count, COALESCE(sum(attachment.byte_length), 0)::text AS bytes,
          COALESCE(bool_or(blob.id IS NULL OR NOT blob.complete
            OR attachment.byte_length <> blob.byte_length OR attachment.content_hash <> blob.content_hash), false) AS invalid
        FROM mail.draft_attachments attachment
        LEFT JOIN mail.message_part_blobs blob ON blob.id = attachment.blob_id
        WHERE attachment.draft_id = ${params.draftId}::uuid AND attachment.removed_at IS NULL
      `;
      if (!totals || totals.invalid) return fail(err.badInput("One or more draft attachments cannot be copied"));
      const capacity = draftAttachmentCapacity({ count: totals.count, bytes: Number(totals.bytes) });
      if (!capacity.ok) return capacity;
      const attachments = await db<CopiedDraftAttachment[]>`
        SELECT blob_id, filename, content_type, byte_length, content_hash, position, copied_source_message_id
        FROM mail.draft_attachments
        WHERE draft_id = ${params.draftId}::uuid AND removed_at IS NULL
        ORDER BY position, id
        LIMIT ${MAX_DRAFT_ATTACHMENTS}
      `;
      const sources = await db<{ id: string; mailbox_id: string }[]>`
        SELECT DISTINCT message.id, message.mailbox_id
        FROM mail.draft_attachments attachment
        JOIN mail.message_contents message ON message.id = attachment.copied_source_message_id
        WHERE attachment.draft_id = ${params.draftId}::uuid AND attachment.removed_at IS NULL
      `;
      for (const mailboxId of new Set(sources.map((source) => source.mailbox_id))) {
        const ids = sources.filter((source) => source.mailbox_id === mailboxId).map((source) => source.id);
        const assessed = await assessMessages(mailboxId, ids, db);
        if (!assessed.ok) return assessed;
        if ([...assessed.data.values()].some((assessment) => assessment.linksDisabled)) return attachmentsBlocked();
      }
      const created = await insertComposeDraftInTransaction({
        db,
        context: params.context,
        mailboxId: params.targetMailboxId,
        actor,
        prepared: prepared.data,
        content: prepared.data.content,
        materializationKey: params.idempotencyKey,
        materializationRequestHash: requestHash,
        copiedAttachments: attachments,
        activity: {
          action: "draft.copied",
          metadata: {
            sourceMailboxId: params.mailboxId,
            sourceDraftId: params.draftId,
            targetMailboxId: params.targetMailboxId,
            requestId: params.context.requestId,
          },
        },
      });
      if (!created.ok) throw created.error;
      return created;
    });
    return withFormattingWarnings(await wakeDraftProjection(result));
  } catch (error) {
    if (isServiceError(error)) return fail(error);
    log.error("Failed to copy draft", { mailboxId: params.mailboxId, draftId: params.draftId, error });
    return fail(err.internal("Failed to copy draft"));
  }
};

type PreparedDerivedDraft = {
  messageId: string;
  kind: MailDraft["derivationKind"] & {};
  content: DraftEditableContent;
  attachments: DraftAttachment[];
};

const prepareDerivedDraftInTransaction = async (params: {
  db: typeof sql;
  mailboxId: string;
  messageId: string;
  input: Omit<DeriveDraftFromMessageInput, "idempotencyKey">;
}): Promise<Result<PreparedDerivedDraft>> => {
  const identity = await validateIdentity({
    mailboxId: params.mailboxId,
    senderIdentityId: params.input.senderIdentityId,
    db: params.db,
  });
  if (!identity.ok) return identity;
  const [source] = await params.db<
    {
      id: string;
      subject: string;
      plain_text: string | null;
      sanitized_html: string | null;
      from_addresses: MailAddress[] | string;
      to_addresses: MailAddress[] | string;
      cc_addresses: MailAddress[] | string;
      bcc_addresses: MailAddress[] | string;
    }[]
  >`
    SELECT
      message.id,
      message.subject,
      message.plain_text,
      message.sanitized_html,
      COALESCE(addresses.from_addresses, '[]'::jsonb) AS from_addresses,
      COALESCE(addresses.to_addresses, '[]'::jsonb) AS to_addresses,
      COALESCE(addresses.cc_addresses, '[]'::jsonb) AS cc_addresses,
      COALESCE(addresses.bcc_addresses, '[]'::jsonb) AS bcc_addresses
    FROM mail.message_contents message
    LEFT JOIN LATERAL (
      SELECT
        jsonb_agg(jsonb_build_object('name', display_name, 'address', email) ORDER BY position)
          FILTER (WHERE role = 'from') AS from_addresses,
        jsonb_agg(jsonb_build_object('name', display_name, 'address', email) ORDER BY position)
          FILTER (WHERE role = 'to') AS to_addresses,
        jsonb_agg(jsonb_build_object('name', display_name, 'address', email) ORDER BY position)
          FILTER (WHERE role = 'cc') AS cc_addresses,
        jsonb_agg(jsonb_build_object('name', display_name, 'address', email) ORDER BY position)
          FILTER (WHERE role = 'bcc') AS bcc_addresses
      FROM mail.message_addresses
      WHERE message_id = message.id
    ) addresses ON true
    WHERE message.id = ${params.messageId}::uuid
      AND message.mailbox_id = ${params.mailboxId}::uuid
    FOR SHARE OF message
  `;
  if (!source) return fail(err.notFound("Message"));
  if (params.input.kind === "resend") {
    const from = parseArray(source.from_addresses).map((address) => address.address.trim().toLowerCase());
    const [owned] = await params.db<{ id: string }[]>`
      SELECT id
      FROM mail.sender_identities
      WHERE mailbox_id = ${params.mailboxId}::uuid
        AND status = 'verified'
        AND lower(from_address) IN (
          SELECT value
          FROM jsonb_array_elements_text(${from}::jsonb)
        )
      LIMIT 1
    `;
    if (!owned) return fail(err.badInput("Only a message sent by this mailbox can be resent"));
  }
  const content = internalDraftEditableContentSchema.safeParse({
    senderIdentityId: params.input.senderIdentityId,
    to: parseArray(source.to_addresses),
    cc: parseArray(source.cc_addresses),
    bcc: parseArray(source.bcc_addresses),
    subject: source.subject,
    body: reusableMessageBody(source.plain_text, source.sanitized_html),
    signatureTemplateId: null,
    format: "plain",
    priority: identity.data.defaultPriority,
    requestDeliveryReceipt: identity.data.defaultDeliveryReceipt,
    requestReadReceipt: identity.data.defaultReadReceipt,
  });
  if (!content.success) return fail(err.badInput(content.error.issues[0]?.message ?? "Source message cannot be reused"));
  const attachments = params.input.includeAttachments
    ? await prepareSourceAttachments(params.db, params.mailboxId, params.messageId)
    : ok([]);
  if (!attachments.ok) return attachments;
  return ok({
    messageId: params.messageId,
    kind: params.input.kind,
    content: content.data,
    attachments: attachments.data,
  });
};

const insertDerivedDraftInTransaction = async (params: {
  db: typeof sql;
  context: MailRequestContext;
  mailboxId: string;
  actor: MutableActor;
  prepared: PreparedDerivedDraft;
  content: DraftEditableContent;
  idempotencyKey: string;
  requestHash: string;
}): Promise<Result<MailDraft>> => {
  const editMode = await newDraftEditMode(params.db, params.mailboxId);
  const identity = await validateIdentity({
    mailboxId: params.mailboxId,
    senderIdentityId: params.content.senderIdentityId,
    db: params.db,
  });
  if (!identity.ok) return identity;
  const createdRows = await withShortIdDb(
    params.db,
    "draft",
    (db, shortId) => db<DbDraft[]>`
    INSERT INTO mail.drafts AS d (
      edit_mode, short_id, mailbox_id, conversation_id, intent, source_message_id,
      derived_from_message_id, derivation_kind, derivation_key, derivation_request_hash,
      sender_identity_id, signature_template_id, quote_source, quote_locale, quote_time_zone,
      author_kind, author_id, adopted_at, last_editor_kind, last_editor_id,
      to_addresses, cc_addresses, bcc_addresses, subject, body_markdown, body_format,
      priority, request_delivery_receipt, request_read_receipt
    ) VALUES (
      ${editMode}, ${shortId},
      ${params.mailboxId}::uuid, NULL, 'new', NULL,
      ${params.prepared.messageId}::uuid, ${params.prepared.kind}, ${params.idempotencyKey}, ${params.requestHash},
      ${params.content.senderIdentityId}::uuid, ${params.content.signatureTemplateId ?? null}::uuid, ${params.content.quoteSource !== null}, ${params.content.quoteSource?.locale ?? "en"}, ${params.content.quoteSource?.timeZone ?? "UTC"},
      ${params.actor.kind}, ${actorId(params.actor)}::uuid,
      CASE WHEN ${humanDraftEditor(params.context)} THEN now() ELSE NULL END,
      ${params.actor.kind}, ${actorId(params.actor)}::uuid,
      ${params.content.to}::jsonb, ${params.content.cc}::jsonb, ${params.content.bcc}::jsonb,
      ${params.content.subject}, ${params.content.body}, ${params.content.format},
      ${params.content.priority}, ${params.content.requestDeliveryReceipt}, ${params.content.requestReadReceipt}
    )
    RETURNING ${draftColumns(params.context)}
  `,
  );
  const [created] = createdRows;
  if (!created) return fail(err.internal("Draft insert returned no row"));
  let attachmentCount = 0;
  if (params.prepared.attachments.length > 0) {
    const copied = await copyForwardAttachments({
      db: params.db,
      mailboxId: params.mailboxId,
      draftId: created.id,
      sourceMessageId: params.prepared.messageId,
      forwarded: false,
    });
    if (!copied.ok) return copied;
    attachmentCount = copied.data;
  }
  const [loaded] = await params.db<DbDraft[]>`
    SELECT ${draftColumns(params.context)}
    FROM mail.drafts d
    WHERE d.id = ${created.id}::uuid
  `;
  if (!loaded) return fail(err.internal("Derived draft could not be loaded"));
  await insertActivity({
    db: params.db,
    mailboxId: params.mailboxId,
    conversationId: null,
    actor: params.actor,
    action: "draft.derived",
    targetType: "draft",
    targetId: created.id,
    metadata: {
      sourceMessageId: params.prepared.messageId,
      derivationKind: params.prepared.kind,
      attachmentCount,
    },
  });
  await queueDraftProjectionInTransaction({
    db: params.db,
    draftId: created.id,
  });
  return ok(mapDraft(loaded));
};

const prepareDraftSeedOriginInTransaction = async (params: {
  db: typeof sql;
  context: MailRequestContext;
  mailboxId: string;
  origin: DraftSeedOrigin;
}): Promise<Result<Omit<MailDraftSeed, "id" | "mailboxId" | "origin" | "createdAt">>> => {
  const allowed = await requireMailboxAccess(params.context, params.mailboxId, "write", params.db);
  if (!allowed.ok) return allowed;
  if (allowed.data.scope === "assigned" && params.origin.kind === "derive")
    return fail(err.forbidden("New conversations require mailbox-wide write access"));
  if (params.origin.kind === "compose") {
    const prepared = await prepareComposeDraftInTransaction({
      db: params.db,
      context: params.context,
      mailboxId: params.mailboxId,
      input: params.origin.input,
    });
    if (!prepared.ok) return prepared;
    return ok({
      conversationId: prepared.data.conversationId,
      intent: prepared.data.intent,
      sourceMessageId: prepared.data.sourceMessageId,
      derivedFromMessageId: null,
      derivationKind: null,
      content: prepared.data.content,
      attachments: prepared.data.attachments,
    });
  }
  const prepared = await prepareDerivedDraftInTransaction({
    db: params.db,
    mailboxId: params.mailboxId,
    messageId: params.origin.messageId,
    input: params.origin.input,
  });
  if (!prepared.ok) return prepared;
  return ok({
    conversationId: null,
    intent: "new",
    sourceMessageId: null,
    derivedFromMessageId: prepared.data.messageId,
    derivationKind: prepared.data.kind,
    content: prepared.data.content,
    attachments: prepared.data.attachments,
  });
};

export const prepareDraftSeed = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  origin: DraftSeedOrigin;
}): Promise<Result<MailDraftSeed>> => {
  const parsed = internalDraftSeedOriginSchema.safeParse(params.origin);
  if (!parsed.success) return fail(draftInputError(parsed.error, "Invalid compose request"));
  if (!mutableActor(params.context)) return fail(err.forbidden("Draft author is invalid"));
  try {
    return await sql.begin(async (tx) => {
      const prepared = await prepareDraftSeedOriginInTransaction({
        db: tx,
        context: params.context,
        mailboxId: params.mailboxId,
        origin: parsed.data,
      });
      if (!prepared.ok) return prepared;
      const seedOrigin: DraftSeedOrigin =
        parsed.data.kind === "compose"
          ? {
              kind: "compose",
              input: {
                quoteSource: parsed.data.input.quoteSource,
                senderIdentityId: parsed.data.input.senderIdentityId,
                to: [],
                cc: [],
                bcc: [],
                subject: "",
                body: "",
                conversationId: prepared.data.conversationId,
                intent: prepared.data.intent,
                sourceMessageId: prepared.data.sourceMessageId,
                includeSourceAttachments: prepared.data.attachments.length > 0,
              },
            }
          : parsed.data;
      return ok({
        id: crypto.randomUUID(),
        mailboxId: params.mailboxId,
        origin: seedOrigin,
        createdAt: new Date().toISOString(),
        ...prepared.data,
      });
    });
  } catch (error) {
    log.error("Failed to prepare draft seed", {
      mailboxId: params.mailboxId,
      error,
    });
    return fail(err.internal("Failed to prepare message"));
  }
};

export const materializeDraftSeed = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  input: MaterializeDraftSeedInput;
  rejectOccupiedContent?: boolean;
  rejectDifferentContent?: boolean;
}): Promise<Result<MailDraft>> => {
  const parsed = internalMaterializeDraftSeedInputSchema.safeParse(params.input);
  if (!parsed.success) return fail(draftInputError(parsed.error, "Invalid compose request"));
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft author is invalid"));
  try {
    const result = await sql.begin(async (tx) => {
      const requestHash = await sha256Json(
        parsed.data.origin.kind === "compose"
          ? { ...parsed.data.origin, input: quoteHashContent(parsed.data.origin.input) }
          : parsed.data.origin,
      );
      const keyColumn = parsed.data.origin.kind === "derive" ? "derivation" : "materialization";
      const lockKey = [params.mailboxId, await lockOwner(actor, tx), keyColumn, parsed.data.idempotencyKey].join(":");
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
      const existing =
        parsed.data.origin.kind === "derive"
          ? (
              await tx<(DbDraft & { request_hash: string })[]>`
                SELECT ${draftColumns(params.context)}, d.derivation_request_hash AS request_hash
                FROM mail.drafts d
                WHERE d.mailbox_id = ${params.mailboxId}::uuid
                  AND (d.author_kind, d.author_id) IN ${ownActors(actor)}
                  AND d.derivation_key = ${parsed.data.idempotencyKey}
                ORDER BY ${ownDraftFirst(actor)} LIMIT 1
              `
            )[0]
          : (
              await tx<(DbDraft & { request_hash: string })[]>`
                SELECT ${draftColumns(params.context)}, COALESCE(request.request_hash, d.materialization_request_hash) AS request_hash
                FROM mail.drafts d
                LEFT JOIN mail.draft_suggestion_requests request ON request.draft_id = d.id
                  AND request.mailbox_id = ${params.mailboxId}::uuid
                  AND ('service_account', request.service_account_id) IN ${ownActors(actor)}
                  AND request.idempotency_key = ${parsed.data.idempotencyKey}::uuid
                WHERE d.mailbox_id = ${params.mailboxId}::uuid
                  AND (d.author_kind, d.author_id) IN ${ownActors(actor)}
                  AND (d.materialization_key = ${parsed.data.idempotencyKey} OR request.draft_id IS NOT NULL)
                ORDER BY ${ownDraftFirst(actor)} LIMIT 1
              `
            )[0];
      if (existing) {
        const access = await requireDraftAccess(params.context, params.mailboxId, existing.id, "write", tx);
        if (!access.ok) return access;
        if (access.data.scope === "assigned") {
          const originAccess = await prepareDraftSeedOriginInTransaction({
            db: tx,
            context: params.context,
            mailboxId: params.mailboxId,
            origin: parsed.data.origin,
          });
          if (!originAccess.ok) return originAccess;
        }
        if (existing.request_hash !== requestHash)
          return fail(capabilityIdempotencyConflict("Compose idempotency key conflicts with a different request"));
        // This author's own key identifies the original request, even if its response was lost and
        // the editor has typed on. Return the stored snapshot; its normal revision-checked save follows.
        return ok(mapDraft(existing));
      }
      const validationOrigin: DraftSeedOrigin =
        parsed.data.origin.kind === "compose"
          ? {
              ...parsed.data.origin,
              input: {
                ...parsed.data.origin.input,
                senderIdentityId: parsed.data.draft.senderIdentityId,
              },
            }
          : {
              ...parsed.data.origin,
              input: {
                ...parsed.data.origin.input,
                senderIdentityId: parsed.data.draft.senderIdentityId,
              },
            };
      const preparedSeed = await prepareDraftSeedOriginInTransaction({
        db: tx,
        context: params.context,
        mailboxId: params.mailboxId,
        origin: validationOrigin,
      });
      if (!preparedSeed.ok) return preparedSeed;
      const signature = await resolveDraftSignature({
        db: tx,
        context: params.context,
        mailboxId: params.mailboxId,
        stored: { body: "", signatureTemplateId: preparedSeed.data.content.signatureTemplateId ?? null },
        body: parsed.data.draft.body,
        requested: parsed.data.draft.signatureTemplateId,
      });
      if (!signature.ok) return signature;
      const content = { ...parsed.data.draft, ...signature.data };
      if (parsed.data.origin.kind === "derive") {
        const prepared: PreparedDerivedDraft = {
          messageId: preparedSeed.data.derivedFromMessageId!,
          kind: preparedSeed.data.derivationKind!,
          content: preparedSeed.data.content,
          attachments: preparedSeed.data.attachments,
        };
        return insertDerivedDraftInTransaction({
          db: tx,
          context: params.context,
          mailboxId: params.mailboxId,
          actor,
          prepared,
          content,
          idempotencyKey: parsed.data.idempotencyKey,
          requestHash,
        });
      }
      const prepared: PreparedComposeDraft = {
        conversationId: preparedSeed.data.conversationId,
        intent: preparedSeed.data.intent,
        sourceMessageId: preparedSeed.data.sourceMessageId,
        content: preparedSeed.data.content,
        attachments: preparedSeed.data.attachments,
      };
      return insertComposeDraftInTransaction({
        db: tx,
        context: params.context,
        mailboxId: params.mailboxId,
        actor,
        prepared,
        content,
        rejectOccupiedContent: params.rejectOccupiedContent,
        rejectDifferentContent: params.rejectDifferentContent,
        materializationKey: parsed.data.idempotencyKey,
        materializationRequestHash: requestHash,
      });
    });
    return withFormattingWarnings(await wakeDraftProjection(result));
  } catch (error) {
    log.error("Failed to materialize draft seed", {
      mailboxId: params.mailboxId,
      error,
    });
    return fail(err.internal("Failed to save draft"));
  }
};

/** A deduplicated suggestion belongs to its original creation request, including inline attachments. */
export const isOriginalDraftMaterialization = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  idempotencyKey: string;
}): Promise<Result<boolean>> => {
  const access = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write");
  if (!access.ok) return access;
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft author is invalid"));
  const [row] = await sql<{ original: boolean | null }[]>`SELECT
    (author_kind, author_id) IN ${ownActors(actor)}
      AND materialization_key = ${params.idempotencyKey} AS original
    FROM mail.drafts WHERE id = ${params.draftId}::uuid AND mailbox_id = ${params.mailboxId}::uuid`;
  return ok(row?.original === true);
};

export const deriveDraftFromMessage = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  messageId: string;
  input: DeriveDraftFromMessageInput;
}): Promise<Result<MailDraft>> => {
  const parsed = internalDeriveDraftFromMessageInputSchema.safeParse(params.input);
  if (!parsed.success) return fail(draftInputError(parsed.error, "Invalid draft derivation"));
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft author is invalid"));
  try {
    const result = await sql.begin(async (tx) => {
      const allowed = await requireMailboxPermission(params.context, params.mailboxId, "write", tx);
      if (!allowed.ok) return allowed;
      const request = {
        messageId: params.messageId,
        kind: parsed.data.kind,
        senderIdentityId: parsed.data.senderIdentityId,
        includeAttachments: parsed.data.includeAttachments,
      };
      const requestHash = await sha256Json(request);
      const derivationLockKey = [params.mailboxId, await lockOwner(actor, tx), "derive", parsed.data.idempotencyKey].join(":");
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${derivationLockKey}, 0))`;
      const [existing] = await tx<(DbDraft & { derivation_request_hash: string })[]>`
        SELECT ${draftColumns(params.context)}, d.derivation_request_hash
        FROM mail.drafts d
        WHERE d.mailbox_id = ${params.mailboxId}::uuid
          AND (d.author_kind, d.author_id) IN ${ownActors(actor)}
          AND d.derivation_key = ${parsed.data.idempotencyKey}
        ORDER BY ${ownDraftFirst(actor)} LIMIT 1
      `;
      if (existing) {
        return existing.derivation_request_hash === requestHash
          ? ok(mapDraft(existing))
          : fail(capabilityIdempotencyConflict("Draft derivation idempotency key conflicts with a different request"));
      }
      const prepared = await prepareDerivedDraftInTransaction({
        db: tx,
        mailboxId: params.mailboxId,
        messageId: params.messageId,
        input: parsed.data,
      });
      if (!prepared.ok) return prepared;
      return insertDerivedDraftInTransaction({
        db: tx,
        context: params.context,
        mailboxId: params.mailboxId,
        actor,
        prepared: prepared.data,
        content: prepared.data.content,
        idempotencyKey: parsed.data.idempotencyKey,
        requestHash,
      });
    });
    return wakeDraftProjection(result);
  } catch (error) {
    log.error("Failed to derive draft from message", {
      mailboxId: params.mailboxId,
      messageId: params.messageId,
      kind: parsed.data.kind,
      error,
    });
    return fail(err.internal("Failed to create draft from message"));
  }
};

const deliveryRecipientAddresses = (value: Record<string, unknown> | string): { accepted: string[]; rejected: string[] } => {
  try {
    const parsed = typeof value === "string" ? (JSON.parse(value) as Record<string, unknown>) : value;
    const addresses = (key: "accepted" | "rejected") =>
      Array.isArray(parsed[key]) ? parsed[key].filter((address): address is string => typeof address === "string") : [];
    return { accepted: addresses("accepted"), rejected: addresses("rejected") };
  } catch {
    return { accepted: [], rejected: [] };
  }
};

const normalizedAddress = (value: string): string => value.trim().toLowerCase();

export const createDeliveryRecoveryDraft = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  deliveryId: string;
  input: CreateDeliveryRecoveryDraftInput;
}): Promise<Result<MailDraft>> => {
  const parsed = internalCreateDeliveryRecoveryDraftInputSchema.safeParse(params.input);
  if (!parsed.success) return fail(err.badInput(parsed.error.issues[0]?.message ?? "Invalid delivery recovery request"));
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft author is invalid"));
  try {
    const result = await sql.begin(async (tx) => {
      const allowed = await requireMailboxAccess(params.context, params.mailboxId, "write", tx);
      if (!allowed.ok) return allowed;
      // Recovery starts a new conversation, which only mailbox-wide writers may do.
      if (allowed.data.scope === "assigned") return fail(err.forbidden("New conversations require mailbox-wide write access"));
      const [delivery] = await tx<
        {
          draft_id: string;
          conversation_id: string | null;
          intent: MailDraft["intent"];
          source_message_id: string | null;
          message_id: string;
          sender_identity_id: string;
          state: string;
          last_error_code: string | null;
          provider_response: Record<string, unknown> | string;
        }[]
      >`
        SELECT outbox.draft_id, draft.conversation_id, draft.intent, draft.source_message_id,
               outbox.message_id, outbox.sender_identity_id, outbox.state, outbox.last_error_code, outbox.provider_response
        FROM mail.outbox_submissions outbox
        JOIN mail.drafts draft ON draft.id = outbox.draft_id
        WHERE outbox.id = ${params.deliveryId}::uuid
          AND outbox.mailbox_id = ${params.mailboxId}::uuid
          AND ${conversationVisibleTo(allowed.data, sql`draft.conversation_id`)}
        FOR SHARE OF outbox, draft
      `;
      if (!delivery) return fail(err.notFound("Delivery"));
      const draftAccess = await requireDraftAccess(params.context, params.mailboxId, delivery.draft_id, "write", tx);
      if (!draftAccess.ok) return draftAccess;
      const visibleMessage = await requireVisibleMessages(allowed.data, [delivery.message_id], tx);
      if (!visibleMessage.ok) return visibleMessage;
      const partial = delivery.last_error_code === "SMTP_PARTIAL_ACCEPTANCE" && delivery.state === "needs_attention";
      const ambiguous = delivery.state === "unknown" || delivery.last_error_code === "AMBIGUOUS_SMTP_OUTCOME";
      if (parsed.data.recipientMode === "remaining" && !partial) {
        return fail(err.badInput("Only a partially sent message has remaining recipients"));
      }
      if (parsed.data.recipientMode === "all" && !partial && !ambiguous) {
        return fail(err.badInput("This delivery does not support creating a resend draft"));
      }
      const request = {
        deliveryId: params.deliveryId,
        recipientMode: parsed.data.recipientMode,
        includeAttachments: parsed.data.includeAttachments,
      };
      const requestHash = await sha256Json(request);
      const lockKey = [params.mailboxId, await lockOwner(actor, tx), "delivery-recovery", parsed.data.idempotencyKey].join(":");
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
      const [existing] = await tx<(DbDraft & { derivation_request_hash: string })[]>`
        SELECT ${draftColumns(params.context)}, d.derivation_request_hash
        FROM mail.drafts d
        WHERE d.mailbox_id = ${params.mailboxId}::uuid
          AND (d.author_kind, d.author_id) IN ${ownActors(actor)}
          AND d.derivation_key = ${parsed.data.idempotencyKey}
        ORDER BY ${ownDraftFirst(actor)} LIMIT 1
      `;
      if (existing) {
        const visible = await requireDraftAccess(params.context, params.mailboxId, existing.id, "write", tx);
        if (!visible.ok) return visible;
        return existing.derivation_request_hash === requestHash
          ? ok(mapDraft(existing))
          : fail(capabilityIdempotencyConflict("Delivery recovery idempotency key conflicts with a different request"));
      }
      const prepared = await prepareDerivedDraftInTransaction({
        db: tx,
        mailboxId: params.mailboxId,
        messageId: delivery.message_id,
        input: {
          kind: "resend",
          senderIdentityId: delivery.sender_identity_id,
          includeAttachments: parsed.data.includeAttachments,
        },
      });
      if (!prepared.ok) return prepared;
      if (parsed.data.recipientMode === "remaining") {
        const rejected = new Set(deliveryRecipientAddresses(delivery.provider_response).rejected.map(normalizedAddress));
        if (rejected.size === 0) return fail(err.badInput("No remaining recipients were recorded for this delivery"));
        const keepRejected = (address: MailAddress) => rejected.has(normalizedAddress(address.address));
        prepared.data.content = {
          ...prepared.data.content,
          to: prepared.data.content.to.filter(keepRejected),
          cc: prepared.data.content.cc.filter(keepRejected),
          bcc: prepared.data.content.bcc.filter(keepRejected),
        };
        if (prepared.data.content.to.length + prepared.data.content.cc.length + prepared.data.content.bcc.length === 0) {
          return fail(err.badInput("The remaining recipients could not be matched to the original message"));
        }
      }
      return insertDerivedDraftInTransaction({
        db: tx,
        context: params.context,
        mailboxId: params.mailboxId,
        actor,
        prepared: prepared.data,
        content: prepared.data.content,
        idempotencyKey: parsed.data.idempotencyKey,
        requestHash,
      });
    });
    return wakeDraftProjection(result);
  } catch (error) {
    log.error("Failed to create delivery recovery draft", { mailboxId: params.mailboxId, deliveryId: params.deliveryId, error });
    return fail(err.internal("Failed to create a recovery draft"));
  }
};

const prepareReplyModeChange = async (params: {
  db: typeof sql;
  context: MailRequestContext;
  mailboxId: string;
  row: DbDraft;
  intent: Exclude<DraftIntent, "new">;
}): Promise<Result<PreparedComposeDraft>> => {
  const { row } = params;
  if (row.intent === "new" || !row.source_message_id || !row.conversation_id) return conflict("Only a reply draft can change mode");
  const previous = await deriveReplyMode({
    db: params.db,
    mailboxId: params.mailboxId,
    sourceMessageId: row.source_message_id,
    intent: row.intent,
  });
  if (!previous.ok) return previous;
  const previousSubject =
    row.intent === "forward"
      ? previous.data.subject
      : await applyConversationReferenceToReplySubjectInTransaction({
          db: params.db,
          mailboxId: params.mailboxId,
          conversationId: row.conversation_id,
          subject: previous.data.subject,
        });
  const coreSubject = stripMailSubjectPrefixes(row.subject);
  const customSubject =
    coreSubject !== stripMailSubjectPrefixes(previous.data.subject) && coreSubject !== stripMailSubjectPrefixes(previousSubject);
  const prepared = await prepareComposeDraftInTransaction({
    db: params.db,
    context: params.context,
    mailboxId: params.mailboxId,
    input: {
      ...internalDraftEditableContentSchema.strip().parse(mapDraft(row)),
      subject: "",
      to: [],
      cc: [],
      conversationId: row.conversation_id,
      sourceMessageId: row.source_message_id,
      intent: params.intent,
      includeSourceAttachments: params.intent === "forward",
    },
  });
  if (!prepared.ok) return prepared;
  const copied = await params.db<{ content_hash: string }[]>`SELECT content_hash FROM mail.draft_attachments
    WHERE draft_id = ${row.id}::uuid AND removed_at IS NULL AND forwarded_source_message_id IS NULL
      AND copied_source_message_id = ${row.source_message_id}::uuid`;
  const hashes = new Set(copied.map((attachment) => attachment.content_hash));
  return ok({
    ...prepared.data,
    content: customSubject ? { ...prepared.data.content, subject: row.subject } : prepared.data.content,
    attachments: prepared.data.attachments.filter((attachment) => !hashes.has(attachment.contentHash)),
  });
};

export const previewDraftIntent = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  expectedRevision: number;
  intent: Exclude<DraftIntent, "new">;
}): Promise<Result<MailDraft>> =>
  sql.begin(async (tx) => {
    const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", tx);
    if (!allowed.ok) return allowed;
    const [row] = await tx<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d
      WHERE d.id = ${params.draftId}::uuid AND d.mailbox_id = ${params.mailboxId}::uuid`;
    if (!row) return fail(err.notFound("Draft"));
    if (row.intent === "new" || row.state !== "draft" || Number(row.revision) !== params.expectedRevision)
      return conflict("Draft changed or cannot switch reply mode");
    const prepared = await prepareReplyModeChange({
      db: tx,
      context: params.context,
      mailboxId: params.mailboxId,
      row,
      intent: params.intent,
    });
    if (!prepared.ok) return prepared;
    const own = await tx<{ id: string }[]>`SELECT id FROM mail.draft_attachments WHERE draft_id = ${row.id}::uuid
    AND removed_at IS NULL AND forwarded_source_message_id IS NULL`;
    const personalIds = new Set(own.map((a) => a.id));
    return ok({
      ...mapDraft(row),
      ...prepared.data.content,
      intent: params.intent,
      attachments: [...parseArray(row.attachments).filter((a) => personalIds.has(a.id)), ...prepared.data.attachments],
    });
  });

/** A mode replaces shared content under ordered generation admission. */
export const switchDraftIntent = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  expectedRevision: number;
  intent: Exclude<DraftIntent, "new">;
}): Promise<Result<MailDraft>> => {
  if (
    !["reply", "reply_all", "forward"].includes(params.intent) ||
    !Number.isSafeInteger(params.expectedRevision) ||
    params.expectedRevision < 1
  )
    return fail(err.badInput("Invalid reply mode or revision"));
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft editor is invalid"));
  const lease = await requireDraftLeaseAvailable(params);
  if (!lease.ok) return lease;
  try {
    const result = await withDraftDocumentReplacement(params.draftId, async (tx, replace) => {
      const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", tx);
      if (!allowed.ok) return allowed;
      let [row] = await tx<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d
        WHERE d.id = ${params.draftId}::uuid AND d.mailbox_id = ${params.mailboxId}::uuid AND d.origin = 'user' FOR UPDATE OF d`;
      if (!row) return fail(err.notFound("Draft"));
      if (row.state !== "draft" || row.intent === "new") return conflict("Only an editable reply draft can change mode");
      if (Number(row.revision) !== params.expectedRevision) return conflict("Draft changed before its mode could be switched");
      const writable = await requireDraftContentWrite({
        db: tx,
        context: params.context,
        mailboxId: params.mailboxId,
        draftId: params.draftId,
      });
      if (!writable.ok) return writable;
      if (row.edit_mode === "shared") {
        const locked = await lockDraftDocumentInTransaction({ ...params, db: tx });
        if (!locked.ok) return locked;
        const projected = await locked.data.project();
        if (!projected.ok) return projected;
        // Pending browser edits must be saved before the person retries the structural edit.
        if (projected.data.revision !== params.expectedRevision) return conflict("Draft changed before its mode could be switched");
        [row] = await tx<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d WHERE d.id = ${params.draftId}::uuid`;
        if (!row) return fail(err.notFound("Draft"));
      }
      if (row.intent === params.intent) return ok(mapDraft(row));
      const prepared = await prepareReplyModeChange({
        db: tx,
        context: params.context,
        mailboxId: params.mailboxId,
        row,
        intent: params.intent,
      });
      if (!prepared.ok) return prepared;
      const retained = parseArray(row.attachments);
      const [forwarded] = await tx<
        { count: number; bytes: number }[]
      >`SELECT count(*)::int AS count, coalesce(sum(byte_length), 0)::bigint AS bytes
        FROM mail.draft_attachments WHERE draft_id = ${row.id}::uuid AND removed_at IS NULL AND forwarded_source_message_id IS NOT NULL`;
      const capacity = draftAttachmentCapacity({
        count: retained.length - Number(forwarded?.count ?? 0) + prepared.data.attachments.length,
        bytes:
          retained.reduce((sum, a) => sum + a.byteLength, 0) -
          Number(forwarded?.bytes ?? 0) +
          prepared.data.attachments.reduce((sum, a) => sum + a.byteLength, 0),
      });
      if (!capacity.ok) return capacity;
      const content = prepared.data.content;
      const publicContent = await publicDraftContent(tx, params.mailboxId, content);
      if (!publicContent.ok) return publicContent;
      const doc = row.edit_mode === "shared" ? createDraftDocument(publicContent.data) : null;
      let state: Uint8Array | null = null;
      try {
        state = doc ? Y.encodeStateAsUpdate(doc) : null;
      } finally {
        doc?.destroy();
      }
      let cursor: string | null = null;
      if (row.edit_mode === "shared") {
        if (!replace) throw new Error("Draft editing mode changed; retry the replacement");
        cursor = await replace(String(row.doc_generation));
      }
      await tx`UPDATE mail.draft_attachments SET removed_at = now() WHERE draft_id = ${row.id}::uuid
        AND forwarded_source_message_id IS NOT NULL AND removed_at IS NULL`;
      await tx`UPDATE mail.drafts SET intent = ${params.intent}, to_addresses = ${content.to}::jsonb,
        cc_addresses = ${content.cc}::jsonb, bcc_addresses = ${content.bcc}::jsonb, subject = ${content.subject},
        revision = revision + 1, last_editor_kind = ${actor.kind}, last_editor_id = ${actorId(actor)}::uuid,
        adopted_at = CASE WHEN ${humanDraftEditor(params.context)} THEN coalesce(adopted_at, now()) ELSE adopted_at END,
        doc_generation = doc_generation + CASE WHEN edit_mode = 'shared' THEN 1 ELSE 0 END,
        doc_cursor = CASE WHEN edit_mode = 'shared' THEN ${cursor} ELSE doc_cursor END,
        doc_seq = CASE WHEN edit_mode = 'shared' THEN ${cursor ? mailDraftDocumentLog.topic().cursorSequence(cursor) : null} ELSE doc_seq END,
        doc_state = CASE WHEN edit_mode = 'shared' THEN ${state ? Buffer.from(state) : null} ELSE doc_state END
        WHERE id = ${row.id}::uuid`;
      if (params.intent === "forward") {
        const copied = await copyForwardAttachments({
          db: tx,
          mailboxId: params.mailboxId,
          draftId: row.id,
          sourceMessageId: row.source_message_id!,
          forwarded: true,
        });
        if (!copied.ok) throw Object.assign(new Error(copied.error.message), copied.error);
      }
      await recordDraftDocumentRevision({ ...params, db: tx });
      await queueDraftProjectionInTransaction({ db: tx, draftId: row.id });
      await enqueueMailInvalidation(tx, { mailboxId: params.mailboxId, conversationId: row.conversation_id });
      const [saved] = await tx<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d WHERE d.id = ${row.id}::uuid`;
      return saved ? ok(mapDraft(saved)) : fail(err.internal("Draft mode update returned no row"));
    });
    if (result.ok) mailLive.wake();
    return wakeDraftProjection(result);
  } catch (error) {
    if (isDraftDocumentStreamFull(error)) return draftDocumentStreamFull();
    log.error("Failed to switch draft mode", { draftId: params.draftId, error });
    return fail(err.internal("Failed to switch draft mode"));
  }
};

/** Outbox states in which a send of the draft is still pending or unresolved. */
const PENDING_SEND_STATES = toPgTextArray([
  "scheduled",
  "undo_window",
  "sending",
  "accepted",
  "sent_sync_pending",
  "unknown",
  "needs_attention",
]);
/** Why a draft cannot move; the client words the refusal and disables what cannot move up front. */
export type DraftMoveRefusal = "not_new_message" | "not_draft_state" | "send_pending" | "same_mailbox";
const moveRefused = (reason: DraftMoveRefusal, message: string): Result<never> =>
  fail({ code: "DRAFT_MOVE_NOT_ALLOWED", message, status: 409, reason });

/**
 * Moves a new-message draft to another mailbox, sent from one of that mailbox's verified senders: picking an
 * address of another mailbox in "From" takes the draft there. It needs mailbox-wide write in both mailboxes. The
 * attachments stay; a copy from a message whose attachments a policy blocks refuses the move. The source mailbox's
 * signature leaves the body and the target sender's default signature takes its place. A provider copy in the
 * source mailbox retires and the draft exports to the target. A repeat with the same revision returns the moved draft.
 */
export const moveDraft = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  targetMailboxId: string;
  senderIdentityId: string;
  expectedRevision: number;
}): Promise<Result<MailDraft>> => {
  if (!Number.isSafeInteger(params.expectedRevision) || params.expectedRevision < 1) return fail(err.badInput("Invalid draft revision"));
  if (params.targetMailboxId === params.mailboxId) return moveRefused("same_mailbox", "The draft is already in this mailbox");
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft editor is invalid"));
  const moved = (row: { mailbox_id: string; sender_identity_id: string; revision: string | number }) =>
    row.mailbox_id === params.targetMailboxId &&
    row.sender_identity_id === params.senderIdentityId &&
    Number(row.revision) === params.expectedRevision + 1;
  const [before] = await sql<{ mailbox_id: string; sender_identity_id: string; revision: string | number }[]>`
    SELECT mailbox_id, sender_identity_id, revision FROM mail.drafts WHERE id = ${params.draftId}::uuid AND origin = 'user'`;
  if (!before || (before.mailbox_id !== params.mailboxId && !moved(before))) return fail(err.notFound("Draft"));
  // A repeat after a lost response finds the draft moved already; the lease check below reads the source mailbox.
  if (!moved(before)) {
    const lease = await requireDraftLeaseAvailable(params);
    if (!lease.ok) return lease;
  }
  try {
    let retirementSnapshotId: string | null = null;
    const result = await withDraftDocumentReplacement(params.draftId, async (tx, replace) => {
      for (const mailboxId of [params.mailboxId, params.targetMailboxId]) {
        const allowed = await requireMailboxPermission(params.context, mailboxId, "write", tx);
        if (!allowed.ok) return allowed;
      }
      let [row] = await tx<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d
        WHERE d.id = ${params.draftId}::uuid AND d.origin = 'user' FOR UPDATE OF d`;
      if (!row) return fail(err.notFound("Draft"));
      if (moved(row)) return ok(mapDraft(row));
      if (row.mailbox_id !== params.mailboxId) return fail(err.notFound("Draft"));
      if (Number(row.revision) !== params.expectedRevision)
        return revisionConflict("Draft changed before it could move", Number(row.revision));
      if (row.intent !== "new" || row.conversation_id || row.source_message_id)
        return moveRefused("not_new_message", "Only a new message can move to another mailbox");
      if (row.state !== "draft") return moveRefused("not_draft_state", "Only an unsent draft can move to another mailbox");
      const [pending] = await tx<{ pending: boolean }[]>`SELECT
        (SELECT doc_frozen_cursor IS NOT NULL FROM mail.drafts WHERE id = ${row.id}::uuid)
        OR EXISTS (SELECT 1 FROM mail.outbox_submissions WHERE draft_id = ${row.id}::uuid AND state = ANY(${PENDING_SEND_STATES}::text[]))
        OR EXISTS (SELECT 1 FROM mail.draft_document_sends WHERE draft_id = ${row.id}::uuid AND close_pending) AS pending`;
      if (pending?.pending) return moveRefused("send_pending", "A send of this draft is pending");
      const writable = await requireDraftContentWrite({ db: tx, context: params.context, mailboxId: params.mailboxId, draftId: row.id });
      if (!writable.ok) return writable;
      if (row.edit_mode === "shared") {
        const locked = await lockDraftDocumentInTransaction({ ...params, db: tx });
        if (!locked.ok) return locked;
        const projected = await locked.data.project();
        if (!projected.ok) return projected;
        // Pending browser edits must be saved before the person retries the move.
        if (projected.data.revision !== params.expectedRevision)
          return revisionConflict("Draft changed before it could move", projected.data.revision);
        [row] = await tx<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d WHERE d.id = ${params.draftId}::uuid`;
        if (!row) return fail(err.notFound("Draft"));
      }
      // The target mailbox's people must not receive what a policy keeps closed in the source mailbox.
      // One assessment per source mailbox, in this transaction; a purged source message has nothing left to close.
      const sources = await tx<{ id: string; mailbox_id: string }[]>`SELECT DISTINCT message.id, message.mailbox_id
        FROM mail.draft_attachments attachment JOIN mail.message_contents message ON message.id = attachment.copied_source_message_id
        WHERE attachment.draft_id = ${row.id}::uuid AND attachment.removed_at IS NULL`;
      for (const mailboxId of new Set(sources.map((source) => source.mailbox_id))) {
        const ids = sources.filter((source) => source.mailbox_id === mailboxId).map((source) => source.id);
        const assessed = await assessMessages(mailboxId, ids, tx);
        if (!assessed.ok) return assessed;
        if ([...assessed.data.values()].some((assessment) => assessment.linksDisabled)) return attachmentsBlocked();
      }
      const identity = await validateIdentity({ mailboxId: params.targetMailboxId, senderIdentityId: params.senderIdentityId, db: tx });
      if (!identity.ok) return identity;
      // The source mailbox's signature leaves the body; the target sender's default signature follows it, when selectable.
      const stripped = await resolveDraftSignature({
        db: tx,
        context: params.context,
        mailboxId: params.mailboxId,
        stored: { body: row.body_markdown, signatureTemplateId: row.signature_template_id },
        body: row.body_markdown,
        requested: undefined,
      });
      if (!stripped.ok) return stripped;
      const defaultSignature = await resolveDefaultSignatureTemplateId({
        db: tx,
        context: params.context,
        mailboxId: params.targetMailboxId,
        senderIdentityId: params.senderIdentityId,
      });
      const signatureTemplateId =
        defaultSignature && (await requireSelectableSignature(tx, params.context, params.targetMailboxId, defaultSignature)).ok
          ? defaultSignature
          : null;
      const content: DraftEditableContent = {
        ...internalDraftEditableContentSchema.strip().parse(mapDraft(row)),
        senderIdentityId: params.senderIdentityId,
        signatureTemplateId,
        body: stripped.data.body,
      };
      let state: Uint8Array | null = null;
      let cursor: string | null = null;
      if (row.edit_mode === "shared") {
        // The document names the source mailbox's sender and signature, so the target mailbox gets a new generation.
        const publicContent = await publicDraftContent(tx, params.targetMailboxId, content);
        if (!publicContent.ok) return publicContent;
        const doc = createDraftDocument(publicContent.data);
        try {
          state = Y.encodeStateAsUpdate(doc);
        } finally {
          doc.destroy();
        }
        if (!replace) throw new Error("Draft editing mode changed; retry the replacement");
        cursor = await replace(String(row.doc_generation));
      }
      // The source mailbox's provider copy retires there; the next export goes to the target mailbox.
      retirementSnapshotId = await retireDraftProjectionInTransaction({ db: tx, draftId: row.id });
      await tx`UPDATE mail.drafts SET mailbox_id = ${params.targetMailboxId}::uuid,
        sender_identity_id = ${params.senderIdentityId}::uuid, signature_template_id = ${signatureTemplateId}::uuid,
        body_markdown = ${content.body},
        derived_from_message_id = NULL, derivation_kind = NULL, derivation_key = NULL, derivation_request_hash = NULL,
        revision = revision + 1, last_editor_kind = ${actor.kind}, last_editor_id = ${actorId(actor)}::uuid,
        adopted_at = CASE WHEN ${humanDraftEditor(params.context)} THEN coalesce(adopted_at, now()) ELSE adopted_at END,
        doc_generation = doc_generation + CASE WHEN edit_mode = 'shared' THEN 1 ELSE 0 END,
        doc_cursor = CASE WHEN edit_mode = 'shared' THEN ${cursor} ELSE doc_cursor END,
        doc_seq = CASE WHEN edit_mode = 'shared' THEN ${cursor ? mailDraftDocumentLog.topic().cursorSequence(cursor) : null} ELSE doc_seq END,
        doc_state = CASE WHEN edit_mode = 'shared' THEN ${state ? Buffer.from(state) : null} ELSE doc_state END
        WHERE id = ${row.id}::uuid`;
      // Each mailbox shows the move in its events: the draft leaves one and arrives in the other. The existing feed actions
      // keep the feed's partial index in use. The other mailbox stays an internal ID for the audit, which the public
      // projection drops, so neither mailbox's readers learn it; `reason` and `moved` mark the move for the presentation.
      const revision = params.expectedRevision + 1;
      await insertActivity({
        db: tx,
        mailboxId: params.mailboxId,
        conversationId: null,
        actor,
        action: "draft.discarded",
        targetType: "draft",
        targetId: row.id,
        metadata: { revision, reason: "moved", movedToMailboxId: params.targetMailboxId },
      });
      await insertActivity({
        db: tx,
        mailboxId: params.targetMailboxId,
        conversationId: null,
        actor,
        action: "draft.created",
        targetType: "draft",
        targetId: row.id,
        metadata: { revision, moved: "in", movedFromMailboxId: params.mailboxId },
      });
      // Recovery copies hold the source mailbox's text, which its people may have removed on purpose; they stay behind.
      await tx`DELETE FROM mail.draft_recovery_copies WHERE draft_id = ${row.id}::uuid`;
      // An agent's idempotent retry in the source mailbox must create a new draft there, not find this one.
      await tx`DELETE FROM mail.draft_suggestion_requests WHERE draft_id = ${row.id}::uuid`;
      await recordDraftDocumentRevision({ db: tx, context: params.context, mailboxId: params.targetMailboxId, draftId: row.id });
      await queueDraftProjectionInTransaction({ db: tx, draftId: row.id });
      await enqueueMailInvalidation(tx, { mailboxId: params.mailboxId, conversationId: null });
      await enqueueMailInvalidation(tx, { mailboxId: params.targetMailboxId, conversationId: null });
      const [saved] = await tx<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d WHERE d.id = ${row.id}::uuid`;
      return saved ? ok(mapDraft(saved)) : fail(err.internal("Draft move returned no row"));
    });
    if (result.ok) mailLive.wake();
    if (result.ok && retirementSnapshotId) await enqueueDraftProjectionSnapshot(retirementSnapshotId);
    return wakeDraftProjection(result);
  } catch (error) {
    if (isDraftDocumentStreamFull(error)) return draftDocumentStreamFull();
    log.error("Failed to move draft", { draftId: params.draftId, error });
    return fail(err.internal("Failed to move draft"));
  }
};

/** Only the person who was shown the notice can clear it, not a service account, also one acting for a person. */
export const requireConsolidationReader = (context: MailRequestContext) =>
  callerOf(context).account.kind === "person"
    ? ok()
    : fail(onlyForPeople("acknowledgement", "Only a person can acknowledge draft consolidation"));

export const acknowledgeDraftConsolidation = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
}): Promise<Result<MailDraft>> => {
  const person = requireConsolidationReader(params.context);
  if (!person.ok) return person;
  const result = await sql.begin(async (tx) => {
    const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", tx);
    if (!allowed.ok) return allowed;
    const [row] = await tx<DbDraft[]>`UPDATE mail.drafts d SET consolidated_count = 0
      WHERE d.id = ${params.draftId}::uuid AND d.mailbox_id = ${params.mailboxId}::uuid AND d.state IN ('draft', 'scheduled', 'sending')
      RETURNING ${draftColumns(params.context)}`;
    if (!row) return conflict("Only an open draft can acknowledge consolidation");
    await enqueueMailInvalidation(tx, { mailboxId: params.mailboxId, conversationId: row.conversation_id });
    return ok(mapDraft(row));
  });
  if (result.ok) mailLive.wake();
  return result;
};

export const updateDraft = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  expectedRevision: number;
  input: DraftEditableContentInput;
}): Promise<Result<MailDraft>> => {
  const deadline = Date.now() + REQUEST_IDLE_TIMEOUT_SECONDS * 1000;
  let published = false;
  const pending = () =>
    fail({
      code: "DRAFT_DOCUMENT_PENDING",
      status: 500 as const,
      message: "The draft update was published but its durable save is pending. Keep the submitted content and retry.",
    });
  const parsed = internalDraftEditableContentSchema.safeParse(params.input);
  if (!parsed.success) return fail(draftInputError(parsed.error, "Invalid draft"));
  if (!Number.isInteger(params.expectedRevision) || params.expectedRevision < 1) return fail(err.badInput("Invalid draft revision"));
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft author is invalid"));
  const lease = await requireDraftLeaseAvailable({ context: params.context, mailboxId: params.mailboxId, draftId: params.draftId });
  if (!lease.ok) return lease;
  try {
    const result = await withDraftDocumentCommit(async (tx) => {
      const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", tx);
      if (!allowed.ok) return allowed;
      const draftId = params.draftId;
      const [current] = await tx<
        {
          state: string;
          revision: string | number;
          body_markdown: string;
          signature_template_id: string | null;
          edit_mode: "lock" | "shared";
          doc_generation: string | number;
        }[]
      >`
        SELECT state, revision, body_markdown, signature_template_id, edit_mode, doc_generation
        FROM mail.drafts
        WHERE id = ${draftId}::uuid AND mailbox_id = ${params.mailboxId}::uuid AND origin = 'user'
        FOR UPDATE
      `;
      if (!current) return fail(err.notFound("Draft"));
      const writable = await requireDraftContentWrite({ db: tx, context: params.context, mailboxId: params.mailboxId, draftId });
      if (!writable.ok) return writable;
      if (current.state !== "draft") {
        await storeRecoveryCopy({ db: tx, draftId, baseRevision: params.expectedRevision, content: parsed.data, actor });
        return revisionConflict(
          "Draft can no longer be edited; the submitted content was saved as a recovery copy",
          Number(current.revision),
        );
      }
      if (current.edit_mode === "shared") {
        // Normalize legacy PUTs before compiling their document update, just as
        // lock-mode writes do. Projection must never change published bytes.
        const signature = await resolveDraftSignature({
          db: tx,
          context: params.context,
          mailboxId: params.mailboxId,
          stored: { body: current.body_markdown, signatureTemplateId: current.signature_template_id },
          body: parsed.data.body,
          requested: parsed.data.signatureTemplateId,
        });
        if (!signature.ok) {
          if (Number(current.revision) === params.expectedRevision) return signature;
          await storeRecoveryCopy({ db: tx, draftId, baseRevision: params.expectedRevision, content: parsed.data, actor });
          return revisionConflict(
            "Draft update requires recovery; the submitted content was saved as a recovery copy",
            Number(current.revision),
          );
        }
        const content = await publicDraftContent(tx, params.mailboxId, {
          ...parsed.data,
          body: signature.data.body,
          signatureTemplateId: signature.data.signatureTemplateId,
        });
        const locked = content.ok
          ? await lockDraftDocumentInTransaction({ db: tx, context: params.context, mailboxId: params.mailboxId, draftId })
          : content;
        if (!locked.ok) {
          await storeRecoveryCopy({ db: tx, draftId, baseRevision: params.expectedRevision, content: parsed.data, actor });
          return revisionConflict(
            "Draft update requires recovery; the submitted content was saved as a recovery copy",
            Number(current.revision),
          );
        }
        if (!content.ok) return content;
        const merged = await locked.data
          .writeRevision({
            expectedRevision: params.expectedRevision,
            generation: String(current.doc_generation),
            content: content.data,
            deadline,
          })
          .finally(() => {
            published = locked.data.publishedCursor !== null;
          });
        if (!merged.ok && (merged.error.code === "DRAFT_DOCUMENT_STREAM_FULL" || merged.error.code === "DRAFT_ADOPTED")) return merged;
        if (!merged.ok || merged.data.status === "recoveryRequired") {
          await storeRecoveryCopy({ db: tx, draftId, baseRevision: params.expectedRevision, content: parsed.data, actor });
          return revisionConflict(
            "Draft update requires recovery; the submitted content was saved as a recovery copy",
            Number(current.revision),
          );
        }
        if (merged.data.status === "pendingPersistence") return pending();
        const [saved] = await tx<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d WHERE d.id = ${draftId}::uuid`;
        return saved ? ok(mapDraft(saved)) : pending();
      }
      const staleRecovery = async () => {
        await storeRecoveryCopy({ db: tx, draftId, baseRevision: params.expectedRevision, content: parsed.data, actor });
        return revisionConflict("Draft changed; the submitted content was saved as a recovery copy", Number(current.revision));
      };
      const identity = await validateIdentity({ mailboxId: params.mailboxId, senderIdentityId: parsed.data.senderIdentityId, db: tx });
      if (!identity.ok) {
        await storeRecoveryCopy({ db: tx, draftId, baseRevision: params.expectedRevision, content: parsed.data, actor });
        return revisionConflict(
          "Sender identity is no longer available; the submitted content was saved as a recovery copy",
          Number(current.revision),
        );
      }
      const signature = await resolveDraftSignature({
        db: tx,
        context: params.context,
        mailboxId: params.mailboxId,
        stored: { body: current.body_markdown, signatureTemplateId: current.signature_template_id },
        body: parsed.data.body,
        requested: parsed.data.signatureTemplateId,
      });
      if (!signature.ok) return Number(current.revision) !== params.expectedRevision ? staleRecovery() : signature;
      // A successful PUT may lose its response. Confirm identical input under
      // the row lock before enforcing the revision; never replay it as a new edit.
      const [unchanged] = await tx<DbDraft[]>`
        SELECT ${draftColumns(params.context)} FROM mail.drafts d
        WHERE d.id = ${draftId}::uuid AND d.revision >= ${params.expectedRevision}
          AND d.sender_identity_id = ${parsed.data.senderIdentityId}::uuid
          AND d.quote_source = ${parsed.data.quoteSource !== null}
          AND (NOT d.quote_source OR (d.quote_locale = ${parsed.data.quoteSource?.locale ?? "en"} AND d.quote_time_zone = ${parsed.data.quoteSource?.timeZone ?? "UTC"}))
          AND d.signature_template_id IS NOT DISTINCT FROM ${signature.data.signatureTemplateId}::uuid
          AND jsonb_strip_nulls(d.to_addresses) = jsonb_strip_nulls(${parsed.data.to}::jsonb)
          AND jsonb_strip_nulls(d.cc_addresses) = jsonb_strip_nulls(${parsed.data.cc}::jsonb)
          AND jsonb_strip_nulls(d.bcc_addresses) = jsonb_strip_nulls(${parsed.data.bcc}::jsonb)
          AND d.subject = ${parsed.data.subject} AND d.body_markdown = ${signature.data.body}
          AND d.body_format = ${parsed.data.format} AND d.priority = ${parsed.data.priority}
          AND d.request_delivery_receipt = ${parsed.data.requestDeliveryReceipt}
          AND d.request_read_receipt = ${parsed.data.requestReadReceipt}
      `;
      if (unchanged) return ok(mapDraft(unchanged));
      if (Number(current.revision) !== params.expectedRevision) return staleRecovery();
      const [row] = await tx<DbDraft[]>`
        UPDATE mail.drafts d
        SET
          sender_identity_id = ${parsed.data.senderIdentityId}::uuid,
          to_addresses = ${parsed.data.to}::jsonb,
          cc_addresses = ${parsed.data.cc}::jsonb,
          bcc_addresses = ${parsed.data.bcc}::jsonb,
          subject = ${parsed.data.subject},
          body_markdown = ${signature.data.body},
          signature_template_id = ${signature.data.signatureTemplateId}::uuid,
          quote_source = ${parsed.data.quoteSource !== null}, quote_locale = ${parsed.data.quoteSource?.locale ?? "en"}, quote_time_zone = ${parsed.data.quoteSource?.timeZone ?? "UTC"},
          body_format = ${parsed.data.format},
          priority = ${parsed.data.priority},
          request_delivery_receipt = ${parsed.data.requestDeliveryReceipt},
          request_read_receipt = ${parsed.data.requestReadReceipt},
          adopted_at = CASE WHEN ${humanDraftEditor(params.context)} THEN COALESCE(d.adopted_at, now()) ELSE d.adopted_at END,
          last_editor_kind = ${actor.kind},
          last_editor_id = ${actorId(actor)}::uuid,
          revision = revision + 1
        WHERE d.id = ${draftId}::uuid AND d.origin = 'user'
        RETURNING ${draftColumns(params.context)}
      `;
      if (row) await queueDraftProjectionInTransaction({ db: tx, draftId: row.id });
      return row ? ok(mapDraft(row)) : fail(err.internal("Draft update returned no row"));
    });
    return withFormattingWarnings(await wakeDraftProjection(result));
  } catch {
    return published ? pending() : fail(err.internal("Failed to update draft"));
  }
};

export const listDrafts = async (context: MailRequestContext, mailboxId: string, limit = 100): Promise<Result<MailDraft[]>> => {
  const allowed = await requireMailboxAccess(context, mailboxId, "read");
  if (!allowed.ok) return allowed;
  const rows = await sql<DbDraft[]>`
    SELECT ${draftColumns(context)}
    FROM mail.drafts d
    WHERE ${draftVisibleTo(allowed.data, sql`d`)}
      AND d.mailbox_id = ${mailboxId}::uuid AND d.origin = 'user' AND d.state IN ('draft', 'scheduled', 'sending')
    ORDER BY d.updated_at DESC, d.id DESC
    LIMIT ${Math.min(Math.max(Math.floor(limit), 1), 200)}
  `;
  const label = await codeAuthorLabels({ mailboxId, locale: context.locale, names: rows.map((row) => row.suggested_by) });
  return ok(rows.map((row) => ({ ...mapDraft(row), suggestedBy: label(row.suggested_by) ?? null })));
};

export const listConversationDrafts = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  limit?: number;
}): Promise<Result<ConversationDraftSummary[]>> => {
  const allowed = await requireMailboxAccess(params.context, params.mailboxId, "read");
  if (!allowed.ok) return allowed;
  const visible = await requireVisibleConversation(allowed.data, params.conversationId);
  if (!visible.ok) return visible;
  const rows = await sql<DbConversationDraftSummary[]>`
    SELECT
      d.id,
      d.short_id,
      d.intent,
      (d.author_kind = 'service_account' AND d.adopted_at IS NULL) AS suggestion,
      d.subject,
      LEFT(d.body_markdown, ${DRAFT_BODY_PREVIEW_SOURCE_LENGTH}) AS body_preview_source,
      COALESCE(
        NULLIF(author_user.display_name, ''),
        author_user.uid,
        author_service.name,
        CASE d.author_kind
          WHEN 'workflow' THEN 'Workflow'
          WHEN 'system' THEN 'Mail provider'
          WHEN 'user' THEN 'Former user'
          ELSE 'Former service account'
        END
      ) AS created_by_display_name,
      d.updated_at
    FROM mail.drafts d
    LEFT JOIN auth.users author_user ON d.author_kind = 'user' AND author_user.id = d.author_id
    LEFT JOIN auth.service_accounts author_service ON d.author_kind = 'service_account' AND author_service.id = d.author_id
    WHERE d.mailbox_id = ${params.mailboxId}::uuid
      AND d.conversation_id = ${params.conversationId}::uuid
      AND d.origin = 'user'
      AND d.state = 'draft'
      AND ${draftVisibleTo(allowed.data, sql`d`)}
    ORDER BY d.updated_at DESC, d.id DESC
    LIMIT ${Math.min(Math.max(Math.floor(params.limit ?? 20), 1), 50)}
  `;
  return ok(
    rows.map((row) => ({
      id: row.id,
      intent: row.intent,
      subject: row.subject,
      bodyPreview: draftBodyPreview(row.body_preview_source),
      createdByDisplayName: row.created_by_display_name,
      suggestion: row.suggestion,
      updatedAt: toIso(row.updated_at),
    })),
  );
};

type DraftSearch = { query: string; fields: MailQuickSearchField[] };

/** Unsent drafts have no message index. Search the current content, including
 * recipients and live attachment names, within the same visibility predicate
 * as the page and its count. A substring is literal, including % and _. */
const draftSearchPredicate = (search?: DraftSearch) => {
  if (!search?.query) return sql`TRUE`;
  const includes = (field: MailQuickSearchField) => !search.fields.length || search.fields.includes("any") || search.fields.includes(field);
  const matches = (value: Bun.SQL.Query<unknown>) => sql`strpos(lower(${value}), lower(${search.query})) > 0`;
  return sql`(
    ${includes("subject") ? matches(sql`d.subject`) : sql`FALSE`}
    OR ${includes("body") ? matches(sql`d.body_markdown`) : sql`FALSE`}
    OR ${
      includes("from")
        ? sql`EXISTS (
      SELECT 1 FROM mail.sender_identities identity
      WHERE identity.id = d.sender_identity_id AND ${matches(sql`concat_ws(' ', identity.display_name, identity.from_address)`)}
    )`
        : sql`FALSE`
    }
    OR ${
      includes("recipients")
        ? sql`EXISTS (
      SELECT 1 FROM jsonb_array_elements(d.to_addresses || d.cc_addresses || d.bcc_addresses) address
      WHERE ${matches(sql`concat_ws(' ', address->>'name', address->>'address')`)}
    )`
        : sql`FALSE`
    }
    OR ${
      includes("attachment_name")
        ? sql`EXISTS (
      SELECT 1 FROM mail.draft_attachments attachment
      WHERE attachment.draft_id = d.id AND attachment.removed_at IS NULL AND ${matches(sql`attachment.filename`)}
    )`
        : sql`FALSE`
    }
  )`;
};

const draftFolderCursorSchema = z.object({ updatedAt: z.string().datetime(), id: z.string().uuid() }).strict();

/**
 * The drafts the mailbox's Drafts folder shows, most recently edited first. Sync hands the provider's
 * Drafts folder to the draft projection rather than to message placements, so this list, not the
 * folder's messages, is what that folder holds.
 */
export const listDraftFolder = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  search?: DraftSearch;
  cursor?: string;
  limit?: number;
}): Promise<Result<DraftFolderPage>> => {
  let cursor: z.infer<typeof draftFolderCursorSchema> | null = null;
  if (params.cursor) {
    try {
      const parsed = draftFolderCursorSchema.safeParse(JSON.parse(Buffer.from(params.cursor, "base64url").toString("utf8")));
      if (!parsed.success) return fail(err.badInput("Invalid pagination cursor"));
      cursor = parsed.data;
    } catch {
      return fail(err.badInput("Invalid pagination cursor"));
    }
  }
  const allowed = await requireMailboxAccess(params.context, params.mailboxId, "read");
  if (!allowed.ok) return allowed;
  const limit = Math.min(Math.max(Math.floor(params.limit ?? 50), 1), 100);
  const rows = await sql<
    (DbConversationDraftSummary & {
      conversation_id: string | null;
      to_addresses: MailAddress[] | string;
      cc_addresses: MailAddress[] | string;
      bcc_addresses: MailAddress[] | string;
      revision: string | number;
      attachment_count: number;
      updated_at_cursor: string;
    })[]
  >`
    SELECT
      d.id,
      d.short_id,
      d.conversation_id,
      d.intent,
      (d.author_kind = 'service_account' AND d.adopted_at IS NULL) AS suggestion,
      d.subject,
      d.to_addresses,
      d.cc_addresses,
      d.bcc_addresses,
      d.revision,
      (
        SELECT COUNT(*)::int FROM mail.draft_attachments attachment
        WHERE attachment.draft_id = d.id AND attachment.removed_at IS NULL
      ) AS attachment_count,
      LEFT(d.body_markdown, ${DRAFT_BODY_PREVIEW_SOURCE_LENGTH}) AS body_preview_source,
      COALESCE(
        NULLIF(author_user.display_name, ''),
        author_user.uid,
        author_service.name,
        CASE d.author_kind
          WHEN 'workflow' THEN 'Workflow'
          WHEN 'system' THEN 'Mail provider'
          WHEN 'user' THEN 'Former user'
          ELSE 'Former service account'
        END
      ) AS created_by_display_name,
      d.updated_at,
      to_char(d.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_cursor
    FROM mail.drafts d
    LEFT JOIN auth.users author_user ON d.author_kind = 'user' AND author_user.id = d.author_id
    LEFT JOIN auth.service_accounts author_service ON d.author_kind = 'service_account' AND author_service.id = d.author_id
    WHERE ${draftVisibleTo(allowed.data, sql`d`)}
      AND d.mailbox_id = ${params.mailboxId}::uuid
      AND d.origin = 'user'
      AND d.state = 'draft'
      AND ${draftSearchPredicate(params.search)}
      AND (
        ${cursor === null}
        OR (d.updated_at, d.id) < (${cursor?.updatedAt ?? null}::timestamptz, ${cursor?.id ?? null}::uuid)
      )
    ORDER BY d.updated_at DESC, d.id DESC
    LIMIT ${limit + 1}
  `;
  const [count] = await sql<{ total: number }[]>`
    SELECT COUNT(*)::int AS total
    FROM mail.drafts d
    WHERE d.mailbox_id = ${params.mailboxId}::uuid AND d.origin = 'user' AND d.state = 'draft'
      AND ${draftVisibleTo(allowed.data, sql`d`)}
      AND ${draftSearchPredicate(params.search)}
  `;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return ok({
    items: page.map((row) => ({
      id: row.id,
      conversationId: row.conversation_id,
      intent: row.intent,
      subject: row.subject,
      to: parseArray(row.to_addresses),
      cc: parseArray(row.cc_addresses),
      bcc: parseArray(row.bcc_addresses),
      revision: Number(row.revision),
      attachmentCount: row.attachment_count,
      bodyPreview: draftBodyPreview(row.body_preview_source),
      createdByDisplayName: row.created_by_display_name,
      suggestion: row.suggestion,
      updatedAt: toIso(row.updated_at),
    })),
    nextCursor:
      rows.length > limit && last
        ? Buffer.from(JSON.stringify({ updatedAt: last.updated_at_cursor, id: last.id })).toString("base64url")
        : null,
    total: count?.total ?? 0,
  });
};

export const getDraft = async (context: MailRequestContext, mailboxId: string, draftId: string): Promise<Result<MailDraft>> => {
  const result = await readDraft(context, mailboxId, draftId);
  if (!result.ok) return result;
  const label = await codeAuthorLabels({
    mailboxId,
    locale: context.locale,
    names: [result.data.suggestedBy, result.data.lastEditedByDisplayName],
  });
  return ok({
    ...result.data,
    suggestedBy: label(result.data.suggestedBy) ?? null,
    lastEditedByDisplayName: label(result.data.lastEditedByDisplayName) ?? result.data.lastEditedByDisplayName,
  });
};

const readDraft = async (context: MailRequestContext, mailboxId: string, draftId: string): Promise<Result<MailDraft>> =>
  withDraftDocumentCommit(async (db) => {
    const allowed = await requireDraftAccess(context, mailboxId, draftId, "read", db);
    if (!allowed.ok) return allowed;
    const load = () => db<(DbDraft & { stored_signature_template_id: string | null })[]>`
    SELECT
      ${draftColumns(context)},
      d.signature_template_id AS stored_signature_template_id,
      lifecycle.conversation_id AS lifecycle_conversation_id,
      CASE d.last_editor_kind
        WHEN 'user' THEN COALESCE(editor_user.display_name, 'Former user')
        WHEN 'service_account' THEN COALESCE(editor_service.name, 'Former service account')
        WHEN 'workflow' THEN 'Workflow'
        ELSE 'Mail provider'
      END AS last_editor_display_name
    FROM mail.drafts d
    LEFT JOIN auth.users editor_user ON d.last_editor_kind = 'user' AND editor_user.id = d.last_editor_id
    LEFT JOIN auth.service_accounts editor_service
      ON d.last_editor_kind = 'service_account' AND editor_service.id = d.last_editor_id
    LEFT JOIN LATERAL (
      SELECT link.conversation_id
      FROM mail.outbox_submissions outbox
      JOIN mail.conversation_messages link ON link.message_id = outbox.message_id
      WHERE outbox.draft_id = d.id
        AND ${conversationVisibleTo(allowed.data, sql`link.conversation_id`)}
      ORDER BY outbox.created_at DESC, outbox.id DESC
      LIMIT 1
    ) lifecycle ON true
    WHERE d.id = ${draftId}::uuid AND d.mailbox_id = ${mailboxId}::uuid AND d.origin = 'user'
  `;
    let [row] = await load();
    if (!row) return fail(err.notFound("Draft"));
    if (row.edit_mode === "shared") {
      const locked = await lockDraftDocumentInTransaction({ db, context, mailboxId, draftId, permission: "read" });
      if (!locked.ok) return locked;
      const document = await locked.data.read();
      if (!document.ok) return document;
      if (!document.data.historyComplete || !Buffer.from(document.data.fresh.state).equals(Buffer.from(document.data.durable.state)))
        return conflict("The draft's latest changes are awaiting durable storage. Retry before reviewing or editing this revision.");
      // The lazy seed may normalize legacy signature placement. Return its
      // committed projection and exact revision together under the same row lock.
      [row] = await load();
      if (!row) return fail(err.notFound("Draft"));
    }
    const moved =
      row.state === "draft" && row.stored_signature_template_id === null
        ? await legacySignature(db, context, mailboxId, row.body_markdown)
        : null;
    return ok({ ...mapDraft(row), ...(moved ?? {}) });
  });

/** The recovery list shows this many copies; a copy beyond it would be unreachable. */
export const MAX_DRAFT_RECOVERY_COPIES = 100;

export const listDraftRecoveryCopies = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
}): Promise<Result<DraftRecoveryCopy[]>> => {
  const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "read");
  if (!allowed.ok) return allowed;
  const actor = mutableActor(params.context);
  const rows = await sql<(DbRecoveryCopy & { own: boolean })[]>`
    SELECT ${recoveryColumns()},
      ${actor ? sql`(recovery.creator_kind, recovery.creator_id) IN ${ownActors(actor)} IS TRUE` : sql`FALSE`} AS own
    FROM mail.draft_recovery_copies recovery
    JOIN mail.drafts draft ON draft.id = recovery.draft_id
    WHERE recovery.draft_id = ${params.draftId}::uuid
      AND draft.mailbox_id = ${params.mailboxId}::uuid
      AND draft.origin = 'user'
    ORDER BY recovery.created_at DESC, recovery.id DESC
    LIMIT ${MAX_DRAFT_RECOVERY_COPIES}
  `;
  return ok(rows.map(mapRecoveryCopy));
};

/** An explicit refused-input copy can outlive its source. Never reopen or edit that source. */
const openDraftRecoveryCopyAsNew = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  recoveryCopyId: string;
  expectedRevision: number;
}): Promise<Result<MailDraft>> => {
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft author is invalid"));
  if (!Number.isInteger(params.expectedRevision) || params.expectedRevision < 1) return fail(err.badInput("Invalid draft revision"));
  try {
    const result = await sql.begin(async (db) => {
      // Schedule cancellation and command creation take this lock before the
      // draft row. Preparation below must never request it in reverse order.
      await db`SELECT id FROM mail.mailboxes WHERE id = ${params.mailboxId}::uuid FOR SHARE`;
      const [source] = await db<{ state: string; revision: string | number }[]>`
        SELECT state, revision FROM mail.drafts
        WHERE id = ${params.draftId}::uuid AND mailbox_id = ${params.mailboxId}::uuid AND origin = 'user' FOR UPDATE
      `;
      if (!source) return fail(err.notFound("Draft"));
      const currentAccess = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", db);
      if (!currentAccess.ok) return currentAccess;
      if (currentAccess.data.scope === "assigned") return fail(err.forbidden("New conversations require mailbox-wide write access"));
      const [copy] = await db<DbRecoveryCopy[]>`
        SELECT ${recoveryColumns()} FROM mail.draft_recovery_copies recovery
        WHERE recovery.id = ${params.recoveryCopyId}::uuid AND recovery.draft_id = ${params.draftId}::uuid FOR UPDATE
      `;
      if (!copy || !copy.refused_device_input) return fail(err.notFound("Refused-input recovery copy"));
      const [own] = await db`SELECT 1 WHERE (${copy.creator_kind}::text, ${copy.creator_id}::uuid) IN ${ownActors(actor)}`;
      if (!own) return fail(err.forbidden("Only the person who wrote this refused input can open it as a new draft"));
      if (copy.opened_draft_id) {
        const [opened] = await db<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d
          WHERE d.id = ${copy.opened_draft_id}::uuid AND d.mailbox_id = ${params.mailboxId}::uuid AND d.origin = 'user'`;
        if (!opened) return conflict("The recovery draft is no longer in this mailbox");
        const allowed = await requireDraftAccess(params.context, opened.mailbox_id, opened.id, "read", db);
        return allowed.ok ? ok(mapDraft(opened)) : allowed;
      }
      if (source.state === "draft") return conflict("The draft is still editable; restore the copy there");
      if (Number(source.revision) !== params.expectedRevision) return conflict("Draft changed before its recovery copy could be opened");
      if (copy.restored_at !== null) return conflict("This recovery copy was already restored");
      const content = internalDraftEditableContentSchema.safeParse(parseRecord(copy.content));
      if (!content.success) return fail(err.internal("Draft recovery copy is invalid"));
      const prepared = await prepareComposeDraftInTransaction({
        db,
        context: params.context,
        mailboxId: params.mailboxId,
        applyRecipientDefaults: false,
        input: { ...content.data, conversationId: null, sourceMessageId: null, intent: "new", quoteSource: null },
      });
      if (!prepared.ok) return prepared;
      if (prepared.data.content.body !== content.data.body) return conflict("The recovery text requires review; the copy remains stored");
      const opened = await insertComposeDraftInTransaction({
        db,
        context: params.context,
        mailboxId: params.mailboxId,
        actor,
        prepared: prepared.data,
        content: prepared.data.content,
        activity: { action: "draft.copied", metadata: { sourceDraftId: params.draftId, recoveryCopyId: copy.id } },
      });
      if (!opened.ok) return opened;
      await db`UPDATE mail.draft_recovery_copies SET opened_draft_id = ${opened.data.id}::uuid,
        restored_at = now(), restored_by_kind = ${actor.kind}, restored_by_id = ${actorId(actor)}::uuid,
        resulting_revision = ${opened.data.revision} WHERE id = ${copy.id}::uuid`;
      return opened;
    });
    return wakeDraftProjection(result);
  } catch (error) {
    log.error("Failed to open refused draft input as a new draft", { draftId: params.draftId, error });
    return fail(err.internal("Could not open the recovery copy as a new draft; the copy remains stored"));
  }
};

export const restoreDraftRecoveryCopy = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  recoveryCopyId: string;
  expectedRevision: number;
  leaseToken?: string;
  asNew?: boolean;
}): Promise<Result<MailDraft>> => {
  if (params.asNew) return openDraftRecoveryCopyAsNew(params);
  if (!Number.isInteger(params.expectedRevision) || params.expectedRevision < 1) return fail(err.badInput("Invalid draft revision"));
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft editor is invalid"));
  const draftId = params.draftId;
  let published = false;
  const deadline = Date.now() + REQUEST_IDLE_TIMEOUT_SECONDS * 1000;
  try {
    const allowed = await requireDraftAccess(params.context, params.mailboxId, draftId, "write");
    if (!allowed.ok) return allowed;
    const [mode] = await sql<
      { edit_mode: "lock" | "shared" }[]
    >`SELECT edit_mode FROM mail.drafts WHERE id = ${draftId}::uuid AND mailbox_id = ${params.mailboxId}::uuid`;
    if (!mode) return fail(err.notFound("Draft"));
    const restore = () =>
      withDraftDocumentCommit(async (tx) => {
        const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", tx);
        if (!allowed.ok) return allowed;
        const [draft] = await tx<
          {
            revision: string | number;
            state: string;
            body_markdown: string;
            signature_template_id: string | null;
            edit_mode: "lock" | "shared";
            doc_generation: string | number;
          }[]
        >`
        SELECT revision, state, body_markdown, signature_template_id, edit_mode, doc_generation
        FROM mail.drafts
        WHERE id = ${draftId}::uuid AND mailbox_id = ${params.mailboxId}::uuid AND origin = 'user'
        FOR UPDATE
      `;
        if (!draft) return fail(err.notFound("Draft"));
        const writable = await requireDraftContentWrite({ db: tx, context: params.context, mailboxId: params.mailboxId, draftId });
        if (!writable.ok) return writable;
        if (draft.edit_mode !== mode.edit_mode) return conflict("Draft editing mode changed; reopen before recovery");
        if (draft.state !== "draft") return fail(err.badInput("Draft can no longer be edited"));
        if (Number(draft.revision) !== params.expectedRevision) return conflict("Draft changed before the recovery copy could be restored");
        const [copy] = await tx<DbRecoveryCopy[]>`
        SELECT ${recoveryColumns()}
        FROM mail.draft_recovery_copies recovery
        WHERE recovery.id = ${params.recoveryCopyId}::uuid
          AND recovery.draft_id = ${draftId}::uuid
          AND recovery.restored_at IS NULL
        FOR UPDATE
      `;
        if (!copy) return fail(err.notFound("Draft recovery copy"));
        const content = internalDraftEditableContentSchema.safeParse(parseRecord(copy.content));
        if (!content.success) return fail(err.internal("Draft recovery copy is invalid"));
        const identity = await validateIdentity({ mailboxId: params.mailboxId, senderIdentityId: content.data.senderIdentityId, db: tx });
        if (!identity.ok) return identity;
        const signature = await resolveDraftSignature({
          db: tx,
          context: params.context,
          mailboxId: params.mailboxId,
          stored: { body: draft.body_markdown, signatureTemplateId: draft.signature_template_id },
          body: content.data.body,
          requested: content.data.signatureTemplateId,
        });
        if (!signature.ok) return signature;
        // Read before shared admission can project new content, but retain this
        // version only once replacement input has actually been accepted.
        const [previous] = await tx<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d WHERE d.id = ${draftId}::uuid`;
        if (!previous) return fail(err.notFound("Draft"));
        let pendingPersistence = false;
        if (draft.edit_mode === "shared") {
          const publicContent = await publicDraftContent(tx, params.mailboxId, {
            ...content.data,
            body: signature.data.body,
            signatureTemplateId: signature.data.signatureTemplateId,
          });
          if (!publicContent.ok) return publicContent;
          const locked = await lockDraftDocumentInTransaction({ db: tx, context: params.context, mailboxId: params.mailboxId, draftId });
          if (!locked.ok) return locked;
          const saved = await locked.data
            .writeRevision({
              expectedRevision: params.expectedRevision,
              generation: String(draft.doc_generation),
              content: publicContent.data,
              deadline,
            })
            .finally(() => {
              published = locked.data.publishedCursor !== null;
            });
          if (!saved.ok) return saved;
          if (saved.data.status === "recoveryRequired")
            return conflict("Recovery is awaiting synchronization. The copy remains available; refresh before retrying.");
          pendingPersistence = saved.data.status === "pendingPersistence";
        }
        await storeRecoveryCopy({
          db: tx,
          draftId,
          baseRevision: Number(draft.revision),
          content: internalDraftEditableContentSchema.strip().parse(mapDraft(previous)),
          actor,
          includeAttachments: true,
        });
        // Published input can still replace the document after this request.
        if (pendingPersistence)
          return conflict("Recovery is awaiting synchronization. The copy remains available; refresh before retrying.");
        const recoveryAttachments = copy.has_attachment_snapshot
          ? await tx<
              {
                blob_id: string;
                filename: string;
                content_type: string;
                byte_length: string | number;
                content_hash: string;
                position: number;
                copied_source_message_id: string | null;
              }[]
            >`
                SELECT blob_id, filename, content_type, byte_length, content_hash, position, copied_source_message_id
                FROM mail.draft_recovery_attachments
                WHERE recovery_copy_id = ${copy.id}::uuid
                ORDER BY position
              `
          : null;
        if (recoveryAttachments) {
          // Remove like every other draft edit: an upload row still points at an attachment it attached.
          await tx`UPDATE mail.draft_attachments SET removed_at = now() WHERE draft_id = ${draftId}::uuid AND removed_at IS NULL`;
          const [nextPosition] = await tx<{ position: number }[]>`
              SELECT COALESCE(MAX(position), -1)::int + 1 AS position FROM mail.draft_attachments WHERE draft_id = ${draftId}::uuid
            `;
          const firstPosition = nextPosition?.position ?? 0;
          for (const attachment of recoveryAttachments) {
            await withShortIdDb(
              tx,
              "draftAttachment",
              (db, shortId) => db`
                INSERT INTO mail.draft_attachments (
                  short_id, draft_id, blob_id, filename, content_type, byte_length, content_hash, position, copied_source_message_id
                ) VALUES (
                  ${shortId},
                  ${draftId}::uuid,
                  ${attachment.blob_id}::uuid,
                  ${attachment.filename},
                  ${attachment.content_type},
                  ${Number(attachment.byte_length)},
                  ${attachment.content_hash},
                  ${firstPosition + attachment.position},
                  ${attachment.copied_source_message_id}::uuid
                )
              `,
            );
          }
        }
        if (draft.edit_mode === "shared" && recoveryAttachments !== null) {
          // writeRevision queued the text projection before attachment recovery.
          // Give the completed attachment list its own base/revision so exports
          // supersede that earlier snapshot instead of reusing its attachments.
          await tx`UPDATE mail.drafts SET revision = revision + 1,
            adopted_at = CASE WHEN ${humanDraftEditor(params.context)} THEN COALESCE(adopted_at, now()) ELSE adopted_at END
            WHERE id = ${draftId}::uuid`;
          await recordDraftDocumentRevision({ db: tx, context: params.context, mailboxId: params.mailboxId, draftId });
        }
        const [updated] =
          draft.edit_mode === "shared"
            ? await tx<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d WHERE d.id = ${draftId}::uuid`
            : await tx<DbDraft[]>`
        UPDATE mail.drafts d
        SET
          sender_identity_id = ${content.data.senderIdentityId}::uuid,
          to_addresses = ${content.data.to}::jsonb,
          cc_addresses = ${content.data.cc}::jsonb,
          bcc_addresses = ${content.data.bcc}::jsonb,
          subject = ${content.data.subject},
          body_markdown = ${signature.data.body},
          signature_template_id = ${signature.data.signatureTemplateId}::uuid,
          quote_source = ${content.data.quoteSource !== null}, quote_locale = ${content.data.quoteSource?.locale ?? "en"}, quote_time_zone = ${content.data.quoteSource?.timeZone ?? "UTC"},
          body_format = ${content.data.format},
          priority = ${content.data.priority},
          request_delivery_receipt = ${content.data.requestDeliveryReceipt},
          request_read_receipt = ${content.data.requestReadReceipt},
          adopted_at = CASE WHEN ${humanDraftEditor(params.context)} THEN COALESCE(d.adopted_at, now()) ELSE d.adopted_at END,
          last_editor_kind = ${actor.kind},
          last_editor_id = ${actorId(actor)}::uuid,
          revision = revision + 1
        WHERE d.id = ${draftId}::uuid AND d.origin = 'user'
        RETURNING ${draftColumns(params.context)}
      `;
        if (!updated) return fail(err.internal("Draft recovery returned no row"));
        await tx`
        UPDATE mail.draft_recovery_copies
        SET
          restored_at = now(),
          restored_by_kind = ${actor.kind},
          restored_by_id = ${actorId(actor)}::uuid,
          resulting_revision = ${Number(updated.revision)}
        WHERE id = ${copy.id}::uuid
      `;
        await insertActivity({
          db: tx,
          mailboxId: params.mailboxId,
          conversationId: updated.conversation_id,
          actor,
          action: "draft.recovery_restored",
          targetType: "draft",
          targetId: draftId,
          metadata: { recoveryCopyId: copy.id, revision: Number(updated.revision) },
        });
        await queueDraftProjectionInTransaction({ db: tx, draftId: updated.id });
        const [refreshed] = await tx<DbDraft[]>`
        SELECT ${draftColumns(params.context)}
        FROM mail.drafts d
        WHERE d.id = ${draftId}::uuid AND d.origin = 'user'
      `;
        return refreshed ? ok(mapDraft(refreshed)) : fail(err.internal("Restored draft could not be reloaded"));
      });
    const result =
      mode.edit_mode === "shared"
        ? await restore()
        : await withOwnedDraftLease({
            context: params.context,
            mailboxId: params.mailboxId,
            draftId,
            token: params.leaseToken ?? "",
            operation: restore,
          });
    return wakeDraftProjection(result);
  } catch {
    return published
      ? conflict(
          "Recovery was published but its durable save is unconfirmed. The recovery copy remains available; refresh before retrying.",
        )
      : fail(err.internal("Failed to restore draft recovery copy"));
  }
};

export const sanitizeFilename = (value: string): string => {
  const normalized = value
    .normalize("NFC")
    .trim()
    .replace(/[\\/\u0000-\u001f\u007f]/g, "_");
  return [...normalized].slice(0, 255).join("") || "attachment";
};

export const sanitizeContentType = (value: string): string =>
  /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(value) ? value.toLowerCase() : "application/octet-stream";

export const removeDraftAttachment = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  attachmentId: string;
  expectedRevision: number;
}): Promise<Result<MailDraft>> => {
  if (!Number.isInteger(params.expectedRevision) || params.expectedRevision < 1) return fail(err.badInput("Invalid draft revision"));
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft author is invalid"));
  const lease = await requireDraftLeaseAvailable({ context: params.context, mailboxId: params.mailboxId, draftId: params.draftId });
  if (!lease.ok) return lease;
  try {
    const result = await withDraftDocumentCommit(async (tx) => {
      const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", tx);
      if (!allowed.ok) return allowed;
      const { draftId, attachmentId } = params;
      const [draft] = await tx<{ revision: string | number; state: string }[]>`
        SELECT revision, state FROM mail.drafts
        WHERE id = ${draftId}::uuid AND mailbox_id = ${params.mailboxId}::uuid AND origin = 'user'
        FOR UPDATE
      `;
      if (!draft) return fail(err.notFound("Draft"));
      const writable = await requireDraftContentWrite({ db: tx, context: params.context, mailboxId: params.mailboxId, draftId });
      if (!writable.ok) return writable;
      if (draft.state !== "draft") return fail(err.badInput("Draft can no longer be edited"));
      const [attachment] = await tx<{ removed_at: Date | null }[]>`
        SELECT removed_at FROM mail.draft_attachments WHERE id = ${attachmentId}::uuid AND draft_id = ${draftId}::uuid
      `;
      if (attachment?.removed_at && params.expectedRevision <= Number(draft.revision)) {
        const [current] = await tx<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d WHERE d.id = ${draftId}::uuid`;
        return current ? ok(mapDraft(current)) : fail(err.notFound("Draft"));
      }
      if (Number(draft.revision) !== params.expectedRevision) return conflict("Draft changed before the attachment could be removed");
      const [removed] = await tx<{ id: string }[]>`
        UPDATE mail.draft_attachments
        SET removed_at = now()
        WHERE id = ${attachmentId}::uuid AND draft_id = ${draftId}::uuid AND removed_at IS NULL
        RETURNING id
      `;
      if (!removed) return fail(err.notFound("Draft attachment"));
      const [updated] = await tx<DbDraft[]>`
        UPDATE mail.drafts d
        SET
          revision = revision + 1,
          adopted_at = CASE WHEN ${humanDraftEditor(params.context)} THEN COALESCE(d.adopted_at, now()) ELSE d.adopted_at END,
          last_editor_kind = ${actor.kind},
          last_editor_id = ${actorId(actor)}::uuid
        WHERE d.id = ${draftId}::uuid AND d.origin = 'user'
        RETURNING ${draftColumns(params.context)}
      `;
      if (!updated) return fail(err.internal("Draft attachment removal returned no draft"));
      await recordDraftDocumentRevision({ db: tx, context: params.context, mailboxId: params.mailboxId, draftId });
      await insertActivity({
        db: tx,
        mailboxId: params.mailboxId,
        conversationId: updated.conversation_id,
        actor,
        action: "draft.attachment_removed",
        targetType: "draft_attachment",
        targetId: removed.id,
        metadata: { draftId, revision: Number(updated.revision) },
      });
      await queueDraftProjectionInTransaction({ db: tx, draftId: updated.id });
      return ok(mapDraft(updated));
    });
    return wakeDraftProjection(result);
  } catch {
    return fail(err.internal("Failed to remove draft attachment"));
  }
};

export const openDraftAttachment = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  attachmentId: string;
}): Promise<Result<AttachmentDownload>> => {
  const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "read");
  if (!allowed.ok) return allowed;
  const { draftId, attachmentId } = params;
  const [attachment] = await sql<
    {
      blob_id: string;
      content_type: string;
      filename: string;
      content_hash: string;
      byte_length: string | number;
      chunk_size: number;
      chunk_count: number;
      object_id: string | null;
      object_bucket: string | null;
      copy_error: string | null;
    }[]
  >`
    SELECT
      attachment.blob_id,
      attachment.content_type,
      attachment.filename,
      blob.content_hash,
      blob.byte_length,
      blob.chunk_size,
      blob.chunk_count, blob.object_id, blob.object_bucket, blob.copy_error
    FROM mail.draft_attachments attachment
    JOIN mail.drafts draft ON draft.id = attachment.draft_id
    JOIN mail.message_part_blobs blob ON blob.id = attachment.blob_id AND blob.complete = true
    WHERE attachment.id = ${attachmentId}::uuid
      AND attachment.draft_id = ${draftId}::uuid
      AND attachment.removed_at IS NULL
      AND draft.mailbox_id = ${params.mailboxId}::uuid
      AND draft.origin = 'user'
  `;
  if (!attachment) return fail(err.notFound("Draft attachment"));
  const total = Number(attachment.byte_length);
  if (!Number.isSafeInteger(total) || total < 0 || attachment.chunk_size <= 0 || attachment.chunk_count < 0) {
    return fail(err.internal("Draft attachment metadata is invalid"));
  }
  return ok({
    blobId: attachment.blob_id,
    total,
    chunkSize: attachment.chunk_size,
    chunkCount: attachment.chunk_count,
    object: readableMailObject(attachment),
    contentHash: attachment.content_hash,
    contentType: attachment.content_type,
    filename: attachment.filename,
  });
};

export const discardDraft = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  expectedRevision: number;
}): Promise<Result<MailDraft>> => {
  if (!Number.isInteger(params.expectedRevision) || params.expectedRevision < 1) return fail(err.badInput("Invalid draft revision"));
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft author is invalid"));
  const lease = await requireDraftLeaseAvailable({ context: params.context, mailboxId: params.mailboxId, draftId: params.draftId });
  if (!lease.ok) return lease;
  try {
    let retirementSnapshotId: string | null = null;
    const result = await sql.begin(async (tx) => {
      const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", tx);
      if (!allowed.ok) return allowed;
      const draftId = params.draftId;
      const [updated] = await tx<DbDraft[]>`
        UPDATE mail.drafts d
        SET
          state = 'discarded',
          revision = revision + 1,
          last_editor_kind = ${actor.kind},
          last_editor_id = ${actorId(actor)}::uuid
        WHERE d.id = ${draftId}::uuid
          AND d.mailbox_id = ${params.mailboxId}::uuid
          AND d.origin = 'user'
          AND d.state = 'draft'
          AND d.revision = ${params.expectedRevision}
        RETURNING ${draftColumns(params.context)}
      `;
      if (!updated) {
        const [current] = await tx<{ revision: string | number; state: string }[]>`
          SELECT revision, state FROM mail.drafts
          WHERE id = ${draftId}::uuid AND mailbox_id = ${params.mailboxId}::uuid AND origin = 'user'
        `;
        if (!current) return fail(err.notFound("Draft"));
        if (current.state !== "draft") return fail(err.badInput("Draft can no longer be discarded"));
        return conflict("Draft changed before it could be discarded");
      }
      await insertActivity({
        db: tx,
        mailboxId: params.mailboxId,
        conversationId: updated.conversation_id,
        actor,
        action: "draft.discarded",
        targetType: "draft",
        targetId: draftId,
        metadata: { revision: Number(updated.revision) },
      });
      retirementSnapshotId = await retireDraftInTransaction(tx, updated.id);
      return ok(mapDraft(updated));
    });
    if (result.ok) mailLive.wake();
    if (result.ok && retirementSnapshotId) await enqueueDraftProjectionSnapshot(retirementSnapshotId);
    return result;
  } catch {
    return fail(err.internal("Failed to discard draft"));
  }
};

type QuarantinedDraft = DbDraft & {
  doc_state: Uint8Array | null;
  doc_cursor: string | null;
  doc_seq: string | null;
  doc_idle_through: string | null;
  doc_history_complete: boolean;
  doc_frozen_cursor: string | null;
  send_pending?: boolean;
};

/** Inspect without opening the shared document or changing its history. */
export const inspectDraftQuarantine = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  signal?: AbortSignal;
}): Promise<Result<DraftQuarantineInspection>> => {
  const allowed = await requireMailboxPermission(params.context, params.mailboxId, "admin");
  if (!allowed.ok) return allowed;
  return sql.begin(async (db) => {
    await lockDraftDocumentCoverage(db);
    const [row] = await db<QuarantinedDraft[]>`SELECT ${draftColumns(params.context)}, d.doc_state, d.doc_cursor,
      d.doc_seq, d.doc_idle_through, d.doc_history_complete, d.doc_frozen_cursor,
      EXISTS(SELECT 1 FROM mail.commands WHERE mailbox_id = ${params.mailboxId}::uuid AND kind = 'send'
        AND target->>'draftId' = d.id::text AND state IN ('queued', 'executing', 'ambiguous')) AS send_pending
      FROM mail.drafts d WHERE d.id = ${params.draftId}::uuid AND d.mailbox_id = ${params.mailboxId}::uuid
        AND d.origin = 'user' FOR UPDATE OF d`;
    if (!row) return fail(err.notFound("Draft"));
    const [seed] = await db<{ cursor: string | null }[]>`SELECT cursor FROM mail.draft_document_revisions
      WHERE draft_id = ${row.id}::uuid AND generation = 1 AND revision = 1`;
    const proof =
      row.edit_mode === "shared" &&
      row.state === "draft" &&
      !row.doc_frozen_cursor &&
      !row.send_pending &&
      !row.doc_history_complete &&
      row.doc_state
        ? await proveQuarantinedDraftHistory({ ...params, db, generation: String(row.doc_generation), state: row.doc_state })
        : null;
    return ok({
      revision: Number(row.revision),
      generation: String(row.doc_generation),
      historyComplete: row.doc_history_complete,
      snapshotCursor: row.doc_cursor,
      idleThrough: row.doc_idle_through,
      seedCursor: seed?.cursor ?? null,
      firstRetainedSequence: await mailDraftDocumentLog.firstSequence(),
      head: await mailDraftDocumentLog.topic().head(),
      originalRepairPossible: proof !== null,
    });
  });
};

/** Admission fences edits, shared coverage fences pruning, the row fences domain writes. */
export const recoverQuarantinedDraft = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  input: DraftQuarantineRecoveryInput;
  signal?: AbortSignal;
}): Promise<Result<DraftQuarantineRecovery>> => {
  const parsed = draftQuarantineRecoverySchema.safeParse(params.input);
  if (!parsed.success) return fail(err.badInput("Invalid draft recovery request"));
  const input = parsed.data;
  const actor = mutableActor(params.context);
  if (!actor) return fail(err.forbidden("Draft editor is invalid"));
  const allowed = await requireMailboxPermission(params.context, params.mailboxId, "admin");
  if (!allowed.ok) return allowed;
  try {
    const result = await withDraftDocumentReplacement(params.draftId, async (db, replace, signal) => {
      await lockDraftDocumentCoverage(db);
      const access = await requireMailboxPermission(params.context, params.mailboxId, "admin", db);
      if (!access.ok) return access;
      const [row] = await db<QuarantinedDraft[]>`SELECT ${draftColumns(params.context)}, d.doc_state, d.doc_cursor,
        d.doc_seq, d.doc_idle_through, d.doc_history_complete, d.doc_frozen_cursor
        FROM mail.drafts d WHERE d.id = ${params.draftId}::uuid AND d.mailbox_id = ${params.mailboxId}::uuid
          AND d.origin = 'user' FOR UPDATE OF d`;
      if (!row) return fail(err.notFound("Draft"));
      const [previous] = await db<
        { rest_draft_id: string | null; quarantine_revision: string | null }[]
      >`SELECT rest_draft_id, quarantine_revision FROM mail.draft_document_rests
        WHERE source_draft_id = ${row.id}::uuid AND generation = ${input.generation}::bigint
          AND (actor_kind, actor_id) IN ${ownActors(actor)} AND client_id = ${input.requestId}::uuid
        ORDER BY actor_id = ${actorId(actor)}::uuid DESC LIMIT 1`;
      if (previous) {
        if (Number(previous.quarantine_revision) !== input.expectedRevision)
          return conflict("This recovery request already refers to a different source revision; inspect the draft again");
        const [saved] = await db<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d
          WHERE d.id = ${previous.rest_draft_id ?? row.id}::uuid AND d.mailbox_id = ${params.mailboxId}::uuid`;
        return saved
          ? ok({
              outcome: previous.rest_draft_id ? ("recovery_copy" as const) : ("original_repaired" as const),
              draft: mapDraft(saved),
              reviewRequired: previous.rest_draft_id !== null,
            })
          : fail(err.notFound("Recovery draft"));
      }
      if (row.edit_mode !== "shared" || row.state !== "draft" || row.doc_history_complete || !row.doc_state || row.doc_frozen_cursor)
        return conflict("Only an unfrozen quarantined shared draft can be recovered; inspect the draft again");
      if (Number(row.revision) !== input.expectedRevision || String(row.doc_generation) !== input.generation)
        return conflict("Draft changed before recovery; inspect it again");
      const pending = await db`SELECT 1 FROM mail.commands WHERE mailbox_id = ${params.mailboxId}::uuid
        AND kind = 'send' AND target->>'draftId' = ${row.id} AND state IN ('queued', 'executing', 'ambiguous') LIMIT 1`;
      if (pending.length)
        return fail({
          code: "DRAFT_RECOVERY_SEND_PENDING",
          status: 409,
          message: "A send is still pending for this draft. Resolve that command before recovering it to avoid sending twice.",
        });
      const recoverySignal = signal && params.signal ? AbortSignal.any([signal, params.signal]) : (params.signal ?? signal);
      recoverySignal?.throwIfAborted();
      const proof = await proveQuarantinedDraftHistory({
        db,
        draftId: row.id,
        generation: input.generation,
        state: row.doc_state,
        signal: recoverySignal,
      });
      const doc = new Y.Doc();
      let content = internalDraftEditableContentSchema.strip().parse(mapDraft(row));
      let sourceState = row.doc_state;
      try {
        let decoded = false;
        try {
          Y.applyUpdate(doc, proof?.state ?? row.doc_state);
          decoded = true;
        } catch (error) {
          if (proof) throw error;
        }
        if (decoded && !proof) {
          let after = row.doc_cursor;
          try {
            if (after) mailDraftDocumentLog.topic().cursorSequence(after);
          } catch (error) {
            if (!(error instanceof CursorMismatchError)) throw error;
            after = null;
          }
          await mailDraftDocumentLog.recover({
            docId: row.id,
            doc,
            after,
            until: await mailDraftDocumentLog.topic().head(),
            restoreRevision: input.generation,
            signal: recoverySignal,
          });
        }
        if (decoded) sourceState = Y.encodeStateAsUpdate(doc);
        // An incomplete Yjs document may be unreadable. Preserve its exact bytes
        // and use the last durable SQL projection only for a copy to review.
        let publicContent: DraftEditableContent | null = null;
        try {
          if (decoded) publicContent = draftDocumentContent(doc);
        } catch (error) {
          if (proof) throw error;
        }
        if (publicContent) {
          const [ids] = await db<{ sender: string | null; signature: string | null }[]>`SELECT
            (SELECT id FROM mail.sender_identities WHERE mailbox_id = ${params.mailboxId}::uuid AND short_id = ${publicContent.senderIdentityId}) AS sender,
            (SELECT id FROM mail.compose_templates WHERE mailbox_id = ${params.mailboxId}::uuid AND short_id = ${publicContent.signatureTemplateId}) AS signature`;
          if (!ids?.sender || (publicContent.signatureTemplateId && !ids.signature))
            return fail(err.badInput("Recovery sender or signature is unavailable; keep the original and restore its configuration first"));
          content = { ...publicContent, senderIdentityId: ids.sender, signatureTemplateId: ids.signature };
        }
      } finally {
        doc.destroy();
      }
      const remember = async (restId: string | null) => {
        await db`INSERT INTO mail.draft_document_rests
          (source_draft_id, generation, actor_kind, actor_id, client_id, rest_draft_id, source_state, quarantine_revision, quarantine_state)
          VALUES (${row.id}::uuid, ${input.generation}::bigint, ${actor.kind}, ${actorId(actor)}::uuid,
            ${input.requestId}::uuid, ${restId}::uuid, ${Buffer.from(row.doc_state!)}, ${input.expectedRevision}, ${Buffer.from(sourceState)})`;
      };
      let targetId: string;
      if (proof) {
        if (!replace) throw new Error("Shared draft recovery requires generation admission");
        // Keep quarantined bytes independently of revision-history trimming.
        sourceState = row.doc_state;
        await remember(null);
        const cursor = await replace(input.generation, proof.latest);
        targetId = row.id;
        await db`UPDATE mail.drafts SET doc_history_complete = true, doc_generation = doc_generation + 1,
          doc_state = ${Buffer.from(proof.state)}, doc_cursor = ${cursor}, doc_seq = ${mailDraftDocumentLog.topic().cursorSequence(cursor)},
          doc_idle_through = NULL, revision = revision + 1,
          to_addresses = ${content.to}::jsonb, cc_addresses = ${content.cc}::jsonb, bcc_addresses = ${content.bcc}::jsonb,
          subject = ${content.subject}, body_markdown = ${content.body}, body_format = ${content.format},
          sender_identity_id = ${content.senderIdentityId}::uuid, signature_template_id = ${content.signatureTemplateId}::uuid,
          quote_source = ${content.quoteSource !== null}, quote_locale = ${content.quoteSource?.locale ?? "en"}, quote_time_zone = ${content.quoteSource?.timeZone ?? "UTC"},
          priority = ${content.priority}, request_delivery_receipt = ${content.requestDeliveryReceipt}, request_read_receipt = ${content.requestReadReceipt},
          adopted_at = COALESCE(adopted_at, now()), last_editor_kind = ${actor.kind}, last_editor_id = ${actorId(actor)}::uuid
          WHERE id = ${row.id}::uuid`;
        await db`INSERT INTO mail.draft_document_revisions (draft_id, generation, revision, state, cursor)
          VALUES (${row.id}::uuid, ${input.generation}::bigint + 1, ${input.expectedRevision + 1}, ${Buffer.from(proof.state)}, ${cursor})`;
      } else {
        // A new compose draft avoids stealing the original's occupied reply slot.
        content = { ...content, quoteSource: null };
        const created = await insertComposeDraftInTransaction({
          db,
          context: params.context,
          mailboxId: params.mailboxId,
          actor,
          adopted: true,
          content,
          prepared: {
            conversationId: null,
            intent: "new",
            sourceMessageId: null,
            content,
            attachments: [],
          },
        });
        if (!created.ok) throw Object.assign(new Error(created.error.message), created.error);
        targetId = created.data.id;
        const attachments = await db<
          {
            blob_id: string;
            filename: string;
            content_type: string;
            byte_length: string;
            content_hash: string;
            position: number;
            forwarded_source_message_id: string | null;
            copied_source_message_id: string | null;
          }[]
        >`
          SELECT blob_id, filename, content_type, byte_length, content_hash, position, forwarded_source_message_id, copied_source_message_id
          FROM mail.draft_attachments WHERE draft_id = ${row.id}::uuid AND removed_at IS NULL ORDER BY position`;
        for (const attachment of attachments)
          await withShortIdDb(
            db,
            "draftAttachment",
            (tx, shortId) => tx`
          INSERT INTO mail.draft_attachments (short_id, draft_id, blob_id, filename, content_type, byte_length, content_hash,
            position, forwarded_source_message_id, copied_source_message_id)
          VALUES (${shortId}, ${targetId}::uuid, ${attachment.blob_id}::uuid, ${attachment.filename}, ${attachment.content_type},
            ${attachment.byte_length}::bigint, ${attachment.content_hash}, ${attachment.position},
            ${attachment.forwarded_source_message_id}::uuid, ${attachment.copied_source_message_id}::uuid)`,
          );
        await remember(targetId);
      }
      recoverySignal?.throwIfAborted();
      await insertActivity({
        db,
        mailboxId: params.mailboxId,
        conversationId: row.conversation_id,
        actor,
        action: "draft.quarantine_recovered",
        targetType: "draft",
        targetId,
        metadata: {
          sourceDraftId: row.id,
          sourceRevision: input.expectedRevision,
          sourceGeneration: input.generation,
          requestId: input.requestId,
          outcome: proof ? "original_repaired" : "recovery_copy",
          seedRevision: proof ? 1 : null,
        },
      });
      await queueDraftProjectionInTransaction({ db, draftId: targetId });
      await enqueueMailInvalidation(db, { mailboxId: params.mailboxId, conversationId: row.conversation_id });
      const [saved] = await db<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d WHERE d.id = ${targetId}::uuid`;
      if (!saved) throw new Error("Recovered draft is missing");
      return ok({
        outcome: proof ? ("original_repaired" as const) : ("recovery_copy" as const),
        draft: mapDraft(saved),
        reviewRequired: !proof,
      });
    });
    if (result.ok) mailLive.wake();
    return result;
  } catch (error) {
    if (isServiceError(error)) return fail(error);
    if (isDraftDocumentStreamFull(error)) return draftDocumentStreamFull();
    if (error instanceof ConflictError)
      return fail({
        code: "DRAFT_QUARANTINE_RECOVERY_CHANGED",
        status: 409,
        message: "The draft changed during recovery. Inspect it again before retrying.",
      });
    if (error instanceof SharedTextBoundaryError)
      return fail({
        code: error.code,
        status: 409,
        message: "Draft recovery is temporarily locked. Wait for the current operation, then inspect and retry.",
      });
    log.error("Quarantined draft recovery failed", {
      draftId: params.draftId,
      error,
    });
    return fail({
      code: "DRAFT_QUARANTINE_RECOVERY_UNAVAILABLE",
      status: 500,
      message: "Draft recovery could not be confirmed. Inspect the draft and retry with the same request id.",
    });
  }
};

type RestOutcome =
  | { status: "unchanged"; durableSourceState: Uint8Array }
  | { status: "kept" | "recovered"; draft: MailDraft; durableSourceState: Uint8Array };

/**
 * Preserve the device's whole document, including deletions, after its generation was sent or discarded,
 * or when the room refused it on the open generation. The outcome says where the text went:
 * `unchanged` (nothing beyond the stored draft), `kept` (a recovery copy of the existing `draft`),
 * or `recovered` (a separate new `draft`).
 */
export const recoverDraftDocumentRest = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  generation: string;
  clientId: string;
  state: Uint8Array;
}): Promise<Result<RestOutcome>> => {
  const local = new Y.Doc();
  const frozen = new Y.Doc();
  try {
    Y.applyUpdate(local, params.state);
    const content = draftDocumentContent(local);
    const actor = mutableActor(params.context);
    if (!actor) return fail(err.forbidden("Draft editor is invalid"));
    // An open draft's current text is its SQL snapshot plus the retained log, as every editor reads it.
    // Read it before the row lock: the document read takes that lock in its own transaction.
    const live = await readSharedDraftDocument({ context: params.context, mailboxId: params.mailboxId, draftId: params.draftId }).catch(
      () => null,
    );
    const result = await sql.begin(async (db) => {
      const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", db);
      if (!allowed.ok) return allowed;
      // Reply creation locks the conversation's slot before its holder row. Read the
      // slot without a row lock, then verify it again after waiting for both locks.
      const [slot] = await db<{ conversation_id: string | null; intent: DraftIntent }[]>`
        SELECT conversation_id, intent FROM mail.drafts
        WHERE id = ${params.draftId}::uuid AND mailbox_id = ${params.mailboxId}::uuid AND origin = 'user'
      `;
      if (!slot) return fail(err.notFound("Draft"));
      const holder =
        slot.intent !== "new" && slot.conversation_id !== null ? await lockConversationReplyDraft(db, slot.conversation_id) : null;
      const [source] = await db<
        {
          conversation_id: string | null;
          intent: DraftIntent;
          source_message_id: string | null;
          state: string;
          edit_mode: string;
          doc_generation: string | number;
          doc_history_complete: boolean;
          revision: string | number;
        }[]
      >`
        SELECT conversation_id, intent, source_message_id, state, edit_mode, doc_generation, doc_history_complete, revision
        FROM mail.drafts
        WHERE id = ${params.draftId}::uuid AND mailbox_id = ${params.mailboxId}::uuid AND origin = 'user' FOR UPDATE
      `;
      if (!source) return fail(err.notFound("Draft"));
      if (source.conversation_id !== slot.conversation_id || source.intent !== slot.intent)
        return conflict("Draft reply context changed. Keep the device's text and retry recovery.");
      const currentAccess = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", db);
      if (!currentAccess.ok) return currentAccess;
      const [existing] = await db<{ rest_draft_id: string | null; kept_draft_id: string | null; source_state: Uint8Array }[]>`
        SELECT rest_draft_id, kept_draft_id, source_state FROM mail.draft_document_rests
        WHERE source_draft_id = ${params.draftId}::uuid AND generation = ${params.generation}::bigint
          AND (actor_kind, actor_id) IN ${ownActors(actor)} AND client_id = ${params.clientId}::uuid
        ORDER BY actor_id = ${actorId(actor)}::uuid DESC LIMIT 1
      `;
      const remember = async (target: { rest?: string; kept?: string }) => {
        await db`
          INSERT INTO mail.draft_document_rests
            (source_draft_id, generation, actor_kind, actor_id, client_id, rest_draft_id, kept_draft_id, source_state)
          VALUES (${params.draftId}::uuid, ${params.generation}::bigint, ${actor.kind}, ${actorId(actor)}::uuid,
            ${params.clientId}::uuid, ${target.rest ?? null}::uuid, ${target.kept ?? null}::uuid, ${Buffer.from(params.state)})
        `;
      };
      const answer = async (status: "kept" | "recovered", draftId: string): Promise<Result<RestOutcome>> => {
        const [draft] = await db<DbDraft[]>`SELECT ${draftColumns(params.context)} FROM mail.drafts d WHERE d.id = ${draftId}::uuid`;
        if (!draft) throw new Error("Recovery draft was not retained");
        return ok({ status, draft: mapDraft(draft), durableSourceState: params.state });
      };
      if (existing) {
        const old = new Y.Doc();
        try {
          Y.applyUpdate(old, existing.source_state);
          if (
            JSON.stringify(draftDocumentContent(old)) !== JSON.stringify(content) ||
            !Y.snapshotContainsUpdate(Y.snapshot(old), params.state)
          )
            return conflict("This recovery request already saved different input. Keep the new text and recover it with a new request.");
        } finally {
          old.destroy();
        }
        const target = existing.rest_draft_id ?? existing.kept_draft_id;
        if (!target) return ok({ status: "unchanged" as const, durableSourceState: existing.source_state });
        const access = await requireDraftAccess(params.context, params.mailboxId, target, "read", db);
        if (!access.ok) return access;
        // only a draft that is still in this mailbox answers the retry; one moved elsewhere since is not shown here
        const [draft] = await db<DbDraft[]>`
          SELECT ${draftColumns(params.context)} FROM mail.drafts d WHERE d.id = ${target}::uuid AND d.mailbox_id = ${params.mailboxId}::uuid
        `;
        return draft
          ? ok({
              status: existing.rest_draft_id ? ("recovered" as const) : ("kept" as const),
              draft: mapDraft(draft),
              durableSourceState: existing.source_state,
            })
          : fail(err.notFound("Rest draft"));
      }
      const [boundary] = await db<{ state: Uint8Array }[]>`
        SELECT state FROM mail.draft_document_freezes WHERE draft_id = ${params.draftId}::uuid AND generation = ${params.generation}::bigint
      `;
      // Discard closes a draft without sending anything. Its current generation
      // may still recover the device's whole content, even when no send marker
      // ever existed; an equal discarded body still deserves a new draft.
      const discarded =
        source.state === "discarded" && source.edit_mode === "shared" && String(source.doc_generation) === params.generation;
      // The room refused the device's input on its still-open generation, for
      // example a base behind the pruned log prefix. Every reload sends the same
      // stored input again, so it leaves only as a copy; it never enters the
      // generation unvalidated. A reply keeps it as a recovery copy of itself.
      // Incomplete history keeps its explicit recovery; only a person's device refuses input.
      const open =
        !boundary &&
        source.state === "draft" &&
        source.edit_mode === "shared" &&
        source.doc_history_complete &&
        String(source.doc_generation) === params.generation &&
        live?.ok === true &&
        live.data.lifecycle === "draft" &&
        live.data.historyComplete &&
        live.data.generation === params.generation;
      if (!boundary && !discarded && !open) return conflict("The send boundary is unavailable. Keep the device's text for recovery.");
      if (open && !humanDraftEditor(params.context)) return fail(err.forbidden("Only a person's device can keep refused draft input"));
      if (boundary) Y.applyUpdate(frozen, boundary.state);
      else if (open && live?.ok) Y.applyUpdate(frozen, live.data.fresh.state);
      if (!discarded && JSON.stringify(content) === JSON.stringify(draftDocumentContent(frozen))) {
        // Equal visible content can still contain newer item identities and
        // deletions (type then undo). Commit that exact source before allowing
        // the device to clear it; the send snapshot cannot cover those bytes.
        await remember({});
        return ok({ status: "unchanged" as const, durableSourceState: params.state });
      }
      // The recovery list shows the newest MAX_DRAFT_RECOVERY_COPIES copies of a draft, restored or not.
      // Count exactly those rows before adding one: a copy beyond them would be unreachable.
      const copiesFull = async (draftId: string) => {
        const [held] = await db<{ copies: number }[]>`SELECT count(*)::int AS copies
          FROM mail.draft_recovery_copies WHERE draft_id = ${draftId}::uuid`;
        return (held?.copies ?? 0) >= MAX_DRAFT_RECOVERY_COPIES;
      };
      const tooManyCopies = () =>
        conflict("This draft holds too many recovery copies. Restore or discard some, then retry; keep the device's text");
      if (open && (await copiesFull(params.draftId))) return tooManyCopies();
      const [sender] = await db<{ id: string }[]>`
        SELECT id FROM mail.sender_identities WHERE short_id = ${content.senderIdentityId} AND mailbox_id = ${params.mailboxId}::uuid
      `;
      if (!sender) return fail(err.badInput("Sender identity is no longer available; keep the device's text"));
      let signatureTemplateId: string | null = null;
      if (content.signatureTemplateId) {
        const [signature] = await db<{ id: string }[]>`
          SELECT id FROM mail.compose_templates WHERE short_id = ${content.signatureTemplateId} AND mailbox_id = ${params.mailboxId}::uuid
        `;
        if (!signature) return fail(err.badInput("Signature is no longer available; keep the device's text"));
        signatureTemplateId = signature.id;
      }
      const signature = await resolveDraftSignature({
        db,
        context: params.context,
        mailboxId: params.mailboxId,
        stored: { body: "", signatureTemplateId: null },
        body: content.body,
        requested: signatureTemplateId,
      });
      if (!signature.ok) return signature;
      // Recovery keeps the exact source, never signature-strips or appends defaults.
      if (signature.data.body !== content.body) return conflict("The recovery text requires review; keep the device's text");
      const restored = { ...content, senderIdentityId: sender.id, signatureTemplateId };
      if (open) {
        // Refused input on the open draft stays with it, whatever its intent, as one recovery copy.
        await storeRecoveryCopy({
          db,
          draftId: params.draftId,
          baseRevision: Number(source.revision),
          content: restored,
          actor,
          refusedDeviceInput: true,
        });
        await enqueueMailInvalidation(db, { mailboxId: params.mailboxId, conversationId: source.conversation_id });
        await remember({ kept: params.draftId });
        return answer("kept", params.draftId);
      }
      // A reply lands in its conversation's reply slot. When a draft holds that slot (this one or another),
      // the input becomes a recovery copy of the holder. A scheduled or sending holder cannot restore it:
      // a mailbox-wide writer then gets a separate new message, as quarantine recovery does, while an
      // assigned-only writer may not start one and keeps the copy on the holder.
      const [holderState] = holder ? await db<{ state: string }[]>`SELECT state FROM mail.drafts WHERE id = ${holder.id}::uuid` : [];
      const closedHolder = holderState !== undefined && holderState.state !== "draft";
      const access = closedHolder ? await requireMailboxAccess(params.context, params.mailboxId, "write", db) : null;
      if (access && !access.ok) return access;
      const detached = access?.ok === true && access.data.scope !== "assigned";
      if (holder && !detached && (await copiesFull(holder.id))) return tooManyCopies();
      const placed = detached ? { ...restored, quoteSource: null } : restored;
      const created = await insertComposeDraftInTransaction({
        db,
        context: params.context,
        adopted: true,
        refusedDeviceInput: true,
        mailboxId: params.mailboxId,
        actor,
        content: placed,
        prepared: detached
          ? { conversationId: null, intent: "new", sourceMessageId: null, content: placed, attachments: [] }
          : {
              conversationId: source.conversation_id,
              intent: source.intent,
              sourceMessageId: source.source_message_id,
              content: placed,
              attachments: [],
            },
      });
      if (!created.ok) return created;
      // An occupied reply slot stores the input as a copy of the draft holding it, not as a new draft.
      if (created.data.creationOutcome === "existing") {
        await remember({ kept: created.data.id });
        return answer("kept", created.data.id);
      }
      await remember({ rest: created.data.id });
      return answer("recovered", created.data.id);
    });
    if (result.ok) mailLive.wake();
    return result;
  } catch {
    return conflict("Recovery could not be confirmed. Keep the device's text and retry the same request.");
  } finally {
    local.destroy();
    frozen.destroy();
  }
};

/** Retry an already published document snapshot without publishing the input twice. */
export const persistDraftDocument = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  generation: string;
  signal?: AbortSignal;
}) => {
  try {
    return await withDraftDocumentCommit(async (db) => {
      const locked = await lockDraftDocumentInTransaction({ ...params, db });
      if (!locked.ok) return locked;
      if (locked.data.generation !== params.generation) return conflict("Draft generation changed; reopen before saving");
      const saved = await locked.data.project();
      return saved.ok ? ok({ ...saved.data, generation: locked.data.generation }) : saved;
    });
  } catch {
    return fail(err.conflict("Draft changes are still awaiting durable storage. Keep the device's text and retry."));
  }
};
