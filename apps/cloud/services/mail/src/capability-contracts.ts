import {
  CapabilityFileMetadataSchema,
  CapabilitySemanticLinkSchema,
  CloudResourceReaderViewSchema,
  CloudResourceViewSchema,
} from "@k2b/cloud/contracts";
import { z } from "zod";
import {
  completeConversationsSchema,
  composeFormattingWarningsSchema,
  composeSafetyApprovalSchema,
  conversationCompletionResultSchema,
  draftEditableContentInputSchema,
  draftSendReviewSchema,
  folderDisplaySchema,
  MAIL_CONVERSATION_ASSIGNEE_LIMIT,
  MAIL_CONVERSATION_BATCH_LIMIT,
  type MailSearchExpression,
  mailAddressSchema,
  mailComposeFormatSchema,
  mailFocusViewSchema,
  mailPrioritySchema,
  mailSearchAllSchema,
  mailSearchAssignedToMeSchema,
  mailSearchAssigneeSchema,
  mailSearchDateSchema,
  mailSearchFlaggedSchema,
  mailSearchFolderIdSchema,
  mailSearchKeptSchema,
  mailSearchSizeSchema,
  mailSearchSnoozedSchema,
  mailSearchTermSchema,
  mailSearchUnreadSchema,
  mailSearchWorkStatusSchema,
  ResourceShortIdSchema,
} from "./contracts";

const TimestampSchema = z.string().datetime({ offset: true });
const NullableTimestampSchema = TimestampSchema.nullable();
const NullableTextSchema = z.string().nullable();
const UuidSchema = z.uuid();
const ConversationIdInputSchema = ResourceShortIdSchema.describe(
  "Exact mail.conversation ID returned by a conversation list, search, focus result, or typed conversation ref.",
);
const DraftIdInputSchema = ResourceShortIdSchema.describe("Exact mail.draft ID returned by List drafts or a typed draft ref.");
const ExpectedRevisionInputSchema = z.number().int().positive().describe("Current resource revision used for optimistic concurrency.");
const CursorSchema = z.string().min(1).max(2048).optional().describe("Opaque cursor returned by the previous page.");
const LimitSchema = z.number().int().min(1).max(100).default(25).describe("Maximum number of results to return.");
const PageInputShape = { cursor: CursorSchema, limit: LimitSchema };
const VocabularyLimitSchema = z.number().int().min(1).max(50).default(25).describe("Maximum number of results to return.");
const VocabularyPageInputShape = { cursor: CursorSchema, limit: VocabularyLimitSchema };
const OptionalResourceLinksShape = { links: z.array(CapabilitySemanticLinkSchema).min(1).max(10).optional() };
const resourceRefSchema = <Type extends string>(type: Type) => z.object({ type: z.literal(type), id: ResourceShortIdSchema }).strict();
const MailboxRefSchema = resourceRefSchema("mail.mailbox");
const ConversationRefSchema = resourceRefSchema("mail.conversation");
const MessageRefSchema = resourceRefSchema("mail.message");
const DraftRefSchema = resourceRefSchema("mail.draft");
const DeliveryRefSchema = resourceRefSchema("mail.delivery");
const CommentRefSchema = resourceRefSchema("mail.comment");
const AttachmentRefSchema = resourceRefSchema("mail.attachment");
const SenderIdentityRefSchema = resourceRefSchema("mail.sender-identity");
const FolderRefSchema = resourceRefSchema("mail.folder");
const TagRefSchema = resourceRefSchema("mail.tag");
export const MessageDraftInputSchema = z
  .object({
    senderIdentityId: ResourceShortIdSchema.describe("Verified sender identity in the message's mailbox."),
  })
  .strict();
export const MessageArchiveInputSchema = z
  .object({
    sourceFolderId: ResourceShortIdSchema.describe("The message's current, unambiguous source folder."),
  })
  .strict();
// Mail's own lists keep the shape they had: a result's Actions and place belong to its search row, not to these
const compactResourceViewSchema = <Type extends string>(type: Type, previewLimit = 240) =>
  CloudResourceViewSchema.omit({ icon: true, priority: true, metadata: true, actions: true, location: true })
    .extend({ ref: resourceRefSchema(type), preview: z.string().max(previewLimit).optional() })
    .strict();
const CapabilityMailSearchLeafSchema = z.discriminatedUnion("type", [
  mailSearchTermSchema,
  mailSearchDateSchema,
  mailSearchSizeSchema,
  mailSearchWorkStatusSchema,
  mailSearchAssigneeSchema,
  mailSearchSnoozedSchema,
  mailSearchAllSchema,
  mailSearchKeptSchema,
  mailSearchFolderIdSchema,
  mailSearchUnreadSchema,
  mailSearchFlaggedSchema,
  mailSearchAssignedToMeSchema,
]);
const CapabilityMailSearchExpressionSchema: z.ZodType<MailSearchExpression> = z.union([
  mailSearchTermSchema,
  mailSearchDateSchema,
  mailSearchSizeSchema,
  mailSearchWorkStatusSchema,
  mailSearchAssigneeSchema,
  mailSearchSnoozedSchema,
  mailSearchAllSchema,
  mailSearchKeptSchema,
  mailSearchFolderIdSchema,
  mailSearchUnreadSchema,
  mailSearchFlaggedSchema,
  mailSearchAssignedToMeSchema,
  z
    .object({
      type: z.literal("and").describe("Require every nested expression."),
      expressions: z.array(CapabilityMailSearchLeafSchema).min(1).max(20).describe("Leaf expressions that must all match."),
    })
    .strict(),
  z
    .object({
      type: z.literal("or").describe("Require at least one nested expression."),
      expressions: z.array(CapabilityMailSearchLeafSchema).min(1).max(20).describe("Alternative leaf expressions."),
    })
    .strict(),
  z
    .object({
      type: z.literal("not").describe("Negate one nested expression."),
      expression: CapabilityMailSearchLeafSchema.describe("Leaf expression that must not match."),
    })
    .strict(),
]);

