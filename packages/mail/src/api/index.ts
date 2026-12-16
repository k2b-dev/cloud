import { Readable } from "node:stream";
import { decodeTableActionIntent, decodeTableFocus } from "@k2b/cloud/browser/shared-text";
import { CloudResourceRefSchema, ErrorResponseSchema } from "@k2b/cloud/contracts";
import {
  auth,
  getLocale,
  getTimeZone,
  jsonResponse,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  rateLimit,
  requiresAuth,
  respond,
  setRequestTimeout,
  v,
} from "@k2b/cloud/server";
import { oauthScopeByOperation } from "@k2b/cloud/server/middleware/auth";
import { preparePdfImage } from "@k2b/cloud/services";
import { fromBase64, toBase64 } from "@k2b/cloud/shared-text";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { type Context, Hono, type Next } from "hono";
import { bodyLimit } from "hono/body-limit";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import {
  calendarEventSchema,
  calendarEventsSchema,
  calendarInvitationImportResultSchema,
  calendarInvitationPreviewSchema,
  calendarParticipationStatusSchema,
  spacesItemReferenceRemoveDataSchema,
  spacesItemResourceReferenceSchema,
  spacesItemSearchDataSchema,
  spacesMailDestinationsSchema,
} from "../app-integration-contracts";
import { attachmentPreviewKind, attachmentPreviewSignatureMatches, baseAttachmentContentType } from "../attachment-preview-policy";
import {
  type AttachmentLink,
  type AttachmentLinkPage,
  acquiredDraftLeaseSchema,
  archiveComposeTemplateInputSchema,
  cancelConversationReminderSchema,
  cancelScheduledSendInputSchema,
  commandStateSchema,
  composePreviewInputSchema,
  composeSafetyConfigSchema,
  composeSafetyReviewInputSchema,
  composeSignatureInputSchema,
  composeSignatureSchema,
  composeSuggestionsInputSchema,
  configurableFolderRoleSchema,
  conversationPresenceHeartbeatSchema,
  conversationPresenceLeaveSchema,
  conversationTriageInputSchema,
  conversationTriageUndoInputSchema,
  conversationTriageUndoResultSchema,
  conversationViewSchema,
  copyDraftAsNewInputSchema,
  createAttachmentLinkInputSchema,
  createComposeTemplateInputSchema,
  createConversationCommentSchema,
  createDeliveryRecoveryDraftInputSchema,
  createDraftAttachmentUploadSchema,
  createMailboxInputSchema,
  createSavedConversationViewSchema,
  createSenderIdentityInputSchema,
  defaultSenderSetupInputSchema,
  deleteConversationCommentSchema,
  deleteSavedConversationViewSchema,
  deleteSenderIdentityTransportInputSchema,
  deriveDraftFromMessageInputSchema,
  draftContentInputSchema,
  draftEditableContentInputSchema,
  draftEditModeSchema,
  draftLeaseSchema,
  draftLeaseTokenSchema,
  draftSchema,
  folderDisplayChangeSchema,
  folderDisplayInputSchema,
  MAX_MAILBOX_PREFERENCES,
  type MailCommand,
  type MailCommandInput,
  mailActivityKindSchema,
  mailboxComposeLogoSchema,
  mailboxGrantAccessSchema,
  mailboxSchema,
  mailboxUpdateAccessSchema,
  mailCommandInputSchema,
  mailCommandOutcomeSchema,
  mailCommandOutcomesInputSchema,
  mailConversationContextQuerySchema,
  mailConversationContextSchema,
  mailConversationPreviewSchema,
  mailConversationSpaceLinkInputSchema,
  mailConversationSpaceSearchQuerySchema,
  mailFocusPageSchema,
  mailFocusViewSchema,
  mailFolderSchema,
  mailingListDispositionInputSchema,
  mailRecipientSuggestionsQuerySchema,
  mailRecipientSuggestionsSchema,
  mailSyncRunPageSchema,
  mailSyncRunStateSchema,
  maintenanceCommandInputSchema,
  materializeDraftSeedInputSchema,
  mergeConversationsInputSchema,
  prepareDraftSeedInputSchema,
  providerConnectionInputSchema,
  ResourceShortIdSchema,
  reassignConversationMessageInputSchema,
  relatedConversationListSchema,
  relatedConversationQuerySchema,
  relatedMailPageSchema,
  relatedMailQuerySchema,
  removeMailboxComposeLogoQuerySchema,
  renderComposeSnippetInputSchema,
  searchBackendSchema,
  searchRequestSchema,
  senderConversationsPageSchema,
  senderConversationsQuerySchema,
  senderDispositionInputSchema,
  senderIdentitySchema,
  setComposeSignatureDefaultInputSchema,
  setConversationReminderSchema,
  splitConversationInputSchema,
  unsubscribeMailingListInputSchema,
  updateComposeTemplateInputSchema,
  updateConversationCollaborationSchema,
  updateConversationCommentSchema,
  updateConversationSummarySchema,
  updateMailboxComposeLogoInputSchema,
  updateMailboxComposeStyleInputSchema,
  updateSavedConversationViewSchema,
  updateSenderIdentityInputSchema,
  updateSenderIdentityTransportInputSchema,
} from "../contracts";
import {
  DRAFT_DOCUMENT_EXPECTED_USER_QUERY,
  draftDocumentAdmissionSchema,
  draftDocumentRestSchema,
  draftDocumentSaveSchema,
  draftDocumentSessionSchema,
  draftDocumentUpdateSchema,
  draftGenerationSchema,
  draftTableActionRequestSchema,
  draftTableActionResponseSchema,
  MAX_DRAFT_DOCUMENT_PAYLOAD,
} from "../draft-document-contracts";
import { draftQuarantineRecoverySchema } from "../draft-quarantine-contracts";
import { KeptConversationExportSchema } from "../kept-conversation-export";
import { MAX_MAIL_WORKSPACE_HREF_LENGTH } from "../search-url";
import {
  createMailProtectedIdentityInputSchema,
  createMailSecurityPolicyInputSchema,
  mailSecurityListQuerySchema,
  resolveMailSecurityReportInputSchema,
  updateMailSecurityPolicyInputSchema,
  updateMailSecuritySettingsInputSchema,
} from "../security-contracts";
import {
  attachmentLinks,
  bindings,
  calendarInvitations,
  cancelSendCommand,
  collaboration,
  commands,
  composeSafety,
  composeTemplates,
  conversationAssignments,
  conversationContext,
  conversationKeeps,
  conversationPreviews,
  conversationSummaries,
  conversations,
  draftLeases,
  drafts,
  draftUploads,
  focus,
  folders,
  health,
  keptConversations,
  listSubscriptions,
  mailboxAccess,
  mailboxDetails,
  mailboxes,
  messageBodyRequests,
  messageInspector,
  messages,
  notificationTargets,
  operations,
  presence,
  providerConnections,
  publicResources,
  recipientSuggestions,
  reminders,
  savedViews,
  scheduledSends,
  search,
  security,
  senderDisposition,
  senderIdentities,
  senderIdentityTransports,
  settingsContext,
  storageObservability,
  triage,
} from "../service";
import { resolveByteRange } from "../service/byte-range";
import { startMailboxCodeAttention } from "../service/code-attention";
import { requestContactDirectory } from "../service/contact-directory";
import { conversationSummaryStateSchema } from "../service/conversation-summary-contract";
import { generateConversationSummary, generateConversationSummarySchema } from "../service/conversation-summary-jobs";
import { acceptDraftDocumentUpdate } from "../service/draft-documents";
import { applyDraftTableAction } from "../service/draft-table-actions";
import { localizeMailError } from "../service/error-messages";
import { mailLimitFailure } from "../service/limit-errors";
import { mailLive } from "../service/live";
import { mailLiveChannels } from "../service/live-channels";
import type { AttachmentDownload } from "../service/messages";
import { discoverMailConfigurations } from "../service/onboarding-discovery";
import { loadReceivedPerDay } from "../service/received-per-day";
import { CountRefreshBusy, FIRST_RENDER_COUNT_WAIT_MS } from "../service/view-count-cache";
import {
  loadMailboxConversationDetail,
  loadMailboxListView,
  loadMailboxPageData,
  resolveWorkspaceRequest,
  workspaceRouteCounts,
} from "../service/workspace";
import legacyLiveRoutes from "../ws";
import { projectActivityResult } from "./activity-public";
import automationExportRoutes from "./automation-export";
import automationLogRoutes from "./automation-log";
import contactDirectoryRoutes from "./contact-directory";
import { requireDraftDocumentAccount } from "./draft-document-identity";
import { respondDraftDocumentRead } from "./draft-document-read";
import { upgradeMailDraftDocumentSocket } from "./draft-document-socket";
import {
  internalDraftSeedInput,
  internalInput,
  internalMailboxId,
  internalMailboxResourceId,
  internalParams,
  type MailApiContext,
  mailboxParamSchema,
  projectDraftSeed,
  projectResourcePaths,
  projectRootRelation,
  requestContext,
  resolveMailboxParam,
  resolveMailboxResourceParam,
  resolveReminderNotificationSourceParam,
  respondPublic,
} from "./public-resource-boundary";
import resourceRoutes from "./resources";

const mailboxAndIdParamSchema = (name: string, idSchema: z.ZodType = ResourceShortIdSchema) =>
  z.object({ mailboxId: ResourceShortIdSchema, [name]: idSchema });
const mailboxAndTwoIdsParamSchema = (first: string, second: string) =>
  z.object({ mailboxId: ResourceShortIdSchema, [first]: ResourceShortIdSchema, [second]: ResourceShortIdSchema });
const limitQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const commandListQuerySchema = limitQuerySchema.extend({
  state: commandStateSchema.optional(),
  before: z.string().uuid().optional(),
});
const mailboxListQuerySchema = limitQuerySchema.extend({
  name: z.string().trim().min(1).max(160).optional(),
  q: z.string().trim().min(1).max(200).optional(),
});
const conversationDraftsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const cursorQuerySchema = z.object({
  cursor: z.string().max(2_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const includeSummaries = z
  .enum(["true", "false"])
  .optional()
  .transform((value) => value === "true");
const conversationCommentsQuerySchema = cursorQuerySchema.extend({
  includeSummaries,
  order: z.enum(["oldest", "newest"]).default("oldest"),
});
const conversationMessagesQuerySchema = cursorQuerySchema.extend({
  latest: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});
const subscriptionQuerySchema = cursorQuerySchema.extend({
  listKey: z.string().trim().toLowerCase().min(1).max(4096).optional(),
});
const syncRunsQuerySchema = cursorQuerySchema.extend({
  state: mailSyncRunStateSchema.optional(),
});
const platformOperationsQuerySchema = z.object({
  cursor: z.string().max(2_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(200).optional(),
});
const mailboxOperationsQuerySchema = z.object({
  attentionCursor: z.string().max(2_000).optional(),
  attentionLimit: z.coerce.number().int().min(1).max(200).default(100),
});
/** Work lists leave out done and snoozed conversations; `includeDone=true` lists them too. */
const includeDoneQuerySchema = z
  .enum(["true", "false"])
  .optional()
  .transform((value) => value === "true")
  .describe(
    "Also list done and snoozed conversations. Without a view, status or filing folder (Archive, Sent, Trash, Junk, All Mail), the list leaves them out.",
  );
const conversationQuerySchema = cursorQuerySchema.extend({
  folderId: ResourceShortIdSchema.optional(),
  status: z.enum(["needs_action", "waiting", "done"]).optional(),
  view: conversationViewSchema.optional(),
  includeDone: includeDoneQuerySchema,
});
const mailFocusQuerySchema = cursorQuerySchema.extend({
  view: mailFocusViewSchema.default("mine"),
  /** The overview hides at most as many mailboxes as it lists. */
  excludeMailboxIds: z
    .string()
    .max(1_400)
    .default("")
    .transform((value) => value.split(",").filter(Boolean))
    .pipe(z.array(ResourceShortIdSchema).max(MAX_MAILBOX_PREFERENCES))
    .describe("Comma-separated mailbox IDs whose conversations leave the list and view counts, such as mailboxes hidden in the overview"),
});
const collaboratorQuerySchema = z.object({
  self: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
  search: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const activityQuerySchema = cursorQuerySchema.extend({
  conversationId: ResourceShortIdSchema.optional(),
  kind: z
    .string()
    .max(200)
    .optional()
    .transform((value) => (value ? [...new Set(value.split(",").filter(Boolean))] : undefined))
    .pipe(z.array(mailActivityKindSchema).optional())
    .describe(
      "Comma-separated event kinds of the mailbox's event feed: assignment, sent, draft, status (done or reopened), comment, automation. Without it, every recorded action is listed.",
    ),
  actor: z.string().uuid().optional().describe("Only events this principal caused"),
  mine: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true")
    .describe(
      "Only events that concern the caller: their own, ones that assign or unassign them, and ones on conversations assigned to them",
    ),
});
const workspaceRouteQuerySchema = z.object({
  includeSummaries,
  href: z.string().trim().min(1).max(MAX_MAIL_WORKSPACE_HREF_LENGTH),
  listMode: z.enum(["conversations", "messages"]).default("conversations"),
  /** "keep": the browser already holds the drag's people for this mailbox; the answer then leaves them out (null). */
  dropAssignees: z.enum(["load", "keep"]).default("load"),
  /**
   * "load": the mails per day, for the v2 reader when the switch opens no mail; otherwise the answer leaves them out.
   */
  receivedPerDay: z.enum(["load", "keep"]).default("keep"),
});
const workspaceCountsQuerySchema = z.object({ href: z.string().trim().min(1).max(MAX_MAIL_WORKSPACE_HREF_LENGTH) });
const attachmentQuerySchema = z.object({
  inline: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  length: z.coerce
    .number()
    .int()
    .min(1)
    .max(4 * 1024 * 1024)
    .optional(),
});
const messageSourceQuerySchema = z.object({
  offset: z.coerce.number().int().nonnegative().optional(),
  length: z.coerce
    .number()
    .int()
    .min(1)
    .max(4 * 1024 * 1024)
    .optional(),
});
const updateMailboxSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    description: z.string().trim().max(2_000).nullable().optional(),
    syncEnabled: z.boolean().optional(),
    searchBackend: searchBackendSchema.optional(),
    composeSafety: composeSafetyConfigSchema.optional(),
    /** How new drafts are edited: one person at a time, or together. Existing drafts keep their mode. */
    draftEditMode: draftEditModeSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, "At least one field is required");
const calendarDestinationInputSchema = z.object({ spaceId: ResourceShortIdSchema.nullable() }).strict();
const calendarDestinationsResponseSchema = z.object({
  selectedSpaceId: ResourceShortIdSchema.nullable(),
  items: spacesMailDestinationsSchema,
});
const calendarImportInputSchema = z.object({ spaceId: ResourceShortIdSchema.optional() }).strict();
const calendarEventsQuerySchema = z.object({ spaceId: ResourceShortIdSchema, query: z.string().trim().max(500).optional() }).strict();
const createCalendarEventInputSchema = z
  .object({
    spaceId: ResourceShortIdSchema,
    title: z.string().trim().min(1).max(200),
    location: z.string().trim().max(500).optional(),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine((value) => new Date(value.endsAt) > new Date(value.startsAt), {
    message: "End time must be after start time",
    path: ["endsAt"],
  });
const attachCalendarEventInputSchema = z.object({ itemId: ResourceShortIdSchema, idempotencyKey: z.uuid() }).strict();
const calendarResponseInputSchema = z
  .object({
    participationStatus: calendarParticipationStatusSchema,
    idempotencyKey: z.string().uuid(),
    spaceId: ResourceShortIdSchema.optional(),
  })
  .strict();
const attachBindingSchema = z.object({ connectionId: z.string().uuid() });
const verifyIdentitySchema = z.object({
  bindingId: z.string().uuid(),
  verificationRecipient: z.string().email().max(320),
  savesSentAutomatically: z.boolean(),
});
const updateDraftSchema = z.object({
  expectedRevision: z.number().int().positive(),
  draft: draftEditableContentInputSchema,
});
const roleParamSchema = z.object({
  mailboxId: ResourceShortIdSchema,
  role: configurableFolderRoleSchema,
});
const folderRoleInputSchema = z.object({ folderId: ResourceShortIdSchema });
const draftRevisionSchema = z.object({
  expectedRevision: z.coerce.number().int().positive(),
});
const draftRecoveryRestoreSchema = draftRevisionSchema.extend({
  leaseToken: z.string().uuid().optional(),
  asNew: z.boolean().optional(),
});
const attachmentUploadQuerySchema = draftRevisionSchema.extend({
  filename: z.string().trim().min(1).max(255),
});
const attachmentChunkQuerySchema = z.object({
  offset: z.coerce.number().int().nonnegative(),
});
const conversationKeepResponseSchema = z.object({
  canLift: z.boolean(),
  conversationId: ResourceShortIdSchema,
  keptAt: z.string().datetime(),
  keptBy: z.object({
    kind: z.enum(["user", "service_account", "workflow", "system"]),
    id: z.string().uuid().nullable(),
    displayName: z.string(),
    avatarHash: z.string().nullable(),
  }),
});
const conversationKeepReleaseResponseSchema = z.object({ conversationId: ResourceShortIdSchema, released: z.boolean() });
const releaseKeepBodySchema = z
  .object({ reason: z.string().trim().max(500).optional() })
  .optional()
  .default({});
const keptConversationSummarySchema = z.object({
  mailboxId: ResourceShortIdSchema,
  mailboxName: z.string(),
  mailboxDeleted: z.boolean(),
  conversationId: ResourceShortIdSchema,
  subject: z.string().nullable(),
  sender: z.object({ name: z.string().nullable(), address: z.string() }).nullable(),
  lastMessageAt: z.string().nullable(),
  messageCount: z.number(),
  keptAt: z.string(),
  keptBy: conversationKeepResponseSchema.shape.keptBy.omit({ avatarHash: true }),
});
const keptConversationDetailSchema = z.object({
  document: KeptConversationExportSchema,
  messageCount: z.number().int().nonnegative(),
  messagesTruncated: z.boolean().describe("Only the newest 50 messages are shown; download JSON for the full conversation."),
  history: z.array(
    z.object({
      action: z.string(),
      outcome: z.enum(["allowed", "denied", "failed"]),
      at: z.string(),
      actor: z.object({ label: z.string() }),
      reason: z.string().nullable(),
    }),
  ),
});
const keptConversationListQuerySchema = z.object({
  q: z.string().max(500).optional(),
  cursor: z.string().max(1000).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const keptExportBodySchema = z.object({
  items: z
    .array(z.object({ mailboxId: ResourceShortIdSchema, conversationId: ResourceShortIdSchema }))
    .min(1)
    .max(50),
});
const acquireDraftLeaseSchema = z
  .object({
    takeover: z.boolean().default(false),
    /** One editor instance; a repeated acquire with the same id returns that instance's own lease. */
    editorId: z.string().uuid().optional(),
  })
  .strict();
const notificationTargetParamSchema = z.object({
  mailboxId: ResourceShortIdSchema,
  kind: z.literal("reminder"),
  sourceId: ResourceShortIdSchema,
});
const providerDiscoveryQuerySchema = z.object({
  email: z.string().email().max(320),
});

const parseWorkspaceRouteUrl = (publicMailboxId: string, href: string): URL | null => {
  try {
    const base = new URL("https://cloud.invalid");
    const url = new URL(href, base);
    return url.origin === base.origin && url.pathname === `/app/mail/${publicMailboxId}` ? url : null;
  } catch {
    return null;
  }
};

const attachmentContentDisposition = (value: string | null, inline: boolean): string => {
  const filename = [...(value?.normalize("NFC") || "attachment")].slice(0, 255).join("");
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, "_") || "attachment";
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${inline ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
};

const safeAttachmentContentType = (value: string): string =>
  /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(baseAttachmentContentType(value))
    ? baseAttachmentContentType(value)
    : "application/octet-stream";

const integrationRequest = (c: Context<MailApiContext>) => ({
  cookie: c.req.header("Cookie"),
  authorization: c.req.header("Authorization"),
  requestId: c.req.header("X-Request-Id") ?? requestContext(c).requestId,
  traceparent: c.req.header("traceparent"),
  tracestate: c.req.header("tracestate"),
  signal: c.req.raw.signal,
});

const respondMailboxes = <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) => respondPublic(c, result, "mailboxes");
const respondAppDependency = <T>(
  c: Context<MailApiContext>,
  result: Result<T> | { ok: false; code: string; message: string; status: 503 },
) => {
  if (result.ok || !("message" in result)) return respondPublic(c, result);
  const error = localizeMailError({ code: result.code, message: result.message, status: result.status }, getLocale(c));
  return respond(c, { ok: false, error: error.message, code: error.code, status: error.status });
};
const respondFolders = async <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) =>
  respondPublic(c, await projectRootRelation(await result, "parentId", "folders"), "folders");
const respondConversations = <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) =>
  respondPublic(c, result, "conversations");
const respondFocus = async <T extends { items: Array<{ id: string; mailboxId: string }>; mailboxCounts: Array<{ mailboxId: string }> }>(
  c: Context<MailApiContext>,
  result: Result<T> | Promise<Result<T>>,
) => {
  const resolved = await result;
  if (!resolved.ok) return respondPublic(c, resolved);
  const paths = resolved.data.items.flatMap((_item, index) => [
    { path: ["items", String(index), "id"], table: "conversations" as const },
    { path: ["items", String(index), "mailboxId"], table: "mailboxes" as const },
    { path: ["items", String(index), "sourceFolderId"], table: "folders" as const },
  ]);
  resolved.data.mailboxCounts.forEach((_counts, index) => {
    paths.push({ path: ["mailboxCounts", String(index), "mailboxId"], table: "mailboxes" as const });
  });
  return respondPublic(c, await projectResourcePaths(resolved, paths));
};
const respondMessages = async <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) => {
  const resolved = await result;
  if (!resolved.ok) return respondPublic(c, resolved);
  const data = resolved.data as unknown;
  const items = Array.isArray(data)
    ? data
    : data && typeof data === "object" && "items" in data && Array.isArray(data.items)
      ? data.items
      : [data];
  const deliveryPaths = items.flatMap((item, index) => {
    if (!item || typeof item !== "object" || !("delivery" in item) || !item.delivery) return [];
    const prefix = Array.isArray(data)
      ? [String(index)]
      : data && typeof data === "object" && "items" in data
        ? ["items", String(index)]
        : [];
    return [{ path: [...prefix, "delivery", "submissionId"], table: "deliveries" as const }];
  });
  const attachmentMatchPaths = items.flatMap((item, index) => {
    if (!item || typeof item !== "object" || !("attachmentMatch" in item) || !item.attachmentMatch) return [];
    const prefix = Array.isArray(data)
      ? [String(index)]
      : data && typeof data === "object" && "items" in data
        ? ["items", String(index)]
        : [];
    return [
      { path: [...prefix, "attachmentMatch", "attachmentId"], table: "attachments" as const },
      { path: [...prefix, "attachmentMatch", "messageId"], table: "messages" as const },
    ];
  });
  return respondPublic(c, await projectResourcePaths(resolved, [...deliveryPaths, ...attachmentMatchPaths]), "messages");
};
const respondComments = <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) => respondPublic(c, result, "comments");
const respondReminders = <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) => respondPublic(c, result, "reminders");
const respondSavedViews = <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) => respondPublic(c, result, "savedViews");
const respondComposeTemplates = <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) =>
  respondPublic(c, result, "composeTemplates");
const respondSenderIdentities = <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) =>
  respondPublic(c, result, "senderIdentities");