export const MailboxDataSchema = z
  .object({
    view: CloudResourceReaderViewSchema,
    id: ResourceShortIdSchema,
    name: z.string().min(1).max(160),
    description: z.string().max(2000).nullable(),
    descriptionTruncated: z.boolean(),
    permission: z.enum(["read", "write", "admin"]),
    health: z.enum([
      "disconnected",
      "verifying",
      "bootstrapping",
      "active",
      "auth_required",
      "degraded",
      "reconnecting",
      "connection_required",
      "paused",
    ]),
    healthReason: z.string().max(1000).nullable(),
    healthReasonTruncated: z.boolean(),
    syncEnabled: z.boolean(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();
const MailboxAccessScopeSchema = z
  .enum(["mailbox", "assigned"])
  .describe("assigned: the permission covers only conversations assigned to the caller, who cannot start new mail there.");
export const MailboxListDataSchema = z
  .array(
    compactResourceViewSchema("mail.mailbox").extend({
      permission: z.enum(["read", "write", "admin"]),
      accessScope: MailboxAccessScopeSchema,
      health: MailboxDataSchema.shape.health,
      healthReason: z.string().max(240).optional(),
      syncEnabled: z.boolean(),
      unreadCount: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("Unread conversations, not individual messages; same count as the Mail overview."),
      needsActionCount: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("Visible conversations needing action; excludes snoozed conversations, as in the Mail overview."),
    }),
  )
  .max(100);
export const MailboxListInputSchema = z
  .object({
    query: z.string().trim().max(500).optional().describe("Optional mailbox name or description search."),
    minimumPermission: z.enum(["read", "write", "admin"]).default("read").describe("Minimum mailbox permission to include."),
    cursor: CursorSchema,
    limit: LimitSchema,
  })
  .strict();
export const MailboxBrowseDataSchema = z
  .array(
    compactResourceViewSchema("mail.mailbox")
      .extend({
        permission: z.enum(["read", "write", "admin"]),
        accessScope: MailboxAccessScopeSchema,
        unreadCount: z.number().int().nonnegative(),
        needsActionCount: z.number().int().nonnegative(),
        problem: z
          .string()
          .max(240)
          .optional()
          .describe("Sync problem: counts may be stale. Absent does not guarantee provider freshness."),
      })
      .strict(),
  )
  .max(100);
const resourceReadInputSchema = (type: string, source: string) =>
  z.object({ id: ResourceShortIdSchema.describe(`Exact ${type} ID returned by ${source} or a typed resource ref.`) }).strict();
export const MailboxReadInputSchema = resourceReadInputSchema("mail.mailbox", "List mailboxes");
export const ConversationReadInputSchema = resourceReadInputSchema("mail.conversation", "a conversation list, search, or focus result");
export const MessageReadInputSchema = resourceReadInputSchema("mail.message", "List conversation messages or Search mail").extend({
  waitForHydration: z
    .boolean()
    .optional()
    .describe(
      "Wait up to 30 seconds for the whole message, text and attachments. Repeat while hydrationStatus is not complete, within your original deadline. Terminal hydration failure returns MAIL_MESSAGE_HYDRATION_FAILED.",
    ),
  waitForText: z
    .boolean()
    .optional()
    .describe(
      "Wait up to 30 seconds for the text only. A large message has its text before its attachments; attachmentsState says whether they are loaded. waitForHydration takes precedence.",
    ),
});
export const MessageContentReadInputSchema = MessageReadInputSchema.omit({ waitForHydration: true, waitForText: true })
  .extend({
    offset: z.number().int().nonnegative().default(0).describe("UTF-8 byte offset; continue with nextOffset."),
    length: z
      .number()
      .int()
      .min(256)
      .max(64 * 1024)
      .default(16 * 1024)
      .describe("Maximum UTF-8 bytes of plain text."),
  })
  .strict();
export const MessageContentReadDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    mailboxId: ResourceShortIdSchema,
    conversationId: ResourceShortIdSchema.nullable(),
    subject: z.string().max(998),
    text: z
      .string()
      .max(64 * 1024)
      .nullable(),
    offset: z.number().int().nonnegative(),
    length: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    nextOffset: z.number().int().positive().nullable(),
    trust: z.literal("untrusted"),
  })
  .strict();
export const AttachmentReadInputSchema = resourceReadInputSchema("mail.attachment", "message attachment metadata");
export const DraftReadInputSchema = resourceReadInputSchema("mail.draft", "List drafts");
export const CommentReadInputSchema = resourceReadInputSchema("mail.comment", "List conversation comments");
export const ReminderReadInputSchema = resourceReadInputSchema("mail.reminder", "Get personal reminder");
export const DeliveryReadInputSchema = resourceReadInputSchema("mail.delivery", "List waiting deliveries");

export const SenderIdentityDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    mailboxId: ResourceShortIdSchema,
    label: z.string().min(1).max(200),
    displayName: z.string().max(200),
    fromAddress: z.email(),
    replyTo: z.email().nullable(),
    defaultCc: z.array(mailAddressSchema).max(10),
    defaultBcc: z.array(mailAddressSchema).max(10),
    recipientsTruncated: z.boolean(),
    defaultFormat: mailComposeFormatSchema,
    defaultPriority: mailPrioritySchema,
    defaultDeliveryReceipt: z.boolean(),
    defaultReadReceipt: z.boolean(),
    isDefault: z.boolean(),
    status: z.enum(["unverified", "verified", "rejected"]),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();
export const SenderIdentityListDataSchema = z
  .array(
    z
      .object({
        ref: SenderIdentityRefSchema,
        label: z.string().min(1).max(200),
        displayName: z.string().max(200),
        fromAddress: z.email(),
        replyTo: z.email().nullable(),
        defaultCc: z.array(mailAddressSchema).max(10),
        defaultBcc: z.array(mailAddressSchema).max(10),
        recipientsTruncated: z.boolean(),
        defaultFormat: mailComposeFormatSchema,
        defaultPriority: mailPrioritySchema,
        defaultDeliveryReceipt: z.boolean(),
        defaultReadReceipt: z.boolean(),
        isDefault: z.boolean(),
        status: z.enum(["unverified", "verified", "rejected"]),
      })
      .strict(),
  )
  .max(100);
export const SenderIdentityListInputSchema = z.object({ ...VocabularyPageInputShape }).strict();

export const MailboxMemberDataSchema = z
  .object({
    id: UuidSchema,
    uid: z.string().min(1),
    displayName: z.string().min(1),
    permission: z.enum(["read", "write", "admin"]),
  })
  .strict();
export const MailboxMemberListDataSchema = z.array(MailboxMemberDataSchema).max(100);
export const MailboxMemberListInputSchema = z
  .object({
    query: z.string().trim().max(500).optional().describe("Optional member name or user identifier search."),
    cursor: CursorSchema,
    limit: LimitSchema,
  })
  .strict();

export const FolderDataSchema = z
  .object({
    ref: FolderRefSchema,
    parentId: ResourceShortIdSchema.nullable(),
    title: z.string().min(1).max(240),
    role: z.string().min(1),
    selectable: z.boolean(),
    display: folderDisplaySchema,
    effectiveDisplay: folderDisplaySchema,
    displayInheritedFromFolderId: ResourceShortIdSchema.nullable(),
    displayNeutral: z.boolean(),
    total: z.number().int().nonnegative(),
    unread: z.number().int().nonnegative(),
    ...OptionalResourceLinksShape,
  })
  .strict();
export const FolderListDataSchema = z.array(FolderDataSchema).max(100);
export const FolderListInputSchema = z.object({ ...VocabularyPageInputShape }).strict();
export const FolderDisplaySetInputSchema = z
  .object({
    folderId: ResourceShortIdSchema.describe("Folder ID returned by folder.list."),
    display: folderDisplaySchema.describe(
      "everywhere shows the folder's mail in All mail and the work views; folder_only keeps it inside the folder; hidden also hides the folder.",
    ),
  })
  .strict();
export const FolderDisplayDataSchema = z
  .object({
    folderId: ResourceShortIdSchema,
    display: folderDisplaySchema,
    effectiveDisplay: folderDisplaySchema,
    displayInheritedFromFolderId: ResourceShortIdSchema.nullable(),
  })
  .strict();

export const ConversationDataSchema = compactResourceViewSchema("mail.conversation")
  .extend({
    revision: z.number().int().positive().optional().describe("Current collaboration revision for state changes."),
    reference: z.string().max(160).optional(),
    participants: z.string().max(240),
    latestMessageAt: TimestampSchema,
    workStatus: z.enum(["needs_action", "waiting", "done"]),
    snoozedUntil: TimestampSchema.optional(),
    unread: z.boolean(),
    folderIds: z.array(ResourceShortIdSchema).max(20),
    foldersTruncated: z.boolean(),
    flagged: z.boolean(),
    hasAttachments: z.boolean(),
    messageCount: z.number().int().nonnegative(),
  })
  .strict();
export const ConversationListDataSchema = z.array(ConversationDataSchema).max(100);
export const ConversationListInputSchema = z
  .object({
    folderId: ResourceShortIdSchema.nullable().optional().describe("Optional provider folder ID filter."),
    workStatus: z.enum(["needs_action", "waiting", "done"]).nullable().optional().describe("Optional collaboration work-status filter."),
    unread: z.boolean().nullable().optional().describe("Optional unread-state filter; true returns only conversations with unread mail."),
    view: z
      .enum(["needs_action", "mine", "unassigned", "waiting", "done", "snoozed", "recently_active", "kept"])
      .nullable()
      .optional()
      .describe("Optional saved work queue view."),
    includeDone: z
      .boolean()
      .optional()
      .describe("Also list done and snoozed conversations, which the list leaves out without a view, work status, or filing folder."),
    cursor: CursorSchema,
    limit: VocabularyLimitSchema,
  })
  .strict();

export const ConversationFocusDataSchema = compactResourceViewSchema("mail.conversation")
  .extend({
    sourceFolderId: ResourceShortIdSchema.nullable()
      .optional()
      .describe("Only set when all active placements share one folder; otherwise choose a source with conversation.list."),
    revision: z.number().int().positive().optional().describe("Current collaboration revision for state changes."),
    mailboxId: ResourceShortIdSchema,
    mailboxName: z.string().min(1).max(160),
    participants: z.string().max(240),
    latestMessageAt: TimestampSchema,
    workStatus: z.enum(["needs_action", "waiting", "done"]),
    unread: z.boolean(),
    flagged: z.boolean(),
    hasAttachments: z.boolean(),
  })
  .strict();
export const ConversationFocusListDataSchema = z.array(ConversationFocusDataSchema).max(100);
export const ConversationFocusInputSchema = z
  .object({
    view: mailFocusViewSchema.default("mine").describe("Cross-mailbox work queue to list."),
    cursor: CursorSchema,
    limit: VocabularyLimitSchema,
  })
  .strict();

export const ConversationSearchInputSchema = z
  .object({
    expression: CapabilityMailSearchExpressionSchema.describe("Structured, bounded mail search expression."),
    sort: z.enum(["relevance", "newest"]).default("relevance").describe("Result ordering."),
    cursor: CursorSchema,
    limit: VocabularyLimitSchema,
  })
  .strict();
export const AttachmentSearchMatchDataSchema = z
  .object({
    ref: AttachmentRefSchema,
    messageRef: MessageRefSchema,
    title: z.string().min(1).max(255),
    preview: z.string().max(240),
    links: z.array(CapabilitySemanticLinkSchema).min(2).max(2),
  })
  .strict();
export const ConversationSearchItemDataSchema = ConversationDataSchema.extend({
  folderPath: z.string().max(500).nullable(),
  attachmentMatch: AttachmentSearchMatchDataSchema.nullable(),
}).strict();
export const ConversationSearchDataSchema = z.array(ConversationSearchItemDataSchema).max(100);

export const ConversationRelatedInputSchema = z
  .object({
    conversationId: ConversationIdInputSchema.describe("Conversation whose related Mail should be found."),
    limit: z.number().int().min(1).max(10).default(5).describe("Maximum number of related conversations to return."),
  })
  .strict();
export const ConversationRelatedReasonSchema = z
  .object({
    kind: z.enum(["participant", "subject"]),
    value: z.string().min(1).max(500),
  })
  .strict();
export const ConversationRelatedDataSchema = z
  .array(
    z
      .object({
        ref: ConversationRefSchema,
        title: z.string().max(500),
        participants: z.string().max(240),
        latestMessageAt: TimestampSchema,
        preview: z.string().max(240).optional(),
        reasons: z.array(ConversationRelatedReasonSchema).min(1).max(6),
        links: z.array(CapabilitySemanticLinkSchema).min(1).max(10),
      })
      .strict(),
  )
  .max(10);

export const ConversationBySenderInputSchema = z
  .object({
    email: z.email().max(320).describe("Exact sender From address."),
    excludeConversationId: ConversationIdInputSchema.optional().describe("Open conversation to leave out of the preview and total."),
    limit: z.number().int().min(1).max(5).default(5).describe("Maximum number of sender conversations to return, at most five."),
  })
  .strict();
export const ConversationBySenderDataSchema = z
  .object({
    items: z.array(ConversationRelatedDataSchema.element.omit({ reasons: true })).max(5),
    total: z.number().int().nonnegative(),
  })
  .strict();

const AddressDataSchema = z.object({ name: z.string().max(200).nullable(), address: z.email() }).strict();
export const AttachmentDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    filename: z.string().max(255).nullable(),
    contentType: z.string().min(1).max(255),
    sizeBytes: z.number().int().nonnegative(),
    downloadHref: z.string().startsWith("/api/mail/"),
  })
  .strict();
export const AttachmentExtractionStatusSchema = z.enum([
  "pending",
  "complete",
  "unsupported",
  "encrypted",
  "ocr_required",
  "resource_limit",
  "malformed",
  "failed",
]);
export const AttachmentExtractionMetadataSchema = z
  .object({
    status: AttachmentExtractionStatusSchema,
    extractorVersion: z.string().min(1).max(100),
    available: z.boolean(),
    format: z.string().max(100).nullable(),
    inputBytes: z.number().int().nonnegative().nullable(),
    outputBytes: z.number().int().nonnegative().nullable(),
    truncated: z.boolean(),
    errorCode: z.string().max(100).nullable(),
    updatedAt: TimestampSchema.nullable(),
  })
  .strict();
const AttachmentsStateSchema = z.enum(["complete", "loading", "failed", "too_large"]);
export const AttachmentReadDataSchema = AttachmentDataSchema.extend({
  extraction: AttachmentExtractionMetadataSchema,
  state: AttachmentsStateSchema.optional().describe(
    "Whether Mail has the file: loading until the message is complete, failed until a person loads it again, too_large when Mail never loads it.",
  ),
}).strict();
export const AttachmentContentReadInputSchema = z
  .object({
    id: ResourceShortIdSchema.describe("Stable attachment ID."),
    offset: z.number().int().nonnegative().default(0).describe("UTF-8 byte offset. Continue with nextOffset from the previous page."),
    length: z
      .number()
      .int()
      .min(256)
      .max(64 * 1024)
      .default(16 * 1024)
      .describe("Maximum UTF-8 bytes to return."),
  })
  .strict();
export const AttachmentContentReadDataSchema = AttachmentReadDataSchema.extend({
  messageId: ResourceShortIdSchema,
  markdown: z
    .string()
    .max(64 * 1024)
    .nullable(),
  offset: z.number().int().nonnegative(),
  length: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative().nullable(),
  nextOffset: z.number().int().positive().nullable(),
  trust: z.literal("untrusted"),
}).strict();
const HeaderDataSchema = z
  .object({
    name: z.string().min(1).max(128),
    value: z.string().max(2048),
  })
  .strict();