const respondDrafts = async <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) => {
  const resolved = await result;
  if (resolved.ok || resolved.error.status !== 409) return respondPublic(c, resolved, "drafts");
  // A refused write names the draft's current revision (and an occupied reply box its draft and intent)
  // so a client can reread, update or switch the mode without guessing.
  const error = resolved.error;
  const details = {
    ...(error.code === "DRAFT_REPLY_BOX_OCCUPIED" && "draftId" in error ? { draftId: String(error.draftId) } : {}),
    ...("revision" in error && typeof error.revision === "number" ? { revision: error.revision } : {}),
    ...(error.code === "DRAFT_MOVE_NOT_ALLOWED" && "reason" in error && typeof error.reason === "string" ? { reason: error.reason } : {}),
    ...(error.code === "DRAFT_REPLY_BOX_OCCUPIED" && "intent" in error && typeof error.intent === "string" ? { intent: error.intent } : {}),
    ...(error.code === "DRAFT_REPLY_BOX_OCCUPIED" && "nextStep" in error && typeof error.nextStep === "string"
      ? { nextStep: error.nextStep }
      : {}),
  };
  if (Object.keys(details).length === 0) return respondPublic(c, resolved, "drafts");
  return respond(
    c,
    { ok: false, error: localizeMailError(error, getLocale(c)).message, status: 409, code: error.code },
    { errorDetails: details },
  );
};
const respondDeliveries = <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) => respondPublic(c, result, "deliveries");
const projectAttachmentLinks = async <T extends AttachmentLink | { link: AttachmentLink } | AttachmentLinkPage>(
  result: Result<T> | Promise<Result<T>>,
): Promise<Result<T>> => {
  const resolved = await result;
  if (!resolved.ok) return resolved;
  const pathsFor = (link: AttachmentLink, item: string[]) => {
    return [
      { path: [...item, "mailboxId"], table: "mailboxes" as const },
      { path: [...item, "sourceId"], table: link.sourceKind === "message" ? ("messages" as const) : ("drafts" as const) },
    ];
  };
  const paths =
    "items" in resolved.data
      ? resolved.data.items.flatMap((link, index) => pathsFor(link, ["items", String(index)]))
      : "link" in resolved.data
        ? pathsFor(resolved.data.link, ["link"])
        : pathsFor(resolved.data, []);
  return projectResourcePaths(resolved, paths);
};
const projectCommands = async <T extends MailCommand | MailCommand[]>(result: Result<T> | Promise<Result<T>>): Promise<Result<T>> => {
  const resolved = await result;
  if (!resolved.ok) return resolved;
  const commands = Array.isArray(resolved.data) ? resolved.data : [resolved.data];
  const paths = commands.flatMap((command, index) => {
    if (!["set_flags", "change_message_state", "move", "copy", "delete"].includes(command.kind)) return [];
    const prefix = Array.isArray(resolved.data) ? [String(index)] : [];
    return [{ path: [...prefix, "target", "messageId"], table: "messages" as const }];
  });
  return projectResourcePaths(resolved, paths);
};
const respondCommands = async <T extends MailCommand | MailCommand[]>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) =>
  respondPublic(c, await projectCommands(result));
const internalCommandInput = async (c: Context<MailApiContext>, input: MailCommandInput): Promise<MailCommandInput> => {
  const resolved = await internalInput(c, input);
  switch (resolved.kind) {
    case "set_flags":
    case "change_message_state":
    case "move":
    case "copy":
    case "delete": {
      const messageId = await internalMailboxResourceId(c, "messages", resolved.messageId);
      return { ...resolved, messageId };
    }
    default:
      return resolved;
  }
};
const respondMessageSource = async <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) =>
  respondPublic(c, await projectRootRelation(await result, "messageId", "messages"));
const respondMergedConversations = async <T extends { removedConversationId: string }>(
  c: Context<MailApiContext>,
  result: Result<T> | Promise<Result<T>>,
  removedConversationId: string,
) => {
  const projected = await projectResourcePaths(await result, [{ path: ["target", "id"], table: "conversations" }]);
  return respondPublic(c, projected.ok ? ok({ ...projected.data, removedConversationId }) : projected);
};
const respondSplitConversations = async <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) =>
  respondPublic(
    c,
    await projectResourcePaths(await result, [
      { path: ["source", "id"], table: "conversations" },
      { path: ["created", "id"], table: "conversations" },
    ]),
  );
const respondReassignedMessage = async <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) =>
  respondPublic(
    c,
    await projectResourcePaths(await result, [
      { path: ["source", "id"], table: "conversations" },
      { path: ["target", "id"], table: "conversations" },
      { path: ["messageId"], table: "messages" },
    ]),
  );

export const aggregateResourcePaths = (data: unknown) => {
  const paths: Array<{ path: string[]; table: Parameters<typeof projectResourcePaths>[1][number]["table"] }> = [];
  const at = (path: readonly string[]): unknown => {
    let value = data;
    for (const segment of path)
      value = Array.isArray(value)
        ? value[Number(segment)]
        : value && typeof value === "object"
          ? (value as Record<string, unknown>)[segment]
          : undefined;
    return value;
  };
  const one = (path: string[], table: (typeof paths)[number]["table"]) => {
    const value = at(path);
    if (value && typeof value === "object" && "id" in value) paths.push({ path: [...path, "id"], table });
  };
  const many = (path: string[], table: (typeof paths)[number]["table"]) => {
    const values = at(path);
    if (!Array.isArray(values)) return;
    values.forEach((_value, index) => one([...path, String(index)], table));
  };
  // Folder parents must share the public ID space of folder IDs, otherwise every parent lookup misses and the tree flattens.
  const folders = (path: string[]) => {
    many(path, "folders");
    const values = at(path);
    if (!Array.isArray(values)) return;
    values.forEach((_value, index) => {
      if (typeof at([...path, String(index), "parentId"]) === "string")
        paths.push({ path: [...path, String(index), "parentId"], table: "folders" });
    });
  };

  one(["mailbox"], "mailboxes");
  for (const [field, table] of [
    ["savedViewId", "savedViews"],
    ["folderId", "folders"],
    ["conversationId", "conversations"],
    ["selectedConversationId", "conversations"],
    ["selectedMessageId", "messages"],
  ] as const) {
    if (typeof at([field]) === "string") paths.push({ path: [field], table });
  }
  folders(["folders"]);
  many(["identities"], "senderIdentities");
  many(["savedViews"], "savedViews");
  many(["scheduledPage", "items"], "deliveries");
  many(["draftsPage", "items"], "drafts");
  const draftItems = at(["draftsPage", "items"]);
  if (Array.isArray(draftItems)) {
    draftItems.forEach((_item, index) => {
      if (typeof at(["draftsPage", "items", String(index), "conversationId"]) === "string")
        paths.push({ path: ["draftsPage", "items", String(index), "conversationId"], table: "conversations" });
    });
  }
  many(["detailMessages"], "messages");
  many(["conversationDrafts"], "drafts");
  many(["localTags"], "tags");
  many(["conversationLocalTags", "tags"], "tags");
  many(["comments"], "comments");
  one(["reminder"], "reminders");
  if (typeof at(["keep", "conversationId"]) === "string") paths.push({ path: ["keep", "conversationId"], table: "conversations" });
  many(["organization", "savedViews"], "savedViews");
  many(["organization", "localTags"], "tags");
  many(["compose", "templates"], "composeTemplates");
  many(["compose", "identities"], "senderIdentities");
  folders(["admin", "folders"]);
  many(["admin", "identities"], "senderIdentities");

  const listItems = at(["listItems"]);
  if (Array.isArray(listItems)) {
    listItems.forEach((item, index) => {
      if (!item || typeof item !== "object") return;
      paths.push({
        path: ["listItems", String(index), "id"],
        table: "selectionKind" in item && item.selectionKind === "conversation" ? "conversations" : "messages",
      });
      if ("attachmentMatch" in item && item.attachmentMatch) {
        paths.push(
          { path: ["listItems", String(index), "attachmentMatch", "attachmentId"], table: "attachments" },
          { path: ["listItems", String(index), "attachmentMatch", "messageId"], table: "messages" },
        );
      }
      const images = at(["listItems", String(index), "imageAttachments"]);
      if (Array.isArray(images))
        images.forEach((_image, child) => {
          paths.push(
            { path: ["listItems", String(index), "imageAttachments", String(child), "messageId"], table: "messages" },
            { path: ["listItems", String(index), "imageAttachments", String(child), "attachmentId"], table: "attachments" },
          );
        });
      many(["listItems", String(index), "localTags"], "tags");
    });
  }
  const detailMessages = at(["detailMessages"]);
  if (Array.isArray(detailMessages)) {
    detailMessages.forEach((_message, index) => {
      many(["detailMessages", String(index), "attachments"], "attachments");
      const submissionId = at(["detailMessages", String(index), "delivery", "submissionId"]);
      if (typeof submissionId === "string") {
        paths.push({ path: ["detailMessages", String(index), "delivery", "submissionId"], table: "deliveries" });
      }
    });
  }
  return paths;
};

const respondAggregate = async <T>(c: Context<MailApiContext>, result: Result<T> | Promise<Result<T>>) => {
  const resolved = await result;
  return respondPublic(c, resolved.ok ? await projectResourcePaths(resolved, aggregateResourcePaths(resolved.data)) : resolved);
};

const readBoundedBody = async (body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Result<Uint8Array>> => {
  if (!body) return fail(err.badInput("Request body is required"));
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("body-too-large");
        return fail(mailLimitFailure("requestBody", maxBytes));
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, data: bytes };
};