/** Provider-state snapshots accept at most 1,024 keywords; keep rule matching at that same bound. */
export const MESSAGE_KEYWORD_LIMIT = 1024;
export const MessageSummaryDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    mailboxId: ResourceShortIdSchema,
    conversationId: ResourceShortIdSchema.nullable(),
    subject: z.string().max(998),
    subjectTruncated: z.boolean(),
    messageId: z.string().max(998).nullable(),
    internalDate: TimestampSchema,
    sentAt: NullableTimestampSchema,
    from: z.array(AddressDataSchema).max(5),
    to: z.array(AddressDataSchema).max(5),
    addressesTruncated: z.boolean(),
    flags: z.array(z.string().max(128)).max(10),
    flagsTruncated: z.boolean(),
    keywords: z.array(z.string().max(128)).max(MESSAGE_KEYWORD_LIMIT),
    keywordsTruncated: z.boolean(),
    hydrationStatus: z.string().min(1).max(100),
    remoteAvailable: z.boolean(),
  })
  .strict();
export const NavigableMessageSummaryDataSchema = MessageSummaryDataSchema.extend({
  ref: MessageRefSchema,
  ...OptionalResourceLinksShape,
}).strict();
export const MessageListItemDataSchema = compactResourceViewSchema("mail.message")
  .extend({
    internalDate: TimestampSchema,
    sentAt: NullableTimestampSchema,
    from: z.array(AddressDataSchema).max(3),
    to: z.array(AddressDataSchema).max(3),
    addressesTruncated: z.boolean(),
    unread: z.boolean(),
    flagged: z.boolean(),
    hasAttachments: z.boolean(),
    contentStatus: z.string().min(1).max(100),
    remoteAvailable: z.boolean(),
  })
  .strict();
export const MessageListDataSchema = z.array(MessageListItemDataSchema).max(100);
export const MessageListInputSchema = z
  .object({
    conversationId: ConversationIdInputSchema,
    cursor: CursorSchema,
    limit: VocabularyLimitSchema,
  })
  .strict();
export const MessageDataSchema = MessageSummaryDataSchema.extend({
  from: z.array(AddressDataSchema).max(20),
  to: z.array(AddressDataSchema).max(20),
  contentType: z.string().max(255).nullable(),
  sizeBytes: z.number().int().nonnegative(),
  replyTo: z.array(AddressDataSchema).max(20),
  cc: z.array(AddressDataSchema).max(20),
  detailAddressesTruncated: z.boolean(),
  headers: z.array(HeaderDataSchema).max(25),
  headersTruncated: z.boolean(),
  text: z
    .string()
    .max(96 * 1024)
    .nullable(),
  bodyTruncated: z.boolean(),
  attachments: z.array(AttachmentDataSchema).max(50),
  attachmentsTruncated: z.boolean(),
  attachmentsState: AttachmentsStateSchema.optional().describe(
    "Whether the attachments can be opened. loading: they follow by themselves. failed: a person has to load them again. too_large: only the text is available.",
  ),
  delivery: z
    .object({
      id: ResourceShortIdSchema,
      state: z.string().min(1),
      scheduledAt: TimestampSchema,
      undoUntil: NullableTimestampSchema,
      acceptedAt: NullableTimestampSchema,
      errorCode: z.string().max(200).nullable(),
      errorMessage: z.string().max(1000).nullable(),
    })
    .strict()
    .nullable(),
}).strict();

export const ConversationGetDataSchema = z
  .object({
    keep: z.object({ keptAt: TimestampSchema, keptBy: z.string() }).strict().nullable(),
    mailboxId: ResourceShortIdSchema,
    conversationId: ResourceShortIdSchema,
    summary: z
      .string()
      .max(50_000)
      .nullable()
      .describe("Shared editable conversation context. It can be absent or lag behind the latest messages."),
    summaryRevision: z.number().int().positive().describe("Revision to use when updating the shared summary."),
    collaboration: z
      .object({
        assignees: z
          .array(
            z
              .object({
                id: UuidSchema,
                uid: z.string(),
                displayName: z.string(),
                avatarHash: NullableTextSchema,
                type: z.enum(["user", "service_account"]).optional(),
                serviceAccountKind: z.enum(["standalone", "agent", "resource_bound"]).optional(),
              })
              .strict(),
          )
          .max(MAIL_CONVERSATION_ASSIGNEE_LIMIT),
        workStatus: z.enum(["needs_action", "waiting", "done"]),
        snoozedUntil: NullableTimestampSchema,
        revision: z.number().int().positive(),
      })
      .strict(),
    tags: z
      .array(z.object({ id: ResourceShortIdSchema, name: z.string(), color: z.string(), revision: z.number().int().positive() }).strict())
      .max(100),
    messages: z.array(MessageListItemDataSchema).max(5),
    messagesTruncated: z.boolean().describe("True when earlier messages exist outside this latest-message window."),
  })
  .strict();

const DraftAttachmentDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    filename: z.string().max(255),
    contentType: z.string().max(255),
    byteLength: z.number().int().nonnegative(),
    contentHash: z.string().length(64),
    position: z.number().int().nonnegative(),
    createdAt: TimestampSchema,
  })
  .strict();
export const DraftDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    signatureTemplateId: ResourceShortIdSchema.nullable(),
    quoteSource: draftEditableContentInputSchema.shape.quoteSource,
    mailboxId: ResourceShortIdSchema,
    conversationId: ResourceShortIdSchema.nullable(),
    intent: z.enum(["new", "reply", "reply_all", "forward"]),
    sourceMessageId: ResourceShortIdSchema.nullable(),
    senderIdentityId: ResourceShortIdSchema,
    to: z.array(mailAddressSchema).max(50),
    cc: z.array(mailAddressSchema).max(50),
    bcc: z.array(mailAddressSchema).max(50),
    subject: z.string().max(998),
    body: z.string().max(64 * 1024),
    bodyTruncated: z.boolean(),
    editableSnapshotComplete: z
      .boolean()
      .optional()
      .describe(
        "False means this bounded response must not be used as a complete draft.update replacement. Use draft.patch to preserve omitted content.",
      ),
    format: mailComposeFormatSchema,
    priority: mailPrioritySchema,
    requestDeliveryReceipt: z.boolean(),
    requestReadReceipt: z.boolean(),
    toTruncated: z.boolean(),
    ccTruncated: z.boolean(),
    bccTruncated: z.boolean(),
    attachments: z.array(DraftAttachmentDataSchema).max(50),
    attachmentsTruncated: z.boolean(),
    suggestion: z.boolean(),
    consolidatedCount: z.number().int().nonnegative(),
    revision: z.number().int().positive(),
    state: z.enum(["draft", "scheduled", "sending", "sent", "discarded"]),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();
export const DraftSummaryDataSchema = compactResourceViewSchema("mail.draft")
  .extend({
    conversationId: ResourceShortIdSchema.nullable(),
    intent: z.enum(["new", "reply", "reply_all", "forward"]),
    senderIdentityId: ResourceShortIdSchema,
    recipients: z.string().max(320),
    recipientsTruncated: z.boolean(),
    attachmentCount: z.number().int().nonnegative(),
    suggestion: z.boolean(),
    consolidatedCount: z.number().int().nonnegative(),
    revision: z.number().int().positive(),
    state: z.enum(["draft", "scheduled", "sending", "sent", "discarded"]),
    updatedAt: TimestampSchema,
  })
  .strict();
export const DraftListDataSchema = z.array(DraftSummaryDataSchema).max(100);
export const DraftMutationDataSchema = z
  .object({
    creationOutcome: z.enum(["created", "existing", "suggestion_skipped"]).optional(),
    id: ResourceShortIdSchema,
    signatureTemplateId: ResourceShortIdSchema.nullable(),
    quoteSource: draftEditableContentInputSchema.shape.quoteSource,
    conversationId: ResourceShortIdSchema.nullable(),
    attachments: z
      .array(
        z
          .object({
            id: ResourceShortIdSchema,
            filename: z.string().max(255),
            contentType: z.string().max(255),
            byteLength: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .max(50),
    attachmentsTruncated: z.boolean(),
    suggestion: z.boolean(),
    consolidatedCount: z.number().int().nonnegative(),
    revision: z.number().int().positive(),
    state: z.enum(["draft", "scheduled", "sending", "sent", "discarded"]),
    formattingWarnings: composeFormattingWarningsSchema
      .optional()
      .describe("HTML in the Markdown body that email removes: unsupported elements, attributes such as class or style, and links."),
  })
  .strict();
export const DraftListInputSchema = z.object({ ...PageInputShape }).strict();
export const DraftSendReviewInputSchema = z.object({ draftId: DraftIdInputSchema, expectedRevision: ExpectedRevisionInputSchema }).strict();
/** Outcome checks retain their domain-only call shape, as required by Cloud's review contract. */
export const DraftSendCheckInputSchema = DraftSendReviewInputSchema.extend({
  mailboxId: ResourceShortIdSchema.describe("Exact mail.mailbox ID returned by List mailboxes or a typed mailbox ref."),
});
export const DraftSendReviewDataSchema = draftSendReviewSchema;

const InlineAttachmentInputSchema = z
  .object({
    filename: z.string().trim().min(1).max(255).describe("Attachment filename shown to recipients."),
    contentType: z.string().trim().min(1).max(255).default("application/octet-stream").describe("Attachment MIME type."),
    base64: z
      .string()
      .min(1)
      .max(140 * 1024)
      .describe("Base64-encoded content; decoded content is limited to 105 KiB."),
  })
  .strict();
export const DraftCreateInputSchema = z
  .object({
    senderIdentityId: ResourceShortIdSchema.describe("Verified sender-identity ID."),
    signatureTemplateId: draftEditableContentInputSchema.shape.signatureTemplateId,
    quoteSource: draftEditableContentInputSchema.shape.quoteSource
      .removeDefault()
      .optional()
      .describe(
        "Append the readable source message after the signature using this locale and time zone; null leaves it out. Omitted, a reply or reply all with a source message or conversation quotes it in the request's locale and the installation's time zone (UTC without one), unless the body quotes on its own (a Markdown quote line or an HTML blockquote).",
      ),
    to: z.array(mailAddressSchema).max(200).default([]).describe("Primary recipients."),
    cc: z.array(mailAddressSchema).max(200).default([]).describe("Carbon-copy recipients."),
    bcc: z.array(mailAddressSchema).max(200).default([]).describe("Blind-carbon-copy recipients."),
    subject: z.string().max(998).default("").describe("Message subject."),
    body: z
      .string()
      .max(64 * 1024)
      .default("")
      .describe("Editable message body, limited to 64 KiB, in the selected format."),
    format: mailComposeFormatSchema.default("markdown").describe("Editable message body format."),
    priority: mailPrioritySchema.default("normal").describe("Message priority hint."),
    requestDeliveryReceipt: z.boolean().default(false).describe("Whether to request a delivery receipt."),
    requestReadReceipt: z.boolean().default(false).describe("Whether to request a read receipt."),
    intent: z
      .enum(["new", "reply", "reply_all", "forward"])
      .default("new")
      .describe("Compose intent. A reply without recipients or subject derives them from the source message."),
    conversationId: ResourceShortIdSchema.nullable().optional().describe("Conversation ID for a reply or forward."),
    sourceMessageId: ResourceShortIdSchema.nullable().optional().describe("Source message ID for a reply or forward."),
    includeSourceAttachments: z.boolean().default(false).describe("Whether to copy eligible source attachments."),
    attachments: z.array(InlineAttachmentInputSchema).max(1).default([]).describe("Optional small inline attachment to add to the draft."),
  })
  .strict();
export const DraftUpdateInputSchema = z
  .object({
    draftId: DraftIdInputSchema,
    expectedRevision: ExpectedRevisionInputSchema,
    draft: draftEditableContentInputSchema.describe("Complete editable draft content replacing the current content."),
  })
  .strict();
export const DraftSwitchIntentInputSchema = z
  .object({
    draftId: DraftIdInputSchema,
    expectedRevision: ExpectedRevisionInputSchema,
    intent: z.enum(["reply", "reply_all", "forward"]).describe("Reply mode to derive from the source message, preserving body text."),
  })
  .strict();
export const DraftAcknowledgeConsolidationInputSchema = z.object({ draftId: DraftIdInputSchema }).strict();
export const DraftPatchInputSchema = z
  .object({
    draftId: DraftIdInputSchema,
    expectedRevision: ExpectedRevisionInputSchema,
    patch: z
      .object({
        senderIdentityId: ResourceShortIdSchema.optional().describe("Replacement verified sender identity."),
        signatureTemplateId: draftEditableContentInputSchema.shape.signatureTemplateId,
        quoteSource: draftEditableContentInputSchema.shape.quoteSource
          .removeDefault()
          .optional()
          .describe("Append or remove the source quote; omitted preserves the current choice."),
        to: z.array(mailAddressSchema).max(200).optional().describe("Replace all primary recipients; [] clears them."),
        cc: z.array(mailAddressSchema).max(200).optional().describe("Replace all carbon-copy recipients."),
        bcc: z.array(mailAddressSchema).max(200).optional().describe("Replace all blind-copy recipients."),
        subject: z.string().max(998).optional().describe("Replacement subject."),
        body: z
          .string()
          .max(64 * 1024)
          .optional()
          .describe("Replacement body in the selected format."),
        format: mailComposeFormatSchema.optional().describe("Body format."),
        priority: mailPrioritySchema.optional().describe("Message priority."),
        requestDeliveryReceipt: z.boolean().optional().describe("Request a delivery receipt."),
        requestReadReceipt: z.boolean().optional().describe("Request a read receipt."),
      })
      .strict()
      .refine((value) => Object.values(value).some((field) => field !== undefined), "Provide at least one field to change.")
      .describe("Fields to replace; omitted fields remain unchanged. Recipient arrays replace the entire list."),
  })
  .strict();
export const DraftDiscardInputSchema = z.object({ draftId: DraftIdInputSchema, expectedRevision: ExpectedRevisionInputSchema }).strict();
export const DraftAttachmentAddInputSchema = z
  .object({
    draftId: DraftIdInputSchema,
    expectedRevision: ExpectedRevisionInputSchema,
    attachment: InlineAttachmentInputSchema.describe("Attachment to add."),
  })
  .strict();
export const DraftAttachmentImportInputSchema = z.strictObject({
  draftId: DraftIdInputSchema,
  expectedRevision: ExpectedRevisionInputSchema,
  file: CapabilityFileMetadataSchema.describe("FileRef to attach to the draft; never sends the message."),
});
export const DraftAttachmentImportDataSchema = z.strictObject({
  draftId: ResourceShortIdSchema,
  uploadId: z.uuid(),
  revision: z.number().int().positive().optional(),
});
export const DraftAttachmentRemoveInputSchema = z
  .object({
    draftId: DraftIdInputSchema,
    attachmentId: ResourceShortIdSchema.describe("Draft attachment ID."),
    expectedRevision: ExpectedRevisionInputSchema,
  })
  .strict();
export const DraftSendInputSchema = z
  .object({
    draftId: DraftIdInputSchema,
    expectedRevision: ExpectedRevisionInputSchema,
    subject: z.string().max(998).optional().describe("Replacement subject, reviewed against the base draft."),
    body: z
      .string()
      .max(64 * 1024)
      .optional()
      .describe("Replacement body in the draft's current format."),
    expectedContentHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .describe(
        "Exact contentHash from draft.send.review under the same actor. Changed content requires a fresh manual review and send attempt.",
      ),
    senderIdentityId: ResourceShortIdSchema.describe("Verified sender-identity ID."),
    scheduledAt: TimestampSchema.optional().describe("Optional future delivery time."),
    undoSeconds: z.number().int().min(0).max(60).default(20).describe("Undo-send window in seconds."),
    safetyApproval: composeSafetyApprovalSchema.optional().describe("Exact approval returned by draft.send.review when warnings exist."),
  })
  .strict();
export const DraftSendDataSchema = z
  .object({
    commandId: UuidSchema,
    state: z.string().min(1),
    draftId: ResourceShortIdSchema,
    conversationId: ResourceShortIdSchema.nullable(),
  })
  .strict();

export const DeliveryDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    commandId: UuidSchema,
    draftId: ResourceShortIdSchema,
    conversationId: ResourceShortIdSchema.nullable(),
    subject: z.string().max(998),
    scheduledAt: TimestampSchema,
    nextAttemptAt: NullableTimestampSchema,
    state: z.enum(["scheduled", "undo_window"]),
    attempt: z.number().int().nonnegative(),
    lastError: z.string().max(1000).nullable(),
    createdAt: TimestampSchema,
  })
  .strict();
export const DeliveryListDataSchema = z
  .array(
    compactResourceViewSchema("mail.delivery", 120)
      .extend({
        draftId: ResourceShortIdSchema,
        conversationId: ResourceShortIdSchema.nullable(),
        scheduledAt: TimestampSchema,
        nextAttemptAt: NullableTimestampSchema,
        state: z.enum(["scheduled", "undo_window"]),
        attempt: z.number().int().nonnegative(),
      })
      .strict(),
  )
  .max(100);
export const DeliveryListInputSchema = z.object({ ...PageInputShape }).strict();
export const DeliveryCancelInputSchema = z
  .object({
    deliveryId: ResourceShortIdSchema.describe("Scheduled-delivery ID."),
    disposition: z.enum(["draft", "discard"]).default("draft").describe("Whether cancellation restores or discards the draft."),
  })
  .strict();
export const DeliveryCancelDataSchema = z.object({ disposition: z.enum(["draft", "discard"]), draftId: ResourceShortIdSchema }).strict();

const ConversationTargetSchema = z
  .object({
    conversationId: ConversationIdInputSchema,
    sourceFolderId: ResourceShortIdSchema.describe("Provider folder ID from which the conversation is being changed."),
    messageId: ResourceShortIdSchema.optional().describe(
      "Change only this message and all its provider copies in the source folder; omit for the whole conversation.",
    ),
  })
  .strict();
export const ConversationMarkInputSchema = z
  .object({
    target: ConversationTargetSchema.describe("Conversation and its current provider folder."),
    read: z.boolean().optional().describe("Set true to mark read or false to mark unread."),
    answered: z.boolean().optional().describe("Set or clear the provider answered flag; requires target.messageId."),
    draft: z
      .boolean()
      .optional()
      .describe("Set or clear the provider draft flag; requires target.messageId. This does not create a Cloud draft."),
    flagged: z.boolean().optional().describe("Set true to flag or false to unflag."),
  })
  .strict()
  .refine(
    (value) => value.read !== undefined || value.flagged !== undefined || value.answered !== undefined || value.draft !== undefined,
    "At least one state change is required",
  )
  .refine(
    (value) => value.target.messageId !== undefined || (value.answered === undefined && value.draft === undefined),
    "Answered and draft flags require an exact message target",
  );
export const ConversationMoveInputSchema = z
  .object({
    target: ConversationTargetSchema.describe("Conversation and its current provider folder."),
    destination: z
      .discriminatedUnion("kind", [
        z
          .object({
            kind: z.literal("role").describe("Move to a standard folder role."),
            role: z.enum(["inbox", "archive", "trash", "junk"]).describe("Standard destination role."),
          })
          .strict(),
        z
          .object({
            kind: z.literal("folder").describe("Move to a provider folder."),
            folderId: ResourceShortIdSchema.describe("Destination provider folder ID."),
          })
          .strict(),
      ])
      .describe("Provider destination role or folder."),
  })
  .strict();
export const ConversationMutationItemDataSchema = z
  .object({
    conversationId: ResourceShortIdSchema,
    messageId: ResourceShortIdSchema.optional(),
    correlationId: z.string().min(1),
    commands: z.array(z.object({ id: UuidSchema, state: z.string().min(1) }).strict()).max(500),
  })
  .strict();
export const ConversationMutationDataSchema = ConversationMutationItemDataSchema;

export const TagDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    mailboxId: ResourceShortIdSchema,
    name: z.string().min(1),
    color: z.string().regex(/^#[0-9a-f]{6}$/),
    revision: z.number().int().positive(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();
export const TagListDataSchema = z
  .array(
    z
      .object({
        ref: TagRefSchema,
        name: z.string().min(1),
        color: z.string().regex(/^#[0-9a-f]{6}$/),
        revision: z.number().int().positive(),
      })
      .strict(),
  )
  .max(100);
export const TagListInputSchema = z.object({ ...VocabularyPageInputShape }).strict();
export const ConversationTagUpdateInputSchema = z
  .object({
    conversationId: ConversationIdInputSchema,
    expectedRevision: ExpectedRevisionInputSchema,
    addTagIds: z.array(ResourceShortIdSchema).max(100).default([]).describe("Tag IDs to add."),
    removeTagIds: z.array(ResourceShortIdSchema).max(100).default([]).describe("Tag IDs to remove."),
  })
  .strict()
  .refine((value) => value.addTagIds.length > 0 || value.removeTagIds.length > 0, "At least one tag change is required");
export const ConversationTagDataSchema = z
  .object({
    conversationId: ResourceShortIdSchema,
    conversationRevision: z.number().int().positive(),
    tags: TagListDataSchema,
  })
  .strict();
export const TagMutationDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    name: z.string().min(1),
    color: z.string().regex(/^#[0-9a-f]{6}$/),
    revision: z.number().int().positive(),
  })
  .strict();
export const TagCreateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80).describe("Tag name."),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .describe("Tag color as a six-digit hexadecimal value."),
  })
  .strict();