const attachmentDownloadResponse = async (
  c: Context<MailApiContext>,
  result: Result<AttachmentDownload>,
  query: z.infer<typeof attachmentQuerySchema>,
  assertCurrentAccess?: (blobId: string, last: boolean) => Promise<void>,
) => {
  if (!result.ok) return respondPublic(c, result);
  const rangeHeader = c.req.header("range");
  const hasQueryRange = query.offset !== undefined || query.length !== undefined;
  if (rangeHeader && hasQueryRange)
    return respondPublic(c, fail(err.badInput("Use either the Range header or offset and length query parameters")));
  const { blobId, total, chunkSize, chunkCount, contentHash, contentType, filename } = result.data;
  const responseType = safeAttachmentContentType(contentType).toLowerCase();
  const previewKind = attachmentPreviewKind(responseType, total);
  if (query.inline === true && !previewKind) {
    return respondPublic(c, fail(err.badInput("This attachment type or size cannot be previewed safely")));
  }
  const inline = query.inline === true;
  if (inline) {
    const prefix = await messages.readAttachmentPrefix(blobId);
    if (!attachmentPreviewSignatureMatches(responseType, prefix)) {
      return respondPublic(c, fail(err.badInput("The attachment content does not match its declared preview type")));
    }
  }
  const requestedRange =
    rangeHeader ?? (hasQueryRange ? `bytes=${query.offset ?? 0}-${(query.offset ?? 0) + (query.length ?? 1024 * 1024) - 1}` : null);
  const range = resolveByteRange(requestedRange, total);
  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: {
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes */${total}`,
        "Cache-Control": "private, no-store",
      },
    });
  }
  const selectedRange = range ?? { start: 0, endExclusive: total };
  const partial = range !== null;
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Content-Length": String(selectedRange.endExclusive - selectedRange.start),
    "Content-Type": responseType,
    "Content-Disposition": attachmentContentDisposition(filename, inline),
    ETag: `"${contentHash}"`,
    "Cache-Control": "private, no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
  });
  if (inline) headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  if (partial) headers.set("Content-Range", `bytes ${selectedRange.start}-${selectedRange.endExclusive - 1}/${total}`);
  return new Response(
    messages.createAttachmentStream({
      blobId,
      chunkSize,
      chunkCount,
      start: selectedRange.start,
      endExclusive: selectedRange.endExclusive,
      assertCurrentAccess: assertCurrentAccess ? (last) => assertCurrentAccess(blobId, last) : undefined,
    }),
    { status: partial ? 206 : 200, headers },
  );
};

/**
 * A thumbnail reads its source, up to the 25 MiB preview cap, into memory before an image worker fits it. As many run
 * at once as there are workers, and a bounded number wait; beyond that the list shows its placeholder.
 */
const THUMBNAIL_SLOTS = 2;
const THUMBNAIL_QUEUE = 64;
let thumbnailsRunning = 0;
const thumbnailQueue: (() => void)[] = [];
const acquireThumbnailSlot = (signal: AbortSignal): Promise<"acquired" | "busy" | "aborted"> => {
  if (signal.aborted) return Promise.resolve("aborted");
  if (thumbnailsRunning < THUMBNAIL_SLOTS) {
    thumbnailsRunning++;
    return Promise.resolve("acquired");
  }
  if (thumbnailQueue.length >= THUMBNAIL_QUEUE) return Promise.resolve("busy");
  return new Promise((resolve) => {
    const start = () => {
      signal.removeEventListener("abort", abort);
      resolve("acquired");
    };
    const abort = () => {
      thumbnailQueue.splice(thumbnailQueue.indexOf(start), 1);
      resolve("aborted");
    };
    thumbnailQueue.push(start);
    signal.addEventListener("abort", abort, { once: true });
  });
};
/** Reading the source from the database may take this long before the thumbnail gives up and frees its slot. */
const THUMBNAIL_READ_DEADLINE_MS = 10_000;
const untilAborted = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
const releaseThumbnailSlot = () => {
  const next = thumbnailQueue.shift();
  if (next) next();
  else thumbnailsRunning--;
};

export const attachmentThumbnailResponse = async (
  c: Context<MailApiContext>,
  result: Result<AttachmentDownload>,
  assertCurrentAccess: (blobId: string, last: boolean) => Promise<void>,
) => {
  if (!result.ok) return respondPublic(c, result);
  const attachment = result.data;
  if (attachmentPreviewKind(attachment.contentType, attachment.total) !== "image") {
    return respondPublic(c, fail(err.notFound("Attachment")));
  }
  // The browser asks again every time, so a revoked access is never served from its cache; an unchanged image only
  // answers 304 after the access check above and costs no worker.
  const etag = `"thumbnail-v1-${attachment.contentHash}"`;
  const cacheHeaders = { ETag: etag, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" };
  if (
    c.req
      .header("if-none-match")
      ?.split(",")
      .some((tag) => tag.trim() === etag)
  ) {
    return new Response(null, { status: 304, headers: cacheHeaders });
  }
  setRequestTimeout(c, 30);
  const slot = await acquireThumbnailSlot(c.req.raw.signal);
  if (slot !== "acquired") {
    setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
    c.header("Retry-After", "5");
    return respond(c, { ok: false, error: "Thumbnails are busy; try again shortly", code: "THUMBNAILS_BUSY", status: 503 });
  }
  // A disconnect or a stalled database read gives the slot back; the read itself ends on its own.
  const reading = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(THUMBNAIL_READ_DEADLINE_MS)]);
  let source: ReadableStream<Uint8Array> | undefined;
  try {
    const prefix = await untilAborted(messages.readAttachmentPrefix(attachment.blobId), reading);
    if (!attachmentPreviewSignatureMatches(attachment.contentType, prefix)) {
      return respondPublic(c, fail(err.badInput("The attachment content does not match its declared preview type")));
    }
    source = messages.createAttachmentStream({
      ...attachment,
      start: 0,
      endExclusive: attachment.total,
      assertCurrentAccess: async (last) => {
        reading.throwIfAborted();
        await assertCurrentAccess(attachment.blobId, last);
      },
    });
    const bytes = await untilAborted(readBoundedBody(source, attachment.total), reading);
    if (!bytes.ok || bytes.data.byteLength !== attachment.total) {
      return respondPublic(c, fail(err.internal("Attachment could not be read")));
    }
    const prepared = await preparePdfImage(
      {
        data: bytes.data,
        boxes: [{ width: 96, height: 96 }],
        maxBytes: 48 * 1024,
      },
      { signal: c.req.raw.signal, timeoutMs: 15000 },
    );
    if (!prepared.ok) {
      return respondPublic(c, fail(err.badInput("Attachment thumbnail could not be prepared")));
    }
    const variant = prepared.variants[0];
    if (!variant) return respondPublic(c, fail(err.badInput("Attachment thumbnail exceeds the size limit")));
    await assertCurrentAccess(attachment.blobId, true);
    return new Response(variant.data, {
      headers: { ...cacheHeaders, "Content-Type": variant.type, "Content-Disposition": "inline" },
    });
  } catch {
    if (reading.aborted) void source?.cancel().catch(() => undefined);
    return respondPublic(c, fail(err.internal("Attachment thumbnail could not be prepared")));
  } finally {
    releaseThumbnailSlot();
    setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
  }
};

const resolveFolderParam = resolveMailboxResourceParam("folders", "folderId", "Folder");
const resolveConversationParam = resolveMailboxResourceParam("conversations", "conversationId", "Conversation");
const resolveMessageParam = resolveMailboxResourceParam("messages", "messageId", "Message");
const resolveReceivedAttachmentParam = resolveMailboxResourceParam("attachments", "attachmentId", "Attachment");
const resolveDraftParam = resolveMailboxResourceParam("drafts", "draftId", "Draft");
// A move's repeat finds the draft in its target already, so the move route resolves the draft itself.
const resolveNestedDraftParam = async (c: Context<MailApiContext>, next: Next) =>
  c.req.path.endsWith("/move") ? next() : resolveDraftParam(c, next);
const resolveDraftAttachmentParam = resolveMailboxResourceParam("draftAttachments", "attachmentId", "Attachment");
const resolveSenderIdentityParam = resolveMailboxResourceParam("senderIdentities", "senderIdentityId", "Sender identity");
// `default/setup` is a fixed route below the same prefix; `default` is never a sender identity ID.
const resolveNestedSenderIdentityParam = async (c: Context<MailApiContext>, next: Next) =>
  c.req.param("senderIdentityId") === "default" ? next() : resolveSenderIdentityParam(c, next);
const resolveCommentParam = resolveMailboxResourceParam("comments", "commentId", "Comment");
const resolveSavedViewParam = resolveMailboxResourceParam("savedViews", "viewId", "Saved view");
const resolveComposeTemplateParam = resolveMailboxResourceParam("composeTemplates", "templateId", "Compose template");
const resolveScheduledSendParam = resolveMailboxResourceParam("deliveries", "scheduledSendId", "Scheduled send");

const draftDocumentAccountParameters = [
  {
    in: "query" as const,
    name: DRAFT_DOCUMENT_EXPECTED_USER_QUERY,
    required: false,
    schema: { type: "string" as const, format: "uuid" },
    description: "Required for browser session requests; must match the authenticated user. Optional for other credentials.",
  },
];

const conversationPresencePath = "/mailboxes/:mailboxId/conversations/:conversationId/presence";

const mailOperationsApi = new Hono<MailApiContext>()
  .use("/mailboxes/:mailboxId/drafts/:draftId/document", requireDraftDocumentAccount)
  .use("/mailboxes/:mailboxId/drafts/:draftId/document/*", requireDraftDocumentAccount)
  .use("/mailboxes/:mailboxId", resolveMailboxParam)
  .use("/mailboxes/:mailboxId/*", resolveMailboxParam)
  .use("/mailboxes/:mailboxId/folders/:folderId", resolveFolderParam)
  .use("/mailboxes/:mailboxId/folders/:folderId/*", resolveFolderParam)
  .use("/mailboxes/:mailboxId/conversations/:conversationId", resolveConversationParam)
  .use("/mailboxes/:mailboxId/conversations/:conversationId/*", resolveConversationParam)
  .use("/mailboxes/:mailboxId/workspace-detail/:conversationId", resolveConversationParam)
  .use("/mailboxes/:mailboxId/messages/:messageId", resolveMessageParam)
  .use("/mailboxes/:mailboxId/messages/:messageId/*", resolveMessageParam)
  .use("/mailboxes/:mailboxId/messages/:messageId/attachments/:attachmentId", resolveReceivedAttachmentParam)
  .use("/mailboxes/:mailboxId/messages/:messageId/attachments/:attachmentId/*", resolveReceivedAttachmentParam)
  .use("/mailboxes/:mailboxId/drafts/:draftId", resolveDraftParam)
  .use("/mailboxes/:mailboxId/drafts/:draftId/*", resolveNestedDraftParam)
  .use("/mailboxes/:mailboxId/drafts/:draftId/attachments/:attachmentId", resolveDraftAttachmentParam)
  .use("/mailboxes/:mailboxId/drafts/:draftId/attachments/:attachmentId/*", resolveDraftAttachmentParam)
  .use("/mailboxes/:mailboxId/sender-identities/:senderIdentityId", resolveSenderIdentityParam)
  .use("/mailboxes/:mailboxId/sender-identities/:senderIdentityId/*", resolveNestedSenderIdentityParam)
  .use("/mailboxes/:mailboxId/conversations/:conversationId/comments/:commentId", resolveCommentParam)
  .use("/mailboxes/:mailboxId/conversations/:conversationId/comments/:commentId/*", resolveCommentParam)
  .use("/mailboxes/:mailboxId/notification-targets/reminder/:sourceId", resolveReminderNotificationSourceParam)
  .use("/mailboxes/:mailboxId/saved-views/:viewId", resolveSavedViewParam)
  .use("/mailboxes/:mailboxId/saved-views/:viewId/*", resolveSavedViewParam)
  .use("/mailboxes/:mailboxId/compose-templates/:templateId", resolveComposeTemplateParam)
  .use("/mailboxes/:mailboxId/compose-templates/:templateId/*", resolveComposeTemplateParam)
  .use("/mailboxes/:mailboxId/scheduled-sends/:scheduledSendId", resolveScheduledSendParam)
  .use("/mailboxes/:mailboxId/scheduled-sends/:scheduledSendId/*", resolveScheduledSendParam)
  .use(auth.requireRole("authenticated"))
  .get(
    "/overview/conversations",
    describeRoute({
      tags: ["Mail:Conversations"],
      summary: "List focused conversations across readable mailboxes",
      ...requiresAuth,
      responses: {
        200: jsonResponse(mailFocusPageSchema, "Cross-mailbox focus page"),
        400: jsonResponse(ErrorResponseSchema, "Invalid view or cursor"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    v("query", mailFocusQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      return respondFocus(
        c,
        focus.listFocusConversations({
          context: requestContext(c),
          view: query.view,
          cursor: query.cursor,
          limit: query.limit,
          excludedMailboxIds: await publicResources.resolveExistingPublicIds("mailboxes", query.excludeMailboxIds),
        }),
      );
    },
  )
  .get("/mailboxes/:mailboxId/provider-discovery", v("param", mailboxParamSchema), v("query", providerDiscoveryQuerySchema), async (c) => {
    const mailboxId = internalMailboxId(c);
    const allowed = await mailboxAccess.requireMailboxPermission(requestContext(c), mailboxId, "admin");
    if (!allowed.ok) return respondPublic(c, allowed);
    return respondPublic(
      c,
      ok(await discoverMailConfigurations((await internalInput(c, c.req.valid("query"))).email, { signal: c.req.raw.signal })),
    );
  })
  .get(
    "/mailboxes",
    describeRoute({
      tags: ["Mail:Mailboxes"],
      summary: "List readable mailboxes",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.array(mailboxSchema.extend({ permission: z.enum(["read", "write", "admin"]), receivingAddress: z.string().nullable() })),
          "Readable mailboxes and their access scope",
        ),
      },
    }),
    v("query", mailboxListQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      return respondMailboxes(c, mailboxes.listMailboxes(requestContext(c), query.limit, query.name, query.q));
    },
  )
  .get(
    "/sender-identities",
    describeRoute({
      tags: ["Mail:Compose"],
      summary: "List the senders of every mailbox with mailbox-wide write",
      description:
        "For the compose From picker: picking a sender of another mailbox moves a new-message draft there. Unverified senders " +
        "are included with their status. Ordered by mailbox name, then the default sender, then label; at most 200 mailboxes.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.object({ items: z.array(senderIdentitySchema.extend({ mailboxName: z.string() })) }), "Writable senders"),
      },
    }),
    async (c) => respondSenderIdentities(c, senderIdentities.listWritableSenderIdentities(requestContext(c))),
  )
  .post("/mailboxes", v("json", createMailboxInputSchema), async (c) =>
    respondMailboxes(c, mailboxes.createMailbox(requestContext(c), c.req.valid("json"))),
  )
  .get(
    "/mailboxes/:mailboxId",
    describeRoute({
      tags: ["Mail:Mailboxes"],
      summary: "Read a mailbox",
      ...requiresAuth,
      responses: {
        200: jsonResponse(mailboxSchema, "Mailbox and its access scope"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    v("param", mailboxParamSchema),
    async (c) => respondMailboxes(c, mailboxes.getMailbox(requestContext(c), internalMailboxId(c))),
  )
  .get("/mailboxes/:mailboxId/workspace-route", v("param", mailboxParamSchema), v("query", workspaceRouteQuerySchema), async (c) => {
    // Allow the bounded cold count fill to finish before the server's idle timeout.
    setRequestTimeout(c, 40);
    try {
      const mailboxId = internalMailboxId(c);
      const query = c.req.valid("query");
      const publicUrl = parseWorkspaceRouteUrl(c.req.valid("param").mailboxId, query.href);
      const request = publicUrl ? await resolveWorkspaceRequest(publicUrl, mailboxId) : null;
      if (!request) return respondPublic(c, fail(err.badInput("Workspace route must target this mailbox")));
      // A mailbox switched in place gets its Code entry like a page load, within the same short grace.
      const codeAttention = startMailboxCodeAttention(c, c.req.valid("param").mailboxId);
      const data = await loadMailboxPageData({
        context: requestContext(c),
        mailboxId,
        ...request,
        listMode: query.listMode,
        locale: getLocale(c),
        dropAssignees: query.dropAssignees,
        receivedPerDay: query.receivedPerDay,
        includeSummaries: query.includeSummaries,
        timeZone: getTimeZone(c),
      });
      return respondAggregate(
        c,
        data.ok ? { ...data, data: { ...data.data, codeAttention: await codeAttention.settle() } } : fail(err.notFound("Mailbox")),
      );
    } catch (error) {
      if (error instanceof CountRefreshBusy)
        return respond(c, { ok: false, error: error.message, status: 503, code: "MAIL_COUNTS_REFRESHING" });
      throw error;
    } finally {
      setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
    }
  })
  // The year of mail the v2 reader shows while none is open, when the page or the mailbox switch did not bring it (a
  // deep link opened a mail): one bounded aggregate, reused per reader and day.
  .get("/mailboxes/:mailboxId/received-per-day", v("param", mailboxParamSchema), async (c) => {
    const mailboxId = internalMailboxId(c);
    const access = await mailboxAccess.requireMailboxAccess(requestContext(c), mailboxId, "read");
    if (!access.ok) return respondPublic(c, access);
    return respondPublic(c, ok(await loadReceivedPerDay({ mailboxId, access: access.data, timeZone: getTimeZone(c) })));
  })
  .get("/mailboxes/:mailboxId/workspace-list", v("param", mailboxParamSchema), v("query", workspaceRouteQuerySchema), async (c) => {
    // A list's last page names the done conversations it leaves out from the cached counts; allow their bounded cold fill.
    setRequestTimeout(c, 40);
    try {
      const mailboxId = internalMailboxId(c);
      const query = c.req.valid("query");
      const publicUrl = parseWorkspaceRouteUrl(c.req.valid("param").mailboxId, query.href);
      publicUrl?.searchParams.delete("conversation");
      publicUrl?.searchParams.delete("message");
      const request = publicUrl ? await resolveWorkspaceRequest(publicUrl, mailboxId) : null;
      if (!request) return respondPublic(c, fail(err.badInput("Workspace route must target this mailbox")));
      const data = await loadMailboxListView({
        context: requestContext(c),
        mailboxId,
        ...request,
        listMode: query.listMode,
        locale: getLocale(c),
      });
      return respondAggregate(c, data.ok ? data : fail(err.notFound("Mailbox")));
    } finally {
      setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
    }
  })
  .get(
    "/mailboxes/:mailboxId/workspace-detail/:conversationId",
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        conversationId: ResourceShortIdSchema,
      }),
    ),
    v("query", z.object({ folder: ResourceShortIdSchema.optional(), includeSummaries })),
    async (c) => {
      const params = internalParams(c, c.req.valid("param"));
      const { folder } = c.req.valid("query");
      const preferredFolderId = folder ? await publicResources.resolveMailboxPublicId("folders", internalMailboxId(c), folder) : undefined;
      if (folder && !preferredFolderId) return respondPublic(c, fail(err.notFound("Folder")));
      const detail = await loadMailboxConversationDetail({
        context: requestContext(c),
        ...params,
        preferredFolderId,
        includeSummaries: c.req.valid("query").includeSummaries,
        locale: getLocale(c),
      });
      return respondAggregate(c, detail ? { ok: true, data: detail } : fail(err.notFound("Conversation")));
    },
  )
  .get(
    "/mailboxes/:mailboxId/recipient-suggestions",
    describeRoute({
      tags: ["Mail:Compose"],
      summary: "Suggest recipients this mailbox knows",
      description: `Requires mailbox-wide read access for users and service accounts; assigned-only access is refused. Excludes the mailbox's own sender identities, Junk and deleted messages. Searches the newest ${recipientSuggestions.MAIL_RECIPIENT_SUGGESTION_WINDOW.toLocaleString("en-US")} messages. Addresses the mailbox wrote to come first, then recency and frequency decide.`,
      ...requiresAuth,
      responses: {
        200: jsonResponse(mailRecipientSuggestionsSchema, "Recipient suggestions"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Mailbox not found"),
      },
    }),
    v("param", mailboxParamSchema),
    v("query", mailRecipientSuggestionsQuerySchema),
    async (c) =>
      respond(
        c,
        recipientSuggestions.listRecipientSuggestions({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param")),
          ...c.req.valid("query"),
        }),
      ),
  )
  .get(
    "/mailboxes/:mailboxId/conversations/:conversationId/context",
    describeRoute({
      tags: ["Mail:Context"],
      summary: "Get permission-scoped Contacts context",
      description: "Resolves current conversation participants through Contacts without storing foreign contact metadata.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(mailConversationContextSchema, "Conversation context"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Conversation not found"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("query", mailConversationContextQuerySchema),
    async (c) =>
      respondPublic(
        c,
        conversationContext.getConversationContext({
          context: requestContext(c),
          request: integrationRequest(c),
          contactDirectory: await requestContactDirectory(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
          query: await internalInput(c, c.req.valid("query")),
        }),
      ),
  )
  .get(
    "/mailboxes/:mailboxId/conversations/:conversationId/spaces/items",
    describeRoute({
      tags: ["Mail:Context"],
      summary: "Search writable Space items",
      ...requiresAuth,
      responses: {
        200: jsonResponse(spacesItemSearchDataSchema, "Space items"),
        503: jsonResponse(ErrorResponseSchema, "Spaces unavailable"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("query", mailConversationSpaceSearchQuerySchema),
    async (c) => {
      const result = await conversationContext.searchConversationSpaceItems({
        context: requestContext(c),
        request: integrationRequest(c),
        ...internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
        query: c.req.valid("query").query,
      });
      return respondAppDependency(c, result);
    },
  )
  .post(
    "/mailboxes/:mailboxId/conversations/:conversationId/spaces/link",
    describeRoute({
      tags: ["Mail:Context"],
      summary: "Link the conversation to a Space item",
      ...requiresAuth,
      responses: {
        200: jsonResponse(spacesItemResourceReferenceSchema, "Linked resource"),
        503: jsonResponse(ErrorResponseSchema, "Spaces unavailable"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", mailConversationSpaceLinkInputSchema),
    async (c) => {
      const result = await conversationContext.linkConversationSpaceItem({
        context: requestContext(c),
        request: integrationRequest(c),
        ...internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
        itemId: c.req.valid("json").itemId,
      });
      return respondAppDependency(c, result);
    },
  )
  .post(
    "/mailboxes/:mailboxId/conversations/:conversationId/spaces/unlink",
    describeRoute({
      tags: ["Mail:Context"],
      summary: "Unlink the conversation from a Space item",
      ...requiresAuth,
      responses: {
        200: jsonResponse(spacesItemReferenceRemoveDataSchema, "Unlinked resource"),
        503: jsonResponse(ErrorResponseSchema, "Spaces unavailable"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", mailConversationSpaceLinkInputSchema),
    async (c) => {
      const result = await conversationContext.unlinkConversationSpaceItem({
        context: requestContext(c),
        request: integrationRequest(c),
        ...internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
        itemId: c.req.valid("json").itemId,
      });
      return respondAppDependency(c, result);
    },
  )
  .get(
    "/mailboxes/:mailboxId/sender-conversations",
    describeRoute({
      tags: ["Mail:Context"],
      summary: "List earlier conversations from one sender",
      description:
        "Exact From-address matches in this mailbox, newest first. The preview and total both respect assigned-only access. Optionally exclude the open conversation.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(senderConversationsPageSchema, "Up to five conversations and the total number of visible matches"),
        400: jsonResponse(ErrorResponseSchema, "Invalid sender query"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Mailbox or excluded conversation not found"),
      },
    }),
    v("param", mailboxParamSchema),
    v("query", senderConversationsQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const mailboxId = internalMailboxId(c);
      const excluded = query.excludeConversationId
        ? await publicResources.resolveMailboxPublicId("conversations", mailboxId, query.excludeConversationId)
        : undefined;
      if (query.excludeConversationId && !excluded) return respond(c, fail(err.notFound("Conversation")));
      return respondConversations(
        c,
        conversationContext.listSenderConversations({
          context: requestContext(c),
          mailboxId,
          email: query.email,
          limit: query.limit,
          excludeConversationId: excluded ?? undefined,
        }),
      );
    },
  )
  .get(
    "/mailboxes/:mailboxId/conversations/:conversationId/related",
    describeRoute({
      tags: ["Mail:Context"],
      summary: "List related Mail conversations",
      description:
        "Returns a small explainable ranking from the current mailbox using shared external participants and normalized subjects.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(relatedConversationListSchema, "Related conversations"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Conversation not found"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("query", relatedConversationQuerySchema),
    async (c) =>
      respondConversations(
        c,
        conversationContext.listRelatedConversations({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
          limit: c.req.valid("query").limit,
        }),
      ),
  )
  .get(
    "/mailboxes/:mailboxId/conversations/:conversationId/contacts/:bookId/:contactId/history",
    describeRoute({
      tags: ["Mail:Context"],
      summary: "List related Mail for a currently readable participant contact",
      description: "Rechecks the Contact match and returns keyset-paginated conversations from the current mailbox only.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(relatedMailPageSchema, "Related conversations"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Contact or conversation not found"),
        503: jsonResponse(ErrorResponseSchema, "Contacts unavailable"),
      },
    }),
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        conversationId: ResourceShortIdSchema,
        // Provider-owned contact IDs, bounded like Cloud resource-reference IDs.
        bookId: CloudResourceRefSchema.shape.id,
        contactId: CloudResourceRefSchema.shape.id,
      }),
    ),
    v("query", relatedMailQuerySchema),
    async (c) => {
      const result = await conversationContext.listRelatedMail({
        context: requestContext(c),
        request: integrationRequest(c),
        contactDirectory: await requestContactDirectory(c),
        ...internalParams(c, c.req.valid("param")),
        ...(await internalInput(c, c.req.valid("query"))),
      });
      return respondAppDependency(c, result);
    },
  )
  .get("/mailboxes/:mailboxId/settings-context", v("param", mailboxParamSchema), async (c) =>
    respondAggregate(
      c,
      settingsContext.loadMailboxSettingsContext(
        requestContext(c),
        internalMailboxId(c),
        auth.getAuthority(c),
        integrationRequest(c),
        getLocale(c),
      ),
    ),
  )
  .get("/mailboxes/:mailboxId/details", v("param", mailboxParamSchema), async (c) =>
    respondPublic(c, mailboxDetails.getMailboxDetails(requestContext(c), internalMailboxId(c))),
  )
  .get(
    "/mailboxes/:mailboxId/calendar-destinations",
    describeRoute({
      tags: ["Mail:Calendar"],
      summary: "List writable Spaces calendar destinations",
      ...requiresAuth,
      responses: { 200: jsonResponse(calendarDestinationsResponseSchema, "Mailbox calendar destinations") },
    }),
    v("param", mailboxParamSchema),
    async (c) => {
      const mailboxId = internalMailboxId(c);
      const destinations = await calendarInvitations.listDestinations({
        context: requestContext(c),
        mailboxId,
        request: integrationRequest(c),
      });
      if (!destinations.ok) return respondPublic(c, destinations);
      return respondPublic(c, destinations);
    },
  )
  .put(
    "/mailboxes/:mailboxId/calendar-destination",
    describeRoute({
      tags: ["Mail:Calendar"],
      summary: "Set the mailbox's default Space",
      description: "Validates current write access before saving the optional default calendar destination.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(calendarDestinationsResponseSchema, "Updated calendar destination"),
        400: jsonResponse(ErrorResponseSchema, "Destination is unavailable"),
        403: jsonResponse(ErrorResponseSchema, "Mailbox admin required"),
      },
    }),
    v("param", mailboxParamSchema),
    v("json", calendarDestinationInputSchema),
    async (c) => {
      const mailboxId = internalMailboxId(c);
      const input = await internalInput(c, c.req.valid("json"));
      const updated = await calendarInvitations.setDefaultDestination({
        context: requestContext(c),
        mailboxId,
        spaceId: input.spaceId,
        request: integrationRequest(c),
      });
      return respondPublic(c, updated);
    },
  )
  .get(
    "/mailboxes/:mailboxId/calendar-events",
    describeRoute({
      tags: ["Mail:Calendar"],
      summary: "List writable Space events for the composer",
      ...requiresAuth,
      responses: {
        200: jsonResponse(calendarEventsSchema, "Calendar events"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    v("param", mailboxParamSchema),
    v("query", calendarEventsQuerySchema),
    async (c) => {
      const { mailboxId } = internalParams(c, c.req.valid("param"));
      const query = await internalInput(c, c.req.valid("query"));
      return respondPublic(
        c,
        calendarInvitations.listComposerEvents({
          context: requestContext(c),
          mailboxId,
          spaceId: query.spaceId,
          query: query.query,
          request: integrationRequest(c),
        }),
      );
    },
  )
  .post(
    "/mailboxes/:mailboxId/calendar-events",
    describeRoute({
      tags: ["Mail:Calendar"],
      summary: "Create a Space event for the current composer",
      ...requiresAuth,
      responses: {
        200: jsonResponse(calendarEventSchema, "Created calendar event"),
        400: jsonResponse(ErrorResponseSchema, "Invalid event"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    v("param", mailboxParamSchema),
    v("json", createCalendarEventInputSchema),
    async (c) => {
      const { mailboxId } = internalParams(c, c.req.valid("param"));
      return respondPublic(
        c,
        calendarInvitations.createComposerEvent({
          context: requestContext(c),
          mailboxId,
          ...c.req.valid("json"),
          request: integrationRequest(c),
        }),
      );
    },
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/calendar-invitation",
    describeRoute({
      tags: ["Mail:Calendar"],
      summary: "Attach an idempotent Space event invitation to a draft",
      description: "Derives organizer and visible attendees from the authorized Mail draft; Bcc recipients are never disclosed.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(draftSchema, "Draft with calendar invitation"),
        400: jsonResponse(ErrorResponseSchema, "Invitation cannot be attached"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        409: jsonResponse(ErrorResponseSchema, "Draft changed"),
      },
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", attachCalendarEventInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as { mailboxId: string; draftId: string };
      return respondDrafts(
        c,
        calendarInvitations.attachEventInvitation({
          context: requestContext(c),
          ...params,
          ...(await internalInput(c, c.req.valid("json"))),
          request: integrationRequest(c),
        }),
      );
    },
  )
  .get(
    "/mailboxes/:mailboxId/messages/:messageId/calendar-invitation",
    describeRoute({
      tags: ["Mail:Calendar"],
      summary: "Preview a message calendar invitation",
      ...requiresAuth,
      responses: {
        200: jsonResponse(calendarInvitationPreviewSchema, "Calendar invitation"),
        404: jsonResponse(ErrorResponseSchema, "No calendar invitation"),
      },
    }),
    v("param", mailboxAndIdParamSchema("messageId")),
    async (c) =>
      respondPublic(
        c,
        calendarInvitations.preview({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; messageId: string }),
          request: integrationRequest(c),
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/messages/:messageId/calendar-invitation/import",
    describeRoute({
      tags: ["Mail:Calendar"],
      summary: "Add or update an invitation in Spaces",
      ...requiresAuth,
      responses: { 200: jsonResponse(calendarInvitationImportResultSchema, "Imported event") },
    }),
    v("param", mailboxAndIdParamSchema("messageId")),
    v("json", calendarImportInputSchema),
    async (c) =>
      respondPublic(
        c,
        calendarInvitations.importToSpace({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; messageId: string }),
          ...(await internalInput(c, c.req.valid("json"))),
          request: integrationRequest(c),
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/messages/:messageId/calendar-invitation/respond",
    describeRoute({
      tags: ["Mail:Calendar"],
      summary: "Create a calendar response draft",
      description: "Creates a normal editable Mail draft with a standards-based iTIP REPLY attachment.",
      ...requiresAuth,
      responses: { 200: jsonResponse(draftSchema, "Calendar response draft") },
    }),
    v("param", mailboxAndIdParamSchema("messageId")),
    v("json", calendarResponseInputSchema),
    async (c) =>
      respondDrafts(
        c,
        calendarInvitations.createResponseDraft({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; messageId: string }),
          participationStatus: (await internalInput(c, c.req.valid("json"))).participationStatus,
          idempotencyKey: (await internalInput(c, c.req.valid("json"))).idempotencyKey,
          spaceId: (await internalInput(c, c.req.valid("json"))).spaceId,
          request: integrationRequest(c),
        }),
      ),
  )
  .get("/mailboxes/:mailboxId/health", v("param", mailboxParamSchema), async (c) =>
    respondPublic(c, health.getMailboxOperationalHealth(requestContext(c), internalMailboxId(c))),
  )
  .get(
    "/mailboxes/:mailboxId/sync-runs",
    describeRoute({
      tags: ["Mail:Mailboxes"],
      summary: "List recent sync runs",
      description:
        "Lists the mailbox's retained sync runs, newest first, with folder, state, and error code. Requires mailbox read access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(mailSyncRunPageSchema, "One page of sync runs"),
        400: jsonResponse(ErrorResponseSchema, "Invalid state, limit, or cursor"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    v("param", mailboxParamSchema),
    v("query", syncRunsQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      return respondPublic(
        c,
        health.listMailboxSyncRuns({
          context: requestContext(c),
          mailboxId: internalMailboxId(c),
          state: query.state,
          cursor: query.cursor,
          limit: query.limit,
        }),
      );
    },
  )
  .get("/mailboxes/:mailboxId/subscriptions", v("param", mailboxParamSchema), v("query", subscriptionQuerySchema), async (c) => {
    const params = internalParams(c, c.req.valid("param"));
    const query = await internalInput(c, c.req.valid("query"));
    return respondPublic(
      c,
      listSubscriptions.listSubscriptions({
        context: requestContext(c),
        mailboxId: params.mailboxId,
        cursor: query.cursor,
        limit: query.limit,
        focusedListKey: query.listKey,
      }),
    );
  })
  .post(
    "/mailboxes/:mailboxId/subscriptions/unsubscribe",
    v("param", mailboxParamSchema),
    v("json", unsubscribeMailingListInputSchema),
    async (c) =>
      respondPublic(
        c,
        listSubscriptions.requestUnsubscribe({
          signal: c.req.raw.signal,
          context: requestContext(c),
          mailboxId: internalMailboxId(c),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/subscriptions/disposition",
    v("param", mailboxParamSchema),
    v("json", mailingListDispositionInputSchema),
    async (c) =>
      respondPublic(
        c,
        listSubscriptions.applyMailingListDisposition({
          context: requestContext(c),
          mailboxId: internalMailboxId(c),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .get(
    "/mailboxes/:mailboxId/senders/preview",
    v("param", mailboxParamSchema),
    v("query", senderDisposition.senderPreviewQuerySchema),
    (c) =>
      respondPublic(
        c,
        senderDisposition.previewSenderMatches({
          context: requestContext(c),
          mailboxId: internalMailboxId(c),
          input: c.req.valid("query"),
        }),
      ),
  )
  .post("/mailboxes/:mailboxId/senders/disposition", v("param", mailboxParamSchema), v("json", senderDispositionInputSchema), async (c) =>
    respondPublic(
      c,
      senderDisposition.applySenderDisposition({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        input: await internalInput(c, c.req.valid("json")),
      }),
    ),
  )
  .get("/mailboxes/:mailboxId/operations", v("param", mailboxParamSchema), v("query", mailboxOperationsQuerySchema), async (c) =>
    respondPublic(
      c,
      operations.getMailboxOperations(requestContext(c), internalMailboxId(c), await internalInput(c, c.req.valid("query"))),
    ),
  )
  .patch("/mailboxes/:mailboxId", v("param", mailboxParamSchema), v("json", updateMailboxSchema), async (c) =>
    respondMailboxes(
      c,
      mailboxes.updateMailbox({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        ...(await internalInput(c, c.req.valid("json"))),
      }),
    ),
  )
  .delete("/mailboxes/:mailboxId", v("param", mailboxParamSchema), async (c) =>
    respondMailboxes(c, mailboxes.deleteMailbox(requestContext(c), internalMailboxId(c))),
  )
  .get("/mailboxes/:mailboxId/access", v("param", mailboxParamSchema), async (c) =>
    respondPublic(c, mailboxAccess.listMailboxAccess(requestContext(c), internalMailboxId(c))),
  )
  // Who has access, read-only, for everyone with mailbox-wide access of their own.
  .get("/mailboxes/:mailboxId/access/members", v("param", mailboxParamSchema), async (c) =>
    respondPublic(c, mailboxAccess.listMailboxAccessMembers(requestContext(c), internalMailboxId(c))),
  )
  .post("/mailboxes/:mailboxId/access", v("param", mailboxParamSchema), v("json", mailboxGrantAccessSchema), async (c) => {
    const input = await internalInput(c, c.req.valid("json"));
    if (input.permission === "none") return respondPublic(c, fail(err.badInput("Access permission cannot be none")));
    return respondPublic(
      c,
      mailboxAccess.grantMailboxAccess({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        principal: input.principal,
        permission: input.permission,
        scope: input.scope,
      }),
    );
  })
  .patch(
    "/mailboxes/:mailboxId/access/:accessId",
    v("param", mailboxAndIdParamSchema("accessId", z.uuid())),
    v("json", mailboxUpdateAccessSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        accessId: string;
      };
      const { permission, scope } = await internalInput(c, c.req.valid("json"));
      if (permission === "none") return respondPublic(c, fail(err.badInput("Use DELETE to revoke access")));
      return respondPublic(
        c,
        mailboxAccess.updateMailboxAccess({
          context: requestContext(c),
          ...params,
          permission,
          scope,
        }),
      );
    },
  )
  .delete("/mailboxes/:mailboxId/access/:accessId", v("param", mailboxAndIdParamSchema("accessId", z.uuid())), async (c) => {
    const params = internalParams(c, c.req.valid("param")) as {
      mailboxId: string;
      accessId: string;
    };
    return respondPublic(
      c,
      mailboxAccess.revokeMailboxAccess({
        context: requestContext(c),
        ...params,
      }),
    );
  })
  .get("/mailboxes/:mailboxId/connections", v("param", mailboxParamSchema), async (c) =>
    respondPublic(c, providerConnections.listProviderConnections(requestContext(c), internalMailboxId(c))),
  )
  .post("/mailboxes/:mailboxId/connections", v("param", mailboxParamSchema), v("json", providerConnectionInputSchema), async (c) =>
    respondPublic(
      c,
      providerConnections.createProviderConnection({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        input: await internalInput(c, c.req.valid("json")),
      }),
    ),
  )
  .put(
    "/mailboxes/:mailboxId/connections/:connectionId",
    v("param", mailboxAndIdParamSchema("connectionId", z.uuid())),
    v("json", providerConnectionInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        connectionId: string;
      };
      const current = await providerConnections.getProviderConnection(requestContext(c), params.connectionId);
      if (!current.ok) return respondPublic(c, current);
      if (current.data.mailboxId !== params.mailboxId) return respondPublic(c, fail(err.notFound("Provider connection")));
      return respondPublic(
        c,
        providerConnections.replaceProviderConnection({
          context: requestContext(c),
          connectionId: params.connectionId,
          input: await internalInput(c, c.req.valid("json")),
        }),
      );
    },
  )
  .delete("/mailboxes/:mailboxId/connections/:connectionId", v("param", mailboxAndIdParamSchema("connectionId", z.uuid())), async (c) => {
    const params = internalParams(c, c.req.valid("param")) as {
      mailboxId: string;
      connectionId: string;
    };
    const current = await providerConnections.getProviderConnection(requestContext(c), params.connectionId);
    if (!current.ok) return respondPublic(c, current);
    if (current.data.mailboxId !== params.mailboxId) return respondPublic(c, fail(err.notFound("Provider connection")));
    return respondPublic(c, providerConnections.revokeProviderConnection(requestContext(c), params.connectionId));
  })
  .post(
    "/mailboxes/:mailboxId/connections/:connectionId/limits/refresh",
    v("param", mailboxAndIdParamSchema("connectionId", z.uuid())),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        connectionId: string;
      };
      return respondPublic(
        c,
        providerConnections.refreshProviderConnectionLimits({
          context: requestContext(c),
          ...params,
        }),
      );
    },
  )
  .get("/mailboxes/:mailboxId/bindings", v("param", mailboxParamSchema), async (c) =>
    respondPublic(c, bindings.listProviderBindings(requestContext(c), internalMailboxId(c))),
  )
  .post("/mailboxes/:mailboxId/bindings", v("param", mailboxParamSchema), v("json", attachBindingSchema), async (c) =>
    respondPublic(
      c,
      bindings.attachProviderBinding({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        ...(await internalInput(c, c.req.valid("json"))),
      }),
    ),
  )
  .post("/mailboxes/:mailboxId/sync", v("param", mailboxParamSchema), async (c) => {
    const mailboxId = internalMailboxId(c);
    return respondCommands(
      c,
      commands.createMaintenanceCommand({
        context: requestContext(c),
        mailboxId,
        input: {
          kind: "sync_mailbox",
          idempotencyKey: c.req.header("idempotency-key")?.trim() || `manual-sync:${crypto.randomUUID()}`,
        },
      }),
    );
  })
  .get(
    "/mailboxes/:mailboxId/folders",
    describeRoute({
      tags: ["Mail:Folders"],
      summary: "List a mailbox's folders",
      description:
        "Returns every folder with its counts and display: `everywhere` shows its mail in the folder and in the views that mix folders, `folder_only` keeps it inside the folder, and `hidden` also leaves the folder out of the sidebar. `effectiveDisplay` applies the stricter display a parent passes down.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(mailFolderSchema), "Folders"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Mailbox not found"),
      },
    }),
    v("param", mailboxParamSchema),
    async (c) => respondFolders(c, messages.listFolders(requestContext(c), internalMailboxId(c))),
  )
  .patch(
    "/mailboxes/:mailboxId/folders/:folderId",
    describeRoute({
      tags: ["Mail:Folders"],
      summary: "Set where a folder's mail appears",
      description:
        "Sets the folder's display for everyone with access to the mailbox; requires mailbox administration. Subfolders inherit it unless their own display is stricter. A conversation leaves All mail, the work views except Assigned to me, their counts, and the cross-mailbox overview when one of its messages lies in a `folder_only` or `hidden` folder and none lies in an `everywhere` folder. Sent, Drafts, Trash, Junk and the provider's collections such as All Mail do not count. Search and saved views still find every conversation.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(folderDisplayChangeSchema, "The folder's display"),
        400: jsonResponse(ErrorResponseSchema, "Invalid display"),
        403: jsonResponse(ErrorResponseSchema, "Mailbox administration is required"),
        404: jsonResponse(ErrorResponseSchema, "Folder not found or not active"),
      },
    }),
    v("param", mailboxAndIdParamSchema("folderId")),
    v("json", folderDisplayInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as { mailboxId: string; folderId: string };
      return respondPublic(c, folders.setFolderDisplay({ context: requestContext(c), ...params, display: c.req.valid("json").display }));
    },
  )
  .delete("/mailboxes/:mailboxId/folders/:folderId", v("param", mailboxAndIdParamSchema("folderId")), async (c) => {
    const params = internalParams(c, c.req.valid("param")) as { mailboxId: string; folderId: string };
    return respondFolders(
      c,
      folders.dismissUnavailableFolder({
        context: requestContext(c),
        ...params,
      }),
    );
  })
  .get("/mailboxes/:mailboxId/notification-targets/:kind/:sourceId", v("param", notificationTargetParamSchema), async (c) => {
    const resolved = await notificationTargets.resolveMailNotificationTarget({
      context: requestContext(c),
      ...internalParams(c, c.req.valid("param")),
    });
    if (resolved.ok) return c.redirect(resolved.data.href, 302);
    return respondPublic(c, resolved.error.code === "NOT_FOUND" ? fail(err.notFound("Reminder")) : resolved);
  })
  .get("/mailboxes/:mailboxId/assignable-users", v("param", mailboxParamSchema), v("query", collaboratorQuerySchema), async (c) =>
    respondPublic(
      c,
      collaboration.listAssignableUsers({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        ...(await internalInput(c, c.req.valid("query"))),
      }),
    ),
  )
  .get("/mailboxes/:mailboxId/conversation-view-counts", v("param", mailboxParamSchema), async (c) =>
    respondPublic(
      c,
      messages.getConversationViewCounts({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
      }),
    ),
  )
  // The counts a workspace snapshot left pending (its wait for cold counts ran out), for that snapshot's route: the views,
  // the Assigned to me groups and the done conversations its list leaves out. It waits as briefly as the snapshot did
  // and answers 202 while the count is still running, so the browser asks again a few times and never hangs.
  .get("/mailboxes/:mailboxId/workspace-counts", v("param", mailboxParamSchema), v("query", workspaceCountsQuerySchema), async (c) => {
    const mailboxId = internalMailboxId(c);
    const publicUrl = parseWorkspaceRouteUrl(c.req.valid("param").mailboxId, c.req.valid("query").href);
    const request = publicUrl ? await resolveWorkspaceRequest(publicUrl, mailboxId) : null;
    if (!request) return respondPublic(c, fail(err.badInput("Workspace route must target this mailbox")));
    const counts = await messages.getMailboxConversationCountsBy({
      context: requestContext(c),
      mailboxId,
      until: Date.now() + FIRST_RENDER_COUNT_WAIT_MS,
    });
    if (!counts.ok) return respondPublic(c, counts);
    if (!counts.data) return respond(c, ok({ pending: true as const }), 202);
    // only the counts this route shows, by the same rule as its snapshot; the others are null
    const shows = workspaceRouteCounts(request.requestUrl, request.search);
    const folderId = request.requestUrl.searchParams.get("folder");
    const mine = counts.data.views.mine;
    const waiting = Math.min(counts.data.mineWaiting, mine);
    return respondPublic(
      c,
      ok({
        viewCounts: counts.data.views,
        assignedGroups: shows.groups ? { needsAction: mine - waiting, waiting } : null,
        doneLeftOut: shows.doneLeftOut ? (folderId ? (counts.data.doneByFolder[folderId] ?? 0) : counts.data.views.done) : null,
      }),
    );
  })
  .get("/mailboxes/:mailboxId/activity", v("param", mailboxParamSchema), v("query", activityQuerySchema), async (c) => {
    const { kind, actor, ...query } = c.req.valid("query");
    const result = await collaboration.listActivity({
      context: requestContext(c),
      mailboxId: internalMailboxId(c),
      ...(await internalInput(c, query)),
      kinds: kind,
      actorId: actor,
    });
    return respondPublic(c, projectActivityResult(result));
  })
  .put("/mailboxes/:mailboxId/folder-roles/:role", v("param", roleParamSchema), v("json", folderRoleInputSchema), async (c) =>
    respondFolders(
      c,
      folders.setFolderRole({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        role: c.req.valid("param").role,
        folderId: (await internalInput(c, c.req.valid("json"))).folderId,
      }),
    ),
  )
  .delete("/mailboxes/:mailboxId/folder-roles/:role", v("param", roleParamSchema), async (c) =>
    respondFolders(
      c,
      folders.clearFolderRole({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        role: c.req.valid("param").role,
      }),
    ),
  )
  .get("/mailboxes/:mailboxId/conversations", v("param", mailboxParamSchema), v("query", conversationQuerySchema), async (c) =>
    respondConversations(
      c,
      messages.listConversations({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        ...(await internalInput(c, c.req.valid("query"))),
      }),
    ),
  )
  .get("/mailboxes/:mailboxId/saved-views", v("param", mailboxParamSchema), async (c) =>
    respondSavedViews(
      c,
      savedViews.listSavedConversationViews({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
      }),
    ),
  )
  .post("/mailboxes/:mailboxId/saved-views", v("param", mailboxParamSchema), v("json", createSavedConversationViewSchema), async (c) =>
    respondSavedViews(
      c,
      savedViews.createSavedConversationView({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        input: await internalInput(c, c.req.valid("json")),
      }),
    ),
  )
  .get("/mailboxes/:mailboxId/saved-views/:viewId", v("param", mailboxAndIdParamSchema("viewId")), async (c) =>
    respondSavedViews(
      c,
      savedViews.getSavedConversationView({
        context: requestContext(c),
        ...internalParams(c, c.req.valid("param") as { mailboxId: string; viewId: string }),
      }),
    ),
  )
  .patch(
    "/mailboxes/:mailboxId/saved-views/:viewId",
    v("param", mailboxAndIdParamSchema("viewId")),
    v("json", updateSavedConversationViewSchema),
    async (c) =>
      respondSavedViews(
        c,
        savedViews.updateSavedConversationView({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; viewId: string }),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .put(
    "/mailboxes/:mailboxId/sender-identities/:senderIdentityId/transport",
    v("param", mailboxAndIdParamSchema("senderIdentityId")),
    v("json", updateSenderIdentityTransportInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        senderIdentityId: string;
      };
      return respondPublic(
        c,
        senderIdentityTransports.upsertSenderIdentityTransport({
          context: requestContext(c),
          ...params,
          input: await internalInput(c, c.req.valid("json")),
        }),
      );
    },
  )
  .delete(
    "/mailboxes/:mailboxId/sender-identities/:senderIdentityId/transport",
    v("param", mailboxAndIdParamSchema("senderIdentityId")),
    v("json", deleteSenderIdentityTransportInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        senderIdentityId: string;
      };
      return respondPublic(
        c,
        senderIdentityTransports.deleteSenderIdentityTransport({
          context: requestContext(c),
          ...params,
          expectedRevision: (await internalInput(c, c.req.valid("json"))).expectedRevision,
        }),
      );
    },
  )
  .delete(
    "/mailboxes/:mailboxId/saved-views/:viewId",
    v("param", mailboxAndIdParamSchema("viewId")),
    v("json", deleteSavedConversationViewSchema),
    async (c) => {
      const publicViewId = c.req.valid("param").viewId;
      const deleted = await savedViews.deleteSavedConversationView({
        context: requestContext(c),
        ...internalParams(c, c.req.valid("param") as { mailboxId: string; viewId: string }),
        expectedRevision: (await internalInput(c, c.req.valid("json"))).expectedRevision,
      });
      return respondPublic(c, deleted.ok ? ok({ id: publicViewId }) : deleted);
    },
  )
  .get(
    "/mailboxes/:mailboxId/saved-views/:viewId/conversations",
    v("param", mailboxAndIdParamSchema("viewId")),
    v("query", cursorQuerySchema.extend({ includeDone: includeDoneQuerySchema })),
    async (c) =>
      respondConversations(
        c,
        savedViews.listSavedViewConversations({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; viewId: string }),
          ...(await internalInput(c, c.req.valid("query"))),
        }),
      ),
  )
  .get(
    "/mailboxes/:mailboxId/conversations/:conversationId/messages",
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("query", conversationMessagesQuerySchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        conversationId: string;
      };
      return respondMessages(
        c,
        messages.listConversationMessages({
          context: requestContext(c),
          ...params,
          ...(await internalInput(c, c.req.valid("query"))),
        }),
      );
    },
  )
  .get(
    "/mailboxes/:mailboxId/conversations/:conversationId/drafts",
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("query", conversationDraftsQuerySchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        conversationId: string;
      };
      return respondDrafts(
        c,
        drafts.listConversationDrafts({
          context: requestContext(c),
          ...params,
          limit: (await internalInput(c, c.req.valid("query"))).limit,
        }),
      );
    },
  )
  .get(
    "/mailboxes/:mailboxId/conversations/:conversationId/preview",
    describeRoute({
      tags: ["Mail:Conversations"],
      summary: "Get a conversation's quick look",
      description:
        "Returns the stored summary, a plain-text excerpt of the newest message without quoted history, attachment and earlier-message counts, and the assignee name. Reads stored data only: it never hydrates bodies, calls AI, loads remote content, or marks anything as read.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(mailConversationPreviewSchema, "Conversation quick look"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        404: jsonResponse(ErrorResponseSchema, "Conversation not found or not readable"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    async (c) =>
      respondPublic(
        c,
        conversationPreviews.getConversationPreview({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
        }),
      ),
  )
  .get("/mailboxes/:mailboxId/conversations/:conversationId/summary", v("param", mailboxAndIdParamSchema("conversationId")), async (c) =>
    respondPublic(
      c,
      conversationSummaries.getConversationSummary({
        context: requestContext(c),
        ...internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
      }),
    ),
  )
  .post(
    "/mailboxes/:mailboxId/conversations/:conversationId/summary/generate",
    describeRoute({
      operationId: "mailGenerateConversationSummary",
      tags: ["Conversations"],
      summary: "Request an AI summary using the person's Assistant allowance",
      ...requiresAuth,
      responses: {
        202: jsonResponse(conversationSummaryStateSchema, "Current summary state; writing or already in flight"),
        400: jsonResponse(ErrorResponseSchema, "AI summaries unavailable or invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Write permission or personal AI allowance missing"),
        404: jsonResponse(ErrorResponseSchema, "Conversation not readable"),
        409: jsonResponse(ErrorResponseSchema, "Summary revision changed"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", generateConversationSummarySchema),
    async (c) => {
      const result = await generateConversationSummary({
        context: requestContext(c),
        ...internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
        input: c.req.valid("json"),
      });
      return result.ok ? respond(c, ok(result.data.summaryState), 202) : respondPublic(c, result);
    },
  )
  .put(
    "/mailboxes/:mailboxId/conversations/:conversationId/summary",
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", updateConversationSummarySchema),
    async (c) =>
      respondPublic(
        c,
        conversationSummaries.updateConversationSummary({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/conversations/:conversationId/merge",
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", mergeConversationsInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        conversationId: string;
      };
      const input = c.req.valid("json");
      return respondMergedConversations(
        c,
        conversations.mergeConversations({
          context: requestContext(c),
          mailboxId: params.mailboxId,
          targetConversationId: params.conversationId,
          input: await internalInput(c, input),
        }),
        input.sourceConversationId,
      );
    },
  )
  .post(
    "/mailboxes/:mailboxId/conversations/:conversationId/split",
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", splitConversationInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        conversationId: string;
      };
      return respondSplitConversations(
        c,
        conversations.splitConversation({
          context: requestContext(c),
          mailboxId: params.mailboxId,
          conversationId: params.conversationId,
          input: await internalInput(c, c.req.valid("json")),
        }),
      );
    },
  )
  .post(
    "/mailboxes/:mailboxId/conversations/:conversationId/messages/:messageId/reassign",
    v("param", mailboxAndTwoIdsParamSchema("conversationId", "messageId")),
    v("json", reassignConversationMessageInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        conversationId: string;
        messageId: string;
      };
      return respondReassignedMessage(
        c,
        conversations.reassignConversationMessage({
          context: requestContext(c),
          mailboxId: params.mailboxId,
          sourceConversationId: params.conversationId,
          messageId: params.messageId,
          input: await internalInput(c, c.req.valid("json")),
        }),
      );
    },
  )
  .get(
    "/mailboxes/:mailboxId/conversations/:conversationId/collaboration",
    v("param", mailboxAndIdParamSchema("conversationId")),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        conversationId: string;
      };
      return respondPublic(
        c,
        collaboration.getConversationCollaboration({
          context: requestContext(c),
          ...params,
        }),
      );
    },
  )
  .patch(
    "/mailboxes/:mailboxId/conversations/:conversationId/collaboration",
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", updateConversationCollaborationSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        conversationId: string;
      };
      return respondPublic(
        c,
        conversationAssignments.updateConversationCollaboration({
          context: requestContext(c),
          ...params,
          input: await internalInput(c, c.req.valid("json")),
          locale: getLocale(c),
        }),
      );
    },
  )
  .get(
    "/mailboxes/:mailboxId/conversations/:conversationId/keep",
    describeRoute({
      summary: "Read conversation keep",
      tags: ["Mail"],
      responses: {
        200: jsonResponse(conversationKeepResponseSchema.nullable(), "Conversation keep result"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Conversation not found"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    async (c) =>
      respondPublic(
        c,
        conversationKeeps.getConversationKeep({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
        }),
      ),
  )
  .put(
    "/mailboxes/:mailboxId/conversations/:conversationId/keep",
    describeRoute({
      summary: "Keep conversation",
      tags: ["Mail"],
      responses: {
        200: jsonResponse(conversationKeepResponseSchema, "Conversation keep result"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Conversation not found"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    async (c) =>
      respondPublic(
        c,
        conversationKeeps.keepConversation({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
        }),
      ),
  )
  .delete(
    "/mailboxes/:mailboxId/conversations/:conversationId/keep",
    describeRoute({
      summary: "Stop keeping conversation (Cloud administrator required)",
      tags: ["Mail"],
      responses: {
        200: jsonResponse(conversationKeepReleaseResponseSchema, "Conversation keep result"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Conversation not found"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", releaseKeepBodySchema),
    async (c) =>
      respondPublic(
        c,
        conversationKeeps.releaseConversationKeep({
          context: requestContext(c),
          reason: c.req.valid("json").reason,
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
        }),
      ),
  )
  .get("/mailboxes/:mailboxId/conversations/:conversationId/reminder", v("param", mailboxAndIdParamSchema("conversationId")), async (c) =>
    respondReminders(
      c,
      reminders.getConversationReminder({
        context: requestContext(c),
        ...internalParams(
          c,
          c.req.valid("param") as {
            mailboxId: string;
            conversationId: string;
          },
        ),
      }),
    ),
  )
  .put(
    "/mailboxes/:mailboxId/conversations/:conversationId/reminder",
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", setConversationReminderSchema),
    async (c) =>
      respondReminders(
        c,
        reminders.setConversationReminder({
          context: requestContext(c),
          ...internalParams(
            c,
            c.req.valid("param") as {
              mailboxId: string;
              conversationId: string;
            },
          ),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .delete(
    "/mailboxes/:mailboxId/conversations/:conversationId/reminder",
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", cancelConversationReminderSchema),
    async (c) =>
      respondReminders(
        c,
        reminders.cancelConversationReminder({
          context: requestContext(c),
          ...internalParams(
            c,
            c.req.valid("param") as {
              mailboxId: string;
              conversationId: string;
            },
          ),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .get(conversationPresencePath, v("param", mailboxAndIdParamSchema("conversationId")), async (c) =>
    respondPublic(
      c,
      presence.getConversationPresence({
        context: requestContext(c),
        ...internalParams(
          c,
          c.req.valid("param") as {
            mailboxId: string;
            conversationId: string;
          },
        ),
      }),
    ),
  )
  .put(
    conversationPresencePath,
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", conversationPresenceHeartbeatSchema),
    async (c) =>
      respondPublic(
        c,
        presence.heartbeatConversationPresence({
          context: requestContext(c),
          ...internalParams(
            c,
            c.req.valid("param") as {
              mailboxId: string;
              conversationId: string;
            },
          ),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .delete(
    conversationPresencePath,
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", conversationPresenceLeaveSchema),
    async (c) =>
      respondPublic(
        c,
        presence.leaveConversationPresence({
          context: requestContext(c),
          ...internalParams(
            c,
            c.req.valid("param") as {
              mailboxId: string;
              conversationId: string;
            },
          ),
          peerId: (await internalInput(c, c.req.valid("json"))).peerId,
        }),
      ),
  )
  .get(
    "/mailboxes/:mailboxId/conversations/:conversationId/comments",
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("query", conversationCommentsQuerySchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        conversationId: string;
      };
      return respondPublic(
        c,
        collaboration.listConversationComments({
          context: requestContext(c),
          ...params,
          ...(await internalInput(c, c.req.valid("query"))),
        }),
      );
    },
  )
  .post(
    "/mailboxes/:mailboxId/conversations/:conversationId/comments",
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", createConversationCommentSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        conversationId: string;
      };
      return respondComments(
        c,
        collaboration.createConversationComment({
          context: requestContext(c),
          ...params,
          input: await internalInput(c, c.req.valid("json")),
        }),
      );
    },
  )
  .patch(
    "/mailboxes/:mailboxId/conversations/:conversationId/comments/:commentId",
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        conversationId: ResourceShortIdSchema,
        commentId: ResourceShortIdSchema,
      }),
    ),
    v("json", updateConversationCommentSchema),
    async (c) =>
      respondComments(
        c,
        collaboration.updateConversationComment({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param")),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .delete(
    "/mailboxes/:mailboxId/conversations/:conversationId/comments/:commentId",
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        conversationId: ResourceShortIdSchema,
        commentId: ResourceShortIdSchema,
      }),
    ),
    v("json", deleteConversationCommentSchema),
    async (c) =>
      respondComments(
        c,
        collaboration.deleteConversationComment({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param")),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/conversations/:conversationId/actions",
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", conversationTriageInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        conversationId: string;
      };
      return respondPublic(
        c,
        triage.createConversationTriageCommands({
          context: requestContext(c),
          ...params,
          input: await internalInput(c, c.req.valid("json")),
        }),
      );
    },
  )
  .post(
    "/mailboxes/:mailboxId/conversations/:conversationId/actions/undo",
    describeRoute({
      tags: ["Mail:Commands"],
      summary: "Undo the provider commands of a conversation action",
      ...requiresAuth,
      responses: {
        200: jsonResponse(conversationTriageUndoResultSchema, "The outcome of undoing each requested command"),
        400: jsonResponse(ErrorResponseSchema, "Invalid command IDs"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Conversation or mail command not found"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", conversationTriageUndoInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        conversationId: string;
      };
      return respondPublic(c, triage.undoConversationTriageCommands({ context: requestContext(c), ...params, input: c.req.valid("json") }));
    },
  )
  .get("/mailboxes/:mailboxId/messages/:messageId", v("param", mailboxAndIdParamSchema("messageId")), async (c) => {
    const params = internalParams(c, c.req.valid("param")) as {
      mailboxId: string;
      messageId: string;
    };
    return respondMessages(c, messages.getMessage({ context: requestContext(c), ...params }));
  })
  // Loading a body the caller may read changes nothing they could not read before, so read access suffices.
  .post(
    "/mailboxes/:mailboxId/messages/:messageId/body-request",
    auth.readOnly,
    v("param", mailboxAndIdParamSchema("messageId")),
    v("json", z.object({ retry: z.boolean().optional() }).strict()),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as { mailboxId: string; messageId: string };
      return respondPublic(
        c,
        messageBodyRequests.requestMessageBody({ context: requestContext(c), ...params, retry: c.req.valid("json").retry === true }),
      );
    },
  )
  .post("/mailboxes/:mailboxId/messages/:messageId/security-report", v("param", mailboxAndIdParamSchema("messageId")), async (c) =>
    respondPublic(
      c,
      security.reportMessage({
        context: requestContext(c),
        ...internalParams(c, c.req.valid("param") as { mailboxId: string; messageId: string }),
      }),
    ),
  )
  .post(
    "/mailboxes/:mailboxId/messages/:messageId/derive-draft",
    v("param", mailboxAndIdParamSchema("messageId")),
    v("json", deriveDraftFromMessageInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as { mailboxId: string; messageId: string };
      return respondDrafts(
        c,
        drafts.deriveDraftFromMessage({
          context: requestContext(c),
          ...params,
          input: await internalInput(c, c.req.valid("json")),
        }),
      );
    },
  )
  .post(
    "/mailboxes/:mailboxId/scheduled-sends/:scheduledSendId/recovery-draft",
    v("param", mailboxAndIdParamSchema("scheduledSendId")),
    v("json", createDeliveryRecoveryDraftInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as { mailboxId: string; scheduledSendId: string };
      return respondDrafts(
        c,
        drafts.createDeliveryRecoveryDraft({
          context: requestContext(c),
          mailboxId: params.mailboxId,
          deliveryId: params.scheduledSendId,
          input: await internalInput(c, c.req.valid("json")),
        }),
      );
    },
  )
  .get("/mailboxes/:mailboxId/messages/:messageId/inspector", v("param", mailboxAndIdParamSchema("messageId")), async (c) => {
    const params = internalParams(c, c.req.valid("param")) as {
      mailboxId: string;
      messageId: string;
    };
    return respondMessages(c, messageInspector.inspectMessage({ context: requestContext(c), ...params }));
  })
  .get("/mailboxes/:mailboxId/messages/:messageId/source-preview", v("param", mailboxAndIdParamSchema("messageId")), async (c) => {
    const params = internalParams(c, c.req.valid("param")) as {
      mailboxId: string;
      messageId: string;
    };
    return respondMessageSource(c, messageInspector.previewMessageSource({ context: requestContext(c), ...params }));
  })
  .get(
    "/mailboxes/:mailboxId/messages/:messageId/source",
    v("param", mailboxAndIdParamSchema("messageId")),
    v("query", messageSourceQuerySchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        messageId: string;
      };
      const query = await internalInput(c, c.req.valid("query"));
      return attachmentDownloadResponse(
        c,
        await messageInspector.openMessageSource({ context: requestContext(c), ...params }),
        { ...query, inline: false },
        (expectedBlobId, last) => messageInspector.recheckMessageSource({ context: requestContext(c), ...params }, expectedBlobId, last),
      );
    },
  )
  .get(
    "/mailboxes/:mailboxId/messages/:messageId/attachments/:attachmentId",
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        messageId: ResourceShortIdSchema,
        attachmentId: ResourceShortIdSchema,
      }),
    ),
    v("query", attachmentQuerySchema),
    async (c) => {
      const context = requestContext(c);
      const params = internalParams(c, c.req.valid("param"));
      return attachmentDownloadResponse(
        c,
        await messages.openAttachment({ context, ...params }),
        await internalInput(c, c.req.valid("query")),
        async (expectedBlobId, last) => {
          const current = await messages.openAttachment({ context: mailboxAccess.withOneAccessRead(context), ...params, assess: last });
          if (!current.ok || current.data.blobId !== expectedBlobId) {
            throw Object.assign(new Error("Attachment access was revoked during transfer"), { code: "ACCESS_REVOKED" });
          }
        },
      );
    },
  )
  .get(
    "/mailboxes/:mailboxId/messages/:messageId/attachments/:attachmentId/thumbnail",
    describeRoute({
      tags: ["Mail:Messages"],
      summary: "Get a small image attachment thumbnail",
      ...requiresAuth,
      responses: {
        200: { description: "An image fitted within 96 by 96 pixels (JPEG or PNG, at most 48 KiB)" },
        304: { description: "The image the client holds is current" },
        400: jsonResponse(ErrorResponseSchema, "Image cannot be prepared"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Attachment not found or not an image"),
        500: jsonResponse(ErrorResponseSchema, "Thumbnail unavailable"),
        503: jsonResponse(ErrorResponseSchema, "Too many thumbnails are being prepared"),
      },
    }),
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        messageId: ResourceShortIdSchema,
        attachmentId: ResourceShortIdSchema,
      }),
    ),
    async (c) => {
      const context = requestContext(c);
      const params = internalParams(c, c.req.valid("param"));
      return attachmentThumbnailResponse(c, await messages.openAttachment({ context, ...params }), async (expectedBlobId, last) => {
        const current = await messages.openAttachment({ context: mailboxAccess.withOneAccessRead(context), ...params, assess: last });
        if (!current.ok || current.data.blobId !== expectedBlobId) throw new Error("Attachment access was revoked");
      });
    },
  )
  .post(
    "/mailboxes/:mailboxId/messages/:messageId/attachments/:attachmentId/links",
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        messageId: ResourceShortIdSchema,
        attachmentId: ResourceShortIdSchema,
      }),
    ),
    v("json", createAttachmentLinkInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param"));
      return respondPublic(
        c,
        projectAttachmentLinks(
          attachmentLinks.createPublicAttachmentLink({
            context: requestContext(c),
            mailboxId: params.mailboxId,
            sourceKind: "message",
            sourceId: params.messageId,
            attachmentId: params.attachmentId,
            input: await internalInput(c, c.req.valid("json")),
          }),
        ),
      );
    },
  )
  .get("/mailboxes/:mailboxId/attachment-links", v("param", mailboxParamSchema), v("query", cursorQuerySchema), async (c) =>
    respondPublic(
      c,
      projectAttachmentLinks(
        attachmentLinks.listPublicAttachmentLinks(requestContext(c), internalMailboxId(c), await internalInput(c, c.req.valid("query"))),
      ),
    ),
  )
  .delete("/mailboxes/:mailboxId/attachment-links/:linkId", v("param", mailboxAndIdParamSchema("linkId", z.uuid())), async (c) => {
    const params = internalParams(c, c.req.valid("param")) as {
      mailboxId: string;
      linkId: string;
    };
    return respondPublic(
      c,
      attachmentLinks.revokePublicAttachmentLink({
        context: requestContext(c),
        ...params,
      }),
    );
  })
  .post("/mailboxes/:mailboxId/search", auth.readOnly, v("param", mailboxParamSchema), v("json", searchRequestSchema), async (c) =>
    respondMessages(
      c,
      search.searchMessages({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        request: await internalInput(c, c.req.valid("json")),
      }),
    ),
  )
  .get("/mailboxes/:mailboxId/sender-identities", v("param", mailboxParamSchema), async (c) =>
    respondSenderIdentities(c, senderIdentities.listSenderIdentities(requestContext(c), internalMailboxId(c))),
  )
  .get("/mailboxes/:mailboxId/compose-templates", v("param", mailboxParamSchema), async (c) =>
    respondComposeTemplates(c, composeTemplates.listComposeTemplates(requestContext(c), internalMailboxId(c))),
  )
  .post("/mailboxes/:mailboxId/compose-templates", v("param", mailboxParamSchema), v("json", createComposeTemplateInputSchema), async (c) =>
    respondComposeTemplates(
      c,
      composeTemplates.createComposeTemplate({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        input: await internalInput(c, c.req.valid("json")),
      }),
    ),
  )
  .patch(
    "/mailboxes/:mailboxId/compose-templates/:templateId",
    v("param", mailboxAndIdParamSchema("templateId")),
    v("json", updateComposeTemplateInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        templateId: string;
      };
      return respondComposeTemplates(
        c,
        composeTemplates.updateComposeTemplate({
          context: requestContext(c),
          ...params,
          input: await internalInput(c, c.req.valid("json")),
        }),
      );
    },
  )
  .delete(
    "/mailboxes/:mailboxId/compose-templates/:templateId",
    v("param", mailboxAndIdParamSchema("templateId")),
    v("json", archiveComposeTemplateInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        templateId: string;
      };
      return respondComposeTemplates(
        c,
        composeTemplates.archiveComposeTemplate({
          context: requestContext(c),
          ...params,
          input: await internalInput(c, c.req.valid("json")),
        }),
      );
    },
  )
  .get("/mailboxes/:mailboxId/compose-signature-defaults", v("param", mailboxParamSchema), async (c) =>
    respondPublic(c, composeTemplates.listComposeSignatureDefaults(requestContext(c), internalMailboxId(c))),
  )
  .put(
    "/mailboxes/:mailboxId/sender-identities/:senderIdentityId/compose-signature-default",
    v("param", mailboxAndIdParamSchema("senderIdentityId")),
    v("json", setComposeSignatureDefaultInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        senderIdentityId: string;
      };
      return respondPublic(
        c,
        composeTemplates.setComposeSignatureDefault({
          context: requestContext(c),
          ...params,
          input: await internalInput(c, c.req.valid("json")),
        }),
      );
    },
  )
  .get(
    "/mailboxes/:mailboxId/compose-logo",
    describeRoute({
      tags: ["Mail:Compose"],
      summary: "Read the mailbox signature logo (write access)",
      ...requiresAuth,
      responses: {
        200: jsonResponse(mailboxComposeLogoSchema, "Mailbox signature logo"),
        400: jsonResponse(ErrorResponseSchema, "Invalid logo"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Mailbox not found"),
      },
    }),
    v("param", mailboxParamSchema),
    async (c) => respondPublic(c, composeTemplates.getMailboxComposeLogo(requestContext(c), internalMailboxId(c))),
  )
  .put(
    "/mailboxes/:mailboxId/compose-logo",
    describeRoute({
      tags: ["Mail:Compose"],
      summary: "Upload an immutable mailbox signature logo (admin access)",
      ...requiresAuth,
      responses: {
        200: jsonResponse(mailboxComposeLogoSchema, "Mailbox signature logo"),
        400: jsonResponse(ErrorResponseSchema, "Invalid logo"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        409: jsonResponse(ErrorResponseSchema, "Logo changed"),
        404: jsonResponse(ErrorResponseSchema, "Mailbox not found"),
      },
    }),
    bodyLimit({ maxSize: 136536 + 4096, onError: (c) => respond(c, fail(err.badInput("Logo upload exceeds 100 KiB plus JSON metadata"))) }),
    v("param", mailboxParamSchema),
    v("json", updateMailboxComposeLogoInputSchema),
    async (c) =>
      respondPublic(
        c,
        composeTemplates.updateMailboxComposeLogo({
          context: requestContext(c),
          mailboxId: internalMailboxId(c),
          input: c.req.valid("json"),
        }),
      ),
  )
  .delete(
    "/mailboxes/:mailboxId/compose-logo",
    describeRoute({
      tags: ["Mail:Compose"],
      summary: "Remove the current mailbox signature logo (admin access)",
      ...requiresAuth,
      responses: {
        200: jsonResponse(mailboxComposeLogoSchema, "Mailbox signature logo"),
        400: jsonResponse(ErrorResponseSchema, "Invalid logo"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        409: jsonResponse(ErrorResponseSchema, "Logo changed"),
        404: jsonResponse(ErrorResponseSchema, "Mailbox not found"),
      },
    }),
    v("param", mailboxParamSchema),
    v("query", removeMailboxComposeLogoQuerySchema),
    async (c) =>
      respondPublic(
        c,
        composeTemplates.removeMailboxComposeLogo({ context: requestContext(c), mailboxId: internalMailboxId(c), ...c.req.valid("query") }),
      ),
  )
  .get("/mailboxes/:mailboxId/compose-style", v("param", mailboxParamSchema), async (c) =>
    respondPublic(c, composeTemplates.getMailboxComposeStyle(requestContext(c), internalMailboxId(c))),
  )
  .put("/mailboxes/:mailboxId/compose-style", v("param", mailboxParamSchema), v("json", updateMailboxComposeStyleInputSchema), async (c) =>
    respondPublic(
      c,
      composeTemplates.updateMailboxComposeStyle({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        input: await internalInput(c, c.req.valid("json")),
      }),
    ),
  )
  .post(
    "/mailboxes/:mailboxId/compose-signature",
    describeRoute({
      tags: ["Mail:Compose"],
      summary: "Render the selected signature for the editor",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          composeSignatureSchema,
          "The signature as a sanitized fragment without outgoing styles or images, as text, and as the sent HTML message shows it",
        ),
        400: jsonResponse(ErrorResponseSchema, "Invalid signature or compose render failure"),
        403: jsonResponse(ErrorResponseSchema, "Write access required"),
      },
    }),
    auth.readOnly,
    v("param", mailboxParamSchema),
    v("json", composeSignatureInputSchema),
    async (c) =>
      respondPublic(
        c,
        composeTemplates.previewComposeSignature({
          context: requestContext(c),
          mailboxId: internalMailboxId(c),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/compose-preview",
    auth.readOnly,
    v("param", mailboxParamSchema),
    v("json", composePreviewInputSchema),
    async (c) =>
      respondPublic(
        c,
        composeTemplates.previewComposeDraft({
          context: requestContext(c),
          mailboxId: internalMailboxId(c),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/compose-snippet",
    auth.readOnly,
    v("param", mailboxParamSchema),
    v("json", renderComposeSnippetInputSchema),
    async (c) =>
      respondPublic(
        c,
        composeTemplates.renderComposeSnippet({
          context: requestContext(c),
          mailboxId: internalMailboxId(c),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/compose-suggestions",
    auth.readOnly,
    v("param", mailboxParamSchema),
    v("json", composeSuggestionsInputSchema),
    async (c) =>
      respondPublic(
        c,
        composeTemplates.renderComposeSuggestions({
          context: requestContext(c),
          mailboxId: internalMailboxId(c),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .post("/mailboxes/:mailboxId/sender-identities", v("param", mailboxParamSchema), v("json", createSenderIdentityInputSchema), async (c) =>
    respondSenderIdentities(
      c,
      senderIdentities.createSenderIdentity({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        input: await internalInput(c, c.req.valid("json")),
      }),
    ),
  )
  .post(
    "/mailboxes/:mailboxId/sender-identities/default/setup",
    v("param", mailboxParamSchema),
    v("json", defaultSenderSetupInputSchema),
    async (c) =>
      respondSenderIdentities(
        c,
        senderIdentities.setupDefaultSender({
          context: requestContext(c),
          mailboxId: internalMailboxId(c),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .patch(
    "/mailboxes/:mailboxId/sender-identities/:senderIdentityId",
    v("param", mailboxAndIdParamSchema("senderIdentityId")),
    v("json", updateSenderIdentityInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        senderIdentityId: string;
      };
      return respondSenderIdentities(
        c,
        senderIdentities.updateSenderIdentity({
          context: requestContext(c),
          ...params,
          input: await internalInput(c, c.req.valid("json")),
        }),
      );
    },
  )
  .delete(
    "/mailboxes/:mailboxId/sender-identities/:senderIdentityId",
    v("param", mailboxAndIdParamSchema("senderIdentityId")),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        senderIdentityId: string;
      };
      return respondSenderIdentities(
        c,
        senderIdentities.disableSenderIdentity({
          context: requestContext(c),
          ...params,
        }),
      );
    },
  )
  .post(
    "/mailboxes/:mailboxId/sender-identities/:senderIdentityId/verify",
    v("param", mailboxAndIdParamSchema("senderIdentityId")),
    v("json", verifyIdentitySchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        senderIdentityId: string;
      };
      return respondSenderIdentities(
        c,
        senderIdentities.verifySenderIdentity({
          context: requestContext(c),
          ...params,
          ...(await internalInput(c, c.req.valid("json"))),
          locale: getLocale(c),
        }),
      );
    },
  )
  .get("/mailboxes/:mailboxId/drafts", v("param", mailboxParamSchema), v("query", limitQuerySchema), async (c) =>
    respondDrafts(c, drafts.listDrafts(requestContext(c), internalMailboxId(c), (await internalInput(c, c.req.valid("query"))).limit)),
  )
  .get("/mailboxes/:mailboxId/drafts/:draftId", v("param", mailboxAndIdParamSchema("draftId")), async (c) => {
    const params = internalParams(c, c.req.valid("param")) as {
      mailboxId: string;
      draftId: string;
    };
    return respondDrafts(c, drafts.getDraft(requestContext(c), params.mailboxId, params.draftId));
  })
  .get(
    "/mailboxes/:mailboxId/drafts/:draftId/document/socket",
    v("param", mailboxAndIdParamSchema("draftId")),
    upgradeMailDraftDocumentSocket,
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/document/table-action",
    describeRoute({
      tags: ["Mail"],
      summary: "Apply an anchored draft table action",
      description:
        "Requires the current generation and synchronized input. An accepted or unknown publication must be reconciled before another action; never automatically resubmit it.",
      parameters: draftDocumentAccountParameters,
      ...requiresAuth,
      responses: { 200: jsonResponse(draftTableActionResponseSchema, "Publication and persistence outcome") },
    }),
    bodyLimit({ maxSize: MAX_DRAFT_DOCUMENT_PAYLOAD }),
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", draftTableActionRequestSchema),
    async (c) => {
      const input = c.req.valid("json");
      return respondPublic(
        c,
        applyDraftTableAction({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; draftId: string }),
          generation: input.generation,
          actionId: input.actionId,
          intent: decodeTableActionIntent(input.intent),
          focus: input.focus ? decodeTableFocus(input.focus) : undefined,
          caret: input.caret,
          signal: c.req.raw.signal,
        }),
      );
    },
  )
  .get(
    "/mailboxes/:mailboxId/drafts/:draftId/document",
    describeRoute({
      tags: ["Mail"],
      summary: "Read a shared draft session",
      parameters: draftDocumentAccountParameters,
      ...requiresAuth,
      responses: { 200: jsonResponse(draftDocumentSessionSchema, "Fresh replay and separately committed snapshot") },
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as { mailboxId: string; draftId: string };
      return respondDraftDocumentRead(c, { context: requestContext(c), ...params, signal: c.req.raw.signal });
    },
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/document/updates",
    describeRoute({
      tags: ["Mail"],
      summary: "Publish a shared draft update",
      parameters: draftDocumentAccountParameters,
      ...requiresAuth,
      responses: { 200: jsonResponse(draftDocumentAdmissionSchema, "Admission and durable persistence outcome") },
    }),
    bodyLimit({
      maxSize: MAX_DRAFT_DOCUMENT_PAYLOAD + 4096,
      onError: (c) => respond(c, fail(err.badInput("Draft document update is too large"))),
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", draftDocumentUpdateSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as { mailboxId: string; draftId: string };
      const input = c.req.valid("json");
      let update: Uint8Array;
      try {
        update = fromBase64(input.payload);
      } catch {
        return respond(c, fail(err.badInput("Invalid draft document update")));
      }
      const result = await acceptDraftDocumentUpdate({ context: requestContext(c), ...params, ...input, update, signal: c.req.raw.signal });
      if (!result.ok) return respond(c, result);
      const value = result.data;
      return respond(
        c,
        ok(value.status === "accepted" ? { ...value, durable: { ...value.durable, state: toBase64(value.durable.state) } } : value),
      );
    },
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/document/rest",
    describeRoute({
      tags: ["Mail"],
      summary: "Recover a device document after sending, discard or a refused edit",
      description:
        "Preserves the full device text including deletions. `unchanged`: nothing beyond the stored draft; `kept`: a recovery copy of the returned existing draft (an open draft keeps refused input this way); `recovered`: a separate new draft. Repeat with the same generation, clientId and state after a lost answer.",
      parameters: draftDocumentAccountParameters,
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.union([
            z.object({ status: z.literal("unchanged"), durableSourceState: z.string() }),
            z.object({ status: z.enum(["kept", "recovered"]), draft: draftSchema, durableSourceState: z.string() }),
          ]),
          "Where the whole device draft went",
        ),
      },
    }),
    bodyLimit({
      maxSize: MAX_DRAFT_DOCUMENT_PAYLOAD + 4096,
      onError: (c) => respond(c, fail(err.badInput("Draft recovery is too large"))),
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", draftDocumentRestSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as { mailboxId: string; draftId: string };
      const input = c.req.valid("json");
      let state: Uint8Array;
      try {
        state = fromBase64(input.state);
      } catch {
        return respond(c, fail(err.badInput("Invalid recovery state")));
      }
      const recovered = await drafts.recoverDraftDocumentRest({ context: requestContext(c), ...params, ...input, state });
      if (!recovered.ok) return respondPublic(c, recovered);
      return respondPublic(c, ok({ ...recovered.data, durableSourceState: toBase64(recovered.data.durableSourceState) }));
    },
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/document/snapshot",
    describeRoute({
      tags: ["Mail"],
      summary: "Persist a shared draft projection",
      parameters: draftDocumentAccountParameters,
      ...requiresAuth,
      responses: { 200: jsonResponse(draftDocumentSaveSchema, "Committed snapshot and matching revision and generation") },
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", z.object({ generation: draftGenerationSchema }).strict()),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as { mailboxId: string; draftId: string };
      const saved = await drafts.persistDraftDocument({
        context: requestContext(c),
        ...params,
        generation: c.req.valid("json").generation,
        signal: c.req.raw.signal,
      });
      if (!saved.ok) return respond(c, saved);
      return respond(c, ok({ ...saved.data, durable: { ...saved.data.durable, state: toBase64(saved.data.durable.state) } }));
    },
  )
  .post("/mailboxes/:mailboxId/draft-seeds", v("param", mailboxParamSchema), v("json", prepareDraftSeedInputSchema), async (c) =>
    respondPublic(
      c,
      projectDraftSeed(
        drafts.prepareDraftSeed({
          context: requestContext(c),
          mailboxId: internalMailboxId(c),
          origin: (await internalDraftSeedInput(c, c.req.valid("json"))).origin,
        }),
      ),
    ),
  )
  .post(
    "/mailboxes/:mailboxId/draft-seeds/materialize",
    v("param", mailboxParamSchema),
    v("json", materializeDraftSeedInputSchema),
    async (c) => {
      const result = await drafts.materializeDraftSeed({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        input: await internalDraftSeedInput(c, c.req.valid("json")),
        rejectDifferentContent: true,
      });
      return respondDrafts(c, result);
    },
  )
  .post("/mailboxes/:mailboxId/drafts", v("param", mailboxParamSchema), v("json", draftContentInputSchema), async (c) =>
    respondDrafts(
      c,
      drafts.createDraft({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        input: await internalInput(c, c.req.valid("json")),
        rejectOccupiedContent: drafts.hasDraftCreationContent(c.req.valid("json")),
      }),
    ),
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/copy",
    describeRoute({
      tags: ["Mail:Drafts"],
      summary: "Copy a readable draft as a new message",
      ...requiresAuth,
      responses: {
        201: jsonResponse(draftSchema, "New own draft in the target mailbox"),
        400: jsonResponse(ErrorResponseSchema, "No verified target sender or attachment limits exceeded"),
        403: jsonResponse(ErrorResponseSchema, "Target mailbox does not allow new drafts"),
        404: jsonResponse(ErrorResponseSchema, "Source draft or target mailbox not found"),
        409: jsonResponse(ErrorResponseSchema, "Source changes are awaiting durable storage or the idempotency key conflicts"),
      },
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", copyDraftAsNewInputSchema),
    async (c) => {
      const body = c.req.valid("json");
      const target = await internalInput(c, { mailboxId: body.targetMailboxId });
      return respondPublic(
        c,
        drafts.copyDraftAsNew({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; draftId: string }),
          targetMailboxId: target.mailboxId,
          idempotencyKey: body.idempotencyKey,
        }),
        "drafts",
        201,
      );
    },
  )
  .put("/mailboxes/:mailboxId/drafts/:draftId", v("param", mailboxAndIdParamSchema("draftId")), v("json", updateDraftSchema), async (c) => {
    const params = internalParams(c, c.req.valid("param")) as {
      mailboxId: string;
      draftId: string;
    };
    const input = await internalInput(c, c.req.valid("json"));
    return respondDrafts(
      c,
      drafts.updateDraft({
        context: requestContext(c),
        ...params,
        expectedRevision: input.expectedRevision,
        input: input.draft,
      }),
    );
  })
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/intent",
    describeRoute({
      tags: ["Mail:Drafts"],
      summary: "Switch reply mode, preserving body text",
      ...requiresAuth,
      responses: {
        200: jsonResponse(draftSchema, "Reply draft"),
        409: jsonResponse(ErrorResponseSchema, "Stale revision or draft not editable"),
      },
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", z.object({ expectedRevision: z.number().int().positive(), intent: z.enum(["reply", "reply_all", "forward"]) }).strict()),
    async (c) =>
      respondDrafts(
        c,
        drafts.switchDraftIntent({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; draftId: string }),
          ...c.req.valid("json"),
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/move",
    describeRoute({
      tags: ["Mail:Drafts"],
      summary: "Move a new-message draft to another mailbox",
      description:
        "Picking a sender of another mailbox moves the draft there. Needs mailbox-wide write in both mailboxes. A 409 " +
        "DRAFT_MOVE_NOT_ALLOWED names its reason: not_new_message, not_draft_state, send_pending or same_mailbox.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(draftSchema, "Draft in the target mailbox"),
        403: jsonResponse(ErrorResponseSchema, "No mailbox-wide write in both mailboxes, or a copied attachment is blocked"),
        404: jsonResponse(ErrorResponseSchema, "Draft, target mailbox or target sender not found"),
        409: jsonResponse(ErrorResponseSchema, "Stale revision, lease held, unverified sender, or the draft cannot move"),
      },
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    v(
      "json",
      z
        .object({
          targetMailboxId: ResourceShortIdSchema.describe("Mailbox to move the draft to."),
          // Not `senderIdentityId`: the boundary resolves that key in the route's mailbox, and this one belongs to the target.
          targetSenderIdentityId: ResourceShortIdSchema.describe("Verified sender of the target mailbox."),
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
    ),
    async (c) => {
      const body = c.req.valid("json");
      const context = requestContext(c);
      const mailboxId = internalMailboxId(c);
      const notFound = () => respondDrafts(c, fail(err.notFound("Mail resource")));
      // Mailbox-wide write in both mailboxes comes before any draft ID is resolved: it sees every draft, so no
      // answer below can tell a hidden draft from an unknown one. A target without it answers like one that does not exist.
      const source = await mailboxAccess.requireMailboxPermission(context, mailboxId, "write");
      if (!source.ok) return respondDrafts(c, source);
      const targetMailboxId = await publicResources.resolvePublicId("mailboxes", body.targetMailboxId);
      if (!targetMailboxId || !(await mailboxAccess.requireMailboxPermission(context, targetMailboxId, "write")).ok) return notFound();
      const senderIdentityId = await publicResources.resolveMailboxPublicId(
        "senderIdentities",
        targetMailboxId,
        body.targetSenderIdentityId,
      );
      // The draft is in the source mailbox, or in the target already when this repeats a move whose answer was lost.
      const { draftId: draftShortId } = c.req.valid("param") as { mailboxId: string; draftId: string };
      const draftId =
        (await publicResources.resolveMailboxPublicId("drafts", mailboxId, draftShortId)) ??
        (await publicResources.resolveMailboxPublicId("drafts", targetMailboxId, draftShortId));
      if (!senderIdentityId || !draftId) return notFound();
      return respondDrafts(
        c,
        drafts.moveDraft({
          context,
          mailboxId,
          draftId,
          targetMailboxId,
          senderIdentityId,
          expectedRevision: body.expectedRevision,
        }),
      );
    },
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/consolidation/acknowledge",
    describeRoute({
      tags: ["Mail:Drafts"],
      summary: "Acknowledge the one-time draft consolidation notice",
      ...requiresAuth,
      responses: { 200: jsonResponse(draftSchema, "Reply draft") },
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    async (c) =>
      respondDrafts(
        c,
        drafts.acknowledgeDraftConsolidation({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; draftId: string }),
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/safety-review",
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", composeSafetyReviewInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as { mailboxId: string; draftId: string };
      return respondPublic(
        c,
        composeSafety.reviewDraftComposeSafety({
          context: requestContext(c),
          ...params,
          expectedRevision: (await internalInput(c, c.req.valid("json"))).expectedRevision,
          locale: getLocale(c),
        }),
      );
    },
  )
  .get(
    "/mailboxes/:mailboxId/drafts/:draftId/quarantine",
    describeRoute({ tags: ["Mail:Drafts"], summary: "Inspect quarantined draft history (mailbox admin)", ...requiresAuth }),
    v("param", mailboxAndIdParamSchema("draftId")),
    async (c) =>
      respondPublic(
        c,
        drafts.inspectDraftQuarantine({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; draftId: string }),
          signal: c.req.raw.signal,
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/quarantine/recover",
    describeRoute({
      tags: ["Mail:Drafts"],
      summary: "Recover a quarantined draft or create a review copy (mailbox admin)",
      ...requiresAuth,
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", draftQuarantineRecoverySchema),
    async (c) => {
      const recovered = await drafts.recoverQuarantinedDraft({
        context: requestContext(c),
        ...internalParams(c, c.req.valid("param") as { mailboxId: string; draftId: string }),
        input: c.req.valid("json"),
        signal: c.req.raw.signal,
      });
      return respondPublic(
        c,
        await projectResourcePaths(recovered, [
          { path: ["draft", "id"], table: "drafts" },
          ...(recovered.ok
            ? recovered.data.draft.attachments.map((_, index) => ({
                path: ["draft", "attachments", String(index), "id"],
                table: "draftAttachments" as const,
              }))
            : []),
        ]),
      );
    },
  )
  .get("/mailboxes/:mailboxId/drafts/:draftId/recovery-copies", v("param", mailboxAndIdParamSchema("draftId")), async (c) =>
    respondPublic(
      c,
      drafts.listDraftRecoveryCopies({
        context: requestContext(c),
        ...internalParams(c, c.req.valid("param") as { mailboxId: string; draftId: string }),
      }),
    ),
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/recovery-copies/:recoveryCopyId/restore",
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        draftId: ResourceShortIdSchema,
        recoveryCopyId: z.string().uuid(),
      }),
    ),
    v("json", draftRecoveryRestoreSchema),
    async (c) =>
      respondDrafts(
        c,
        drafts.restoreDraftRecoveryCopy({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param")),
          expectedRevision: (await internalInput(c, c.req.valid("json"))).expectedRevision,
          leaseToken: (await internalInput(c, c.req.valid("json"))).leaseToken,
          asNew: c.req.valid("json").asNew,
        }),
      ),
  )
  .get(
    "/mailboxes/:mailboxId/drafts/:draftId/lease",
    describeRoute({
      tags: ["Mail:Drafts"],
      summary: "Read the current draft editing lease",
      ...requiresAuth,
      responses: {
        200: jsonResponse(draftLeaseSchema.nullable(), "Read the current draft editing lease"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Editable draft not found"),
        409: jsonResponse(ErrorResponseSchema, "DRAFT_LEASE_BUSY"),
      },
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    async (c) =>
      respondPublic(
        c,
        draftLeases.getDraftLease({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; draftId: string }),
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/lease",
    describeRoute({
      tags: ["Mail:Drafts"],
      summary: "Acquire the draft editing lease",
      ...requiresAuth,
      responses: {
        200: jsonResponse(acquiredDraftLeaseSchema, "Acquire the draft editing lease"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Editable draft not found"),
        409: jsonResponse(ErrorResponseSchema, "DRAFT_LEASE_HELD or DRAFT_LEASE_BUSY"),
      },
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", acquireDraftLeaseSchema),
    async (c) =>
      respondPublic(
        c,
        draftLeases.acquireDraftLease({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; draftId: string }),
          ...(await internalInput(c, c.req.valid("json"))),
        }),
      ),
  )
  .put(
    "/mailboxes/:mailboxId/drafts/:draftId/lease",
    describeRoute({
      tags: ["Mail:Drafts"],
      summary: "Renew the draft editing lease",
      ...requiresAuth,
      responses: {
        200: jsonResponse(acquiredDraftLeaseSchema, "Renew the draft editing lease"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Editable draft not found"),
        409: jsonResponse(ErrorResponseSchema, "DRAFT_LEASE_NOT_OWNED or DRAFT_LEASE_BUSY"),
      },
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", draftLeaseTokenSchema),
    async (c) =>
      respondPublic(
        c,
        draftLeases.heartbeatDraftLease({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; draftId: string }),
          token: (await internalInput(c, c.req.valid("json"))).token,
        }),
      ),
  )
  .delete(
    "/mailboxes/:mailboxId/drafts/:draftId/lease",
    describeRoute({
      tags: ["Mail:Drafts"],
      summary: "Release the draft editing lease",
      ...requiresAuth,
      responses: {
        200: { description: "Lease released" },
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Editable draft not found"),
        409: jsonResponse(ErrorResponseSchema, "DRAFT_LEASE_NOT_OWNED or DRAFT_LEASE_BUSY"),
      },
    }),
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", draftLeaseTokenSchema),
    async (c) =>
      respondPublic(
        c,
        draftLeases.releaseDraftLease({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; draftId: string }),
          token: (await internalInput(c, c.req.valid("json"))).token,
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/discard",
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", draftRevisionSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        draftId: string;
      };
      return respondDrafts(
        c,
        drafts.discardDraft({
          context: requestContext(c),
          ...params,
          expectedRevision: (await internalInput(c, c.req.valid("json"))).expectedRevision,
        }),
      );
    },
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/attachments",
    v("param", mailboxAndIdParamSchema("draftId")),
    v("query", attachmentUploadQuerySchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as {
        mailboxId: string;
        draftId: string;
      };
      const query = await internalInput(c, c.req.valid("query"));
      const contentLength = c.req.header("content-length");
      if (contentLength == null) return respondPublic(c, fail(err.badInput("Attachment Content-Length is required")));
      const expectedSize = Number(contentLength);
      if (!Number.isSafeInteger(expectedSize) || expectedSize < 0) {
        return respondPublic(c, fail(err.badInput("Invalid attachment Content-Length")));
      }
      const body = c.req.raw.body;
      if (!body && expectedSize > 0) return respondPublic(c, fail(err.badInput("Attachment body is required")));
      return respondDrafts(
        c,
        draftUploads.uploadDraftAttachmentStream({
          context: requestContext(c),
          ...params,
          expectedRevision: query.expectedRevision,
          filename: query.filename,
          contentType: c.req.header("content-type") || "application/octet-stream",
          byteLength: expectedSize,
          stream: body ? Readable.fromWeb(body as never) : Readable.from([]),
        }),
      );
    },
  )
  .get(
    "/mailboxes/:mailboxId/drafts/:draftId/attachments/:attachmentId",
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        draftId: ResourceShortIdSchema,
        attachmentId: ResourceShortIdSchema,
      }),
    ),
    v("query", attachmentQuerySchema),
    async (c) => {
      const context = requestContext(c);
      const params = internalParams(c, c.req.valid("param"));
      return attachmentDownloadResponse(
        c,
        await drafts.openDraftAttachment({ context, ...params }),
        await internalInput(c, c.req.valid("query")),
        async (expectedBlobId) => {
          const current = await drafts.openDraftAttachment({
            context: mailboxAccess.withOneAccessRead(context),
            ...params,
          });
          if (!current.ok || current.data.blobId !== expectedBlobId) {
            throw Object.assign(new Error("Draft attachment access was revoked during transfer"), { code: "ACCESS_REVOKED" });
          }
        },
      );
    },
  )
  .delete(
    "/mailboxes/:mailboxId/drafts/:draftId/attachments/:attachmentId",
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        draftId: ResourceShortIdSchema,
        attachmentId: ResourceShortIdSchema,
      }),
    ),
    v("query", draftRevisionSchema),
    async (c) =>
      respondDrafts(
        c,
        drafts.removeDraftAttachment({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param")),
          expectedRevision: (await internalInput(c, c.req.valid("query"))).expectedRevision,
        }),
      ),
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/attachments/:attachmentId/links",
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        draftId: ResourceShortIdSchema,
        attachmentId: ResourceShortIdSchema,
      }),
    ),
    v("json", createAttachmentLinkInputSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param"));
      return respondPublic(
        c,
        projectAttachmentLinks(
          attachmentLinks.createPublicAttachmentLink({
            context: requestContext(c),
            mailboxId: params.mailboxId,
            sourceKind: "draft",
            sourceId: params.draftId,
            attachmentId: params.attachmentId,
            input: await internalInput(c, c.req.valid("json")),
          }),
        ),
      );
    },
  )
  .get("/mailboxes/:mailboxId/drafts/:draftId/attachment-uploads", v("param", mailboxAndIdParamSchema("draftId")), async (c) =>
    respondPublic(
      c,
      draftUploads.listDraftAttachmentUploads({
        context: requestContext(c),
        ...internalParams(c, c.req.valid("param") as { mailboxId: string; draftId: string }),
      }),
    ),
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/attachment-uploads",
    v("param", mailboxAndIdParamSchema("draftId")),
    v("json", createDraftAttachmentUploadSchema),
    async (c) =>
      respondPublic(
        c,
        draftUploads.createDraftAttachmentUpload({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; draftId: string }),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .get(
    "/mailboxes/:mailboxId/drafts/:draftId/attachment-uploads/:uploadId",
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        draftId: ResourceShortIdSchema,
        uploadId: z.string().uuid(),
      }),
    ),
    async (c) =>
      respondPublic(
        c,
        draftUploads.getDraftAttachmentUpload({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param")),
        }),
      ),
  )
  .patch(
    "/mailboxes/:mailboxId/drafts/:draftId/attachment-uploads/:uploadId",
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        draftId: ResourceShortIdSchema,
        uploadId: z.string().uuid(),
      }),
    ),
    v("query", attachmentChunkQuerySchema),
    async (c) => {
      const body = await readBoundedBody(c.req.raw.body, draftUploads.DRAFT_UPLOAD_CHUNK_BYTES);
      if (!body.ok) return respondPublic(c, body);
      return respondPublic(
        c,
        draftUploads.appendDraftAttachmentUpload({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param")),
          offset: (await internalInput(c, c.req.valid("query"))).offset,
          bytes: body.data,
        }),
      );
    },
  )
  .post(
    "/mailboxes/:mailboxId/drafts/:draftId/attachment-uploads/:uploadId/finalize",
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        draftId: ResourceShortIdSchema,
        uploadId: z.string().uuid(),
      }),
    ),
    v("json", draftRevisionSchema),
    async (c) =>
      respondDrafts(
        c,
        draftUploads.finalizeDraftAttachmentUpload({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param")),
          expectedRevision: (await internalInput(c, c.req.valid("json"))).expectedRevision,
        }),
      ),
  )
  .delete(
    "/mailboxes/:mailboxId/drafts/:draftId/attachment-uploads/:uploadId",
    v(
      "param",
      z.object({
        mailboxId: ResourceShortIdSchema,
        draftId: ResourceShortIdSchema,
        uploadId: z.string().uuid(),
      }),
    ),
    async (c) =>
      respondPublic(
        c,
        draftUploads.cancelDraftAttachmentUpload({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param")),
        }),
      ),
  )
  .post("/mailboxes/:mailboxId/commands", v("param", mailboxParamSchema), v("json", mailCommandInputSchema), async (c) =>
    respondCommands(
      c,
      commands.createMailCommand({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        input: await internalCommandInput(c, c.req.valid("json")),
      }),
    ),
  )
  .post("/mailboxes/:mailboxId/operator-actions", v("param", mailboxParamSchema), v("json", maintenanceCommandInputSchema), async (c) =>
    respondCommands(
      c,
      commands.createMaintenanceCommand({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        input: await internalInput(c, c.req.valid("json")),
      }),
    ),
  )
  .get("/mailboxes/:mailboxId/commands", v("param", mailboxParamSchema), v("query", commandListQuerySchema), async (c) =>
    respondCommands(c, commands.listCommands(requestContext(c), internalMailboxId(c), await internalInput(c, c.req.valid("query")))),
  )
  .post(
    "/mailboxes/:mailboxId/commands/outcomes",
    auth.readOnly,
    describeRoute({
      tags: ["Mail:Commands"],
      summary: "Read the current state of queued commands",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(mailCommandOutcomeSchema), "Each known command's state and error code"),
        400: jsonResponse(ErrorResponseSchema, "Invalid command IDs"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    v("param", mailboxParamSchema),
    v("json", mailCommandOutcomesInputSchema),
    async (c) => respondPublic(c, commands.getCommandOutcomes(requestContext(c), internalMailboxId(c), c.req.valid("json").commandIds)),
  )
  .get("/mailboxes/:mailboxId/commands/:commandId", v("param", mailboxAndIdParamSchema("commandId", z.uuid())), async (c) => {
    const params = internalParams(c, c.req.valid("param")) as {
      mailboxId: string;
      commandId: string;
    };
    return respondCommands(c, commands.getCommand(requestContext(c), params.mailboxId, params.commandId));
  })
  .post("/mailboxes/:mailboxId/commands/:commandId/cancel", v("param", mailboxAndIdParamSchema("commandId", z.uuid())), async (c) => {
    const params = internalParams(c, c.req.valid("param")) as {
      mailboxId: string;
      commandId: string;
    };
    return respondPublic(c, cancelSendCommand({ context: requestContext(c), ...params }));
  })
  .get("/mailboxes/:mailboxId/scheduled-sends", v("param", mailboxParamSchema), v("query", cursorQuerySchema), async (c) =>
    respondDeliveries(
      c,
      scheduledSends.listScheduledSends({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        ...(await internalInput(c, c.req.valid("query"))),
      }),
    ),
  )
  .post(
    "/mailboxes/:mailboxId/scheduled-sends/:scheduledSendId/cancel",
    v("param", mailboxAndIdParamSchema("scheduledSendId")),
    v("json", cancelScheduledSendInputSchema),
    async (c) =>
      respondDeliveries(
        c,
        scheduledSends.cancelScheduledSend({
          context: requestContext(c),
          ...internalParams(
            c,
            c.req.valid("param") as {
              mailboxId: string;
              scheduledSendId: string;
            },
          ),
          input: await internalInput(c, c.req.valid("json")),
        }),
      ),
  )
  .route("/", automationExportRoutes)
  .route("/", automationLogRoutes);

const adminApi = new Hono<MailApiContext>()
  .use("/admin/*", auth.requireRole("admin"))
  .use("/admin/mailboxes/:mailboxId", resolveMailboxParam)
  .use("/admin/mailboxes/:mailboxId/*", resolveMailboxParam)
  .use("/admin/kept/:mailboxId/:conversationId", resolveMailboxParam, resolveConversationParam)
  .use("/admin/kept/:mailboxId/:conversationId/*", resolveMailboxParam, resolveConversationParam)
  .get(
    "/admin/kept",
    describeRoute({
      summary: "List all kept conversations",
      tags: ["Mail:Admin"],
      responses: {
        200: jsonResponse(
          z.object({ items: z.array(keptConversationSummarySchema), nextCursor: z.string().nullable(), total: z.number() }),
          "Kept conversations",
        ),
        403: jsonResponse(ErrorResponseSchema, "Cloud administrator required"),
      },
    }),
    v("query", keptConversationListQuerySchema),
    async (c) => respondPublic(c, keptConversations.listKeptConversations(requestContext(c), c.req.valid("query"))),
  )
  .get(
    "/admin/kept/:mailboxId/:conversationId",
    describeRoute({
      summary: "Read kept conversation and audit history",
      tags: ["Mail:Admin"],
      responses: {
        200: jsonResponse(keptConversationDetailSchema, "Stored contents and latest 50 keep audit events"),
        403: jsonResponse(ErrorResponseSchema, "Cloud administrator required"),
        404: jsonResponse(ErrorResponseSchema, "Kept conversation not found"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    async (c) =>
      respondPublic(
        c,
        keptConversations.getKeptConversation(
          requestContext(c),
          internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
        ),
      ),
  )
  .get(
    "/admin/kept/:mailboxId/:conversationId/export",
    describeRoute({
      summary: "Export one kept conversation as JSON",
      tags: ["Mail:Admin"],
      responses: {
        200: jsonResponse(KeptConversationExportSchema, "Streamed JSON; attachment metadata only"),
        403: jsonResponse(ErrorResponseSchema, "Cloud administrator required"),
        404: jsonResponse(ErrorResponseSchema, "Kept conversation not found"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    async (c) => {
      const result = await keptConversations.exportKeptConversations(requestContext(c), [
        internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
      ]);
      if (!result.ok) return respondPublic(c, result);
      return c.body(result.data, 200, {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="kept-conversation-${c.req.param("conversationId")}.json"`,
        "Cache-Control": "no-store",
      });
    },
  )
  .post(
    "/admin/kept/export",
    auth.readOnly,
    describeRoute({
      summary: "Export up to 50 kept conversations as one JSON document",
      description: "Any missing or no-longer-kept reference rejects the whole request with 404.",
      tags: ["Mail:Admin"],
      responses: {
        200: jsonResponse(KeptConversationExportSchema, "Streamed JSON; attachment metadata only"),
        403: jsonResponse(ErrorResponseSchema, "Cloud administrator required"),
        404: jsonResponse(ErrorResponseSchema, "Kept conversation not found"),
      },
    }),
    v("json", keptExportBodySchema),
    async (c) => {
      const refs: { mailboxId: string; conversationId: string }[] = [];
      for (const item of c.req.valid("json").items) {
        const mailboxId = await publicResources.resolvePublicId("mailboxes", item.mailboxId);
        const conversationId = mailboxId
          ? await publicResources.resolveMailboxPublicId("conversations", mailboxId, item.conversationId)
          : null;
        if (!mailboxId || !conversationId) return respondPublic(c, fail(err.notFound("Kept conversation")));
        refs.push({ mailboxId, conversationId });
      }
      const result = await keptConversations.exportKeptConversations(requestContext(c), refs);
      if (!result.ok) return respondPublic(c, result);
      return c.body(result.data, 200, {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="kept-conversations-${new Date().toISOString().slice(0, 10)}.json"`,
        "Cache-Control": "no-store",
      });
    },
  )
  .delete(
    "/admin/kept/:mailboxId/:conversationId",
    describeRoute({
      summary: "Lift a conversation keep as a Cloud administrator",
      tags: ["Mail:Admin"],
      responses: {
        200: jsonResponse(conversationKeepReleaseResponseSchema, "Whether the keep was released"),
        403: jsonResponse(ErrorResponseSchema, "Cloud administrator required"),
        404: jsonResponse(ErrorResponseSchema, "Conversation not found"),
      },
    }),
    v("param", mailboxAndIdParamSchema("conversationId")),
    v("json", releaseKeepBodySchema),
    async (c) =>
      respondPublic(
        c,
        conversationKeeps.releaseConversationKeep({
          context: requestContext(c),
          ...internalParams(c, c.req.valid("param") as { mailboxId: string; conversationId: string }),
          reason: c.req.valid("json").reason,
        }),
      ),
  )
  .route("/", contactDirectoryRoutes)
  .get("/admin/operations", v("query", platformOperationsQuerySchema), async (c) =>
    respondPublic(c, operations.getPlatformMailOperations(requestContext(c), c.req.valid("query"))),
  )
  .get("/admin/mailboxes/:mailboxId/operations", v("param", mailboxParamSchema), async (c) =>
    respondPublic(c, operations.getPlatformMailboxOperation(requestContext(c), internalMailboxId(c))),
  )
  .get("/admin/mailboxes/:mailboxId/access", v("param", mailboxParamSchema), async (c) =>
    respondPublic(c, mailboxAccess.listMailboxAccessAsPlatformAdmin(requestContext(c), internalMailboxId(c))),
  )
  .post("/admin/mailboxes/:mailboxId/access", v("param", mailboxParamSchema), v("json", mailboxGrantAccessSchema), async (c) => {
    const input = await internalInput(c, c.req.valid("json"));
    if (input.permission === "none") return respondPublic(c, fail(err.badInput("Access permission cannot be none")));
    return respondPublic(
      c,
      mailboxAccess.grantMailboxAccessAsPlatformAdmin({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        principal: input.principal,
        permission: input.permission,
        scope: input.scope,
      }),
    );
  })
  .patch(
    "/admin/mailboxes/:mailboxId/access/:accessId",
    v("param", mailboxAndIdParamSchema("accessId", z.uuid())),
    v("json", mailboxUpdateAccessSchema),
    async (c) => {
      const params = internalParams(c, c.req.valid("param")) as { mailboxId: string; accessId: string };
      const { permission, scope } = await internalInput(c, c.req.valid("json"));
      if (permission === "none") return respondPublic(c, fail(err.badInput("Use DELETE to revoke access")));
      return respondPublic(
        c,
        mailboxAccess.updateMailboxAccessAsPlatformAdmin({
          context: requestContext(c),
          ...params,
          permission,
          scope,
        }),
      );
    },
  )
  .delete("/admin/mailboxes/:mailboxId/access/:accessId", v("param", mailboxAndIdParamSchema("accessId", z.uuid())), async (c) => {
    const params = internalParams(c, c.req.valid("param")) as { mailboxId: string; accessId: string };
    return respondPublic(
      c,
      mailboxAccess.revokeMailboxAccessAsPlatformAdmin({
        context: requestContext(c),
        ...params,
      }),
    );
  })
  .get("/admin/storage", async (c) => respondPublic(c, storageObservability.getMailStorageSummary(requestContext(c))))
  .post("/admin/storage/reconcile", async (c) => respondPublic(c, storageObservability.requestMailStorageReconciliation(requestContext(c))))
  .get("/admin/security/reports", v("query", mailSecurityListQuerySchema), async (c) =>
    respondPublic(c, security.listReports(requestContext(c), c.req.valid("query"))),
  )
  .patch(
    "/admin/security/reports/:reportId",
    v("param", z.object({ reportId: z.string().uuid() })),
    v("json", resolveMailSecurityReportInputSchema),
    async (c) =>
      respondPublic(
        c,
        security.resolveReport({
          context: requestContext(c),
          reportId: c.req.valid("param").reportId,
          ...(await internalInput(c, c.req.valid("json"))),
        }),
      ),
  )
  .get("/admin/security/policies", async (c) => respondPublic(c, security.listPolicies(requestContext(c))))
  .post("/admin/security/policies", v("json", createMailSecurityPolicyInputSchema), async (c) =>
    respondPublic(c, security.createPolicy({ context: requestContext(c), input: c.req.valid("json") })),
  )
  .patch(
    "/admin/security/policies/:policyId",
    v("param", z.object({ policyId: z.string().uuid() })),
    v("json", updateMailSecurityPolicyInputSchema),
    async (c) =>
      respondPublic(
        c,
        security.updatePolicy({ context: requestContext(c), policyId: c.req.valid("param").policyId, input: c.req.valid("json") }),
      ),
  )
  .delete("/admin/security/policies/:policyId", v("param", z.object({ policyId: z.string().uuid() })), async (c) =>
    respondPublic(c, security.deletePolicy(requestContext(c), c.req.valid("param").policyId)),
  )
  .get("/admin/security/protected-identities", async (c) => respondPublic(c, security.listProtectedIdentities(requestContext(c))))
  .post("/admin/security/protected-identities", v("json", createMailProtectedIdentityInputSchema), async (c) =>
    respondPublic(c, security.createProtectedIdentity({ context: requestContext(c), input: c.req.valid("json") })),
  )
  .delete("/admin/security/protected-identities/:identityId", v("param", z.object({ identityId: z.string().uuid() })), async (c) =>
    respondPublic(c, security.deleteProtectedIdentity(requestContext(c), c.req.valid("param").identityId)),
  )
  .get("/admin/security/settings", async (c) => respondPublic(c, security.getSettings(requestContext(c))))
  .patch("/admin/security/settings", v("json", updateMailSecuritySettingsInputSchema), async (c) =>
    respondPublic(c, security.updateSettings({ context: requestContext(c), ...c.req.valid("json") })),
  );

const authenticatedApi = new Hono<MailApiContext>()
  // Presence is ephemeral. Check OAuth write scope before resourceRoutes resolves mailbox IDs.
  .on(["PUT", "DELETE"], conversationPresencePath, oauthScopeByOperation, auth.requireOAuthScope("write", "admin"))
  .route("/", resourceRoutes)
  .route("/", adminApi)
  .route("/", mailOperationsApi);

// The live socket and the stub for tabs from before it own their authentication and rate limits.
const api = new Hono<MailApiContext>()
  .route("/live", mailLive.routes(mailLiveChannels))
  .route("/ws", legacyLiveRoutes)
  .use(rateLimit())
  .use(auth.requireRole("authenticated"))
  .route("/", authenticatedApi);

export default api;
export type ApiType = typeof api;