export const TagUpdateInputSchema = z
  .object({
    tagId: ResourceShortIdSchema.describe("Tag ID."),
    expectedRevision: ExpectedRevisionInputSchema,
    name: z.string().trim().min(1).max(80).optional().describe("Replacement tag name."),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional()
      .describe("Replacement tag color as a six-digit hexadecimal value."),
  })
  .strict()
  .refine((value) => value.name !== undefined || value.color !== undefined, "At least one tag field is required");
export const TagDeleteInputSchema = z
  .object({
    tagId: ResourceShortIdSchema.describe("Tag ID."),
    expectedRevision: ExpectedRevisionInputSchema,
  })
  .strict();
export const DeletedDataSchema = z.object({ deleted: z.literal(true) }).strict();

const CollaboratorDataSchema = z
  .object({
    id: UuidSchema,
    uid: z.string(),
    displayName: z.string(),
    avatarHash: NullableTextSchema,
    type: z.enum(["user", "service_account"]).optional(),
    serviceAccountKind: z.enum(["standalone", "agent", "resource_bound"]).optional(),
  })
  .strict();
export const CollaborationDataSchema = z
  .object({
    conversationId: ResourceShortIdSchema,
    assignees: z.array(CollaboratorDataSchema).max(MAIL_CONVERSATION_ASSIGNEE_LIMIT),
    workStatus: z.enum(["needs_action", "waiting", "done"]),
    snoozedUntil: NullableTimestampSchema,
    revision: z.number().int().positive(),
  })
  .strict();
const CollaborationMutationBaseShape = {
  conversationId: ConversationIdInputSchema,
  expectedRevision: ExpectedRevisionInputSchema,
};
export const ConversationAssignInputSchema = z
  .object({
    conversationId: ConversationIdInputSchema,
    assigneeUserIds: z
      .array(UuidSchema)
      .max(MAIL_CONVERSATION_ASSIGNEE_LIMIT)
      .describe("User or service-account UUIDs to add, remove, or replace; empty with replace clears all assignees."),
    onlyIfUnassigned: z
      .boolean()
      .optional()
      .describe("Atomically fail if anybody is already assigned; requires add mode and expectedRevision."),
    expectedRevision: ExpectedRevisionInputSchema.optional(),
    mode: z.enum(["add", "remove", "replace"]).describe("Add principals, remove principals, or replace the entire assignee set."),
  })
  .strict()
  .refine(
    (value) =>
      !value.onlyIfUnassigned || (value.mode === "add" && value.assigneeUserIds.length > 0 && value.expectedRevision !== undefined),
    "Unassigned-only assignment requires a revision and a nonempty add",
  )
  .refine((value) => value.mode === "replace" || value.assigneeUserIds.length > 0, "Add and remove require at least one principal");
export const ConversationAssignBatchInputSchema = z
  .object({
    conversationIds: z
      .array(ConversationIdInputSchema)
      .min(1)
      .max(MAIL_CONVERSATION_BATCH_LIMIT)
      .refine((ids) => new Set(ids).size === ids.length, "Conversation IDs must be unique")
      .describe(`Up to ${MAIL_CONVERSATION_BATCH_LIMIT} conversations of this mailbox.`),
    assigneeUserIds: z
      .array(UuidSchema)
      .max(MAIL_CONVERSATION_ASSIGNEE_LIMIT)
      .describe("User or service-account UUIDs to add, remove, or replace; empty with replace clears all assignees."),
    mode: z.enum(["add", "remove", "replace"]).describe("Add principals, remove principals, or replace the entire assignee set."),
  })
  .strict()
  .refine((value) => value.mode === "replace" || value.assigneeUserIds.length > 0, "Add and remove require at least one principal");
export const ConversationAssignBatchDataSchema = z
  .object({
    assignees: z.array(CollaboratorDataSchema).max(MAIL_CONVERSATION_ASSIGNEE_LIMIT),
    results: z.array(
      z
        .object({
          conversationId: ResourceShortIdSchema,
          status: z.enum(["ok", "not_found"]).describe("not_found: the ID is not a conversation of this mailbox."),
        })
        .strict(),
    ),
  })
  .strict();
export const ConversationStatusSetBatchInputSchema = z
  .object({
    conversationIds: completeConversationsSchema.shape.conversationIds,
    status: z
      .enum(["done", "open", "waiting", "needs_action"])
      .describe("Explicit work status, or open to derive the status from the latest message."),
    expectedRevisions: z
      .record(ResourceShortIdSchema, ExpectedRevisionInputSchema)
      .optional()
      .describe("Optional revision fence for every requested conversation; any conflict leaves the batch unchanged."),
  })
  .strict()
  .refine(
    (value) => !value.expectedRevisions || value.conversationIds.every((id) => value.expectedRevisions?.[id] !== undefined),
    "Supply a revision for every conversation",
  );
export const ConversationStatusSetBatchDataSchema = conversationCompletionResultSchema;
// Published update contracts retain their original status enums.
export const ConversationStatusUpdateBatchInputSchema = ConversationStatusSetBatchInputSchema.safeExtend({
  status: z.enum(["done", "open"]).describe("Mark the conversations done or reopen them."),
});
export const ConversationStatusUpdateBatchDataSchema = conversationCompletionResultSchema.extend({
  completion: z.enum(["done", "open"]),
});

export const ConversationStatusSetInputSchema = z
  .object({
    ...CollaborationMutationBaseShape,
    status: z
      .enum(["done", "open", "waiting", "needs_action"])
      .describe("Explicit work status, or open to derive the status from the latest message."),
  })
  .strict();
export const ConversationStatusUpdateInputSchema = ConversationStatusSetInputSchema.extend({
  status: z.enum(["done", "open"]).describe("Mark the conversation done or reopen it."),
});
export const ConversationKeepInputSchema = z.object({ conversationId: ConversationIdInputSchema }).strict();
export const ConversationKeepReleaseInputSchema = ConversationKeepInputSchema.extend({
  reason: z.string().trim().max(500).optional().describe("Optional reason for lifting the keep, recorded in the audit trail."),
});
export const ConversationKeepDataSchema = z
  .object({
    conversationId: ResourceShortIdSchema,
    canLift: z.boolean(),
    keptAt: TimestampSchema,
    keptBy: z
      .object({
        kind: z.enum(["user", "service_account", "workflow", "system"]),
        id: UuidSchema.nullable(),
        displayName: z.string(),
        avatarHash: NullableTextSchema,
      })
      .strict(),
  })
  .strict();
export const ConversationKeepReleaseDataSchema = z.object({ conversationId: ResourceShortIdSchema, released: z.boolean() }).strict();
export const ConversationSnoozeInputSchema = z
  .object({
    ...CollaborationMutationBaseShape,
    snoozedUntil: NullableTimestampSchema.describe("Time to show the conversation again, or null to show it now."),
  })
  .strict();

export const ReminderDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    conversationId: ResourceShortIdSchema,
    userId: UuidSchema,
    dueAt: TimestampSchema,
    state: z.enum(["pending", "sent", "canceled"]),
    revision: z.number().int().positive(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();
export const ReminderGetInputSchema = z.object({ conversationId: ConversationIdInputSchema }).strict();
export const ReminderGetDataSchema = ReminderDataSchema.nullable();
export const ReminderSetInputSchema = z
  .object({
    conversationId: ConversationIdInputSchema,
    dueAt: TimestampSchema.describe("Future time at which to notify the current user."),
    expectedRevision: z.number().int().positive().nullable().describe("Current reminder revision, or null when creating it."),
  })
  .strict();
export const ReminderCancelInputSchema = z
  .object({
    conversationId: ConversationIdInputSchema,
    expectedRevision: ExpectedRevisionInputSchema,
  })
  .strict();

export const CommentDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    conversationId: ResourceShortIdSchema,
    body: NullableTextSchema,
    author: z
      .object({
        kind: z.enum(["user", "service_account", "workflow"]),
        id: UuidSchema,
        displayName: z.string(),
        avatarHash: NullableTextSchema,
      })
      .strict(),
    referencedMessageId: ResourceShortIdSchema.nullable(),
    revision: z.number().int().positive(),
    canEdit: z.boolean(),
    canDelete: z.boolean(),
    editedAt: NullableTimestampSchema,
    deletedAt: NullableTimestampSchema,
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();
export const CommentSummaryDataSchema = compactResourceViewSchema("mail.comment")
  .extend({
    author: z.object({ kind: z.enum(["user", "service_account", "workflow"]), displayName: z.string().max(240) }).strict(),
    referencedMessageId: ResourceShortIdSchema.nullable(),
    revision: z.number().int().positive(),
    canEdit: z.boolean(),
    canDelete: z.boolean(),
    editedAt: NullableTimestampSchema,
    deleted: z.boolean(),
    createdAt: TimestampSchema,
  })
  .strict();
export const CommentListDataSchema = z.array(CommentSummaryDataSchema).max(100);
export const CommentMutationDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    conversationId: ResourceShortIdSchema,
    referencedMessageId: ResourceShortIdSchema.nullable(),
    revision: z.number().int().positive(),
    deleted: z.boolean(),
  })
  .strict();
export const CommentListInputSchema = z
  .object({
    conversationId: ConversationIdInputSchema,
    order: z.enum(["oldest", "newest"]).default("oldest").describe("Comment ordering."),
    ...PageInputShape,
  })
  .strict();
export const CommentUpdateInputSchema = z
  .object({
    conversationId: ConversationIdInputSchema,
    commentId: ResourceShortIdSchema.describe("Comment ID."),
    expectedRevision: ExpectedRevisionInputSchema,
    body: z.string().trim().min(1).max(50_000).describe("Replacement internal comment body."),
  })
  .strict();
export const CommentDeleteInputSchema = z
  .object({
    conversationId: ConversationIdInputSchema,
    commentId: ResourceShortIdSchema.describe("Comment ID."),
    expectedRevision: ExpectedRevisionInputSchema,
  })
  .strict();

export const ActivityDataSchema = z
  .object({
    id: z.string().min(1),
    conversationId: ResourceShortIdSchema.nullable(),
    actor: z
      .object({
        kind: z.enum(["user", "service_account", "workflow", "system"]),
        id: UuidSchema.nullable(),
        displayName: z.string(),
        avatarHash: NullableTextSchema,
      })
      .strict(),
    action: z.string().min(1),
    outcome: z.enum(["requested", "confirmed", "failed", "reconciled"]),
    targetType: NullableTextSchema.describe("Activity target kind."),
    targetId: NullableTextSchema.describe(
      "Public target ID. Conversation references use their domain value; reference configuration uses the mailbox ID.",
    ),
    metadata: z.record(z.string(), z.unknown()),
    createdAt: TimestampSchema,
  })
  .strict();
export const ActivityListDataSchema = z.array(ActivityDataSchema).max(100);
export const ActivityListInputSchema = z
  .object({
    conversationId: ConversationIdInputSchema.optional().describe("Optional conversation ID filter."),
    ...PageInputShape,
  })
  .strict();

const UnsubscribeDataSchema = z.object({ kind: z.enum(["one_click", "web", "email"]), href: z.string().min(1).max(2048) }).strict();
export const SubscriptionDataSchema = z
  .object({
    listKey: z.string().min(1),
    name: z.string().min(1),
    address: z.string().min(1),
    status: z.enum(["active", "requesting", "unsubscribe_requested", "failed"]),
    unsubscribe: UnsubscribeDataSchema.nullable(),
    messageCount: z.number().int().nonnegative(),
    conversationCount: z.number().int().nonnegative(),
    lastMessageAt: TimestampSchema,
    lastSubject: z.string(),
    lastSender: NullableTextSchema,
    unsubscribeRequestedAt: NullableTimestampSchema,
    unsubscribeErrorCode: NullableTextSchema,
  })
  .strict();
export const SubscriptionListDataSchema = z
  .array(
    z
      .object({
        listKey: z.string().min(1),
        name: z.string().min(1),
        address: z.string().min(1),
        status: z.enum(["active", "requesting", "unsubscribe_requested", "failed"]),
        unsubscribeKind: z.enum(["one_click", "web", "email"]).optional(),
        messageCount: z.number().int().nonnegative(),
        conversationCount: z.number().int().nonnegative(),
        lastMessageAt: TimestampSchema,
        lastSubject: z.string().max(500),
        lastSender: z.string().max(240).optional(),
        unsubscribeErrorCode: z.string().max(120).optional(),
        ...OptionalResourceLinksShape,
      })
      .strict(),
  )
  .max(100);
export const SubscriptionListInputSchema = z
  .object({
    cursor: CursorSchema,
    limit: z.number().int().min(1).max(25).default(10).describe("Maximum number of detected lists to return."),
  })
  .strict();
export const SubscriptionGetInputSchema = z
  .object({ listKey: z.string().trim().min(1).max(4096).describe("Stable detected mailing-list key.") })
  .strict();
export const SubscriptionGetDataSchema = SubscriptionDataSchema.nullable();
export const SubscriptionUnsubscribeInputSchema = z
  .object({
    listKey: z.string().trim().min(1).max(4096).describe("Stable detected mailing-list key."),
    href: z.url().describe("Exact advertised one-click HTTPS unsubscribe URL."),
  })
  .strict();
export const SubscriptionUnsubscribeDataSchema = z
  .object({ listKey: z.string().min(1), status: z.literal("unsubscribe_requested"), requestedAt: TimestampSchema })
  .strict();

const SummaryNoteDataSchema = z
  .object({
    conversationId: ResourceShortIdSchema,
    summaryRevision: z.number().int().positive(),
    conversationRevision: z.number().int().positive(),
    skipped: z.enum(["edited_by_person"]).nullable(),
  })
  .strict();
export const ConversationNoteCreateInputSchema = z
  .object({
    conversationId: ConversationIdInputSchema,
    text: z.string().trim().min(1).max(50_000).describe("Internal note text."),
    summary: z.boolean().optional().describe("Store the note as the conversation summary. Requires Edit and both revisions."),
    referencedMessageId: ResourceShortIdSchema.nullable().optional().describe("Optional message reference for a regular note."),
    expectedRevision: ExpectedRevisionInputSchema.optional().describe("Conversation revision before preparing a summary."),
    expectedSummaryRevision: ExpectedRevisionInputSchema.optional().describe("Summary revision before preparing a summary."),
  })
  .strict()
  .refine(
    ({ summary, referencedMessageId, expectedRevision, expectedSummaryRevision }) =>
      summary
        ? referencedMessageId === undefined && expectedRevision !== undefined && expectedSummaryRevision !== undefined
        : expectedRevision === undefined && expectedSummaryRevision === undefined,
    "Only summaries take revisions. Supply both revisions and omit referencedMessageId for a summary.",
  );
export const ConversationNoteCreateDataSchema = z.union([CommentMutationDataSchema, SummaryNoteDataSchema]);
export const ConversationReferenceEnsureInputSchema = z
  .object({
    conversationId: ConversationIdInputSchema,
  })
  .strict();
export const ConversationReferenceEnsureDataSchema = z
  .object({
    conversationId: ResourceShortIdSchema,
    value: z.string(),
    role: z.enum(["primary", "alias"]),
    conversationRevision: z.number().int().positive(),
    created: z.boolean(),
  })
  .strict();
