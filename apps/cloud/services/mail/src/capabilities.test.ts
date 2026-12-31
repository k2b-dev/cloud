import { afterEach, beforeEach, describe, expect, jest, mock, setSystemTime, spyOn, test } from "bun:test";
import { capabilityCallFromTool, capabilityToolInputSchema } from "@k2b/cloud/capabilities/server";
import { assertResourceOpenLink, compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import {
  CAPABILITY_MAX_RESULT_BYTES,
  CapabilityActionCallReviewSchema,
  type CapabilityActionDefinition,
  type CapabilityExecutionContext,
  type CapabilityInvocationResult,
  capabilityResultSchema,
  cloudResourceHref,
  typeViewIssues,
} from "@k2b/cloud/contracts";
import { resolveCapabilityResourceReader } from "@k2b/cloud/contracts/capabilities";
import { coreSettings } from "@k2b/cloud/services";
import * as platformSettings from "@k2b/cloud/services/settings";
import { err, fail, ok, type ServiceError } from "@k2b/stdlib";
import type { z } from "zod";
import { mailCapabilities } from "./capabilities";
import {
  ActivityListDataSchema,
  AttachmentContentReadDataSchema,
  AttachmentReadDataSchema,
  CommentListDataSchema,
  ConversationBySenderDataSchema,
  ConversationFocusListDataSchema,
  ConversationGetDataSchema,
  ConversationListDataSchema,
  ConversationMarkInputSchema,
  ConversationMoveInputSchema,
  ConversationRelatedDataSchema,
  ConversationSearchDataSchema,
  DraftCreateInputSchema,
  DraftListDataSchema,
  DraftSendInputSchema,
  DraftUpdateInputSchema,
  FolderListDataSchema,
  MailboxBrowseDataSchema,
  MessageDataSchema,
  MessageListDataSchema,
  SubscriptionListDataSchema,
  SubscriptionUnsubscribeInputSchema,
} from "./capability-contracts";
import { checkMailCapabilityMessages } from "./capability-messages";
import { mailCapabilityPresentation } from "./capability-presentation";
import { summaryState } from "./frontend/_components/mail-summary-fixtures";
import { withAuthority } from "./permissions.test-fixture";
import {
  attachmentExtraction,
  collaboration,
  commands,
  composeSafety,
  composeTemplates,
  conversationAssignments,
  conversationContext,
  conversationKeeps,
  conversationReferences,
  conversationSummaries,
  drafts,
  draftUploads,
  focus,
  folders,
  listSubscriptions,
  localTags,
  mailboxAccess,
  mailboxes,
  messages,
  publicResources,
  reminders,
  resourceParents,
  scheduledSends,
  search,
  triage,
} from "./service";
import * as reviewReaders from "./service/capability-review-readers";
import { previewMailCodeMessage, resolveMailCodeEvent, selectMailCodeMessages } from "./service/code-messages";
import { composeRenderFailure } from "./service/compose-render-errors";
import { localizedRejection } from "./service/error-messages";
import * as execution from "./service/execution";
import * as searchActions from "./service/search-actions";
import { senderIdentityUnverified } from "./service/sender-identity-errors";

test("conditional Mail outcomes keep counted automation wording instead of claiming creation or a full conversation move", () => {
  expect(mailCapabilityPresentation.results?.["draft.create"]).toBeUndefined();
  expect(mailCapabilityPresentation.results?.["conversation.move"]).toBeUndefined();
});

const mailboxId = "MbA123";
const conversationId = "CvB234";
const folderId = "FdC345";
const senderIdentityId = "SiD456";
const deliveryId = "DlE567";
const tagId = "TgF678";
const folderAId = "FaA111";
const folderBId = "FbB222";
const folderCId = "FcC333";
const internalMailboxId = "553cd2c2-6dd8-47c7-bd2d-f731e78bc7ef";
const internalConversationId = "34e29d53-8e6a-4a4d-bd83-4ad8d69957c8";
const internalRelatedConversationId = "99999999-9999-4999-8999-999999999999";
const relatedConversationId = "Rel123";
const internalFolderId = "dc1fe87d-c60b-4f63-a83d-9db6320da31d";
const internalFolderAId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const internalFolderBId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const internalFolderCId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const internalCommentId = "11111111-1111-4111-8111-111111111111";
const internalDraftId = "22222222-2222-4222-8222-222222222222";
const internalDraftAttachmentId = "33333333-3333-4333-8333-333333333333";
const internalTagId = "44444444-4444-4444-8444-444444444444";
const internalReminderId = "45454545-4545-4545-8545-454545454545";
const internalMessageId = "55555555-5555-4555-8555-555555555555";
const internalAttachmentId = "88888888-8888-4888-8888-888888888888";
const missingResourceId = "66666666-6666-4666-8666-666666666666";
const technicalTargetId = "77777777-7777-4777-8777-777777777777";
const commentId = "CmK012";
const draftId = "DrG789";
const draftAttachmentId = "DaL123";
const reminderId = "RmN234";
const messageId = "MsH890";
const attachmentId = "AtJ901";
const userId = "dc1fe87d-c60b-4f63-a83d-9db6320da31d";
const publicIdsByTable = {
  mailboxes: new Map([[internalMailboxId, mailboxId]]),
  folders: new Map([
    [internalFolderId, folderId],
    [internalFolderAId, folderAId],
    [internalFolderBId, folderBId],
    [internalFolderCId, folderCId],
  ]),
  conversations: new Map([
    [internalConversationId, conversationId],
    [internalRelatedConversationId, relatedConversationId],
  ]),
  messages: new Map([
    [internalConversationId, messageId],
    [internalMessageId, messageId],
  ]),
  senderIdentities: new Map([[internalConversationId, senderIdentityId]]),
  deliveries: new Map([[internalConversationId, deliveryId]]),
  tags: new Map([
    [internalConversationId, tagId],
    [internalTagId, tagId],
  ]),
  comments: new Map([[internalCommentId, commentId]]),
  attachments: new Map([[internalAttachmentId, attachmentId]]),
  drafts: new Map([[internalDraftId, draftId]]),
  draftAttachments: new Map([[internalDraftAttachmentId, draftAttachmentId]]),
  composeTemplates: new Map([[technicalTargetId, "Sign01"]]),
  reminders: new Map([[internalReminderId, reminderId]]),
} as const;
const internalIdsByTable = {
  reminders: new Map([[reminderId, internalReminderId]]),
  mailboxes: new Map([[mailboxId, internalMailboxId]]),
  folders: new Map([
    [folderId, internalFolderId],
    [folderAId, internalFolderAId],
    [folderBId, internalFolderBId],
    [folderCId, internalFolderCId],
  ]),
  conversations: new Map([
    [conversationId, internalConversationId],
    [relatedConversationId, internalRelatedConversationId],
  ]),
  messages: new Map([[messageId, internalMessageId]]),
  drafts: new Map([[draftId, internalDraftId]]),
  senderIdentities: new Map([[senderIdentityId, internalConversationId]]),
  deliveries: new Map([[deliveryId, internalConversationId]]),
  tags: new Map([[tagId, internalConversationId]]),
  comments: new Map([[commentId, internalCommentId]]),
  draftAttachments: new Map([[draftAttachmentId, internalDraftAttachmentId]]),
  attachments: new Map([[attachmentId, internalAttachmentId]]),
  composeTemplates: new Map([["Sign01", technicalTargetId]]),
} as const;
const messageDraftInput = () =>
  mailCapabilities.actions["message-draft.create"].input.parse({
    account: { type: "mail.mailbox", id: mailboxId },
    identity: { type: "mail.sender-identity", id: senderIdentityId },
    to: [{ address: "lea@example.com" }],
    subject: "Release follow-up",
    text: "Notes",
  });
const context = withAuthority({
  actor: { kind: "user", user: { id: userId } },
  accessSubject: { type: "user", userId },
  user: { id: userId },
  requestId: "mail-capability-test-request",
  origin: "assistant",
  target: { type: "mail.mailbox", id: mailboxId },
  signal: new AbortController().signal,
} as CapabilityExecutionContext);

const referenceFixture = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  mailboxId: internalMailboxId,
  conversationId: internalConversationId,
  configurationRevision: 1,
  patternSnapshot: "REF-{{ sequence }}",
  value: "REF-42",
  sequence: "42",
  role: "primary" as const,
  allocatedBy: { kind: "user" as const, id: userId },
  allocatedAt: "2026-08-20T10:00:00.000Z",
};
const timestamp = "2026-08-20T10:00:00.000Z";
const draftFixture = {
  id: internalDraftId,
  mailboxId: internalMailboxId,
  conversationId: null,
  intent: "new",
  sourceMessageId: null,
  derivedFromMessageId: null,
  derivationKind: null,
  quoteSource: null,
  senderIdentityId: internalConversationId,
  signatureTemplateId: null,
  to: [{ name: "Ada", address: "ada@example.test" }],
  cc: [],
  bcc: [],
  subject: "Release follow-up",
  body: "The release is ready.",
  format: "markdown",
  priority: "normal",
  requestDeliveryReceipt: false,
  requestReadReceipt: false,
  attachments: [
    {
      id: internalDraftAttachmentId,
      filename: "notes.pdf",
      contentType: "application/pdf",
      byteLength: 5,
      contentHash: "a".repeat(64),
      position: 0,
      createdAt: timestamp,
    },
  ],
  suggestion: false,
  suggestedBy: null,
  createdBy: { kind: "user", userId },
  lastEditedBy: { kind: "user", userId },
  lastEditedByDisplayName: "Ada",
  recoveryCopyCount: 0,
  revision: 2,
  state: "draft",
  deliveryClass: "normal",
  createdAt: timestamp,
  updatedAt: timestamp,
} as const;
const mutableDraftFixture = {
  ...draftFixture,
  to: [...draftFixture.to],
  cc: [...draftFixture.cc],
  bcc: [...draftFixture.bcc],
  attachments: [...draftFixture.attachments],
};
const collaborationFixture = {
  conversationId: internalConversationId,
  assignees: [{ id: userId, uid: "ada", displayName: "Ada Lovelace", avatarHash: null }],
  workStatus: "done",
  snoozedUntil: timestamp,
  revision: 5,
} as const;
const reminderFixture = {
  id: internalReminderId,
  conversationId: internalConversationId,
  userId,
  dueAt: timestamp,
  state: "pending",
  revision: 2,
  createdAt: timestamp,
  updatedAt: timestamp,
} as const;
const commentFixture = {
  id: internalCommentId,
  conversationId: internalConversationId,
  body: "Internal context",
  author: { kind: "user", id: userId, displayName: "Ada Lovelace", avatarHash: null },
  referencedMessageId: null,
  revision: 3,
  canEdit: true,
  canDelete: true,
  editedAt: null,
  deletedAt: null,
  createdAt: timestamp,
  updatedAt: timestamp,
} as const;
const tagFixture = {
  id: internalTagId,
  mailboxId: internalMailboxId,
  name: "customer",
  color: "#336699",
  revision: 2,
  createdAt: timestamp,
  updatedAt: timestamp,
} as const;
const messageActionFixture: searchActions.MessageActionState = {
  messageId: internalMessageId,
  mailboxId: internalMailboxId,
  mailboxShortId: mailboxId,
  subject: "Question",
  conversationId: internalConversationId,
  conversationShortId: conversationId,
  senderIdentityId,
  sourceFolderId: folderId,
  sourceFolderInternalId: internalFolderId,
  canForward: true,
  canArchive: true,
};
const mockMessageActions = () => {
  spyOn(publicResources, "resolveMessagesWithMailbox").mockResolvedValue([{ id: internalMessageId, mailboxId: internalMailboxId }]);
  spyOn(searchActions, "listMessageActionStates").mockResolvedValue([messageActionFixture]);
  spyOn(execution, "resolveMailExecution").mockResolvedValue({ ok: true, data: {} } as never);
  spyOn(folders, "resolveRoleFolder").mockResolvedValue({
    ok: true,
    data: { id: internalFolderAId, role: "archive", providerRole: "archive", configured: true },
  });
  spyOn(platformSettings, "get").mockResolvedValue("Europe/Berlin" as never);
  spyOn(messages, "getMessage").mockResolvedValue(
    ok({
      id: internalMessageId,
      subject: "Question",
      internalDate: timestamp,
      from: [{ name: "Ada", address: "ada@example.test" }],
      to: [{ name: null, address: "team@example.test" }],
      plainText: "Could you send the offer?",
    }) as never,
  );
  return { ...context, target: { type: "mail.message", id: messageId }, idempotencyKey: "message-action-test" };
};

beforeEach(() => {
  spyOn(searchActions, "listMessageActionStates").mockResolvedValue([]);
  spyOn(drafts, "prepareDraftSeed").mockImplementation(async ({ mailboxId, origin }) => {
    if (origin.kind !== "compose") throw new Error("This unit fixture only prepares compose origins");
    return {
      ok: true,
      data: {
        id: internalDraftId,
        mailboxId,
        origin,
        createdAt: timestamp,
        conversationId: origin.input.conversationId ?? null,
        intent: origin.input.intent ?? "new",
        sourceMessageId: origin.input.sourceMessageId ?? null,
        derivedFromMessageId: null,
        derivationKind: null,
        content: { ...draftFixture, ...origin.input },
        attachments: [],
      },
    };
  });
  spyOn(mailboxAccess, "draftReviewAudience").mockResolvedValue({ name: "Team Ops", shared: true });
  spyOn(reviewReaders, "loadAssignmentReviewChange").mockImplementation(async ({ assigneeUserIds }) => ({
    requested: assigneeUserIds.map((userId) => ({ name: userId, userId })),
    added: [],
    removed: [],
    addedTotal: 0,
    granted: [],
    grantedTotal: 0,
    removedTotal: 0,
  }));
  spyOn(reviewReaders, "loadSendReviewContent").mockImplementation(async ({ draft, edits }) => ({
    ok: true,
    data: {
      contentHash: "a".repeat(64),
      from: { name: "Ada", address: "ada@example.test" },
      draft: {
        ...draft,
        subject: edits?.subject ?? draft.subject,
        format: "plain",
        body: (edits?.body ?? draft.body) + (draft.signatureTemplateId ? "\n\nBest regards" : ""),
      },
    },
  }));

  spyOn(conversationKeeps, "getConversationKeep").mockResolvedValue({ ok: true, data: null });
  // Reader views format dates in the installation's time zone.
  spyOn(coreSettings, "get").mockResolvedValue("Europe/Berlin" as never);
  spyOn(mailboxAccess, "requireMailboxAccess").mockResolvedValue({ ok: true, data: { scope: "mailbox", permission: "write" } });
  spyOn(mailboxAccess, "requireDraftAccess").mockResolvedValue({ ok: true, data: { scope: "mailbox", permission: "write" } });
  spyOn(focus, "listMailboxCounts").mockResolvedValue({ ok: true, data: [{ mailboxId: internalMailboxId, unread: 7, needsAction: 3 }] });
  spyOn(resourceParents, "messageConversation").mockResolvedValue(internalConversationId);
  spyOn(publicResources, "resolvePublicId").mockImplementation(
    async (table, id) => (internalIdsByTable as Record<string, Map<string, string>>)[table]?.get(id) ?? null,
  );
  spyOn(publicResources, "resolveMailboxPublicId").mockImplementation(
    async (table, _mailboxId, id) => (internalIdsByTable as Record<string, Map<string, string>>)[table]?.get(id) ?? null,
  );
  spyOn(publicResources, "resolveMailboxPublicIds").mockImplementation(async (table, _mailboxId, ids) => {
    const resolved = ids.map((id) => (internalIdsByTable as Record<string, Map<string, string>>)[table]?.get(id));
    return resolved.every((id): id is string => id !== undefined) ? resolved : null;
  });
  spyOn(publicResources, "publicIds").mockImplementation(
    async (table) => new Map((publicIdsByTable as Record<string, Map<string, string>>)[table] ?? []),
  );
});

afterEach(() => mock.restore());

describe("mail capabilities", () => {
  describe("message search actions", () => {
    const state = messageActionFixture;
    const actionContext = () => ({ ...context, target: { type: "mail.message", id: messageId }, idempotencyKey: "search-action-1" });
    beforeEach(() => {
      mockMessageActions();
    });

    test.each(["reply", "forward"] as const)("%s creates only an editable draft with both composer links", async (intent) => {
      const create = spyOn(drafts, "materializeDraftSeed").mockResolvedValue(
        ok({ ...mutableDraftFixture, intent, conversationId: internalConversationId, sourceMessageId: internalMessageId }),
      );
      const send = spyOn(commands, "createActorCommand");
      const action = mailCapabilities.actions[`message.${intent}`];
      expect(action.target).toBe("message");
      expect(action.idempotency).toBe("required");
      const result = await action.run({ senderIdentityId }, actionContext());
      expect(result).toMatchObject({
        ok: true,
        data: {
          data: { id: draftId },
          links: [
            { rel: "open", href: `/app/mail/${mailboxId}/compose/${draftId}` },
            { rel: "edit", href: `/app/mail/${mailboxId}/compose/${draftId}` },
          ],
        },
      });
      expect(create.mock.calls[0]?.[0]).toMatchObject({
        mailboxId: internalMailboxId,
        input: {
          origin: {
            kind: "compose",
            input: {
              intent,
              sourceMessageId: internalMessageId,
              conversationId: internalConversationId,
              // A forward shows the original as text, so the quote card of a reply never sends it a second time.
              quoteSource: intent === "forward" ? null : { locale: "en", timeZone: "Europe/Berlin" },
              body: intent === "forward" ? expect.stringContaining("Could you send the offer?") : "",
              includeSourceAttachments: intent === "forward",
            },
          },
        },
      });
      expect(send).not.toHaveBeenCalled();
    });

    test.each([
      ["en", "already has an open draft"],
      ["de", "liegt schon ein Entwurf"],
    ])("another open draft stays as it is and is named in the person's words in %s", async (locale, words) => {
      spyOn(drafts, "materializeDraftSeed").mockResolvedValue(
        ok({ ...mutableDraftFixture, intent: "reply", sourceMessageId: internalMessageId, creationOutcome: "existing" }),
      );
      const update = spyOn(drafts, "updateDraft");
      const result = await mailCapabilities.actions["message.forward"].run({ senderIdentityId }, { ...actionContext(), locale });
      expect(result).toMatchObject({ ok: false, error: { status: 409, message: expect.stringContaining(words) } });
      expect(update).not.toHaveBeenCalled();
    });

    test("Reply never opens a draft that answers another message", async () => {
      spyOn(drafts, "materializeDraftSeed").mockResolvedValue(
        ok({ ...mutableDraftFixture, intent: "reply", sourceMessageId: internalConversationId, creationOutcome: "existing" }),
      );
      expect(await mailCapabilities.actions["message.reply"].run({ senderIdentityId }, actionContext())).toMatchObject({
        ok: false,
        error: { status: 409, message: expect.stringContaining("already has an open draft") },
      });
    });

    test.each(["reply", "reply_all"] as const)("Reply opens the draft that already answers this message: %s", async (intent) => {
      spyOn(drafts, "materializeDraftSeed").mockResolvedValue(
        ok({ ...mutableDraftFixture, intent, sourceMessageId: internalMessageId, creationOutcome: "existing" }),
      );
      expect(await mailCapabilities.actions["message.reply"].run({ senderIdentityId }, actionContext())).toMatchObject({
        ok: true,
        data: { links: [{ rel: "open" }, { rel: "edit", href: `/app/mail/${mailboxId}/compose/${draftId}` }] },
      });
    });

    test("a changed folder is named in German", async () => {
      spyOn(searchActions, "listMessageActionStates").mockResolvedValue([{ ...state, sourceFolderId: null }]);
      expect(
        await mailCapabilities.actions["message.archive"].run({ sourceFolderId: folderId }, { ...actionContext(), locale: "de" }),
      ).toMatchObject({ ok: false, error: { message: expect.stringContaining("Suche noch einmal") } });
    });

    test.each(["en", "de"])("reviews name a reply draft and one message in %s", async (locale) => {
      const review = await mailCapabilities.actions["message.reply"].review({ senderIdentityId }, { ...actionContext(), locale });
      expect(review.ok).toBeTrue();
      if (!review.ok) throw new Error("Expected a review");
      expect(CapabilityActionCallReviewSchema.safeParse(review.data).success).toBeTrue();
      expect(review.data.sentence.action).toContain(locale === "de" ? "Antwortentwurf" : "reply draft");
      expect(review.data.scope).toBe(`mailbox:${mailboxId}`);
      expect(review.data.ask).toBeUndefined();
      expect(review.data.slots.message).toMatchObject({ kind: "object", ref: { type: "mail.message", id: messageId } });
    });

    test("archive moves only the target mail and leaves search in its preview", async () => {
      const move = spyOn(triage, "createConversationTriageCommands").mockResolvedValue(ok({ correlationId: "archive-1", commands: [] }));
      const result = await mailCapabilities.actions["message.archive"].run({ sourceFolderId: folderId }, actionContext());
      expect(move.mock.calls[0]?.[0]).toMatchObject({
        mailboxId: internalMailboxId,
        conversationId: internalConversationId,
        input: {
          kind: "move_to_folder",
          sourceFolderId: internalFolderId,
          destinationFolderId: internalFolderAId,
          messageIds: [internalMessageId],
        },
      });
      expect(result).toMatchObject({
        ok: true,
        data: { data: { messageId }, links: [{ rel: "open", href: `/app/mail/${mailboxId}?message=${messageId}` }] },
      });
    });

    test.each([null, folderAId])("archive rejects a changed or ambiguous source %j", async (sourceFolderId) => {
      spyOn(searchActions, "listMessageActionStates").mockResolvedValue([{ ...state, sourceFolderId }]);
      const move = spyOn(triage, "createConversationTriageCommands");
      const action = mailCapabilities.actions["message.archive"];
      expect(await action.review({ sourceFolderId: folderId }, actionContext())).toMatchObject({ ok: false, error: { status: 409 } });
      expect(await action.run({ sourceFolderId: folderId }, actionContext())).toMatchObject({ ok: false, error: { status: 409 } });
      expect(move).not.toHaveBeenCalled();
    });

    test("revoked or read-only access prevents every mutation", async () => {
      spyOn(searchActions, "listMessageActionStates").mockResolvedValue([]);
      const create = spyOn(drafts, "materializeDraftSeed");
      const move = spyOn(triage, "createConversationTriageCommands");
      expect(await mailCapabilities.actions["message.reply"].run({ senderIdentityId }, actionContext())).toMatchObject({
        ok: false,
        error: { status: 404 },
      });
      expect(await mailCapabilities.actions["message.archive"].run({ sourceFolderId: folderId }, actionContext())).toMatchObject({
        ok: false,
        error: { status: 404 },
      });
      expect(create).not.toHaveBeenCalled();
      expect(move).not.toHaveBeenCalled();
    });

    test("search offers localized actions for the attachment's concrete message with one batch read", async () => {
      spyOn(publicResources, "publicIds").mockImplementation(async (table) =>
        table === "messages"
          ? new Map([
              [internalConversationId, "Other01"],
              [internalMessageId, messageId],
            ])
          : new Map((publicIdsByTable as Record<string, Map<string, string>>)[table] ?? []),
      );
      spyOn(mailboxes, "listMailboxes").mockResolvedValue(ok([{ id: internalMailboxId, name: "Support" }]) as never);
      spyOn(search, "searchMessages").mockResolvedValue(
        ok({
          items: [
            {
              id: internalConversationId,
              conversationId: internalConversationId,
              subject: "Question",
              from: [],
              to: [],
              snippet: "Question",
              internalDate: timestamp,
              attachmentCount: 1,
              folderPath: "Inbox",
              attachmentMatch: {
                messageId: internalMessageId,
                attachmentId: internalAttachmentId,
                filename: "answer.pdf",
                snippet: "Answer",
              },
            },
          ],
          nextCursor: null,
          backend: "native",
        }) as never,
      );
      const states = spyOn(searchActions, "listMessageActionStates");
      const result = await mailCapabilities.queries.search.run({ query: "answer", limit: 10, tags: [] }, { ...context, locale: "de" });
      expect(states).toHaveBeenCalledTimes(1);
      expect(states.mock.calls[0]?.[1]).toEqual([internalMessageId]);
      expect(result).toMatchObject({
        ok: true,
        data: {
          data: [
            {
              ref: { type: "mail.message", id: messageId },
              actions: [
                { action: "message.reply", label: "Antworten", primary: true },
                { action: "message.forward", label: "Weiterleiten" },
                { action: "message.archive", label: "Archivieren", input: { sourceFolderId: folderId } },
              ],
            },
          ],
        },
      });
    });

    test("a hit comes without its actions when their facts cannot be read", async () => {
      spyOn(mailboxes, "listMailboxes").mockResolvedValue(ok([{ id: internalMailboxId, name: "Support" }]) as never);
      spyOn(search, "searchMessages").mockResolvedValue(
        ok({
          items: [
            { id: internalMessageId, subject: "Question", from: [], to: [], snippet: "", internalDate: timestamp, attachmentCount: 0 },
          ],
          nextCursor: null,
          backend: "native",
        }) as never,
      );
      spyOn(searchActions, "listMessageActionStates").mockRejectedValue(new Error("statement timeout"));
      const result = await mailCapabilities.queries.search.run({ query: "question", limit: 10, tags: [] }, context);
      if (!result.ok) throw new Error("Expected search success");
      expect(result.data.data).toHaveLength(1);
      expect(result.data.data[0]?.actions).toBeUndefined();
    });

    test("search omits unavailable actions", async () => {
      spyOn(mailboxes, "listMailboxes").mockResolvedValue(ok([{ id: internalMailboxId, name: "Support" }]) as never);
      spyOn(search, "searchMessages").mockResolvedValue(
        ok({
          items: [
            {
              id: internalMessageId,
              subject: "Question",
              from: [],
              to: [],
              snippet: "",
              internalDate: timestamp,
              attachmentCount: 0,
            },
          ],
          nextCursor: null,
          backend: "native",
        }) as never,
      );
      spyOn(searchActions, "listMessageActionStates").mockResolvedValue([
        { ...state, senderIdentityId: null, canForward: false, sourceFolderId: null },
      ]);
      const result = await mailCapabilities.queries.search.run({ query: "question", limit: 10, tags: [] }, context);
      if (!result.ok) throw new Error("Expected search success");
      expect(result.data.data[0]?.actions).toBeUndefined();
    });
  });
  test("declares mailbox targets separately from domain input and keeps chat/MCP fields flat", () => {
    const manifest = compileCapabilityManifest("mail", mailCapabilities);
    // message-draft.create is the one Action without a mailbox target: the shared messageDrafts contract names the
    // mailbox in its input, and the Action checks write access to it in review and run.
    const targetless = manifest.actions.filter((action) => action.target === undefined).map((action) => action.localId);
    expect(targetless).toEqual(["message-draft.create"]);
    const mailboxActions = manifest.actions.filter(
      (action) => !action.localId.startsWith("code.access.") && action.localId !== "message-draft.create" && action.target !== "message",
    );
    expect(mailboxActions).toHaveLength(34);
    for (const action of mailboxActions) {
      expect(action.target).toBe("mailbox");
      expect(action.inputSchema.properties).not.toHaveProperty("mailboxId");
      expect(action.inputSchema.properties).not.toHaveProperty("mailbox");
      expect(capabilityToolInputSchema(action).properties).toHaveProperty("mailbox");
    }
    const patch = manifest.actions.find((action) => action.localId === "draft.patch");
    if (!patch) throw new Error("Missing draft.patch");
    expect(capabilityCallFromTool("mail", patch, { mailbox: mailboxId, draftId, expectedRevision: 2, patch: { subject: "New" } })).toEqual({
      capability: "mail.draft.patch",
      target: { type: "mail.mailbox", id: mailboxId },
      refs: {},
      input: { draftId, expectedRevision: 2, patch: { subject: "New" } },
    });
    expect(manifest.queries.filter((query) => query.target === "mailbox")).toHaveLength(19);
    for (const query of manifest.queries.filter((query) => query.target)) {
      expect(query.inputSchema.properties).not.toHaveProperty("mailboxId");
      expect(query.target).toBe("mailbox");
    }
    for (const type of manifest.resourceTypes ?? []) if (type.type !== "mailbox") expect(type.container).toBe("mailbox");
    for (const id of [
      "mailbox.browse",
      "mailbox.list",
      "search",
      "conversation.focus",
      "conversation.read",
      "draft.read",
      "draft.send.check",
    ])
      expect(manifest.queries.find((query) => query.localId === id)?.target).toBeUndefined();
  });

  test("requires a public mailbox target in review and execution without using old input coordinates", async () => {
    const action = mailCapabilities.actions["conversation.status.update"];
    const input = action.input.parse({ conversationId, status: "done", expectedRevision: 1 });
    const mutation = spyOn(conversationAssignments, "updateConversationCollaboration");
    for (const target of [undefined, { type: "mail.draft", id: draftId }, { type: "mail.mailbox", id: internalMailboxId }]) {
      for (const call of [action.review, action.run])
        expect(await call(input, { ...context, target })).toMatchObject({ ok: false, error: { code: "BAD_INPUT" } });
    }
    expect(action.input.safeParse({ ...input, mailboxId }).success).toBeFalse();
    expect(mutation).not.toHaveBeenCalled();
  });

  test("review and execution reject an item from a different mailbox even when both mailboxes are visible", async () => {
    const action = mailCapabilities.actions["conversation.status.update"];
    const resolve = spyOn(publicResources, "resolveMailboxPublicId").mockResolvedValue(null);
    const mutation = spyOn(conversationAssignments, "updateConversationCollaboration");
    const input = action.input.parse({ conversationId: "Other1", status: "done", expectedRevision: 1 });
    for (const call of [action.review, action.run])
      expect(await call(input, context)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(resolve).toHaveBeenCalledWith("conversations", internalMailboxId, "Other1");
    expect(mutation).not.toHaveBeenCalled();
  });

  test.each(["senderIdentityId", "signatureTemplateId"] as const)(
    "draft.patch refuses a foreign %s in review and execution",
    async (field) => {
      spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: mutableDraftFixture });
      const update = spyOn(drafts, "updateDraft");
      const action = mailCapabilities.actions["draft.patch"];
      const input = action.input.parse({ draftId, expectedRevision: 2, patch: { [field]: "Other1" } });
      for (const call of [action.review, action.run])
        expect(await call(input, context)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      expect(update).not.toHaveBeenCalled();
    },
  );

  test("conversation.move refuses a foreign source folder in review and execution", async () => {
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [{ subject: "Release follow-up" }], nextCursor: null },
    } as never);
    const mutation = spyOn(triage, "createConversationTriageCommands");
    const action = mailCapabilities.actions["conversation.move"];
    const input = action.input.parse({
      target: { conversationId, sourceFolderId: "Other1" },
      destination: { kind: "role", role: "archive" },
    });
    for (const call of [action.review, action.run])
      expect(await call(input, { ...context, idempotencyKey: "foreign-folder" })).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND" },
      });
    expect(mutation).not.toHaveBeenCalled();
  });

  test.each(["addTagIds", "removeTagIds"] as const)("conversation.tag.update refuses foreign %s in review and execution", async (field) => {
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [{ subject: "Release follow-up" }], nextCursor: null },
    } as never);
    const mutation = spyOn(localTags, "setConversationLocalTags");
    const action = mailCapabilities.actions["conversation.tag.update"];
    const input = action.input.parse({ conversationId, expectedRevision: 2, [field]: ["Other1"] });
    for (const call of [action.review, action.run])
      expect(await call(input, context)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(mutation).not.toHaveBeenCalled();
  });

  test.each(["conversation.assign.batch", "conversation.status.update.batch", "conversation.status.set.batch"] as const)(
    "%s checks every member before review or any mutation",
    async (id) => {
      spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
      const action = mailCapabilities.actions[id];
      const resolve = spyOn(publicResources, "resolveMailboxPublicIds").mockResolvedValue(null);
      const assign = spyOn(conversationAssignments, "assignConversations");
      const complete = spyOn(collaboration, "applyConversationCompletions");
      // Put the foreign member last so checking just the first member would miss it.
      const fields = { conversationIds: [conversationId, "Other1"] };
      if (id === "conversation.assign.batch") {
        const action = mailCapabilities.actions[id];
        const input = action.input.parse({ ...fields, mode: "replace", assigneeUserIds: [] });
        expect(await action.review(input, context)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
        expect(await action.run(input, context)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      } else {
        const action = mailCapabilities.actions[id];
        const input = action.input.parse({ ...fields, status: "done" });
        expect(await action.review(input, context)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
        expect(await action.run(input, context)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      }
      expect(action.target).toBe("mailbox");
      expect(resolve).toHaveBeenCalledTimes(2);
      expect(resolve).toHaveBeenCalledWith("conversations", internalMailboxId, fields.conversationIds);
      expect(assign).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
    },
  );

  test.each(["conversation.assign.batch", "conversation.status.update.batch", "conversation.status.set.batch"] as const)(
    "%s checks current access before resolving members",
    async (id) => {
      const denied = fail(err.forbidden("Access denied"));
      const missing = fail(err.notFound("Mailbox"));
      spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue(denied);
      spyOn(mailboxAccess, "requireMailboxAccess").mockResolvedValue(denied);
      const members = spyOn(publicResources, "resolveMailboxPublicIds");
      const assign = spyOn(conversationAssignments, "assignConversations");
      const complete = spyOn(collaboration, "applyConversationCompletions");
      for (const conversationIds of [[conversationId], [conversationId, "Other1"]]) {
        if (id === "conversation.assign.batch") {
          const action = mailCapabilities.actions[id];
          const input = action.input.parse({ conversationIds, mode: "replace", assigneeUserIds: [] });
          expect(await action.review(input, context)).toEqual(missing);
          expect(await action.run(input, context)).toEqual(missing);
        } else {
          const action = mailCapabilities.actions[id];
          const input = action.input.parse({ conversationIds, status: "done" });
          expect(await action.review(input, context)).toEqual(missing);
          expect(await action.run(input, context)).toEqual(missing);
        }
      }
      expect(members).not.toHaveBeenCalled();
      expect(assign).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
    },
  );

  test("conversation.tag.update checks current access before resolving contained resources", async () => {
    const denied = fail(err.forbidden("Access denied"));
    const missing = fail(err.notFound("Mailbox"));
    spyOn(mailboxAccess, "requireMailboxAccess").mockResolvedValue(denied);
    const resource = spyOn(publicResources, "resolveMailboxPublicId");
    const tags = spyOn(publicResources, "resolveMailboxPublicIds");
    const action = mailCapabilities.actions["conversation.tag.update"];
    const input = action.input.parse({ conversationId, expectedRevision: 2, addTagIds: ["Other1"] });
    for (const call of [action.review, action.run]) expect(await call(input, context)).toEqual(missing);
    expect(resource).not.toHaveBeenCalled();
    expect(tags).not.toHaveBeenCalled();
  });

  test("conversation and comment Actions return the same denial for existing and missing resources", async () => {
    const denied = fail(err.forbidden("Access denied"));
    const missing = fail(err.notFound("Mailbox"));
    spyOn(mailboxAccess, "requireMailboxAccess").mockResolvedValue(denied);
    const resource = spyOn(publicResources, "resolveMailboxPublicId");
    const content = spyOn(messages, "listConversationMessages");
    const comment = spyOn(collaboration, "getConversationComment");
    const deniedContext = { ...context, idempotencyKey: "denied-conversation-action" };
    const check = async <Input extends z.ZodType, Data extends z.ZodType>(
      action: CapabilityActionDefinition<Input, Data>,
      fields: Record<string, unknown>,
      nestedTarget = false,
    ) => {
      for (const id of [conversationId, "NoConv"]) {
        const input = action.input.parse({
          ...fields,
          ...(nestedTarget ? { target: { conversationId: id, sourceFolderId: folderId } } : { conversationId: id }),
        });
        expect(await action.review?.(input, deniedContext), `${action.title} review for ${id}`).toEqual(missing);
        expect(await action.run(input, deniedContext), `${action.title} execution for ${id}`).toEqual(missing);
      }
    };
    await check(mailCapabilities.actions["conversation.mark"], { read: true }, true);
    await check(mailCapabilities.actions["conversation.move"], { destination: { kind: "role", role: "archive" } }, true);
    await check(mailCapabilities.actions["conversation.tag.update"], { expectedRevision: 3, addTagIds: [tagId] });
    await check(mailCapabilities.actions["conversation.assign"], { mode: "replace", assigneeUserIds: [] });
    await check(mailCapabilities.actions["conversation.status.update"], { expectedRevision: 3, status: "done" });
    await check(mailCapabilities.actions["conversation.keep"], {});
    await check(mailCapabilities.actions["conversation.snooze"], { expectedRevision: 3, snoozedUntil: null });
    await check(mailCapabilities.actions["conversation.reminder.set"], { expectedRevision: null, dueAt: timestamp });
    await check(mailCapabilities.actions["conversation.reminder.cancel"], { expectedRevision: 3 });
    await check(mailCapabilities.actions["conversation.note.create"], { text: "Internal context" });
    for (const id of [commentId, "NoCmnt"]) {
      await check(mailCapabilities.actions["conversation.comment.update"], { commentId: id, expectedRevision: 3, body: "Updated comment" });
      await check(mailCapabilities.actions["conversation.comment.delete"], { commentId: id, expectedRevision: 3 });
    }
    expect(resource).not.toHaveBeenCalled();
    expect(content).not.toHaveBeenCalled();
    expect(comment).not.toHaveBeenCalled();
  });

  test("conversation.related checks current access before resolving its conversation", async () => {
    const denied = fail(err.forbidden("Access denied"));
    const missing = fail(err.notFound("Mailbox"));
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue(denied);
    spyOn(mailboxAccess, "requireMailboxAccess").mockResolvedValue(denied);
    const resource = spyOn(publicResources, "resolveMailboxPublicId");
    const related = spyOn(conversationContext, "listRelatedConversations");
    const query = mailCapabilities.queries["conversation.related"];
    expect(await query.run(query.input.parse({ conversationId }), context)).toEqual(missing);
    expect(resource).not.toHaveBeenCalled();
    expect(related).not.toHaveBeenCalled();
  });

  test.each([undefined, null, "Sign01"])("draft.create resolves the signature choice %j", async (signatureTemplateId) => {
    const materialize = spyOn(drafts, "materializeDraftSeed").mockResolvedValue({
      ok: true,
      data: { ...mutableDraftFixture, signatureTemplateId: signatureTemplateId ? technicalTargetId : null },
    });
    const action = mailCapabilities.actions["draft.create"];
    const input = action.input.parse({
      senderIdentityId,
      body: "Body only",
      ...(signatureTemplateId !== undefined ? { signatureTemplateId } : {}),
    });
    const result = await action.run(input, { ...context, idempotencyKey: "signature-create" });
    expect(result.ok).toBeTrue();
    const expected = signatureTemplateId ? technicalTargetId : signatureTemplateId;
    expect(materialize.mock.calls[0]?.[0].input.draft.signatureTemplateId).toBe(expected);
    expect(materialize.mock.calls[0]?.[0].input.origin).toMatchObject({
      kind: "compose",
      input: { signatureTemplateId: expected, body: "Body only" },
    });
    expect(result).toMatchObject({ ok: true, data: { data: { signatureTemplateId: signatureTemplateId ?? null } } });
  });

  test.each([
    ["a reply without a choice quotes its source", { intent: "reply" }, { locale: "en", timeZone: "UTC" }],
    ["reply all quotes too", { intent: "reply_all" }, { locale: "en", timeZone: "UTC" }],
    ["null leaves the original out", { intent: "reply", quoteSource: null }, null],
    [
      "an explicit quote context wins",
      { intent: "reply", quoteSource: { locale: "de", timeZone: "Europe/Berlin" } },
      { locale: "de", timeZone: "Europe/Berlin" },
    ],
    ["a body that quotes on its own keeps the original out", { intent: "reply", body: "> Saturday at 11?\n\nYes, that works." }, null],
    ["a forward never quotes", { intent: "forward" }, null],
    ["a new message never quotes", {}, null],
    [
      "a reply to a conversation quotes its latest message",
      { intent: "reply", sourceMessageId: undefined, conversationId },
      { locale: "en", timeZone: "UTC" },
    ],
  ] as const)("draft.create: %s", async (_name, choice, expected) => {
    const materialize = spyOn(drafts, "materializeDraftSeed").mockResolvedValue({ ok: true, data: mutableDraftFixture });
    spyOn(platformSettings, "get").mockResolvedValue(undefined);
    const action = mailCapabilities.actions["draft.create"];
    const input = action.input.parse({ senderIdentityId, sourceMessageId: messageId, body: "Saturday works.", ...choice });
    const english = { ...context, locale: "en" };
    const result = await action.run(input, { ...english, idempotencyKey: `quote-${_name}` });
    expect(result.ok).toBeTrue();
    expect(materialize.mock.calls[0]?.[0].input.draft.quoteSource).toEqual(expected);
    expect(materialize.mock.calls[0]?.[0].input.origin).toMatchObject({ kind: "compose", input: { quoteSource: expected } });
  });

  test("draft.create dates the default quote in the installation's time zone", async () => {
    const materialize = spyOn(drafts, "materializeDraftSeed").mockResolvedValue({ ok: true, data: mutableDraftFixture });
    spyOn(platformSettings, "get").mockResolvedValue("Europe/Berlin");
    const action = mailCapabilities.actions["draft.create"];
    const input = action.input.parse({ senderIdentityId, sourceMessageId: messageId, intent: "reply", body: "Gern." });
    const result = await action.run(input, { ...context, locale: "de", idempotencyKey: "quote-zone" });
    expect(result.ok).toBeTrue();
    expect(materialize.mock.calls[0]?.[0].input.draft.quoteSource).toEqual({ locale: "de", timeZone: "Europe/Berlin" });
  });

  test("a deduplicated service-account create returns the existing suggestion without adding attachments", async () => {
    spyOn(drafts, "materializeDraftSeed").mockResolvedValue({ ok: true, data: { ...mutableDraftFixture, suggestion: true } });
    const original = spyOn(drafts, "isOriginalDraftMaterialization").mockResolvedValue({ ok: true, data: false });
    const upload = spyOn(draftUploads, "uploadDraftAttachmentStream").mockResolvedValue({ ok: true, data: mutableDraftFixture });
    const action = mailCapabilities.actions["draft.create"];
    const actor: CapabilityExecutionContext["actor"] = {
      kind: "service_account",
      serviceAccount: {
        id: userId,
        name: "Gustav",
        kind: "agent",
        status: "active",
        delegatedUserId: null,
        appId: null,
        resourceType: null,
        resourceId: null,
        createdBy: null,
        createdAt: timestamp,
      },
      delegatedUser: null,
      scopes: ["mail:write"],
    };
    const result = await action.run(
      action.input.parse({
        senderIdentityId,
        body: "Another suggestion",
        attachments: [{ filename: "extra.txt", contentType: "text/plain", base64: Buffer.from("extra").toString("base64") }],
      }),
      withAuthority({
        ...context,
        actor,
        accessSubject: { type: "service_account", serviceAccountId: userId },
        user: null,
        idempotencyKey: "another-suggestion",
      }),
    );
    expect(original).toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, data: { data: { id: draftId, suggestion: true } } });
  });

  test("adoption refusals are ordinary localized capability errors", async () => {
    spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: mutableDraftFixture });
    spyOn(drafts, "previewDraftIntent").mockResolvedValue({
      ok: true,
      data: {
        ...draftFixture,
        to: [...draftFixture.to],
        cc: [...draftFixture.cc],
        bcc: [...draftFixture.bcc],
        attachments: [...draftFixture.attachments],
      },
    });
    spyOn(drafts, "switchDraftIntent").mockResolvedValue({
      ok: true,
      data: {
        ...draftFixture,
        to: [...draftFixture.to],
        cc: [...draftFixture.cc],
        bcc: [...draftFixture.bcc],
        attachments: [...draftFixture.attachments],
      },
    });
    spyOn(drafts, "acknowledgeDraftConsolidation").mockResolvedValue({
      ok: true,
      data: {
        ...draftFixture,
        to: [...draftFixture.to],
        cc: [...draftFixture.cc],
        bcc: [...draftFixture.bcc],
        attachments: [...draftFixture.attachments],
      },
    });
    spyOn(drafts, "updateDraft").mockResolvedValue(
      fail({ code: "DRAFT_ADOPTED", status: 409, message: "A person has edited this draft. Ask them to initiate further changes." }),
    );
    for (const locale of ["en", "de"]) {
      const patch = mailCapabilities.actions["draft.patch"];
      const result = await patch.run(patch.input.parse({ draftId, expectedRevision: 2, patch: { subject: "Blocked" } }), {
        ...context,
        locale,
      });
      expect(result).toMatchObject({ ok: false, error: { code: "DRAFT_ADOPTED", status: 409 } });
      if (!result.ok) expect(result.error.message).toContain(locale === "de" ? "beauftragt" : "initiate");
    }
  });

  test.each([undefined, null, "Sign01"])("draft.update and draft.patch resolve the signature choice %j", async (signatureTemplateId) => {
    spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: mutableDraftFixture });
    const update = spyOn(drafts, "updateDraft").mockResolvedValue({ ok: true, data: mutableDraftFixture });
    const replace = mailCapabilities.actions["draft.update"];
    const patch = mailCapabilities.actions["draft.patch"];
    const choice = signatureTemplateId === undefined ? {} : { signatureTemplateId };
    expect(
      (
        await replace.run(
          replace.input.parse({ draftId, expectedRevision: 2, draft: { senderIdentityId, body: "Body only", ...choice } }),
          context,
        )
      ).ok,
    ).toBeTrue();
    expect(
      (await patch.run(patch.input.parse({ draftId, expectedRevision: 2, patch: { subject: "Changed", ...choice } }), context)).ok,
    ).toBeTrue();
    for (const [request] of update.mock.calls)
      expect(request.input.signatureTemplateId).toBe(signatureTemplateId ? technicalTargetId : signatureTemplateId);
  });

  test.each([undefined, null, { locale: "de-CH", timeZone: "Europe/Berlin" }])(
    "draft.patch preserves or replaces quote context %j",
    async (quoteSource) => {
      const saved = { locale: "en", timeZone: "UTC" };
      spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: { ...mutableDraftFixture, quoteSource: saved } });
      const update = spyOn(drafts, "updateDraft").mockResolvedValue({ ok: true, data: mutableDraftFixture });
      const action = mailCapabilities.actions["draft.patch"];
      const patch = { subject: "Changed", ...(quoteSource !== undefined ? { quoteSource } : {}) };
      const input = action.input.parse({ draftId, expectedRevision: 2, patch });
      expect((await action.run(input, context)).ok).toBeTrue();
      expect(update.mock.calls[0]?.[0].input.quoteSource).toEqual(
        quoteSource === undefined ? saved : quoteSource === null ? null : { locale: "de", timeZone: "Europe/Berlin" },
      );
    },
  );

  test("draft.read projects the selected signature to a public ID", async () => {
    spyOn(resourceParents, "draft").mockResolvedValue(internalMailboxId);
    spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: { ...mutableDraftFixture, signatureTemplateId: technicalTargetId } });
    const result = await mailCapabilities.queries["draft.read"].run({ id: draftId }, context);
    expect(result).toMatchObject({ ok: true, data: { data: { signatureTemplateId: "Sign01" } } });
  });

  test("mailbox browsing pages beyond the former 200-mailbox ceiling", async () => {
    const rows = Array.from({ length: 205 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      name: `Mailbox ${index}`,
      description: null,
      permission: "read",
      health: "degraded",
      healthReason: "\u0001".repeat(240),
      syncEnabled: true,
    }));
    const list = spyOn(mailboxes, "listMailboxes").mockImplementation(
      async (_ctx, limit, _exact, _query, _permission, page) =>
        ({
          ok: true,
          data: rows
            .filter((row) => !page?.afterId || row.id > page.afterId)
            .slice(0, limit)
            .map((row) => ({ ...row, name: "\u0001".repeat(160), description: "\u0001".repeat(240) })),
        }) as never,
    );
    spyOn(publicResources, "publicIds").mockResolvedValue(new Map(rows.map((row, index) => [row.id, String(index).padStart(6, "0")])));
    for (const id of ["mailbox.browse", "mailbox.list"] as const) {
      const query = mailCapabilities.queries[id];
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const result = await query.run(query.input.parse({ limit: 100, cursor }), context);
        if (!result.ok) throw new Error("Expected page");
        expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);
        seen.push(...result.data.data.map((item) => item.ref.id));
        cursor = result.data.page?.hasMore ? result.data.page.nextCursor : undefined;
      } while (cursor);
      expect(seen).toEqual(rows.map((_, index) => String(index).padStart(6, "0")));
    }
    expect(list.mock.calls.length).toBeGreaterThan(6);
  });

  test("escaped draft snapshots remain transportable and explicitly incomplete", async () => {
    spyOn(resourceParents, "draft").mockResolvedValue(internalMailboxId);
    spyOn(drafts, "getDraft").mockResolvedValue({
      ok: true,
      data: { ...draftFixture, subject: "s".repeat(998), body: "\u0001".repeat(65_000) },
    } as never);
    const result = await mailCapabilities.queries["draft.read"].run({ id: draftId }, context);
    if (!result.ok) throw new Error("Expected draft");
    expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);
    expect(result.data.data).toMatchObject({ bodyTruncated: true, editableSnapshotComplete: false });
    expect(capabilityResultSchema(mailCapabilities.queries["draft.read"].data).safeParse(result.data).success).toBeTrue();
  });

  test("message reader retains navigation when JSON escaping requires a smaller body", async () => {
    spyOn(resourceParents, "message").mockResolvedValue(internalMailboxId);
    spyOn(messages, "getMessage").mockResolvedValue({
      ok: true,
      data: {
        id: internalMessageId,
        subject: "Follow up",
        messageId: null,
        internalDate: timestamp,
        sentAt: null,
        from: [],
        to: [],
        replyTo: [],
        cc: [],
        flags: [],
        keywords: Array.from({ length: 1025 }, (_, n) => `provider-label-${n}`),
        hydrationStatus: "hydrated",
        attachmentsState: "loading",
        remoteAvailable: true,
        plainText: "\u0001".repeat(96 * 1024),
        forwardText: null,
        contentType: "text/plain",
        sizeBytes: 96 * 1024,
        selectedHeaders: {},
        attachments: [],
        delivery: null,
      },
    } as never);
    const result = await mailCapabilities.queries["message.read"].run({ id: messageId }, context);
    if (!result.ok) throw new Error("Expected message");
    expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);
    expect(result.data.data).toMatchObject({ bodyTruncated: true, conversationId });
    expect(result.data.data.keywords).toHaveLength(1024);
    expect(result.data.data.keywords[1023]).toBe("provider-label-1023");
    expect(result.data.data.keywordsTruncated).toBe(true);
    expect(capabilityResultSchema(MessageDataSchema).safeParse(result.data).success).toBeTrue();
  });

  test("mailbox selection shares overview counters and hides configuration", async () => {
    spyOn(mailboxes, "listMailboxes").mockResolvedValue({
      ok: true,
      data: [
        {
          id: internalMailboxId,
          name: "Support",
          description: null,
          permission: "write",
          accessScope: "assigned",
          health: "active",
          healthReason: null,
          syncEnabled: true,
        },
      ],
    } as never);
    const query = mailCapabilities.queries["mailbox.browse"];
    const result = await query.run(query.input.parse({}), context);
    expect(result).toMatchObject({
      ok: true,
      data: {
        data: [
          {
            ref: { type: "mail.mailbox", id: mailboxId },
            title: "Support",
            accessScope: "assigned",
            unreadCount: 7,
            needsActionCount: 3,
          },
        ],
      },
    });
    if (!result.ok) throw new Error("Expected mailbox selection");
    expect(capabilityResultSchema(MailboxBrowseDataSchema).safeParse(result.data).success).toBeTrue();
    expect(result.data.data[0]).not.toHaveProperty("health");
    expect(result.data.data[0]).not.toHaveProperty("syncEnabled");
    expect(result.data.data[0]).not.toHaveProperty("createdAt");
  });

  test("text pages preserve conversation context and JSON transport bounds", async () => {
    spyOn(resourceParents, "message").mockResolvedValue(internalMailboxId);
    const text = "\u0001".repeat(70_000) + "Grüße 👋";
    spyOn(messages, "getMessage").mockResolvedValue({
      ok: true,
      data: { plainText: text, forwardText: null, subject: "Reply here" },
    } as never);
    const query = mailCapabilities.queries["message.content.read"];
    let offset = 0;
    let collected = "";
    do {
      const result = await query.run({ id: messageId, offset, length: 65536 }, context);
      expect(result.ok).toBeTrue();
      if (!result.ok) throw new Error("Expected text page");
      expect(result.data.data.conversationId).toBe(conversationId);
      expect(result.data.data.trust).toBe("untrusted");
      expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);
      collected += result.data.data.text;
      if (result.data.data.nextOffset === null) break;
      expect(result.data.data.nextOffset).toBeGreaterThan(offset);
      offset = result.data.data.nextOffset;
    } while (true);
    expect(collected).toBe(text);
  });

  test("patch preserves omitted draft content and rejects stale revisions", async () => {
    const current = {
      ...draftFixture,
      body: "long".repeat(25_000),
      to: Array.from({ length: 75 }, (_, i) => ({ name: null, address: `a${i}@example.test` })),
    };
    spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: current } as never);
    const update = spyOn(drafts, "updateDraft").mockResolvedValue({
      ok: true,
      data: { ...current, revision: current.revision + 1 },
    } as never);
    const action = mailCapabilities.actions["draft.patch"];
    const input = action.input.parse({ draftId, expectedRevision: current.revision, patch: { subject: "Changed" } });
    expect(input.patch).toEqual({ subject: "Changed" });
    const result = await action.run(input, context);
    expect(result.ok).toBeTrue();
    expect(update.mock.calls[0]?.[0].input).toMatchObject({
      body: current.body,
      to: current.to,
      subject: "Changed",
      senderIdentityId: current.senderIdentityId,
    });
    const stale = await action.run({ ...input, expectedRevision: current.revision + 1 }, context);
    expect(stale).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(update).toHaveBeenCalledTimes(1);
    expect(action.input.safeParse({ ...input, patch: {} }).success).toBeFalse();
  });

  test("keeps capability messages complete", () => {
    expect(checkMailCapabilityMessages()).toEqual([]);
  });

  test("keep release checks administrator access before resolution and accepts admins without mailbox grants", async () => {
    const order: string[] = [];
    const allowed = spyOn(conversationKeeps, "canLiftConversationKeeps").mockImplementation(async () => {
      order.push("access");
      return false;
    });
    const subject = spyOn(conversationKeeps, "getConversationKeepReleaseSubject").mockResolvedValue({
      ok: true,
      data: { subject: "Evidence" },
    });
    const denied = fail(err.forbidden("Access denied"));
    const access = spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue(denied);
    const assignedAccess = spyOn(mailboxAccess, "requireMailboxAccess").mockResolvedValue(denied);
    spyOn(publicResources, "resolveMailboxPublicId").mockImplementation(async (table, mailbox, id) => {
      order.push("resolve");
      expect(table).toBe("conversations");
      expect(mailbox).toBe(internalMailboxId);
      return id === conversationId ? internalConversationId : null;
    });
    const mutation = spyOn(conversationKeeps, "releaseConversationKeep");
    const audit = spyOn(conversationKeeps, "recordConversationKeepAudit").mockResolvedValue(undefined);
    const release = mailCapabilities.actions["conversation.keep.release"];
    for (const id of [conversationId, "NoConv"]) {
      const denied = fail(err.forbidden(conversationKeeps.LIFT_KEEP_FORBIDDEN));
      expect(await release.review({ conversationId: id }, context)).toEqual(denied);
      expect(
        await release.run({ conversationId: id, reason: "  Policy reviewed  " }, { ...context, idempotencyKey: "denied-keep-release" }),
      ).toEqual(denied);
    }
    expect(order).toEqual(["access", "access", "resolve", "access", "access", "resolve", "access"]);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      {
        context: { actor: context.actor, accessSubject: context.accessSubject, requestId: context.requestId, signal: context.signal },
        mailboxId: internalMailboxId,
        conversationId: internalConversationId,
      },
      "mail.conversation.keep.release",
      "denied",
      { reason: "Policy reviewed" },
    );
    expect(mutation).not.toHaveBeenCalled();
    expect(subject).not.toHaveBeenCalled();
    allowed.mockResolvedValue(true);
    const review = await release.review({ conversationId, reason: "Policy reviewed" }, context);
    expect(review).toMatchObject({ ok: true });
    mutation.mockResolvedValue({ ok: true, data: { conversationId: internalConversationId, released: true } });
    expect(
      await release.run({ conversationId, reason: "Policy reviewed" }, { ...context, idempotencyKey: "admin-keep-release" }),
    ).toMatchObject({ ok: true, data: { data: { conversationId, released: true } } });
    expect(access).not.toHaveBeenCalled();
    expect(assignedAccess).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledTimes(1);
    if (!review.ok) throw new Error(review.error.message);
    expect(review.data.sentence.action).toBe("Stop keeping the conversation {conversation}");
    expect(review.data.consequences?.map((c) => c.text).join(" ")).toContain("Cloud administrator");
    expect(review.data.consequences?.map((c) => c.text).join(" ")).toContain("disappear from view");
    expect(release.destructive).toBeTrue();
  });
  test("kept conversations cannot be reviewed for a Trash or Drafts move, by either folder role", async () => {
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [{ id: internalMessageId, subject: "Evidence" }], nextCursor: null },
    } as never);
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(conversationKeeps, "getConversationKeep").mockResolvedValue({
      ok: true,
      data: {
        conversationId: internalConversationId,
        canLift: false,
        keptAt: timestamp,
        keptBy: { kind: "user", id: userId, displayName: "Ada", avatarHash: null },
      },
    });
    expect(
      await mailCapabilities.actions["conversation.move"].review(
        { target: { conversationId, sourceFolderId: folderId }, destination: { kind: "role", role: "trash" } },
        context,
      ),
    ).toMatchObject({ ok: false, error: { code: "CONVERSATION_KEPT", status: 409 } });
    // The provider's Trash mapped as Archive in Mail still empties itself; Drafts imports and discards drafts.
    for (const roles of [
      { role: "archive", providerRole: "trash", configuredRole: "archive" },
      { role: "drafts", providerRole: "custom", configuredRole: "drafts" },
    ]) {
      spyOn(messages, "listFolders").mockResolvedValue({
        ok: true,
        data: [{ id: internalFolderId, parentId: null, name: "Destination", ...roles }],
      } as never);
      expect(
        await mailCapabilities.actions["conversation.move"].review(
          { target: { conversationId, sourceFolderId: folderId }, destination: { kind: "folder", folderId } },
          context,
        ),
      ).toMatchObject({ ok: false, error: { code: "CONVERSATION_KEPT", status: 409 } });
    }
  });

  test("compiles into a registrable v1 manifest", () => {
    const manifest = compileCapabilityManifest("mail", mailCapabilities);
    expect(manifest.appId).toBe("mail");
    expect(typeViewIssues(manifest, "mailbox")).toEqual([]);
    expect(mailCapabilities.types.conversation.icon).toBe("ti ti-mail");
    expect(manifest.queries.map((query) => query.localId).sort()).toEqual(
      [...Object.keys(mailCapabilities.queries), "mailbox.readable", "mailbox.managers"].sort(),
    );
    expect(manifest.actions.map((action) => action.localId).sort()).toEqual(Object.keys(mailCapabilities.actions).sort());
    const mailboxReader = manifest.queries.find((query) => query.localId === "mailbox.read");
    expect(mailboxReader?.inputSchema).toHaveProperty("properties.id.description", expect.stringContaining("List mailboxes"));
    expect(mailCapabilities.queries["mailbox.list"].description).toContain("Normal entry for mailbox-scoped Mail work");
    expect(mailCapabilities.queries.search.description).toContain("direct cross-mailbox entry");
    expect(mailCapabilities.queries["conversation.search"].description).toContain("use search instead when no mailbox is known");
    expect(mailCapabilities.queries["conversation.read"].description).toContain("call message.read");
    expect(mailCapabilities.queries["message.read"].description).toContain("attachment.text.read");
    expect(mailCapabilities.queries["draft.send.review"].description).toContain("immediately before draft.send");
  });

  test("only exposes remembered approval for reversible internal mail changes", () => {
    const rememberable = (Object.entries(mailCapabilities.actions) as Array<[string, CapabilityActionDefinition]>)
      .filter(([, action]) => action.policy && "silent" in action.policy)
      .map(([localId]) => localId)
      .sort();
    expect(rememberable).toEqual([
      "conversation.assign",
      "conversation.assign.batch",
      "conversation.keep",
      "conversation.mark",
      "conversation.move",
      "conversation.note.create",
      "conversation.reference.ensure",
      "conversation.reminder.cancel",
      "conversation.reminder.set",
      "conversation.snooze",
      "conversation.status.set",
      "conversation.status.set.batch",
      "conversation.status.update",
      "conversation.status.update.batch",
      "conversation.tag.update",
      "draft.attachment.add",
      "draft.attachment.import.v1",
      "draft.consolidation.acknowledge",
      "draft.create",
      "draft.intent",
      "draft.patch",
      "draft.update",
      "folder.display.set",
      "mailbox.tag.create",
      "mailbox.tag.update",
      "message-draft.create",
      "message.archive",
      "message.forward",
      "message.reply",
    ]);
  });

  test("declares the complete daily-work v1 surface", () => {
    expect(mailCapabilities.code?.ownerLookup).toBe("code.owner.lookup");
    expect(mailCapabilities.queries["code.owner.lookup"].code).toBe(false);
    expect(mailCapabilities.code?.ownerRead).toBe("code.owner.read");
    expect(mailCapabilities.queries["code.owner.read"].code).toBe(false);
    expect(Object.keys(mailCapabilities.types).sort()).toEqual([
      "attachment",
      "comment",
      "conversation",
      "delivery",
      "draft",
      "folder",
      "mailbox",
      "mailing-list",
      "message",
      "reminder",
      "sender-identity",
      "tag",
    ]);
    expect(Object.keys(mailCapabilities.queries).sort()).toEqual([
      "attachment.content.read",
      "attachment.files.list",
      "attachment.read",
      "attachment.text.read",
      "code.owner.lookup",
      "code.owner.read",
      "comment.read",
      "conversation.activity.list",
      "conversation.by_sender",
      "conversation.comment.list",
      "conversation.focus",
      "conversation.list",
      "conversation.read",
      "conversation.related",
      "conversation.reminder.get",
      "conversation.search",
      "delivery.list",
      "delivery.read",
      "draft.list",
      "draft.read",
      "draft.send.check",
      "draft.send.review",
      "folder.list",
      "mailbox.browse",
      "mailbox.identity.list",
      "mailbox.list",
      "mailbox.member.list",
      "mailbox.read",
      "mailbox.tag.list",
      "mailing-list.subscription.get",
      "mailing-list.subscription.list",
      "message-draft.senders",
      "message.catchup",
      "message.content.read",
      "message.event",
      "message.event-preview",
      "message.list",
      "message.read",
      "reminder.read",
      "search",
    ]);
    expect(Object.keys(mailCapabilities.actions).sort()).toEqual([
      "conversation.assign",
      "conversation.assign.batch",
      "conversation.comment.delete",
      "conversation.comment.update",
      "conversation.keep",
      "conversation.keep.release",
      "conversation.mark",
      "conversation.move",
      "conversation.note.create",
      "conversation.reference.ensure",
      "conversation.reminder.cancel",
      "conversation.reminder.set",
      "conversation.snooze",
      "conversation.status.set",
      "conversation.status.set.batch",
      "conversation.status.update",
      "conversation.status.update.batch",
      "conversation.tag.update",
      "delivery.cancel",
      "draft.attachment.add",
      "draft.attachment.import.v1",
      "draft.attachment.remove",
      "draft.consolidation.acknowledge",
      "draft.create",
      "draft.discard",
      "draft.intent",
      "draft.patch",
      "draft.send",
      "draft.update",
      "folder.display.set",
      "mailbox.tag.create",
      "mailbox.tag.delete",
      "mailbox.tag.update",
      "mailing-list.unsubscribe",
      "message-draft.create",
      "message.archive",
      "message.forward",
      "message.reply",
    ]);
    expect(
      Object.entries(mailCapabilities.actions)
        .filter(([, action]) => "review" in action && action.review)
        .map(([id]) => id)
        .sort(),
    ).toEqual([
      "conversation.assign",
      "conversation.assign.batch",
      "conversation.comment.delete",
      "conversation.comment.update",
      "conversation.keep",
      "conversation.keep.release",
      "conversation.mark",
      "conversation.move",
      "conversation.note.create",
      "conversation.reference.ensure",
      "conversation.reminder.cancel",
      "conversation.reminder.set",
      "conversation.snooze",
      "conversation.status.set",
      "conversation.status.set.batch",
      "conversation.status.update",
      "conversation.status.update.batch",
      "conversation.tag.update",
      "delivery.cancel",
      "draft.attachment.add",
      "draft.attachment.import.v1",
      "draft.attachment.remove",
      "draft.consolidation.acknowledge",
      "draft.create",
      "draft.discard",
      "draft.intent",
      "draft.patch",
      "draft.send",
      "draft.update",
      "folder.display.set",
      "mailbox.tag.create",
      "mailbox.tag.delete",
      "mailbox.tag.update",
      "mailing-list.unsubscribe",
      "message-draft.create",
      "message.archive",
      "message.forward",
      "message.reply",
    ]);
  });

  test("uses singular conversation mutations and agent-oriented discovery wording", () => {
    const target = {
      conversationId,
      sourceFolderId: folderId,
    };
    expect(
      ConversationMarkInputSchema.safeParse({
        target,
        read: false,
      }).success,
    ).toBeTrue();
    expect(
      ConversationMarkInputSchema.safeParse({
        targets: [target, target],
        read: false,
      }).success,
    ).toBeFalse();
    expect(
      ConversationMoveInputSchema.safeParse({
        target,
        destination: { kind: "role", role: "archive" },
      }).success,
    ).toBeTrue();
    expect(mailCapabilities.actions["conversation.mark"].description).toContain("read, unread, flagged, or unflagged");
    expect(mailCapabilities.actions["draft.send"].title).toBe("Send mail");
    expect(mailCapabilities.queries["draft.send.review"].description).toContain("does not send");
  });

  test("rejects UUIDs at the public Mail resource boundary", () => {
    expect(DraftCreateInputSchema.safeParse({ senderIdentityId }).success).toBeTrue();
    expect(DraftCreateInputSchema.safeParse({ mailboxId: internalMailboxId, senderIdentityId }).success).toBeFalse();
    expect(DraftCreateInputSchema.safeParse({ senderIdentityId: internalConversationId }).success).toBeFalse();
    expect(
      ConversationMarkInputSchema.safeParse({
        target: { conversationId: internalConversationId, sourceFolderId: folderId },
        read: true,
      }).success,
    ).toBeFalse();
  });

  test("aligns action reviews with their run permissions", async () => {
    const denied = { ok: false as const, error: { code: "FORBIDDEN", message: "Denied", status: 403 as const } };
    const requirePermission = spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue(denied);
    // A reader without write: every review resolves the readable mailbox first, then asks for its own permission.
    const requireAccess = spyOn(mailboxAccess, "requireMailboxAccess").mockImplementation(async (_context, _mailboxId, required) =>
      required === "read" ? { ok: true, data: { scope: "mailbox", permission: "read" } } : denied,
    );
    spyOn(messages, "listConversationMessages").mockResolvedValue({ ok: true, data: { items: [], nextCursor: null } });
    spyOn(scheduledSends, "getScheduledSend").mockResolvedValue({
      ok: true,
      data: {
        id: internalConversationId,
        commandId: technicalTargetId,
        draftId: internalDraftId,
        conversationId: internalConversationId,
        intent: "new",
        to: [],
        cc: [],
        bcc: [],
        subject: "Visible delivery",
        bodyPreview: "Body",
        scheduledAt: timestamp,
        nextAttemptAt: null,
        state: "scheduled",
        attempt: 0,
        lastErrorCode: null,
        lastError: null,
        scheduledBy: { kind: "user", displayName: "Test user" },
        createdAt: timestamp,
      },
    });

    await mailCapabilities.actions["draft.create"].review(DraftCreateInputSchema.parse({ senderIdentityId }), context);
    expect(await mailCapabilities.actions["delivery.cancel"].review({ deliveryId, disposition: "draft" }, context)).toEqual(denied);
    await mailCapabilities.actions["mailbox.tag.update"].review({ tagId, expectedRevision: 1, name: "Updated" }, context);
    await mailCapabilities.actions["mailbox.tag.delete"].review({ tagId, expectedRevision: 1 }, context);
    await mailCapabilities.actions["mailing-list.unsubscribe"].review(
      { listKey: "example", href: "https://example.test/unsubscribe" },
      context,
    );
    await mailCapabilities.actions["conversation.reminder.set"].review(
      { conversationId, dueAt: "2026-08-05T10:00:00.000Z", expectedRevision: null },
      context,
    );

    expect(requirePermission.mock.calls.map((call) => call[2])).toEqual(["write", "write", "write", "write"]);
    // The mailbox read precedes each review's own permission: delivery.cancel asks for write, the reminder for read.
    expect(requireAccess.mock.calls.map((call) => call[2])).toEqual(["read", "read", "write", "read", "read", "read", "read", "read"]);
  });

  test("reviews a new draft with its user-visible envelope", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    const review = await mailCapabilities.actions["draft.create"].review(
      DraftCreateInputSchema.parse({
        senderIdentityId,
        to: [{ name: "Ada", address: "ada@example.test" }],
        cc: [{ address: "team@example.test" }],
        subject: "Release follow-up",
        body: "Hello Ada,\n\nThe release is ready.",
        attachments: [{ filename: "notes.txt", contentType: "text/plain", base64: "bm90ZXM=" }],
      }),
      context,
    );

    expect(review).toMatchObject({
      ok: true,
      data: {
        locale: "en",
        sentence: { action: "Create the draft {draft}" },
        scope: `mailbox:${mailboxId}`,
        slots: { draft: { kind: "object", title: "Release follow-up" } },
        view: { version: 1, blocks: [{ kind: "Detail", title: "Draft" }] },
      },
    });
    if (review.ok) expect(CapabilityActionCallReviewSchema.parse(review.data)).toEqual(review.data);
    expect(drafts.prepareDraftSeed).toHaveBeenCalledWith(
      expect.objectContaining({
        mailboxId: internalMailboxId,
        origin: expect.objectContaining({ kind: "compose", input: expect.objectContaining({ senderIdentityId: internalConversationId }) }),
      }),
    );
  });

  test("draft review preserves origin preparation failures without presenting incomplete content", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    const unavailable = fail(err.forbidden("Source message is unavailable"));
    spyOn(drafts, "prepareDraftSeed").mockResolvedValue(unavailable);
    expect(await mailCapabilities.actions["draft.create"].review(DraftCreateInputSchema.parse({ senderIdentityId }), context)).toEqual(
      unavailable,
    );
  });

  test("returns German action-review text for regional German locales", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    const review = await mailCapabilities.actions["draft.create"].review(
      DraftCreateInputSchema.parse({
        senderIdentityId,
        to: [{ name: "Ada", address: "ada@example.test" }],
        subject: "Release follow-up",
        body: "Hallo Ada",
      }),
      { ...context, locale: "de-CH" },
    );

    expect(review.ok).toBeTrue();
    if (!review.ok) return;
    expect(review.data.locale).toBe("de");
    expect(review.data.sentence.action).toBe("Entwurf {draft} anlegen");
    expect(review.data.view).toMatchObject({
      blocks: [
        {
          kind: "Detail",
          items: expect.arrayContaining([
            { label: "Betreff", value: "Release follow-up" },
            { label: "Text", value: "Hallo Ada" },
          ]),
        },
      ],
    });
  });

  test("reviews a draft update with a disclosed bounded plain-text body preview", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(drafts, "getDraft").mockResolvedValue({
      ok: true,
      data: {
        id: internalDraftId,
        mailboxId: internalMailboxId,
        conversationId: null,
        intent: "new",
        sourceMessageId: null,
        derivedFromMessageId: null,
        derivationKind: null,
        quoteSource: null,
        senderIdentityId: internalConversationId,
        to: [],
        cc: [],
        bcc: [],
        subject: "Old subject",
        body: "Old body",
        format: "markdown",
        priority: "normal",
        requestDeliveryReceipt: false,
        requestReadReceipt: false,
        attachments: [],
        suggestion: false,
        createdBy: { kind: "user", userId },
        lastEditedBy: { kind: "user", userId },
        lastEditedByDisplayName: "Ada",
        recoveryCopyCount: 0,
        revision: 2,
        state: "draft",
        deliveryClass: "normal",
        createdAt: "2026-08-18T10:00:00.000Z",
        updatedAt: "2026-08-18T10:00:00.000Z",
      },
    } as never);
    const proposedBody = `Hello **Ada**\n\n<script>alert('plain text')</script>\n${"x".repeat(10_500)}`;
    const input = DraftUpdateInputSchema.parse({
      draftId,
      expectedRevision: 2,
      draft: {
        senderIdentityId,
        to: [{ name: "Ada", address: "ada@example.test" }],
        subject: "New subject",
        body: proposedBody,
      },
    });

    const review = await mailCapabilities.actions["draft.update"].review(input, context);

    if (!review.ok) throw new Error("Expected a draft update review");
    expect(JSON.stringify(review.data.view)).toContain(JSON.stringify(proposedBody).slice(1, -1));
    expect(review.data.links).toContainEqual({ rel: "open", href: `/app/mail/${mailboxId}/drafts/${draftId}?revision=2` });
    expect(CapabilityActionCallReviewSchema.parse(review.data)).toEqual(review.data);
  });

  test("shows the current body directly in the send approval", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(drafts, "getDraft").mockResolvedValue({
      ok: true,
      data: {
        id: internalDraftId,
        mailboxId: internalMailboxId,
        conversationId: null,
        intent: "new",
        sourceMessageId: null,
        derivedFromMessageId: null,
        derivationKind: null,
        quoteSource: null,
        senderIdentityId: internalConversationId,
        to: [{ name: "Ada", address: "ada@example.test" }],
        cc: [],
        bcc: [],
        subject: "Release follow-up",
        body: "Hello Ada,\n\nThe release is ready.",
        format: "markdown",
        priority: "normal",
        requestDeliveryReceipt: false,
        requestReadReceipt: false,
        attachments: [],
        suggestion: false,
        createdBy: { kind: "user", userId },
        lastEditedBy: { kind: "user", userId },
        lastEditedByDisplayName: "Ada",
        recoveryCopyCount: 0,
        revision: 2,
        state: "draft",
        deliveryClass: "normal",
        createdAt: "2026-08-18T10:00:00.000Z",
        updatedAt: "2026-08-18T10:00:00.000Z",
      },
    } as never);
    spyOn(composeSafety, "reviewDraftComposeSafety").mockResolvedValue({ ok: true, data: { warnings: [] } } as never);

    const review = await mailCapabilities.actions["draft.send"].review(
      DraftSendInputSchema.parse({ draftId, senderIdentityId, expectedRevision: 2, expectedContentHash: "a".repeat(64) }),
      context,
    );

    if (!review.ok) throw new Error("Expected a send review");
    expect(CapabilityActionCallReviewSchema.parse(review.data).view).toMatchObject({
      blocks: [
        expect.objectContaining({
          kind: "Draft",
          fields: expect.arrayContaining([{ name: "body", label: "Body", type: "textarea", value: "Hello Ada,\n\nThe release is ready." }]),
          context: expect.arrayContaining([{ label: "From", value: "Ada <ada@example.test>" }]),
        }),
      ],
    });
  });

  test("draft.send re-reviews edited fields and passes the same edits with the base hash to the atomic command", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: mutableDraftFixture });
    const safety = spyOn(composeSafety, "reviewDraftComposeSafety").mockResolvedValue({
      ok: true,
      data: { draftId: internalDraftId, contentHash: "a".repeat(64), revision: 2, fingerprint: "b".repeat(64), warnings: [] },
    });
    const command = spyOn(commands, "createActorCommand").mockResolvedValue({
      ok: true,
      data: { id: "aaaaaaaa-0000-4000-8000-000000000001", state: "queued" },
    } as never);
    const input = DraftSendInputSchema.parse({
      draftId,
      senderIdentityId,
      expectedRevision: 2,
      expectedContentHash: "a".repeat(64),
      subject: "Edited subject",
      body: "Edited body",
      safetyApproval: { revision: 2, fingerprint: "c".repeat(64), warningIds: ["external_recipients"] },
    });
    const reviewed = await mailCapabilities.actions["draft.send"].review(input, context);
    if (!reviewed.ok) throw new Error(reviewed.error.message);
    expect(reviewed.data.view?.blocks[0]).toMatchObject({
      kind: "Draft",
      fields: [
        { name: "subject", value: input.subject },
        { name: "body", value: input.body },
      ],
    });
    expect(safety).toHaveBeenCalledWith(expect.objectContaining({ subject: input.subject, body: input.body }));
    safety.mockClear();
    expect(await mailCapabilities.actions["draft.send"].run(input, { ...context, idempotencyKey: "edited-send" })).toMatchObject({
      ok: true,
    });
    expect(safety).not.toHaveBeenCalled();
    expect(command.mock.calls[0]?.[0].input).toMatchObject({
      kind: "send",
      subject: input.subject,
      body: input.body,
      expectedDraftRevision: 2,
      expectedContentHash: input.expectedContentHash,
      safetyApproval: input.safetyApproval,
    });
    const stale = await mailCapabilities.actions["draft.send"].review({ ...input, expectedContentHash: "c".repeat(64) }, context);
    expect(stale).toMatchObject({ ok: false, error: { code: "SEND_CONTENT_CHANGED", status: 409 } });
    expect(DraftSendInputSchema.safeParse({ ...input, subject: "x".repeat(999) }).success).toBe(false);
    expect(DraftSendInputSchema.safeParse({ ...input, body: "x".repeat(65537) }).success).toBe(false);
  });

  test.each([
    { signatureTemplateId: technicalTargetId, visible: true, expected: "Team signature" },
    { signatureTemplateId: null, visible: false, expected: "None" },
    { signatureTemplateId: technicalTargetId, visible: false, expected: "Signature of another person" },
  ])("shows $expected immediately before the body in send approval", async ({ signatureTemplateId, visible, expected }) => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: { ...mutableDraftFixture, signatureTemplateId } });
    spyOn(composeSafety, "reviewDraftComposeSafety").mockResolvedValue({ ok: true, data: { warnings: [] } } as never);
    const templates = spyOn(composeTemplates, "listComposeTemplates").mockResolvedValue({
      ok: true,
      data: visible
        ? [
            {
              id: technicalTargetId,
              mailboxId: internalMailboxId,
              kind: "signature",
              scope: "mailbox",
              ownerUserId: null,
              name: "Team signature",
              shortcut: "team",
              body: "Best regards",
              revision: 1,
              archivedAt: null,
              createdAt: timestamp,
              updatedAt: timestamp,
            },
          ]
        : [],
    });

    const review = await mailCapabilities.actions["draft.send"].review(
      DraftSendInputSchema.parse({ draftId, senderIdentityId, expectedRevision: 2, expectedContentHash: "a".repeat(64) }),
      context,
    );

    if (!review.ok) throw new Error("Expected a send review");
    expect(JSON.stringify(CapabilityActionCallReviewSchema.parse(review.data).view)).toContain(
      JSON.stringify(mutableDraftFixture.body + (signatureTemplateId ? "\n\nBest regards" : "")).slice(1, -1),
    );
    expect(templates).not.toHaveBeenCalled();
  });

  test("keeps remote conversation subjects inside the review envelope", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [{ subject: "s".repeat(998) }], nextCursor: null },
    } as never);
    const review = await mailCapabilities.actions["conversation.mark"].review(
      { target: { conversationId, sourceFolderId: folderId }, read: false },
      context,
    );
    expect(review.ok).toBeTrue();
    if (review.ok) expect(CapabilityActionCallReviewSchema.parse(review.data)).toEqual(review.data);
  });

  test("reviews a batch assignment with a bounded count and representative conversations", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [{ subject: "Release follow-up" }], nextCursor: null },
    } as never);
    spyOn(collaboration, "listEligibleAssignees").mockResolvedValue([
      { id: userId, uid: "ada", displayName: "Ada Lovelace", avatarHash: null },
    ] as never);
    const conversationIds = [conversationId, "CvB235", "CvB236", "CvB237", "CvB238"];
    spyOn(publicResources, "resolveMailboxPublicIds").mockResolvedValue(conversationIds);

    const assign = await mailCapabilities.actions["conversation.assign.batch"].review(
      { conversationIds, assigneeUserIds: [userId], mode: "replace" },
      context,
    );
    const unassign = await mailCapabilities.actions["conversation.assign.batch"].review(
      { conversationIds: [conversationId], assigneeUserIds: [], mode: "replace" },
      { ...context, locale: "de" },
    );

    expect(assign).toMatchObject({
      ok: true,
      data: { effects: 5, slots: { count: { kind: "count", value: 5 } }, scope: `mailbox:${mailboxId}` },
    });
    expect(unassign).toMatchObject({ ok: true, data: { effects: 1, sentence: { action: "Zuweisung von {count} aufheben" } } });
  });

  test("assignment capabilities accept bounded modes and review their operation", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            id: internalMessageId,
            subject: "Planning",
            preview: null,
            hasAttachments: false,
            messageId: null,
            internalDate: "2026-01-01T00:00:00Z",
            sentAt: null,
            from: [],
            to: [],
            flags: [],
            keywords: [],
            hydrationStatus: "complete",
            attachmentsState: "complete",
            remoteAvailable: true,
            folderId: null,
          },
        ],
        nextCursor: null,
      },
    });
    spyOn(collaboration, "listEligibleAssignees").mockResolvedValue([
      { id: userId, uid: "ada", displayName: "Ada", avatarHash: null, permission: "write", scope: "mailbox", source: { type: "direct" } },
    ]);
    spyOn(collaboration, "listAssignmentPeople").mockResolvedValue([{ id: userId, uid: "ada", displayName: "Ada", avatarHash: null }]);
    for (const mode of ["add", "remove", "replace"] as const) {
      const input = { conversationId, assigneeUserIds: [userId], mode };
      expect(mailCapabilities.actions["conversation.assign"].input.safeParse(input).success).toBeTrue();
      expect(
        mailCapabilities.actions["conversation.assign.batch"].input.safeParse({
          conversationIds: [conversationId],
          assigneeUserIds: [],
          mode,
        }).success,
      ).toBe(mode === "replace");
      const review = await mailCapabilities.actions["conversation.assign"].review(input, { ...context, locale: "de" });
      expect(review.ok).toBeTrue();
      if (review.ok) expect(review.data.sentence.action).toContain(mode === "remove" ? "austragen" : "zuweisen");
    }
    expect(
      mailCapabilities.actions["conversation.assign"].input.safeParse({
        conversationId,
        assigneeUserIds: Array(21).fill(userId),
        mode: "add",
      }).success,
    ).toBeFalse();
  });

  test("resolves an assignee to a current mailbox member in the review", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [{ subject: "Release follow-up" }], nextCursor: null },
    } as never);
    const listCurrentUsers = spyOn(collaboration, "listEligibleAssignees").mockResolvedValue([
      { id: userId, uid: "ada", displayName: "Ada Lovelace", avatarHash: null },
    ] as never);

    spyOn(reviewReaders, "loadAssignmentReviewChange").mockResolvedValue({
      requested: [{ name: "Ada Lovelace", userId, address: "ada@example.test" }],
      added: [],
      removed: [],
      addedTotal: 0,
      granted: [],
      grantedTotal: 0,
      removedTotal: 0,
    });
    const review = await mailCapabilities.actions["conversation.assign"].review(
      { conversationId, assigneeUserIds: [userId], mode: "replace" },
      context,
    );

    expect(listCurrentUsers).toHaveBeenCalledWith({
      mailboxId: internalMailboxId,
      userIds: [userId],
      limit: 1,
    });
    expect(review).toMatchObject({
      ok: true,
      data: {
        slots: { people: { people: [{ name: "Ada Lovelace", userId, address: "ada@example.test" }] } },
        sentence: { action: "Assign the conversation {conversation} only to {people}" },
        scope: `mailbox:${mailboxId}`,
      },
    });
  });

  for (const serviceAccountKind of ["agent", "standalone"] as const) {
    test(`reviews a named ${serviceAccountKind} assignment as access, without promising a user notification`, async () => {
      const name = `Mail ${serviceAccountKind}`;
      spyOn(messages, "listConversationMessages").mockResolvedValue({
        ok: true,
        data: { items: [{ subject: "Release follow-up" }], nextCursor: null },
      } as never);
      spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
      spyOn(collaboration, "listEligibleAssignees").mockResolvedValue([
        {
          id: userId,
          uid: name,
          displayName: name,
          avatarHash: null,
          type: "service_account",
          serviceAccountKind,
          permission: "write",
          scope: "assigned",
          source: { type: "direct" },
        },
      ]);
      spyOn(reviewReaders, "loadAssignmentReviewChange").mockResolvedValue({
        requested: [{ name }],
        added: [],
        removed: [],
        addedTotal: 0,
        removedTotal: 0,
        granted: [{ name }],
        grantedTotal: 1,
      });
      const review = await mailCapabilities.actions["conversation.assign"].review(
        { conversationId, assigneeUserIds: [userId], mode: "add" },
        context,
      );
      expect(review.ok).toBe(true);
      if (!review.ok) return;
      expect(review.data.ask).toBe("changes_access");
      expect(review.data.slots.people).toMatchObject({ people: [{ name }] });
      expect(review.data.consequences?.map((item) => item.text).join(" ")).toContain("gain access");
      expect(JSON.stringify(review.data)).not.toContain("will be notified");
      expect(JSON.stringify(review.data.slots.people)).not.toContain('"userId"');
    });
  }

  test("names the move destination by its full folder path", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [{ subject: "Release follow-up" }], nextCursor: null },
    } as never);
    const folder = (id: string, name: string, parentId: string | null) => ({
      id,
      parentId,
      name,
      role: "custom",
      providerRole: "custom",
      configuredRole: null,
      selectable: true,
      display: "everywhere" as const,
      effectiveDisplay: "everywhere" as const,
      displayInheritedFromFolderId: null,
      displayNeutral: false,
      namespaceKinds: ["personal" as const],
      discoveryState: "active" as const,
      missingSince: null,
      syncStatus: "current",
      total: 0,
      unread: 0,
    });
    spyOn(messages, "listFolders").mockResolvedValue({
      ok: true,
      data: [
        folder(internalFolderCId, "Archiv", null),
        folder(internalFolderId, "Archiv", internalFolderBId),
        folder(internalFolderBId, "2025", internalFolderAId),
        folder(internalFolderAId, "Projekte", null),
      ],
    });

    const review = await mailCapabilities.actions["conversation.move"].review(
      ConversationMoveInputSchema.parse({
        target: { conversationId, sourceFolderId: folderAId },
        destination: { kind: "folder", folderId },
      }),
      context,
    );

    expect(review).toMatchObject({
      ok: true,
      data: { slots: { folder: { kind: "place", title: "Projekte / 2025 / Archiv" } }, scope: `mailbox:${mailboxId}` },
    });
  });

  test("keeps moves into Trash or Junk silent, also by folder ID", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [{ subject: "Release follow-up" }], nextCursor: null },
    } as never);
    const folders = spyOn(messages, "listFolders");
    const review = () =>
      mailCapabilities.actions["conversation.move"].review(
        ConversationMoveInputSchema.parse({
          target: { conversationId, sourceFolderId: folderAId },
          destination: { kind: "folder", folderId },
        }),
        context,
      );
    const bins = [
      { role: "trash", providerRole: "trash", configuredRole: null },
      { role: "junk", providerRole: "other", configuredRole: "junk" },
      { role: "archive", providerRole: "junk", configuredRole: "archive" },
    ] as const;
    for (const roles of bins) {
      folders.mockResolvedValue({ ok: true, data: [{ id: internalFolderId, parentId: null, name: "Bin", ...roles }] } as never);
      const reviewed = await review();
      expect(reviewed.ok).toBeTrue();
      expect(reviewed.ok && reviewed.data.ask).toBeUndefined();
    }
    // A folder the list does not name cannot prove it is no bin.
    folders.mockResolvedValue({ ok: true, data: [] } as never);
    const unknown = await review();
    expect(unknown.ok && unknown.data.ask).toBeUndefined();
  });

  test("shows the current and replacement comment directly in the review", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [{ subject: "Release follow-up" }], nextCursor: null },
    } as never);
    spyOn(collaboration, "getConversationComment").mockResolvedValue({
      ok: true,
      data: { revision: 3, body: "Current line\n\nMore context" },
    } as never);

    const review = await mailCapabilities.actions["conversation.comment.update"].review(
      {
        conversationId,
        commentId,
        expectedRevision: 3,
        body: "Replacement line\n\nNew context",
      },
      context,
    );

    expect(review).toMatchObject({
      ok: true,
      data: {
        view: {
          version: 1,
          blocks: [
            {
              kind: "Detail",
              items: [{ label: "Body", value: "Replacement line\n\nNew context", before: "Current line\n\nMore context" }],
            },
          ],
        },
      },
    });
  });

  test("returns schema-valid per-call reviews with mailbox scopes where allowed", async () => {
    const messageContext = mockMessageActions();
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: draftFixture } as never);
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [{ subject: "Planning session" }], nextCursor: null },
    } as never);
    spyOn(localTags, "listLocalTags").mockResolvedValue({
      ok: true,
      data: [{ ...tagFixture, id: internalConversationId }],
    } as never);
    spyOn(collaboration, "listEligibleAssignees").mockResolvedValue([
      { id: userId, uid: "ada", displayName: "Ada Lovelace", avatarHash: null },
    ] as never);
    spyOn(collaboration, "getConversationComment").mockResolvedValue({ ok: true, data: commentFixture } as never);
    spyOn(reminders, "getConversationReminder").mockResolvedValue({ ok: true, data: reminderFixture } as never);

    spyOn(messages, "listFolders").mockResolvedValue({
      ok: true,
      data: [
        {
          id: internalFolderId,
          parentId: null,
          name: "Invoices",
          role: "other",
          providerRole: "other",
          configuredRole: null,
          selectable: true,
          display: "everywhere",
          effectiveDisplay: "everywhere",
          displayInheritedFromFolderId: null,
          displayNeutral: false,
          namespaceKinds: ["personal"],
          discoveryState: "active",
          missingSince: null,
          syncStatus: "current",
          total: 0,
          unread: 0,
        },
      ],
    });
    spyOn(drafts, "previewDraftIntent").mockResolvedValue({
      ok: true,
      data: {
        ...draftFixture,
        to: [...draftFixture.to],
        cc: [...draftFixture.cc],
        bcc: [...draftFixture.bcc],
        attachments: [...draftFixture.attachments],
      },
    });
    const results = [
      await mailCapabilities.actions["message.reply"].review({ senderIdentityId }, messageContext),
      await mailCapabilities.actions["message.forward"].review({ senderIdentityId }, messageContext),
      await mailCapabilities.actions["message.archive"].review({ sourceFolderId: folderId }, messageContext),
      await mailCapabilities.actions["conversation.note.create"].review({ conversationId, text: "Internal context" }, context),
      await mailCapabilities.actions["conversation.reference.ensure"].review({ conversationId }, context),

      await mailCapabilities.actions["draft.consolidation.acknowledge"].review({ draftId }, context),
      await mailCapabilities.actions["draft.intent"].review({ draftId, expectedRevision: 2, intent: "forward" }, context),
      await mailCapabilities.actions["draft.patch"].review({ draftId, expectedRevision: 2, patch: { subject: "Changed" } }, context),
      await mailCapabilities.actions["draft.create"].review(
        DraftCreateInputSchema.parse({ senderIdentityId, subject: "Release follow-up" }),
        context,
      ),
      await mailCapabilities.actions["message-draft.create"].review(messageDraftInput(), context),
      await mailCapabilities.actions["draft.update"].review(
        DraftUpdateInputSchema.parse({
          draftId,
          expectedRevision: 2,
          draft: { senderIdentityId, subject: "Updated release follow-up" },
        }),
        context,
      ),
      await mailCapabilities.actions["draft.attachment.import.v1"].review(
        { draftId, expectedRevision: 2, file: { name: "notes.pdf", mediaType: "application/pdf", size: 5 } },
        context,
      ),
      await mailCapabilities.actions["draft.attachment.add"].review(
        {
          draftId,
          expectedRevision: 2,
          attachment: { filename: "notes.pdf", contentType: "application/pdf", base64: "bm90ZXM=" },
        },
        context,
      ),
      await mailCapabilities.actions["conversation.mark"].review(
        { target: { conversationId, sourceFolderId: folderId }, read: true },
        context,
      ),
      await mailCapabilities.actions["conversation.tag.update"].review(
        { conversationId, expectedRevision: 4, addTagIds: [tagId], removeTagIds: [] },
        context,
      ),
      await mailCapabilities.actions["conversation.assign"].review({ conversationId, assigneeUserIds: [userId], mode: "replace" }, context),
      await mailCapabilities.actions["conversation.assign.batch"].review(
        { conversationIds: [conversationId], assigneeUserIds: [userId], mode: "replace" },
        context,
      ),
      await mailCapabilities.actions["conversation.status.update.batch"].review(
        { conversationIds: [conversationId], status: "done" },
        context,
      ),
      await mailCapabilities.actions["conversation.status.update"].review({ conversationId, expectedRevision: 4, status: "done" }, context),
      await mailCapabilities.actions["conversation.status.set.batch"].review(
        { conversationIds: [conversationId], status: "waiting" },
        context,
      ),
      await mailCapabilities.actions["conversation.status.set"].review({ conversationId, expectedRevision: 4, status: "waiting" }, context),
      await mailCapabilities.actions["conversation.keep"].review({ conversationId }, context),
      await mailCapabilities.actions["conversation.snooze"].review(
        { conversationId, expectedRevision: 4, snoozedUntil: timestamp },
        context,
      ),
      await mailCapabilities.actions["conversation.reminder.set"].review(
        { conversationId, dueAt: timestamp, expectedRevision: null },
        context,
      ),
      await mailCapabilities.actions["conversation.reminder.cancel"].review({ conversationId, expectedRevision: 2 }, context),
      await mailCapabilities.actions["folder.display.set"].review({ folderId, display: "hidden" }, context),
      await mailCapabilities.actions["mailbox.tag.create"].review({ name: "customer", color: "#336699" }, context),
      await mailCapabilities.actions["mailbox.tag.update"].review({ tagId, expectedRevision: 1, name: "Updated" }, context),
      await mailCapabilities.actions["conversation.move"].review(
        ConversationMoveInputSchema.parse({
          target: { conversationId, sourceFolderId: folderId },
          destination: { kind: "role", role: "archive" },
        }),
        context,
      ),
    ];
    // Moving to Trash or Junk stays reversible and uses the silent shared policy.
    for (const role of ["trash", "junk"] as const) {
      const toBin = await mailCapabilities.actions["conversation.move"].review(
        ConversationMoveInputSchema.parse({
          target: { conversationId, sourceFolderId: folderId },
          destination: { kind: "role", role },
        }),
        context,
      );
      expect(toBin.ok && toBin.data.ask).toBeUndefined();
    }
    const silentCount = (Object.values(mailCapabilities.actions) as CapabilityActionDefinition[]).filter(
      (action) => action.policy && "silent" in action.policy,
    ).length;

    expect(results).toHaveLength(silentCount);
    for (const result of results) {
      expect(result.ok).toBeTrue();
      if (!result.ok) continue;
      expect(result.data.ask).toBeUndefined();
      const parsed = CapabilityActionCallReviewSchema.safeParse(result.data);
      if (!parsed.success) throw new Error(parsed.error.message);
      if (parsed.data.scope) expect(parsed.data.scope).toBe(`mailbox:${mailboxId}`);
    }
  });

  test("returns a schema-valid user outcome from every Mail action", async () => {
    const messageContext = mockMessageActions();
    spyOn(conversationKeeps, "canLiftConversationKeeps").mockResolvedValue(true);
    spyOn(conversationKeeps, "keepConversation").mockResolvedValue({
      ok: true,
      data: {
        conversationId: internalConversationId,
        canLift: false,
        keptAt: timestamp,
        keptBy: { kind: "user", id: userId, displayName: "Test user", avatarHash: null },
      },
    });
    spyOn(conversationKeeps, "getConversationKeepReleaseSubject").mockResolvedValue({ ok: true, data: { subject: "Evidence" } });
    spyOn(conversationKeeps, "releaseConversationKeep").mockResolvedValue({
      ok: true,
      data: { conversationId: internalConversationId, released: true },
    });
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [{ subject: "Planning session" }], nextCursor: null },
    } as never);
    spyOn(drafts, "materializeDraftSeed").mockResolvedValue({ ok: true, data: draftFixture } as never);
    spyOn(drafts, "previewDraftIntent").mockResolvedValue({
      ok: true,
      data: {
        ...draftFixture,
        to: [...draftFixture.to],
        cc: [...draftFixture.cc],
        bcc: [...draftFixture.bcc],
        attachments: [...draftFixture.attachments],
      },
    });
    spyOn(drafts, "switchDraftIntent").mockResolvedValue({
      ok: true,
      data: {
        ...draftFixture,
        to: [...draftFixture.to],
        cc: [...draftFixture.cc],
        bcc: [...draftFixture.bcc],
        attachments: [...draftFixture.attachments],
      },
    });
    spyOn(drafts, "acknowledgeDraftConsolidation").mockResolvedValue({
      ok: true,
      data: {
        ...draftFixture,
        to: [...draftFixture.to],
        cc: [...draftFixture.cc],
        bcc: [...draftFixture.bcc],
        attachments: [...draftFixture.attachments],
      },
    });
    spyOn(drafts, "updateDraft").mockResolvedValue({ ok: true, data: draftFixture } as never);
    spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: draftFixture } as never);
    spyOn(drafts, "discardDraft").mockResolvedValue({ ok: true, data: undefined } as never);
    spyOn(draftUploads, "uploadDraftAttachmentStream").mockResolvedValue({ ok: true, data: draftFixture } as never);
    spyOn(drafts, "removeDraftAttachment").mockResolvedValue({
      ok: true,
      data: { ...draftFixture, attachments: [], revision: 3 },
    } as never);
    spyOn(commands, "createActorCommand").mockResolvedValue({
      ok: true,
      data: { id: "aaaaaaaa-0000-4000-8000-000000000001", state: "queued" },
    } as never);
    spyOn(scheduledSends, "getScheduledSend").mockResolvedValue({
      ok: true,
      data: { subject: "Release follow-up", scheduledAt: timestamp },
    } as never);
    spyOn(scheduledSends, "cancelScheduledSend").mockResolvedValue({
      ok: true,
      data: { disposition: "draft", draftId: internalDraftId },
    } as never);
    spyOn(triage, "createConversationTriageCommands").mockResolvedValue({
      ok: true,
      data: {
        correlationId: "mail-summary-test",
        commands: [{ id: "aaaaaaaa-0000-4000-8000-000000000002", state: "queued" }],
      },
    } as never);
    spyOn(localTags, "getConversationLocalTags").mockResolvedValue({
      ok: true,
      data: { conversationId: internalConversationId, conversationRevision: 4, tags: [] },
    } as never);
    spyOn(localTags, "setConversationLocalTags").mockResolvedValue({
      ok: true,
      data: { conversationId: internalConversationId, conversationRevision: 5, tags: [{ ...tagFixture, id: internalConversationId }] },
    } as never);
    spyOn(conversationAssignments, "updateConversationCollaboration").mockResolvedValue({ ok: true, data: collaborationFixture } as never);
    spyOn(conversationAssignments, "assignConversation").mockResolvedValue({
      ok: true,
      data: {
        collaboration: { ...collaborationFixture, assignees: [...collaborationFixture.assignees] },
        people: [...collaborationFixture.assignees],
      },
    });
    spyOn(collaboration, "applyConversationCompletions").mockResolvedValue({
      ok: true,
      data: {
        completion: "done",
        results: [
          { conversationId, status: "ok", workStatus: "done", revision: 5 },
          { conversationId: relatedConversationId, status: "not_found" },
        ],
      },
    });
    spyOn(conversationAssignments, "assignConversations").mockResolvedValue({
      ok: true,
      data: {
        assignees: [{ id: userId, uid: "ada", displayName: "Ada Lovelace", avatarHash: null }],
        results: [
          { conversationId, status: "ok" },
          { conversationId: relatedConversationId, status: "not_found" },
        ],
      },
    });
    spyOn(reminders, "setConversationReminder").mockResolvedValue({ ok: true, data: reminderFixture } as never);
    spyOn(reminders, "cancelConversationReminder").mockResolvedValue({
      ok: true,
      data: { ...reminderFixture, state: "canceled", revision: 3 },
    } as never);
    spyOn(collaboration, "createConversationComment").mockResolvedValue({ ok: true, data: commentFixture } as never);
    spyOn(collaboration, "getConversationComment").mockResolvedValue({ ok: true, data: commentFixture } as never);
    spyOn(collaboration, "updateConversationComment").mockResolvedValue({ ok: true, data: commentFixture } as never);
    spyOn(collaboration, "deleteConversationComment").mockResolvedValue({
      ok: true,
      data: { ...commentFixture, body: null, deletedAt: timestamp, revision: 4 },
    } as never);
    spyOn(messages, "listFolders").mockResolvedValue({
      ok: true,
      data: [
        {
          id: internalFolderId,
          parentId: null,
          name: "Shared",
          role: "other",
          providerRole: "other",
          configuredRole: null,
          selectable: true,
          display: "everywhere",
          effectiveDisplay: "everywhere",
          displayInheritedFromFolderId: null,
          displayNeutral: false,
          namespaceKinds: ["shared"],
          discoveryState: "active",
          missingSince: null,
          syncStatus: "current",
          total: 3,
          unread: 1,
        },
      ],
    });
    spyOn(folders, "setFolderDisplay").mockResolvedValue({
      ok: true,
      data: { folderId: internalFolderId, display: "folder_only", effectiveDisplay: "folder_only", displayInheritedFromFolderId: null },
    });
    spyOn(localTags, "createLocalTag").mockResolvedValue({ ok: true, data: tagFixture } as never);
    spyOn(localTags, "updateLocalTag").mockResolvedValue({ ok: true, data: tagFixture } as never);
    spyOn(localTags, "listLocalTags").mockResolvedValue({
      ok: true,
      data: [{ ...tagFixture, id: internalConversationId }],
    } as never);
    spyOn(localTags, "deleteLocalTag").mockResolvedValue({ ok: true, data: undefined } as never);
    spyOn(listSubscriptions, "getSubscription").mockResolvedValue({
      ok: true,
      data: {
        listKey: "example",
        name: "Example Newsletter",
        address: "newsletter@example.test",
        unsubscribe: { kind: "one_click", href: "https://example.test/unsubscribe" },
      },
    } as never);
    spyOn(listSubscriptions, "requestUnsubscribe").mockResolvedValue({
      ok: true,
      data: { listKey: "example", status: "unsubscribe_requested", requestedAt: timestamp },
    } as never);

    spyOn(conversationSummaries, "writeAutomatedConversationSummary").mockResolvedValue({
      ok: true,
      data: { value: summaryState({ summary: "Prepared summary", summaryRevision: 3, conversationRevision: 5 }), skipped: null },
    });
    spyOn(conversationReferences, "ensureConversationReference").mockResolvedValue({
      ok: true,
      data: { reference: referenceFixture, conversationRevision: 5, created: true },
    });
    const idempotentContext = { ...context, idempotencyKey: "mail-summary-test" };
    const results = [
      {
        localId: "message.reply",
        action: mailCapabilities.actions["message.reply"],
        run: () => mailCapabilities.actions["message.reply"].run({ senderIdentityId }, messageContext),
      },
      {
        localId: "message.forward",
        action: mailCapabilities.actions["message.forward"],
        run: () => mailCapabilities.actions["message.forward"].run({ senderIdentityId }, messageContext),
      },
      {
        localId: "message.archive",
        action: mailCapabilities.actions["message.archive"],
        run: () => mailCapabilities.actions["message.archive"].run({ sourceFolderId: folderId }, messageContext),
      },
      {
        localId: "conversation.note.create",
        action: mailCapabilities.actions["conversation.note.create"],
        run: () =>
          mailCapabilities.actions["conversation.note.create"].run({ conversationId, text: "Internal context" }, idempotentContext),
      },
      {
        localId: "conversation.reference.ensure",
        action: mailCapabilities.actions["conversation.reference.ensure"],
        run: () => mailCapabilities.actions["conversation.reference.ensure"].run({ conversationId }, idempotentContext),
      },

      {
        localId: "draft.create",
        action: mailCapabilities.actions["draft.create"],
        run: () =>
          mailCapabilities.actions["draft.create"].run(
            DraftCreateInputSchema.parse({ senderIdentityId, subject: "Release follow-up" }),
            idempotentContext,
          ),
      },
      {
        localId: "message-draft.create",
        action: mailCapabilities.actions["message-draft.create"],
        run: () => mailCapabilities.actions["message-draft.create"].run(messageDraftInput(), idempotentContext),
      },
      {
        localId: "draft.intent",
        action: mailCapabilities.actions["draft.intent"],
        run: () => mailCapabilities.actions["draft.intent"].run({ draftId, expectedRevision: 2, intent: "forward" }, idempotentContext),
      },
      {
        localId: "draft.consolidation.acknowledge",
        action: mailCapabilities.actions["draft.consolidation.acknowledge"],
        run: () => mailCapabilities.actions["draft.consolidation.acknowledge"].run({ draftId }, idempotentContext),
      },
      {
        localId: "draft.update",
        action: mailCapabilities.actions["draft.update"],
        run: () =>
          mailCapabilities.actions["draft.update"].run(
            DraftUpdateInputSchema.parse({
              draftId,
              expectedRevision: 2,
              draft: { senderIdentityId, subject: "Release follow-up" },
            }),
            context,
          ),
      },
      {
        localId: "draft.patch",
        action: mailCapabilities.actions["draft.patch"],
        run: () => mailCapabilities.actions["draft.patch"].run({ draftId, expectedRevision: 2, patch: { subject: "Changed" } }, context),
      },
      {
        localId: "draft.discard",
        action: mailCapabilities.actions["draft.discard"],
        run: () => mailCapabilities.actions["draft.discard"].run({ draftId, expectedRevision: 2 }, idempotentContext),
      },
      {
        localId: "draft.attachment.add",
        action: mailCapabilities.actions["draft.attachment.add"],
        run: () =>
          mailCapabilities.actions["draft.attachment.add"].run(
            {
              draftId,
              expectedRevision: 2,
              attachment: { filename: "notes.pdf", contentType: "application/pdf", base64: "bm90ZXM=" },
            },
            context,
          ),
      },
      {
        localId: "draft.attachment.remove",
        action: mailCapabilities.actions["draft.attachment.remove"],
        run: () =>
          mailCapabilities.actions["draft.attachment.remove"].run(
            { draftId, attachmentId: draftAttachmentId, expectedRevision: 2 },
            idempotentContext,
          ),
      },
      {
        localId: "draft.send",
        action: mailCapabilities.actions["draft.send"],
        run: () =>
          mailCapabilities.actions["draft.send"].run(
            DraftSendInputSchema.parse({ draftId, senderIdentityId, expectedRevision: 2, expectedContentHash: "a".repeat(64) }),
            idempotentContext,
          ),
      },
      {
        localId: "delivery.cancel",
        action: mailCapabilities.actions["delivery.cancel"],
        run: () => mailCapabilities.actions["delivery.cancel"].run({ deliveryId, disposition: "draft" }, idempotentContext),
      },
      {
        localId: "conversation.mark",
        action: mailCapabilities.actions["conversation.mark"],
        run: () =>
          mailCapabilities.actions["conversation.mark"].run(
            { target: { conversationId, sourceFolderId: folderId }, read: true, flagged: true },
            idempotentContext,
          ),
      },
      {
        localId: "conversation.move",
        action: mailCapabilities.actions["conversation.move"],
        run: () =>
          mailCapabilities.actions["conversation.move"].run(
            { target: { conversationId, sourceFolderId: folderId }, destination: { kind: "role", role: "archive" } },
            idempotentContext,
          ),
      },
      {
        localId: "conversation.tag.update",
        action: mailCapabilities.actions["conversation.tag.update"],
        run: () =>
          mailCapabilities.actions["conversation.tag.update"].run(
            { conversationId, expectedRevision: 4, addTagIds: [tagId], removeTagIds: [] },
            context,
          ),
      },
      {
        localId: "conversation.assign",
        action: mailCapabilities.actions["conversation.assign"],
        run: () =>
          mailCapabilities.actions["conversation.assign"].run({ conversationId, assigneeUserIds: [userId], mode: "replace" }, context),
      },
      {
        localId: "conversation.assign.batch",
        action: mailCapabilities.actions["conversation.assign.batch"],
        run: () =>
          mailCapabilities.actions["conversation.assign.batch"].run(
            { conversationIds: [conversationId, relatedConversationId], assigneeUserIds: [userId], mode: "replace" },
            context,
          ),
      },
      {
        localId: "conversation.status.update.batch",
        action: mailCapabilities.actions["conversation.status.update.batch"],
        run: () =>
          mailCapabilities.actions["conversation.status.update.batch"].run(
            { conversationIds: [conversationId, relatedConversationId], status: "done" },
            context,
          ),
      },
      {
        localId: "conversation.status.update",
        action: mailCapabilities.actions["conversation.status.update"],
        run: () =>
          mailCapabilities.actions["conversation.status.update"].run({ conversationId, expectedRevision: 4, status: "done" }, context),
      },
      {
        localId: "conversation.status.set.batch",
        action: mailCapabilities.actions["conversation.status.set.batch"],
        run: () =>
          mailCapabilities.actions["conversation.status.set.batch"].run(
            { conversationIds: [conversationId, relatedConversationId], status: "done" },
            context,
          ),
      },
      {
        localId: "conversation.status.set",
        action: mailCapabilities.actions["conversation.status.set"],
        run: () =>
          mailCapabilities.actions["conversation.status.set"].run({ conversationId, expectedRevision: 4, status: "done" }, context),
      },
      {
        localId: "conversation.keep",
        action: mailCapabilities.actions["conversation.keep"],
        run: () => mailCapabilities.actions["conversation.keep"].run({ conversationId }, context),
      },
      {
        localId: "conversation.keep.release",
        action: mailCapabilities.actions["conversation.keep.release"],
        run: () => mailCapabilities.actions["conversation.keep.release"].run({ conversationId }, idempotentContext),
      },
      {
        localId: "conversation.snooze",
        action: mailCapabilities.actions["conversation.snooze"],
        run: () =>
          mailCapabilities.actions["conversation.snooze"].run({ conversationId, expectedRevision: 4, snoozedUntil: timestamp }, context),
      },
      {
        localId: "conversation.reminder.set",
        action: mailCapabilities.actions["conversation.reminder.set"],
        run: () =>
          mailCapabilities.actions["conversation.reminder.set"].run({ conversationId, dueAt: timestamp, expectedRevision: null }, context),
      },
      {
        localId: "conversation.reminder.cancel",
        action: mailCapabilities.actions["conversation.reminder.cancel"],
        run: () => mailCapabilities.actions["conversation.reminder.cancel"].run({ conversationId, expectedRevision: 2 }, context),
      },
      {
        localId: "conversation.comment.update",
        action: mailCapabilities.actions["conversation.comment.update"],
        run: () =>
          mailCapabilities.actions["conversation.comment.update"].run(
            { conversationId, commentId, expectedRevision: 3, body: "Updated context" },
            context,
          ),
      },
      {
        localId: "conversation.comment.delete",
        action: mailCapabilities.actions["conversation.comment.delete"],
        run: () =>
          mailCapabilities.actions["conversation.comment.delete"].run(
            { conversationId, commentId, expectedRevision: 3 },
            idempotentContext,
          ),
      },
      {
        localId: "folder.display.set",
        action: mailCapabilities.actions["folder.display.set"],
        run: () => mailCapabilities.actions["folder.display.set"].run({ folderId, display: "folder_only" }, context),
      },
      {
        localId: "mailbox.tag.create",
        action: mailCapabilities.actions["mailbox.tag.create"],
        run: () => mailCapabilities.actions["mailbox.tag.create"].run({ name: "customer", color: "#336699" }, context),
      },
      {
        localId: "mailbox.tag.update",
        action: mailCapabilities.actions["mailbox.tag.update"],
        run: () => mailCapabilities.actions["mailbox.tag.update"].run({ tagId, expectedRevision: 2, name: "customer" }, context),
      },
      {
        localId: "mailbox.tag.delete",
        action: mailCapabilities.actions["mailbox.tag.delete"],
        run: () => mailCapabilities.actions["mailbox.tag.delete"].run({ tagId, expectedRevision: 2 }, idempotentContext),
      },
      {
        localId: "mailing-list.unsubscribe",
        action: mailCapabilities.actions["mailing-list.unsubscribe"],
        run: () =>
          mailCapabilities.actions["mailing-list.unsubscribe"].run(
            { listKey: "example", href: "https://example.test/unsubscribe" },
            idempotentContext,
          ),
      },
    ];

    const importedUpload = {
      id: "aaaaaaaa-0000-4000-8000-000000000099",
      draftId: internalDraftId,
      filename: "notes.pdf",
      contentType: "application/pdf",
      byteLength: 5,
      receivedBytes: 5,
      chunkSize: 1024 * 1024,
      state: "attached" as const,
      attachmentId: internalDraftAttachmentId,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    spyOn(draftUploads, "createDraftAttachmentUpload").mockResolvedValue({ ok: true, data: importedUpload });
    spyOn(draftUploads, "capabilityAttachmentUpload").mockResolvedValue({
      ok: true,
      data: { upload: importedUpload, expectedRevision: 2, finalizedRevision: 3 },
    });
    spyOn(draftUploads, "claimCapabilityAttachmentWrite").mockResolvedValue(ok());
    const importCase = {
      localId: "draft.attachment.import.v1",
      action: mailCapabilities.actions["draft.attachment.import.v1"],
      run: async () => {
        const action = mailCapabilities.actions["draft.attachment.import.v1"];
        const prepared = await action.run(
          { draftId, expectedRevision: 2, file: { name: "notes.pdf", mediaType: "application/pdf", size: 5 } },
          idempotentContext,
        );
        if (!prepared.ok || !prepared.data.stream) throw new Error("expected prepared attachment");
        return {
          ok: true as const,
          data: await action.stream.write(prepared.data.stream, new Blob(["notes"]).stream(), idempotentContext),
        };
      },
    };
    const allResults = [...results, importCase];
    expect(allResults).toHaveLength(Object.keys(mailCapabilities.actions).length);
    expect(new Set(allResults.map((item) => item.localId)).size).toBe(allResults.length);
    const summaries = new Map<string, string>();
    const actionOutputs: unknown[] = [];
    for (const { localId, action, run } of allResults) {
      const result = await run().catch((error) => {
        throw new Error(`Mail action ${localId} threw`, { cause: error });
      });
      expect(result.ok).toBeTrue();
      if (!result.ok) continue;
      expect(result.data.summary?.length).toBeGreaterThan(0);
      expect(result.data.receipt).toBeDefined();
      summaries.set(localId, result.data.summary ?? "");
      actionOutputs.push(result.data);
      const parsed = capabilityResultSchema(action.data).safeParse(result.data);
      if (!parsed.success) throw new Error(`Invalid Mail result for ${localId}: ${parsed.error.message}`);
      const refs = parsed.data.refs?.map(({ type, id }) => ({ type, id }));
      if (localId === "conversation.assign.batch" || localId === "conversation.status.update.batch")
        expect(refs).toEqual([{ type: "mail.conversation", id: conversationId }]);
      if (localId === "draft.discard") expect(refs).toBeUndefined();
      if (localId === "delivery.cancel") expect(refs).toEqual([{ type: "mail.draft", id: draftId }]);
    }
    expect(Object.fromEntries(summaries)).toMatchObject({
      "draft.create": "Created draft “Release follow-up”.",
      "draft.attachment.add": "Added notes.pdf to draft “Release follow-up”.",
      "draft.send": "Queued “Release follow-up” for delivery.",
      "delivery.cancel": "Cancelled delivery of “Release follow-up” and restored it as a draft.",
      "conversation.mark": "Marked “Planning session” as read and flagged.",
      "conversation.assign": "Assigned “Planning session” to Ada Lovelace.",
      "conversation.assign.batch": "Replace assignees (Ada Lovelace) on 1 conversation(s); 1 not found.",
      "conversation.status.update.batch": "Marked 1 conversation(s) done. 1 not found.",
      "mailbox.tag.create": "Created mailbox tag #customer.",
      "folder.display.set": "Mail from “Shared” now stays in its folder.",
      "mailing-list.unsubscribe": "Requested unsubscribe from Example Newsletter.",
    });
    expect(JSON.stringify(actionOutputs)).not.toContain(draftFixture.body);
    expect(JSON.stringify(actionOutputs)).not.toContain(commentFixture.body);
  });

  test("resolves short mailbox IDs and paginates folders with public IDs", async () => {
    const folder = (id: string, name: string) => ({
      id,
      parentId: null,
      name,
      role: "custom",
      providerRole: "custom",
      configuredRole: null,
      selectable: true,
      display: "everywhere" as const,
      effectiveDisplay: "everywhere" as const,
      displayInheritedFromFolderId: null,
      displayNeutral: false,
      namespaceKinds: ["personal" as const],
      discoveryState: "active" as const,
      missingSince: null,
      syncStatus: "current",
      total: 0,
      unread: 0,
    });
    const listFolders = spyOn(messages, "listFolders").mockResolvedValue({
      ok: true,
      data: [folder(internalFolderCId, "C"), folder(internalFolderAId, "A"), folder(internalFolderBId, "B")],
    });

    const first = await mailCapabilities.queries["folder.list"].run({ limit: 2 }, context);
    expect(listFolders.mock.calls[0]?.[1]).toBe(internalMailboxId);
    expect(first).toMatchObject({
      ok: true,
      data: {
        data: [
          {
            ref: { type: "mail.folder", id: folderAId },
            title: "A",
            links: [{ rel: "open", href: `/app/mail/${mailboxId}?folder=${folderAId}` }],
          },
          {
            ref: { type: "mail.folder", id: folderBId },
            title: "B",
            links: [{ rel: "open", href: `/app/mail/${mailboxId}?folder=${folderBId}` }],
          },
        ],
        page: { hasMore: true },
      },
    });
    if (!first.ok || !first.data.page?.hasMore) throw new Error("Expected another folder page");
    expect(FolderListDataSchema.safeParse(first.data.data).success).toBeTrue();
    const second = await mailCapabilities.queries["folder.list"].run({ limit: 2, cursor: first.data.page.nextCursor }, context);
    expect(second).toMatchObject({
      ok: true,
      data: { data: [{ ref: { type: "mail.folder", id: folderCId }, title: "C" }], page: { hasMore: false } },
    });
  });

  test("keeps the decision fields and link with each compact conversation item", async () => {
    spyOn(messages, "listConversations").mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            id: internalConversationId,
            primaryReference: null,
            subject: "Release update",
            participantSummary: "Ada",
            participantLabels: ["Ada"],
            latestMessageAt: "2026-08-04T10:00:00.000Z",
            workStatus: "needs_action",
            assigneeUserIds: [],
            snoozedUntil: null,
            revision: 1,
            updatedAt: "2026-08-04T10:00:00.000Z",
            unread: true,
            activeFolderIds: [internalFolderId],
            flagged: false,
            hasAttachments: false,
            messageCount: 1,
            preview: "Ready to ship",
          },
        ],
        nextCursor: null,
      },
    } as never);

    const result = await mailCapabilities.queries["conversation.list"].run({ limit: 25 }, context);
    expect(result).toMatchObject({
      ok: true,
      data: {
        data: [
          {
            ref: { type: "mail.conversation", id: conversationId },
            title: "Release update",
            participants: "Ada",
            preview: "Ready to ship",
            unread: true,
            messageCount: 1,
            links: [{ rel: "open", href: `/app/mail/${mailboxId}?conversation=${conversationId}` }],
          },
        ],
      },
    });
    if (!result.ok) throw new Error("Expected conversation list success");
    expect(ConversationListDataSchema.safeParse(result.data.data).success).toBeTrue();
    expect(ConversationListDataSchema.safeParse(result.data.data.map(({ links: _, ...item }) => item)).success).toBeFalse();
    expect(JSON.stringify(result)).not.toContain(internalConversationId);
    expect(JSON.stringify(result)).not.toContain(internalMailboxId);
  });

  test("lists focused conversations across mailboxes with public links", async () => {
    spyOn(focus, "listFocusConversations").mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            id: internalConversationId,
            mailboxId: internalMailboxId,
            mailboxName: "Support",
            subject: "Release update",
            participantSummary: "Ada",
            latestMessageAt: "2026-08-04T10:00:00.000Z",
            workStatus: "needs_action",
            assigneeUserIds: [userId],
            revision: 4,
            sourceFolderId: internalFolderId,
            unread: true,
            flagged: false,
            hasAttachments: false,
            preview: "Ready to ship",
          },
        ],
        counts: { mine: 1, unassigned: 0, waiting: 0, all: 1 },
        mailboxCounts: [{ mailboxId: internalMailboxId, unread: 1, needsAction: 1 }],
        nextCursor: "next-focus-page",
      },
    });

    const result = await mailCapabilities.queries["conversation.focus"].run({ view: "mine", limit: 25 }, context);
    expect(result).toMatchObject({
      ok: true,
      data: {
        data: [
          {
            ref: { type: "mail.conversation", id: conversationId },
            title: "Release update",
            mailboxId,
            mailboxName: "Support",
            links: [{ rel: "open", href: `/app/mail/${mailboxId}?conversation=${conversationId}` }],
          },
        ],
        page: { nextCursor: "next-focus-page" },
      },
    });
    if (!result.ok) throw new Error("Expected conversation focus success");
    expect(ConversationFocusListDataSchema.safeParse(result.data.data).success).toBeTrue();
    expect(JSON.stringify(result)).not.toContain(internalConversationId);
    expect(JSON.stringify(result)).not.toContain(internalMailboxId);
  });

  test("returns a typed ref and pagination envelope for draft lists", async () => {
    const listDrafts = spyOn(drafts, "listDrafts").mockResolvedValue({ ok: true, data: [draftFixture] } as never);
    const result = await mailCapabilities.queries["draft.list"].run({ limit: 25 }, context);

    expect(listDrafts.mock.calls[0]?.[2]).toBe(200);
    expect(result).toMatchObject({
      ok: true,
      data: {
        data: [{ ref: { type: "mail.draft", id: draftId }, title: "Release follow-up", recipients: "Ada", revision: 2 }],
        page: { hasMore: false },
      },
    });
    if (!result.ok) throw new Error("Expected draft list success");
    expect(DraftListDataSchema.safeParse(result.data.data).success).toBeTrue();
  });

  test("names the missing resource type in reader errors", async () => {
    const missing = "XyZ123";
    const mailbox = await mailCapabilities.queries["mailbox.read"].run({ id: missing }, context);
    const conversation = await mailCapabilities.queries["conversation.read"].run({ id: missing }, context);

    expect(mailbox).toMatchObject({ ok: false, error: { code: "NOT_FOUND", message: "Mailbox not found" } });
    expect(conversation).toMatchObject({ ok: false, error: { code: "NOT_FOUND", message: "Conversation not found" } });
  });

  test("localizes capability errors without changing their stable metadata", async () => {
    const result = await mailCapabilities.queries["mailbox.read"].run({ id: "XyZ123" }, { ...context, locale: "de-CH" });

    expect(result).toEqual({
      ok: false,
      error: { code: "NOT_FOUND", message: "Das Postfach wurde nicht gefunden", status: 404 },
    });
  });

  // Each action's service can reject for access, validation, revision/lifecycle, or availability.
  // Inject at its last read/write boundary so review and run must both use the app's final-message boundary.
  const draftRejections: Array<{
    error: ServiceError & { draftId?: string; revision?: number; nextStep?: "update" | "intent" };
    german: string;
    english?: string;
  }> = [
    { error: err.badInput("Distinct English validation detail"), german: "Die Angaben sind ungültig. Prüfe sie und versuche es erneut." },
    { error: err.badInput("At least one recipient is required before sending"), german: "Gib mindestens eine Empfängeradresse an." },
    { error: err.notFound("Sender identity not found"), german: "Mail-Ressource wurde nicht gefunden" },
    { error: err.forbidden("Mailbox write access required"), german: "Du hast nicht die erforderliche Berechtigung" },
    { error: err.conflict("Draft changed before review"), german: "Der aktuelle Stand hat sich geändert" },
    {
      error: senderIdentityUnverified("sender@example.test"),
      german: "Die Absenderidentität sender@example.test fehlt oder ist nicht bestätigt.",
    },
    { error: senderIdentityUnverified(), german: "Die gewählte Absenderidentität fehlt oder ist nicht bestätigt." },
    { error: composeRenderFailure("signatureFailed"), german: "Die Signatur dieser Nachricht konnte nicht ausgefüllt werden" },
    ...["DRAFT_ADOPTED", "DRAFT_SUGGESTION_CONFLICT"].map((code) => ({
      error: { code, status: 409 as const, message: "Distinct English domain rejection" },
      english:
        code === "DRAFT_ADOPTED"
          ? "A person has edited this draft. Ask them to initiate further changes."
          : code === "DRAFT_SUGGESTION_CONFLICT"
            ? "Both conversations have an open reply draft. Send or discard one before merging them."
            : undefined,
      german:
        code === "DRAFT_ADOPTED"
          ? "Eine Person hat diesen Entwurf bearbeitet"
          : code === "DRAFT_SUGGESTION_CONFLICT"
            ? "Beide Unterhaltungen"
            : "Mail konnte die Anfrage nicht verarbeiten",
    })),
    ...["DOCUMENT_FROZEN", "SEND_CONTENT_CHANGED", "GENERATION_CHANGED", "DOCUMENT_CLOSED"].map((code) => ({
      error: { code, status: 409 as const, message: "Distinct English lifecycle rejection" },
      german: code === "DOCUMENT_FROZEN" ? "Der Entwurf ist vorübergehend gesperrt" : "Der Nachrichteninhalt hat sich geändert",
    })),
    ...["DRAFT_DOCUMENT_HISTORY_UNAVAILABLE", "DRAFT_DOCUMENT_INVALID_HISTORY", "DRAFT_DOCUMENT_UNAVAILABLE"].map((code) => ({
      error: { code, status: 409 as const, message: "Distinct English recovery rejection" },
      german:
        code === "DRAFT_DOCUMENT_UNAVAILABLE"
          ? "Der Entwurf konnte nicht zum Senden vorbereitet werden"
          : "Die Bearbeitungshistorie dieses Entwurfs",
    })),
    // The hint follows the step Mail chose: update an open draft of the same intent, switch another one, none when scheduled.
    {
      error: {
        ...err.conflict("Distinct English occupied reply"),
        code: "DRAFT_REPLY_BOX_OCCUPIED",
        draftId,
        revision: 3,
        nextStep: "update",
      },
      german: "Trage deinen Inhalt mit mail.draft.patch bei expectedRevision 3 ein.",
      english: `Reply draft ${draftId} already exists. Open it and apply your content explicitly; no supplied content was saved. Write your content into it with mail.draft.patch at expectedRevision 3.`,
    },
    {
      error: {
        ...err.conflict("Distinct English occupied reply"),
        code: "DRAFT_REPLY_BOX_OCCUPIED",
        draftId,
        revision: 4,
        nextStep: "intent",
      },
      german: "Wechsle den Modus mit mail.draft.intent bei expectedRevision 4.",
      english: `Reply draft ${draftId} already exists. Open it and apply your content explicitly; no supplied content was saved. Switch its mode with mail.draft.intent at expectedRevision 4.`,
    },
    {
      error: { ...err.conflict("Distinct English occupied reply"), code: "DRAFT_REPLY_BOX_OCCUPIED", draftId, revision: 5 },
      german: `Antwortentwurf ${draftId} ist bereits vorhanden.`,
      english: `Reply draft ${draftId} already exists. Open it and apply your content explicitly; no supplied content was saved.`,
    },
    {
      error: { code: "DRAFT_DOCUMENT_STREAM_FULL", status: 409, message: "Distinct English storage rejection" },
      german: "Der Entwurfsspeicher von Mail ist voll.",
      english:
        "Mail's draft storage is full. Keep your unsent text and try again later. If the problem continues, ask a mailbox administrator to check draft storage.",
    },
    { error: err.unauthenticated("Distinct English authentication failure"), german: "Mail konnte die Anfrage nicht verarbeiten" },
    { error: err.internal("Distinct English service failure"), german: "Mail konnte die Anfrage nicht verarbeiten" },
  ];
  test.each(draftRejections.flatMap((rejection) => ["en", "de", "de-CH"].map((locale) => ({ ...rejection, locale }))))(
    "draft.create and draft.send localize $error.code rejections in $locale during review and run",
    async ({ error, german, english, locale }) => {
      spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
      spyOn(drafts, "prepareDraftSeed").mockResolvedValue(fail(error));
      spyOn(drafts, "materializeDraftSeed").mockResolvedValue(fail(error));
      spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: mutableDraftFixture });
      spyOn(composeSafety, "reviewDraftComposeSafety").mockResolvedValue({
        ok: true,
        data: { draftId: internalDraftId, revision: 2, fingerprint: "f".repeat(64), contentHash: "a".repeat(64), warnings: [] },
      });
      spyOn(reviewReaders, "loadSendReviewContent").mockResolvedValue(fail(error));
      spyOn(commands, "createActorCommand").mockResolvedValue(fail(error));
      const localizedContext = { ...context, locale, idempotencyKey: "localized-draft-rejection" };
      const createInput = DraftCreateInputSchema.parse({ senderIdentityId, subject: "Release", body: "Hello" });
      const sendInput = DraftSendInputSchema.parse({
        draftId,
        senderIdentityId,
        expectedRevision: 2,
        expectedContentHash: "a".repeat(64),
      });
      const results = [
        await mailCapabilities.actions["draft.create"].review(createInput, localizedContext),
        await mailCapabilities.actions["draft.create"].run(createInput, localizedContext),
        await mailCapabilities.actions["draft.send"].review(sendInput, localizedContext),
        await mailCapabilities.actions["draft.send"].run(sendInput, localizedContext),
      ];
      for (const result of results) {
        if (result.ok) throw new Error("Expected a draft rejection");
        expect(result.error).toEqual({ ...error, message: result.error.message });
        if (locale === "en") expect(result.error.message).toBe(english ?? error.message);
        else {
          expect(result.error.message).toContain(german);
          expect(result.error.message).not.toContain(error.message);
        }
        if (error.code === "SENDER_IDENTITY_UNVERIFIED") {
          expect(result.error.message).toContain(
            locale === "en" ? "Accounts & identities → Sending identities" : "Konten und Identitäten → Absenderidentitäten",
          );
          expect(result.error.message).toContain(locale === "en" ? "mailbox administrator" : "Postfach-Administration");
        }
      }
    },
  );

  test("draft fallback changes preserve already-localized assignment rejections", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            id: internalMessageId,
            subject: "Planning",
            preview: null,
            hasAttachments: false,
            messageId: null,
            internalDate: timestamp,
            sentAt: null,
            from: [],
            to: [],
            flags: [],
            keywords: [],
            hydrationStatus: "complete",
            attachmentsState: "complete",
            remoteAvailable: true,
            folderId: null,
          },
        ],
        nextCursor: null,
      },
    });
    spyOn(collaboration, "listEligibleAssignees").mockResolvedValue([]);
    const reviewed = await mailCapabilities.actions["conversation.assign"].review(
      { conversationId, assigneeUserIds: [userId], mode: "replace" },
      { ...context, locale: "de" },
    );
    expect(reviewed).toMatchObject({ ok: false, error: { code: "BAD_INPUT", status: 400 } });
    if (reviewed.ok) throw new Error("Expected assignment review rejection");
    expect(reviewed.error.message).toContain("Zuständige müssen aktive Personen oder Dienstkonten");
    // the action itself marks its German rejection as localized (`localizedRejection`), so the localizer keeps it
    expect(reviewed.error).toMatchObject({ localized: true });
    spyOn(conversationAssignments, "assignConversation").mockResolvedValue(
      // a rejection already in the request's language says so (`localizedRejection`) and keeps its words
      fail(localizedRejection("Zuständige müssen aktive Benutzer mit Schreibzugriff auf das Postfach oder mit zugewiesenem Zugriff sein.")),
    );
    const result = await mailCapabilities.actions["conversation.assign"].run(
      { conversationId, assigneeUserIds: [userId], mode: "replace" },
      { ...context, locale: "de", idempotencyKey: "assignment-rejection" },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "BAD_INPUT", status: 400 } });
    if (result.ok) throw new Error("Expected assignment rejection");
    expect(result.error.message).toContain("Zuständige müssen aktive Benutzer");
    expect(result.error.message).not.toContain("Mail-Aktion");
  });

  test("explains attachment-content conversation matches with public links", async () => {
    spyOn(search, "searchMessages").mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            id: internalConversationId,
            conversationId: internalConversationId,
            primaryReference: null,
            subject: "Release update",
            participantSummary: "Ada",
            participantLabels: ["Ada"],
            latestMessageAt: "2026-08-04T10:00:00.000Z",
            workStatus: "needs_action",
            assigneeUserIds: [],
            snoozedUntil: null,
            revision: 1,
            updatedAt: "2026-08-04T10:00:00.000Z",
            unread: true,
            activeFolderIds: [internalFolderId],
            flagged: false,
            hasAttachments: true,
            messageCount: 1,
            snippet: "Body preview",
            attachmentMatch: {
              attachmentId: internalAttachmentId,
              messageId: internalMessageId,
              filename: "roadmap.pdf",
              snippet: "Matched roadmap milestone",
              reason: "attachment_content",
            },
          },
        ],
        nextCursor: null,
      },
    } as never);

    const result = await mailCapabilities.queries["conversation.search"].run(
      {
        expression: { type: "text", field: "any", query: "roadmap milestone", match: "words" },
        sort: "relevance",
        limit: 25,
      },
      context,
    );

    if (!result.ok) throw new Error("Expected conversation search success");
    expect(ConversationSearchDataSchema.safeParse(result.data.data).success).toBeTrue();
    expect(result.data.data[0]?.title).toBe("Release update");
    expect(result.data.data[0]?.attachmentMatch).toEqual({
      ref: { type: "mail.attachment", id: attachmentId },
      messageRef: { type: "mail.message", id: messageId },
      title: "roadmap.pdf",
      preview: "Matched roadmap milestone",
      links: [
        { rel: "open", href: `/app/mail/${mailboxId}?message=${messageId}` },
        {
          rel: "download",
          href: `/api/mail/mailboxes/${mailboxId}/messages/${messageId}/attachments/${attachmentId}`,
          title: "roadmap.pdf",
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain(internalAttachmentId);
    expect(JSON.stringify(result)).not.toContain(internalMessageId);
  });

  test("sender history keeps the service's visible total and publishes bounded refs and links", async () => {
    const history = spyOn(conversationContext, "listSenderConversations").mockResolvedValue({
      ok: true,
      data: {
        total: 9,
        items: [
          {
            id: internalRelatedConversationId,
            subject: "Previous conversation",
            participantSummary: "Ada",
            latestMessageAt: "2026-08-04T10:00:00.000Z",
            preview: "Previous message",
          },
        ],
      },
    });
    const query = mailCapabilities.queries["conversation.by_sender"];
    expect(() => query.input.parse({ email: "ada@example.test", limit: 6 })).toThrow();
    const result = await query.run(query.input.parse({ email: "ada@example.test", excludeConversationId: conversationId }), context);
    expect(history.mock.calls[0]?.[0]).toMatchObject({
      mailboxId: internalMailboxId,
      email: "ada@example.test",
      excludeConversationId: internalConversationId,
      limit: 5,
    });
    expect(result.ok).toBeTrue();
    if (!result.ok) throw new Error(result.error.message);
    const data = ConversationBySenderDataSchema.parse(result.data.data);
    expect(data.total).toBe(9);
    expect(data.items[0]).toMatchObject({
      ref: { type: "mail.conversation", id: relatedConversationId },
      links: [{ rel: "open", href: `/app/mail/${mailboxId}?conversation=${relatedConversationId}` }],
    });
    expect(JSON.stringify(result)).not.toContain(internalRelatedConversationId);
  });

  test("returns bounded related conversations with explainable reasons, refs, and links", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "read" });
    spyOn(conversationContext, "listRelatedConversations").mockResolvedValue({
      ok: true,
      data: [
        {
          id: internalRelatedConversationId,
          subject: "Re: Release update",
          participantSummary: "Ada",
          latestMessageAt: "2026-08-04T10:00:00.000Z",
          preview: "A previous update",
          reasons: [
            { kind: "participant", value: "ada@example.test" },
            { kind: "subject", value: "Release update" },
          ],
        },
      ],
    });

    const result = await mailCapabilities.queries["conversation.related"].run({ conversationId, limit: 5 }, context);

    expect(result).toEqual({
      ok: true,
      data: {
        data: [
          {
            ref: { type: "mail.conversation", id: relatedConversationId },
            title: "Re: Release update",
            participants: "Ada",
            latestMessageAt: "2026-08-04T10:00:00.000Z",
            preview: "A previous update",
            reasons: [
              { kind: "participant", value: "ada@example.test" },
              { kind: "subject", value: "Release update" },
            ],
            links: [{ rel: "open", href: `/app/mail/${mailboxId}?conversation=${relatedConversationId}` }],
          },
        ],
      },
    });
    if (result.ok) expect(ConversationRelatedDataSchema.safeParse(result.data.data).success).toBeTrue();
  });

  test("reads the shared summary with the latest bounded message window", async () => {
    spyOn(resourceParents, "conversation").mockResolvedValue(internalMailboxId);
    const getSummary = spyOn(conversationSummaries, "getConversationSummary").mockResolvedValue({
      ok: true,
      data: summaryState({ summary: "Launch approved; waiting for the checklist.", summaryRevision: 3, conversationRevision: 7 }),
    });
    const getCollaboration = spyOn(collaboration, "getConversationCollaboration").mockResolvedValue({
      ok: true,
      data: { conversationId: internalConversationId, assignees: [], workStatus: "waiting", snoozedUntil: null, revision: 7 },
    });
    const getTags = spyOn(localTags, "getConversationLocalTags").mockResolvedValue({
      ok: true,
      data: {
        conversationId: internalConversationId,
        conversationRevision: 7,
        tags: [
          {
            id: internalTagId,
            mailboxId: internalMailboxId,
            name: "Launch",
            color: "blue",
            revision: 2,
            createdAt: "2026-08-15T10:00:00.000Z",
            updatedAt: "2026-08-15T10:00:00.000Z",
          },
        ],
      },
    });
    const listMessages = spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            id: internalMessageId,
            subject: "Final checklist",
            messageId: "<final@example.test>",
            internalDate: "2026-08-15T11:00:00.000Z",
            sentAt: "2026-08-15T11:00:00.000Z",
            from: [{ name: "Ada", address: "ada@example.test" }],
            to: [{ name: null, address: "team@example.test" }],
            preview: "Final checklist attached.",
            hasAttachments: true,
            flags: [],
            keywords: [],
            hydrationStatus: "hydrated",
            attachmentsState: "loading",
            remoteAvailable: true,
            folderId: internalFolderId,
          },
        ],
        nextCursor: "older",
      },
    });

    const result = await mailCapabilities.queries["conversation.read"].run({ id: conversationId }, context);

    expect(listMessages).toHaveBeenCalledWith({
      context: { actor: context.actor, accessSubject: context.accessSubject, requestId: context.requestId, signal: context.signal },
      mailboxId: internalMailboxId,
      conversationId: internalConversationId,
      limit: 5,
      latest: true,
    });
    expect(getSummary).toHaveBeenCalledTimes(1);
    expect(getCollaboration).toHaveBeenCalledTimes(1);
    expect(getTags).toHaveBeenCalledTimes(1);
    expect(listMessages).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: true,
      data: {
        summary: "Read conversation “Final checklist”.",
        data: {
          mailboxId,
          conversationId,
          summary: "Launch approved; waiting for the checklist.",
          summaryRevision: 3,
          collaboration: { workStatus: "waiting", revision: 7 },
          tags: [{ id: tagId, name: "Launch" }],
          messages: [{ ref: { type: "mail.message", id: messageId }, title: "Final checklist" }],
          messagesTruncated: true,
        },
      },
    });
    if (!result.ok) throw new Error("Expected conversation read success");
    expect(ConversationGetDataSchema.safeParse(result.data.data).success).toBeTrue();
  });

  test("lists message previews that support selective full-body reads", async () => {
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            id: internalMessageId,
            subject: "Invoice review",
            preview: "Please approve invoice 4711 before Friday.",
            hasAttachments: true,
            messageId: "<invoice@example.test>",
            internalDate: "2026-08-15T11:00:00.000Z",
            sentAt: "2026-08-15T10:59:00.000Z",
            from: [{ name: "Ada", address: "ada@example.test" }],
            to: [{ name: null, address: "team@example.test" }],
            flags: ["\\Flagged"],
            keywords: ["provider-only-label"],
            hydrationStatus: "complete",
            attachmentsState: "complete",
            remoteAvailable: true,
            folderId: internalFolderId,
          },
        ],
        nextCursor: null,
      },
    });

    const result = await mailCapabilities.queries["message.list"].run({ conversationId, limit: 25 }, context);

    if (!result.ok) throw new Error("Expected message list success");
    expect(MessageListDataSchema.safeParse(result.data.data).success).toBeTrue();
    expect(result.data.data).toEqual([
      {
        ref: { type: "mail.message", id: messageId },
        title: "Invoice review",
        preview: "Please approve invoice 4711 before Friday.",
        links: [{ rel: "open", href: `/app/mail/${mailboxId}?message=${messageId}` }],
        internalDate: "2026-08-15T11:00:00.000Z",
        sentAt: "2026-08-15T10:59:00.000Z",
        from: [{ name: "Ada", address: "ada@example.test" }],
        to: [{ name: null, address: "team@example.test" }],
        addressesTruncated: false,
        unread: true,
        flagged: true,
        hasAttachments: true,
        contentStatus: "complete",
        remoteAvailable: true,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("provider-only-label");
    expect(JSON.stringify(result)).not.toContain("<invoice@example.test>");
  });

  test("returns exact conversation links from reviews and mutation results", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [{ subject: "Release update" }], nextCursor: null },
    } as never);
    const createCommands = spyOn(triage, "createConversationTriageCommands").mockResolvedValue({
      ok: true,
      data: { correlationId: "correlation", commands: [{ id: internalMailboxId, state: "pending" }] },
    } as never);
    const input = { target: { conversationId, sourceFolderId: folderId }, read: true };

    const review = await mailCapabilities.actions["conversation.mark"].review(input, context);
    const result = await mailCapabilities.actions["conversation.mark"].run(input, { ...context, idempotencyKey: "mark-read" });

    expect(createCommands.mock.calls[0]?.[0]).toMatchObject({
      mailboxId: internalMailboxId,
      conversationId: internalConversationId,
      input: { sourceFolderId: internalFolderId },
    });
    expect(review).toMatchObject({
      ok: true,
      data: { links: [{ rel: "open", href: `/app/mail/${mailboxId}?conversation=${conversationId}` }] },
    });
    expect(result).toMatchObject({
      ok: true,
      data: {
        refs: [{ type: "mail.conversation", id: conversationId }],
        links: [{ rel: "open", href: `/app/mail/${mailboxId}?conversation=${conversationId}` }],
      },
    });
  });

  test("carries the request id into the service context that writes audit rows", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "admin" });
    spyOn(publicResources, "resolveMailboxPublicId").mockResolvedValue(internalIdsByTable.tags.get(tagId)!);
    spyOn(localTags, "listLocalTags").mockResolvedValue({
      ok: true,
      data: [{ id: internalIdsByTable.tags.get(tagId)!, name: "customer", color: "blue", revision: 2 }],
    } as never);
    const deleteTag = spyOn(localTags, "deleteLocalTag").mockResolvedValue({ ok: true, data: { deleted: true } } as never);

    await mailCapabilities.actions["mailbox.tag.delete"].run({ tagId, expectedRevision: 2 }, { ...context, idempotencyKey: "tag-delete" });

    expect(deleteTag.mock.calls[0]?.[0]).toMatchObject({ context: { requestId: context.requestId } });
  });

  test("summarizes a tag update with the readable conversation and final state", async () => {
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [{ subject: "Planning session" }], nextCursor: null },
    } as never);
    spyOn(publicResources, "resolveMailboxPublicIds").mockImplementation(async (_table, _mailboxId, ids) =>
      ids.map((id) => internalIdsByTable.tags.get(id)!).filter(Boolean),
    );
    spyOn(localTags, "getConversationLocalTags").mockResolvedValue({
      ok: true,
      data: { conversationId: internalConversationId, conversationRevision: 4, tags: [] },
    });
    spyOn(localTags, "setConversationLocalTags").mockResolvedValue({
      ok: true,
      data: {
        conversationId: internalConversationId,
        conversationRevision: 5,
        tags: [
          {
            id: internalConversationId,
            mailboxId: internalMailboxId,
            name: "customer",
            color: "blue",
            revision: 1,
            createdAt: "2026-08-20T10:00:00.000Z",
            updatedAt: "2026-08-20T10:00:00.000Z",
          },
        ],
      },
    });

    const result = await mailCapabilities.actions["conversation.tag.update"].run(
      {
        conversationId,
        expectedRevision: 4,
        addTagIds: [tagId],
        removeTagIds: [],
      },
      context,
    );

    expect(result).toMatchObject({
      ok: true,
      data: { summary: "Added #customer to “Planning session”." },
    });
  });

  test("encodes subscription links and omits links that exceed the platform bound", async () => {
    const subscription = (listKey: string) => ({
      listKey,
      name: "Example list",
      address: "list@example.test",
      status: "active" as const,
      unsubscribe: null,
      postHref: null,
      helpHref: null,
      archiveHref: null,
      messageCount: 2,
      recentMessageCount: 1,
      conversationCount: 1,
      lastMessageAt: "2026-08-04T10:00:00.000Z",
      lastSubject: "Update",
      lastSender: "Example",
      lastMessageId: internalConversationId,
      lastConversationId: internalConversationId,
      unsubscribeRequestedAt: null,
      unsubscribeErrorCode: null,
    });
    spyOn(listSubscriptions, "listSubscriptions").mockResolvedValue({
      ok: true,
      data: { items: [subscription("list one&two"), subscription("x".repeat(4096))], nextCursor: null },
    });

    const result = await mailCapabilities.queries["mailing-list.subscription.list"].run({ limit: 25 }, context);
    expect(result).toMatchObject({
      ok: true,
      data: {
        data: [{ links: [{ rel: "open", href: `/app/mail/${mailboxId}?mailingList=list%20one%26two` }] }, { listKey: "x".repeat(4096) }],
      },
    });
    if (!result.ok) throw new Error("Expected subscription list success");
    expect(SubscriptionListDataSchema.safeParse(result.data.data).success).toBeTrue();
    expect("links" in result.data.data[1]!).toBeFalse();
  });

  test("projects activity resource targets and resource metadata without leaking UUIDs", async () => {
    const activity = (id: string, targetType: string, targetId: string, metadata: Record<string, unknown> = {}) => ({
      id,
      conversationId: internalConversationId,
      actor: { kind: "system" as const, id: null, displayName: "System", avatarHash: null },
      action: `test.${targetType}`,
      outcome: "confirmed" as const,
      targetType,
      targetId,
      metadata,
      createdAt: "2026-08-04T10:00:00.000Z",
    });
    const listActivity = spyOn(collaboration, "listActivity").mockResolvedValue({
      ok: true,
      data: {
        items: [
          activity("1", "conversation", internalConversationId, {
            messageId: internalMessageId,
            addedTagIds: [internalTagId, missingResourceId],
          }),
          activity("2", "draft_attachment", internalDraftAttachmentId),
          activity("3", "comment", missingResourceId, { messageId: missingResourceId }),
          activity("4", "command", technicalTargetId),
          activity("5", "unknown_resource", missingResourceId),
        ],
        nextCursor: null,
      },
    } as never);

    const result = await mailCapabilities.queries["conversation.activity.list"].run({ limit: 25 }, context);

    expect(listActivity.mock.calls[0]?.[0]).toMatchObject({ mailboxId: internalMailboxId, conversationId: null });
    expect(result).toMatchObject({
      ok: true,
      data: {
        data: [
          {
            conversationId,
            targetType: "conversation",
            targetId: conversationId,
            metadata: { messageId, addedTagIds: [tagId, null] },
          },
          { conversationId, targetType: "draft_attachment", targetId: draftAttachmentId },
          { conversationId, targetType: "comment", targetId: null, metadata: { messageId: null } },
          { conversationId, targetType: "command", targetId: technicalTargetId },
          { conversationId, targetType: "unknown_resource", targetId: null },
        ],
        refs: [{ type: "mail.mailbox", id: mailboxId }],
        links: [{ rel: "open", href: `/app/mail/${mailboxId}` }],
      },
    });
    if (!result.ok) throw new Error("Expected activity list success");
    expect(ActivityListDataSchema.safeParse(result.data.data).success).toBeTrue();
    const projectedResourceActivities = JSON.stringify(result.data.data.slice(0, 3));
    for (const id of [internalConversationId, internalDraftAttachmentId, internalMessageId, internalTagId, missingResourceId]) {
      expect(projectedResourceActivities).not.toContain(id);
    }
  });

  test("mailbox-scoped search authorizes the requested mailbox without global discovery", async () => {
    const list = spyOn(mailboxes, "listMailboxes").mockResolvedValue({ ok: true, data: [] });
    const get = spyOn(mailboxes, "getMailbox").mockResolvedValue({
      ok: false,
      error: { code: "FORBIDDEN", message: "No access", status: 403 },
    });
    const query = spyOn(search, "searchMessages");
    const result = await mailCapabilities.queries.search.run(
      { query: "invoice", tags: [], limit: 10, scope: { type: "mail.mailbox", id: mailboxId } },
      context,
    );
    expect(result.ok).toBe(false);
    expect(get.mock.calls[0]?.[1]).toBe(internalMailboxId);
    expect(list).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(
      (
        await mailCapabilities.queries.search.run(
          { query: "", tags: [], limit: 10, scope: { type: "mail.mailbox", id: "missing" } },
          context,
        )
      ).ok,
    ).toBe(false);
    expect(mailCapabilities.queries.search.universalSearch.scopeTypes).toEqual(["mailbox"]);
  });

  test("mailbox-scoped search reaches a mailbox outside the global discovery list", async () => {
    const list = spyOn(mailboxes, "listMailboxes").mockResolvedValue({ ok: true, data: [] });
    spyOn(mailboxes, "getMailbox").mockResolvedValue({
      ok: true,
      data: {
        accessScope: "mailbox",
        id: internalMailboxId,
        name: "Support",
        description: null,
        health: "active",
        healthReason: null,
        syncEnabled: true,
        searchBackend: "postgres",
        automaticReplyManagementPermission: "admin",
        draftEditMode: "lock",
        composeSafety: { internalDomains: [], largeRecipientThreshold: 20 },
        createdAt: "2026-09-16T10:00:00Z",
        updatedAt: "2026-09-16T10:00:00Z",
      },
    });
    const query = spyOn(search, "searchMessages").mockResolvedValue({ ok: true, data: { items: [], nextCursor: null, backend: "native" } });
    const result = await mailCapabilities.queries.search.run(
      { query: "invoice", tags: [], limit: 7, scope: { type: "mail.mailbox", id: mailboxId } },
      context,
    );
    expect(result).toMatchObject({ ok: true, data: { data: [] } });
    expect(list).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[0]).toMatchObject({
      mailboxId: internalMailboxId,
      request: { limit: 7, expression: { query: "invoice" } },
    });
  });

  describe("search across mailboxes", () => {
    const otherMailboxId = "12121212-1212-4212-8212-121212121212";
    const mailboxRow = (id: string, name: string) => ({
      id,
      name,
      description: null,
      health: "active",
      healthReason: null,
      syncEnabled: true,
      searchBackend: "auto",
      automaticReplyManagementPermission: "admin",
      draftEditMode: "lock",
      composeSafety: { internalDomains: [], largeRecipientThreshold: 20 },
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const hit = {
      id: internalMessageId,
      conversationId: internalConversationId,
      subject: "Quarterly report",
      snippet: "The report is ready",
      from: [{ name: "Ada", address: "ada@example.test" }],
      to: [{ name: null, address: "team@example.test" }],
      internalDate: "2026-08-04T10:00:00.000Z",
      folderPath: null,
      attachmentCount: 0,
      attachmentMatch: null,
    };
    const page = (items: unknown[]) => ({ ok: true, data: { items, nextCursor: null, backend: "native" } }) as never;
    const searchFailed = { ok: false, error: { code: "INTERNAL", message: "Mail search failed", status: 500 } } as const;

    test("lists every matching mail newest first with what tells similar mails apart", async () => {
      const list = spyOn(mailboxes, "listMailboxes").mockResolvedValue({
        ok: true,
        data: [mailboxRow(internalMailboxId, "Support"), mailboxRow(otherMailboxId, "Sales")],
      } as never);
      const older = {
        ...hit,
        subject: "Changes from 1 November",
        from: [{ name: "Ben", address: "ben@example.test" }],
        internalDate: "2026-10-30T08:00:00.000Z",
      };
      const newer = {
        ...hit,
        id: "34343434-3434-4434-8434-343434343434",
        subject: "Changes from 1 November",
        from: [{ name: null, address: "carla@example.test" }],
        to: ["Ada", "Ben", "Dan", "Eve"].map((name) => ({ name, address: `${name.toLowerCase()}@example.test` })),
        internalDate: "2026-11-02T09:30:00.000Z",
        folderPath: "Projects / Moves",
        attachmentCount: 2,
      };
      const query = spyOn(search, "searchMessages").mockImplementation(async ({ mailboxId }) =>
        page(mailboxId === internalMailboxId ? [older] : [newer]),
      );
      spyOn(publicResources, "publicIds").mockImplementation(async (_kind, ids) => new Map(ids.map((id) => [id, id])) as never);

      const result = await mailCapabilities.queries.search.run({ query: "changes", tags: [], limit: 31 }, { ...context, locale: "en" });

      if (!result.ok) throw new Error("Expected search results");
      expect(list.mock.calls[0]?.[1]).toBe(200);
      for (const call of query.mock.calls)
        expect(call[0]).toMatchObject({ request: { sort: "newest", limit: 31 }, groupByConversation: false });
      const [first, second] = result.data.data;
      // the sender says who wrote it, the mailbox where it lives
      expect(first?.context).toBe("carla@example.test");
      expect(first?.location).toBe("Sales");
      expect(first?.metadata).toEqual([
        { label: "From", value: "carla@example.test" },
        { label: "Recipients", value: "Ada, Ben, Dan +1" },
        { label: "Date", value: "2026-11-02T09:30:00.000Z", format: "date-time" },
        { label: "Folder", value: "Projects / Moves" },
        { label: "Mailbox", value: "Sales" },
        { label: "Attachments", value: "2" },
      ]);
      // Both mails share one conversation; each row opens its own mail.
      expect(first?.links[0]?.href).toEndWith(`?message=${newer.id}`);
      expect(second?.links[0]?.href).toEndWith(`?message=${older.id}`);
      expect(second?.context).toBe("Ben");
      expect(second?.location).toBe("Support");
      expect(second?.metadata?.find((entry) => entry.label === "Date")).toEqual({
        label: "Date",
        value: "2026-10-30T08:00:00.000Z",
        format: "date-time",
      });
    });

    test("a lookup answers known mails as the search row they get, folder included, and only in mailboxes the person reads", async () => {
      expect(mailCapabilities.queries.search.universalSearch.lookup).toBe(true);
      const filed = { ...hit, folderPath: "Projects / Moves", attachmentCount: 2 };
      const discovery = spyOn(mailboxes, "listMailboxes").mockResolvedValue({
        ok: true,
        data: [mailboxRow(internalMailboxId, "Support")],
      } as never);
      // the lookup reads each mailbox as the person; the other one is not theirs
      const read = spyOn(mailboxes, "getMailbox").mockImplementation(async (_context, id) =>
        id === internalMailboxId
          ? ({ ok: true, data: mailboxRow(internalMailboxId, "Support") } as never)
          : { ok: false, error: { code: "FORBIDDEN", message: "Access denied", status: 403 } },
      );
      // one mail in a readable mailbox, one in a mailbox the person does not read; "gone" does not exist
      const resolve = spyOn(publicResources, "resolveMessagesWithMailbox").mockResolvedValue([
        { id: internalMessageId, mailboxId: internalMailboxId },
        { id: "34343434-3434-4434-8434-343434343434", mailboxId: otherMailboxId },
      ]);
      const query = spyOn(search, "searchMessages").mockImplementation(async () => page([filed]));
      spyOn(publicResources, "publicIds").mockImplementation(async (_kind, ids) => new Map(ids.map((id) => [id, id])) as never);

      const found = await mailCapabilities.queries.search.run({ query: "report", tags: [], limit: 10 }, { ...context, locale: "en" });
      const looked = await mailCapabilities.queries.search.run(
        { query: "", tags: [], limit: 3, refs: ["MsH890", "Other1", "gone"].map((id) => ({ type: "mail.message", id })) },
        { ...context, locale: "en" },
      );

      if (!found.ok || !looked.ok) throw new Error("Expected answers");
      // the same mail reads the same in "Zuletzt geöffnet" as in a search, its folder too
      expect(looked.data.data).toEqual(found.data.data);
      expect(looked.data.data[0]?.metadata).toContainEqual({ label: "Folder", value: "Projects / Moves" });
      expect(resolve.mock.calls.at(-1)?.[0]).toEqual(["MsH890", "Other1", "gone"]);
      // the lookup is the search, limited to the asked mails of each readable mailbox, with its visibility
      expect(query.mock.calls.at(-1)?.[0]).toMatchObject({
        mailboxId: internalMailboxId,
        messageIds: [internalMessageId],
        request: { expression: { type: "all" }, sort: "newest", limit: 1 },
        groupByConversation: false,
      });
      expect(query.mock.calls.filter(([params]) => params.mailboxId === otherMailboxId)).toEqual([]);
      expect(read.mock.calls.map(([, id]) => id).sort()).toEqual([internalMailboxId, otherMailboxId].sort());
      // the search found its mailbox through discovery; the lookup did not
      expect(discovery).toHaveBeenCalledTimes(1);
    });

    test("a lookup finds a mail in a readable mailbox beyond the 200 that discovery lists", async () => {
      const page = Array.from({ length: 200 }, (_, index) =>
        mailboxRow(`${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`, `Box ${index}`),
      );
      const discovery = spyOn(mailboxes, "listMailboxes").mockResolvedValue({ ok: true, data: page } as never);
      spyOn(mailboxes, "getMailbox").mockResolvedValue({ ok: true, data: mailboxRow(otherMailboxId, "Archiv 2019") } as never);
      spyOn(publicResources, "resolveMessagesWithMailbox").mockResolvedValue([{ id: internalMessageId, mailboxId: otherMailboxId }]);
      spyOn(search, "searchMessages").mockResolvedValue({ ok: true, data: { items: [hit], nextCursor: null, backend: "native" } } as never);
      spyOn(publicResources, "publicIds").mockImplementation(async (_kind, ids) => new Map(ids.map((id) => [id, id])) as never);
      const looked = await mailCapabilities.queries.search.run(
        { query: "", tags: [], limit: 1, refs: [{ type: "mail.message", id: "MsH890" }] },
        { ...context, locale: "en" },
      );
      expect(looked).toMatchObject({ ok: true, data: { data: [{ location: "Archiv 2019" }] } });
      expect(discovery).not.toHaveBeenCalled();
    });

    test("keeps the results of answering mailboxes and names the mailbox that failed", async () => {
      spyOn(mailboxes, "listMailboxes").mockResolvedValue({
        ok: true,
        data: [mailboxRow(internalMailboxId, "Support"), mailboxRow(otherMailboxId, "Sales")],
      } as never);
      spyOn(search, "searchMessages").mockImplementation(async ({ mailboxId }) =>
        mailboxId === internalMailboxId ? page([hit]) : searchFailed,
      );

      const result = await mailCapabilities.queries.search.run({ query: "report", tags: [], limit: 10 }, { ...context, locale: "en" });

      if (!result.ok) throw new Error("Expected partial search results");
      expect(result.data.data.map((item) => item.title)).toEqual(["Quarterly report"]);
      expect(result.data.summary).toBe("Results from 1 of 2 mailboxes; “Sales” could not be searched.");
      const german = await mailCapabilities.queries.search.run({ query: "report", tags: [], limit: 10 }, { ...context, locale: "de" });
      expect(german.ok && german.data.summary).toBe("Ergebnisse aus 1 von 2 Postfächern; „Sales“ konnte nicht durchsucht werden.");
    });

    test("fails when no mailbox answers", async () => {
      spyOn(mailboxes, "listMailboxes").mockResolvedValue({
        ok: true,
        data: [mailboxRow(internalMailboxId, "Support"), mailboxRow(otherMailboxId, "Sales")],
      } as never);
      spyOn(search, "searchMessages").mockResolvedValue(searchFailed);

      const result = await mailCapabilities.queries.search.run({ query: "report", tags: [], limit: 10 }, context);

      expect(result).toEqual({ ok: false, error: searchFailed.error });
    });

    test("fails when the answering mailboxes have no match and another mailbox was skipped", async () => {
      spyOn(mailboxes, "listMailboxes").mockResolvedValue({
        ok: true,
        data: [mailboxRow(internalMailboxId, "Support"), mailboxRow(otherMailboxId, "Sales")],
      } as never);
      spyOn(search, "searchMessages").mockImplementation(async ({ mailboxId }) =>
        mailboxId === internalMailboxId ? page([]) : searchFailed,
      );

      const result = await mailCapabilities.queries.search.run({ query: "report", tags: [], limit: 10 }, context);

      expect(result).toEqual({ ok: false, error: searchFailed.error });
    });

    test("skips a mailbox whose search runs out of its time budget", async () => {
      spyOn(mailboxes, "listMailboxes").mockResolvedValue({
        ok: true,
        data: [mailboxRow(internalMailboxId, "Support"), mailboxRow(otherMailboxId, "Sales")],
      } as never);
      // Like the search itself, the slow mailbox gives up once its budget is spent.
      const query = spyOn(search, "searchMessages").mockImplementation(({ mailboxId, timeoutMs }) =>
        mailboxId === internalMailboxId
          ? Promise.resolve(page([hit]))
          : new Promise((resolve) => setTimeout(() => resolve(search.searchExceededLimit()), timeoutMs)),
      );
      jest.useFakeTimers();
      try {
        const pending = mailCapabilities.queries.search.run({ query: "report", tags: [], limit: 10 }, { ...context, locale: "en" });
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
        const budgets = query.mock.calls.map(([params]) => params.timeoutMs ?? 0);
        expect(budgets).toHaveLength(2);
        jest.advanceTimersByTime(Math.max(...budgets));
        const result = await pending;

        if (!result.ok) throw new Error("Expected partial search results");
        expect(result.data.data.map((item) => item.title)).toEqual(["Quarterly report"]);
        expect(result.data.summary).toBe("Results from 1 of 2 mailboxes; “Sales” could not be searched.");
      } finally {
        jest.useRealTimers();
      }
    });

    test("never runs more than four searches at once, even when searches do not stop", async () => {
      const rows = Array.from({ length: 6 }, (_, index) =>
        mailboxRow(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, `Mailbox ${index}`),
      );
      spyOn(mailboxes, "listMailboxes").mockResolvedValue({ ok: true, data: rows } as never);
      const query = spyOn(search, "searchMessages").mockImplementation(() => new Promise(() => undefined));
      jest.useFakeTimers();
      try {
        const pending = mailCapabilities.queries.search.run({ query: "report", tags: [], limit: 10 }, context);
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
        expect(query).toHaveBeenCalledTimes(4);
        jest.advanceTimersByTime(Math.max(...query.mock.calls.map(([params]) => params.timeoutMs ?? 0)));
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
        expect(query).toHaveBeenCalledTimes(4);
        jest.advanceTimersByTime(6_000);
        const result = await pending;

        expect(query).toHaveBeenCalledTimes(4);
        expect(result).toMatchObject({ ok: false, error: { code: "BAD_INPUT", message: "Search query exceeded the execution limit" } });
      } finally {
        jest.useRealTimers();
      }
    });

    test("starts no mailbox search once the caller cancelled", async () => {
      spyOn(mailboxes, "listMailboxes").mockResolvedValue({
        ok: true,
        data: [mailboxRow(internalMailboxId, "Support"), mailboxRow(otherMailboxId, "Sales")],
      } as never);
      const query = spyOn(search, "searchMessages").mockResolvedValue(page([hit]));
      const cancelled = new AbortController();
      cancelled.abort();

      const result = await mailCapabilities.queries.search.run(
        { query: "report", tags: [], limit: 10 },
        { ...context, signal: cancelled.signal },
      );

      expect(query).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: false, error: { code: "BAD_INPUT" } });
    });

    test("starts the next mailbox as soon as one finishes, a few at a time", async () => {
      const rows = Array.from({ length: 6 }, (_, index) =>
        mailboxRow(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, `Mailbox ${index}`),
      );
      spyOn(mailboxes, "listMailboxes").mockResolvedValue({ ok: true, data: rows } as never);
      const finish = new Map<string, () => void>();
      const query = spyOn(search, "searchMessages").mockImplementation(
        ({ mailboxId }) => new Promise((resolve) => finish.set(mailboxId, () => resolve(page([])))),
      );
      const flush = async () => {
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      };

      const pending = mailCapabilities.queries.search.run({ query: "report", tags: [], limit: 10 }, context);
      await flush();
      expect(query).toHaveBeenCalledTimes(4);
      finish.get(rows[1]!.id)?.();
      await flush();
      expect(query).toHaveBeenCalledTimes(5);
      for (const row of rows) {
        finish.get(row.id)?.();
        await flush();
      }

      expect(await pending).toMatchObject({ ok: true, data: { data: [] } });
      expect(query).toHaveBeenCalledTimes(6);
    });
  });

  test("propagates Mail search discovery failures instead of returning empty success", async () => {
    spyOn(mailboxes, "listMailboxes").mockResolvedValue({
      ok: false,
      error: { code: "INTERNAL", message: "Mailbox lookup failed", status: 500 },
    });
    const result = await mailCapabilities.queries.search.run({ query: "invoice", tags: [], limit: 10 }, context);
    expect(result).toEqual({ ok: false, error: { code: "INTERNAL", message: "Mailbox lookup failed", status: 500 } });
  });

  test("keeps draft creation bounded and closed", () => {
    const base = {
      senderIdentityId,
    };
    expect(DraftCreateInputSchema.safeParse(base).success).toBeTrue();
    expect(DraftCreateInputSchema.safeParse({ ...base, connectorPassword: "secret" }).success).toBeFalse();
    expect(
      DraftCreateInputSchema.safeParse({
        ...base,
        attachments: Array.from({ length: 11 }, (_, index) => ({ filename: `${index}.txt`, base64: "YQ==" })),
      }).success,
    ).toBeFalse();
  });

  test("requires the exact safety approval shape for sending", () => {
    const input = {
      draftId: "DrG789",
      expectedRevision: 2,
      senderIdentityId,
      expectedContentHash: "a".repeat(64),
      safetyApproval: { revision: 2, fingerprint: "a".repeat(64), warningIds: ["missing_subject"] },
    };
    expect(DraftSendInputSchema.safeParse(input).success).toBeTrue();
    expect(
      DraftSendInputSchema.safeParse({
        ...input,
        safetyApproval: {
          ...input.safetyApproval,
          warningIds: [
            "missing_attachment",
            "large_recipient_set",
            "external_recipients",
            "reply_all",
            "suspicious_link",
            "unrendered_template",
            "missing_subject",
          ],
        },
      }).success,
    ).toBeTrue();
    expect(DraftSendInputSchema.safeParse({ ...input, expectedContentHash: undefined }).success).toBeFalse();
    expect(DraftSendInputSchema.safeParse({ ...input, expectedContentHash: "tampered" }).success).toBeFalse();
    expect(DraftSendInputSchema.safeParse({ ...input, safetyApproval: { warningIds: [] } }).success).toBeFalse();
  });

  test("does not expose raw source or sanitized html from message.read", () => {
    const value = {
      id: "MsH890",
      mailboxId,
      conversationId: null,
      subject: "Hello",
      subjectTruncated: false,
      messageId: null,
      internalDate: "2026-08-02T10:00:00.000Z",
      sentAt: null,
      from: [],
      to: [],
      addressesTruncated: false,
      flags: [],
      flagsTruncated: false,
      keywords: [],
      keywordsTruncated: false,
      hydrationStatus: "ready",
      attachmentsState: "loading",
      remoteAvailable: true,
      contentType: "text/html",
      sizeBytes: 10,
      replyTo: [],
      cc: [],
      detailAddressesTruncated: false,
      headers: [{ name: "message-id", value: "<example@example.com>" }],
      headersTruncated: false,
      text: "Hello",
      bodyTruncated: false,
      attachments: [],
      attachmentsTruncated: false,
      delivery: null,
    };
    expect(MessageDataSchema.safeParse(value).success).toBeTrue();
    expect(MessageDataSchema.safeParse({ ...value, sanitizedHtml: "<b>Hello</b>" }).success).toBeFalse();
  });

  test("reads persisted attachment text through a bounded untrusted UTF-8 page after current access", async () => {
    spyOn(resourceParents, "attachment").mockResolvedValue({ mailboxId: internalMailboxId, messageId: internalMessageId });
    spyOn(messages, "getMessage").mockResolvedValue({
      ok: true,
      data: {
        attachments: [
          {
            id: internalAttachmentId,
            filename: "roadmap.pdf",
            contentType: "application/pdf",
            sizeBytes: 123,
            contentId: null,
            checksum: null,
          },
        ],
      } as never,
    });
    spyOn(attachmentExtraction, "loadAttachmentExtraction").mockResolvedValue({
      status: "complete",
      format: "pdf",
      markdown: "A😀B",
      inputBytes: 123,
      outputBytes: 6,
      truncated: false,
      errorCode: null,
      updatedAt: "2026-08-19T00:00:00.000Z",
    });

    const result = await mailCapabilities.queries["attachment.text.read"].run({ id: attachmentId, offset: 0, length: 256 }, context);
    if (!result.ok) throw new Error("Expected attachment content success");
    expect(AttachmentContentReadDataSchema.parse(result.data.data)).toMatchObject({
      id: attachmentId,
      messageId,
      markdown: "A😀B",
      length: 6,
      totalBytes: 6,
      nextOffset: null,
      trust: "untrusted",
      extraction: { status: "complete", available: true, format: "pdf" },
    });
    expect(result.data.refs).toEqual([
      { type: "mail.attachment", id: attachmentId, title: "roadmap.pdf", icon: "ti ti-paperclip" },
      { type: "mail.message", id: messageId, title: "(no subject)", icon: "ti ti-mail" },
    ]);
    expect(result.data.summary).toBe("Read attachment text from “roadmap.pdf”.");
  });

  test("attachment file offers are metadata-only and the stream rechecks current access and source identity", async () => {
    spyOn(resourceParents, "attachment").mockResolvedValue({ mailboxId: internalMailboxId, messageId: internalMessageId });
    const opened = {
      blobId: "11111111-1111-4111-8111-111111111111",
      total: 3,
      chunkSize: 65536,
      chunkCount: 1,
      contentHash: "a".repeat(64),
      contentType: "application/pdf",
      filename: "invoice.pdf",
    };
    const open = spyOn(messages, "openAttachment").mockResolvedValue({ ok: true, data: opened });
    const stream = spyOn(messages, "createAttachmentStream").mockImplementation(
      (params) =>
        new ReadableStream({
          async start(controller) {
            await params.assertCurrentAccess?.(true);
            controller.enqueue(new Uint8Array([1, 2, 3]));
            controller.close();
          },
        }),
    );
    const definition = mailCapabilities.queries["attachment.content.read"];
    const result = await definition.run({ id: attachmentId }, context);
    if (!result.ok) throw new Error("Expected attachment file offer");
    expect(result.data.data).toEqual({ name: "invoice.pdf", mediaType: "application/pdf", size: 3 });
    expect(stream).not.toHaveBeenCalled();
    const response = await definition.stream.read(result.data.stream, context);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(open).toHaveBeenCalledTimes(3);
    expect(open.mock.calls[0]![0]).toMatchObject({
      context: { actor: context.actor, accessSubject: context.accessSubject },
      attachmentId: internalAttachmentId,
    });
    open.mockResolvedValue({ ok: false, error: err.forbidden("Revoked") });
    await expect(definition.stream.read(result.data.stream, context)).rejects.toMatchObject({ code: "FORBIDDEN" });
    open.mockResolvedValue({ ok: true, data: { ...opened, blobId: "22222222-2222-4222-8222-222222222222" } });
    await expect(definition.stream.read(result.data.stream, context)).rejects.toMatchObject({ code: "CONFLICT" });
  });
  test("attachment file offers enforce Mail's existing 100 MiB limit before opening a body", async () => {
    spyOn(resourceParents, "attachment").mockResolvedValue({ mailboxId: internalMailboxId, messageId: internalMessageId });
    spyOn(messages, "openAttachment").mockResolvedValue({
      ok: true,
      data: {
        blobId: "11111111-1111-4111-8111-111111111111",
        total: 100 * 1024 * 1024 + 1,
        chunkSize: 65536,
        chunkCount: 1601,
        contentHash: "a".repeat(64),
        contentType: "application/pdf",
        filename: "large.pdf",
      },
    });
    const body = spyOn(messages, "createAttachmentStream");
    const result = await mailCapabilities.queries["attachment.content.read"].run({ id: attachmentId }, context);
    expect(result).toMatchObject({ ok: false, error: { code: "BAD_INPUT", message: "Attachment exceeds the 100 MiB file limit" } });
    // the rejection carries its reason and limit, so a German caller reads the limit in German
    const german = await mailCapabilities.queries["attachment.content.read"].run({ id: attachmentId }, { ...context, locale: "de" });
    expect(german).toMatchObject({ ok: false, error: { code: "BAD_INPUT", message: "Ein Anhang darf höchstens 100 MiB groß sein." } });
    expect(body).not.toHaveBeenCalled();
  });
  test("keeps the canonical attachment reader metadata-only", async () => {
    spyOn(resourceParents, "attachment").mockResolvedValue({ mailboxId: internalMailboxId, messageId: internalMessageId });
    spyOn(messages, "getMessage").mockResolvedValue({
      ok: true,
      data: {
        attachments: [
          {
            id: internalAttachmentId,
            filename: "roadmap.pdf",
            contentType: "application/pdf",
            sizeBytes: 123,
            contentId: null,
            checksum: null,
          },
        ],
      } as never,
    });
    const loadMetadata = spyOn(attachmentExtraction, "loadAttachmentExtractionMetadata").mockResolvedValue({
      status: "complete",
      extractorVersion: attachmentExtraction.MAIL_ATTACHMENT_EXTRACTOR_VERSION,
      available: true,
      format: "pdf",
      inputBytes: 123,
      outputBytes: 42,
      truncated: false,
      errorCode: null,
      updatedAt: "2026-08-19T00:00:00.000Z",
    });
    const loadContent = spyOn(attachmentExtraction, "loadAttachmentExtraction");

    const result = await mailCapabilities.queries["attachment.read"].run({ id: attachmentId }, context);

    if (!result.ok) throw new Error("Expected attachment metadata result");
    expect(result.data.summary).toBe("Read attachment “roadmap.pdf”.");
    expect(AttachmentReadDataSchema.parse(result.data.data).extraction).toMatchObject({
      status: "complete",
      available: true,
      outputBytes: 42,
    });
    expect(loadMetadata).toHaveBeenCalledWith(internalAttachmentId);
    expect(loadContent).not.toHaveBeenCalled();
  });

  test("reports pending metadata and only queues missing extraction work", async () => {
    spyOn(resourceParents, "attachment").mockResolvedValue({ mailboxId: internalMailboxId, messageId: internalMessageId });
    spyOn(messages, "getMessage").mockResolvedValue({
      ok: true,
      data: {
        attachments: [
          {
            id: internalAttachmentId,
            filename: "roadmap.pdf",
            contentType: "application/pdf",
            sizeBytes: 123,
            contentId: null,
            checksum: null,
          },
        ],
      } as never,
    });
    spyOn(attachmentExtraction, "loadAttachmentExtraction").mockResolvedValue(null);
    spyOn(messages, "openAttachment").mockResolvedValue({ ok: true, data: { blobId: "blob-id" } } as never);
    const enqueue = spyOn(attachmentExtraction, "enqueueAttachmentExtraction").mockResolvedValue({ id: "job-id" } as never);

    const result = await mailCapabilities.queries["attachment.text.read"].run({ id: attachmentId, offset: 0, length: 256 }, context);

    if (!result.ok) throw new Error("Expected pending attachment content result");
    expect(AttachmentContentReadDataSchema.parse(result.data.data)).toMatchObject({
      markdown: null,
      length: 0,
      totalBytes: null,
      nextOffset: null,
      trust: "untrusted",
      extraction: { status: "pending", available: false },
    });
    expect(result.data.summary).toBe("Text extraction for “roadmap.pdf” is pending.");
    expect(enqueue).toHaveBeenCalledWith("blob-id");
  });

  test("does not load attachment extraction after current mailbox access is denied", async () => {
    spyOn(resourceParents, "attachment").mockResolvedValue({ mailboxId: internalMailboxId, messageId: internalMessageId });
    spyOn(messages, "getMessage").mockResolvedValue({
      ok: false,
      error: { code: "FORBIDDEN", message: "Forbidden", status: 403 },
    });
    const load = spyOn(attachmentExtraction, "loadAttachmentExtraction");
    const result = await mailCapabilities.queries["attachment.text.read"].run({ id: attachmentId, offset: 0, length: 256 }, context);
    expect(result).toEqual({ ok: false, error: { code: "FORBIDDEN", message: "Forbidden", status: 403 } });
    expect(load).not.toHaveBeenCalled();
  });

  test("returns BAD_INPUT for invalid UTF-8 attachment content offsets", async () => {
    spyOn(resourceParents, "attachment").mockResolvedValue({ mailboxId: internalMailboxId, messageId: internalMessageId });
    spyOn(messages, "getMessage").mockResolvedValue({
      ok: true,
      data: {
        attachments: [
          { id: internalAttachmentId, filename: "emoji.txt", contentType: "text/plain", sizeBytes: 6, contentId: null, checksum: null },
        ],
      } as never,
    });
    spyOn(attachmentExtraction, "loadAttachmentExtraction").mockResolvedValue({
      status: "complete",
      format: "text",
      markdown: "A😀B",
      inputBytes: 6,
      outputBytes: 6,
      truncated: false,
      errorCode: null,
      updatedAt: "2026-08-19T00:00:00.000Z",
    });

    for (const offset of [2, 7]) {
      const result = await mailCapabilities.queries["attachment.text.read"].run({ id: attachmentId, offset, length: 256 }, context);
      expect(result.ok).toBeFalse();
      if (!result.ok) expect(result.error).toMatchObject({ code: "BAD_INPUT", status: 400 });
    }
  });

  test("accepts only explicit unsubscribe targets", () => {
    const valid = {
      listKey: "example.list",
      href: "https://example.com/unsubscribe",
    };
    expect(SubscriptionUnsubscribeInputSchema.safeParse(valid).success).toBeTrue();
    expect(SubscriptionUnsubscribeInputSchema.safeParse({ ...valid, allLists: true }).success).toBeFalse();
  });

  test("keeps compact high-cardinality results below the capability transport limit", () => {
    const id = "RsA123";
    const timestamp = "2026-08-02T10:00:00.000Z";
    const drafts = Array.from({ length: 100 }, () => ({
      ref: { type: "mail.draft" as const, id },
      title: "s".repeat(500),
      preview: "b".repeat(240),
      links: [{ rel: "edit" as const, href: `/app/mail/${id}/compose/${id}` }],
      conversationId: id,
      intent: "forward" as const,
      senderIdentityId: id,
      recipients: "r".repeat(320),
      recipientsTruncated: true,
      attachmentCount: 1000,
      suggestion: false,
      consolidatedCount: 0,
      revision: 1,
      state: "draft" as const,
      updatedAt: timestamp,
    }));
    const comments = Array.from({ length: 100 }, () => ({
      ref: { type: "mail.comment" as const, id },
      title: "Comment by Agent",
      preview: "c".repeat(240),
      links: [{ rel: "open" as const, href: `/app/mail/${id}?conversation=${id}` }],
      author: { kind: "user" as const, displayName: "Agent" },
      referencedMessageId: null,
      revision: 1,
      canEdit: true,
      canDelete: true,
      editedAt: null,
      deleted: false,
      createdAt: timestamp,
    }));
    const parsedDrafts = DraftListDataSchema.parse(drafts);
    const parsedComments = CommentListDataSchema.parse(comments);
    expect(Buffer.byteLength(JSON.stringify({ data: parsedDrafts }), "utf8")).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);
    expect(Buffer.byteLength(JSON.stringify({ data: parsedComments }), "utf8")).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);

    const address = { name: "n".repeat(200), address: `${"a".repeat(64)}@example.test` };
    const attachmentId = "AtJ901";
    const message = MessageDataSchema.parse({
      id,
      mailboxId: id,
      conversationId: id,
      subject: "s".repeat(998),
      subjectTruncated: true,
      messageId: "m".repeat(998),
      internalDate: timestamp,
      sentAt: timestamp,
      from: Array.from({ length: 20 }, () => address),
      to: Array.from({ length: 20 }, () => address),
      addressesTruncated: true,
      flags: Array.from({ length: 10 }, () => "f".repeat(128)),
      flagsTruncated: true,
      keywords: Array.from({ length: 10 }, () => "k".repeat(128)),
      keywordsTruncated: true,
      hydrationStatus: "h".repeat(100),
      attachmentsState: "loading" as const,
      remoteAvailable: true,
      contentType: "c".repeat(255),
      sizeBytes: 1,
      replyTo: Array.from({ length: 20 }, () => address),
      cc: Array.from({ length: 20 }, () => address),
      detailAddressesTruncated: true,
      headers: Array.from({ length: 25 }, () => ({ name: "h".repeat(128), value: "v".repeat(2048) })),
      headersTruncated: true,
      text: "b".repeat(96 * 1024),
      bodyTruncated: true,
      attachments: Array.from({ length: 50 }, () => ({
        id: attachmentId,
        filename: "f".repeat(255),
        contentType: "c".repeat(255),
        sizeBytes: 1,
        downloadHref: `/api/mail/mailboxes/${id}/messages/${id}/attachments/${attachmentId}`,
      })),
      attachmentsTruncated: true,
      delivery: {
        id,
        state: "scheduled",
        scheduledAt: timestamp,
        undoUntil: timestamp,
        acceptedAt: null,
        errorCode: "e".repeat(200),
        errorMessage: "e".repeat(1000),
      },
    });
    const messageEnvelope = {
      data: message,
      refs: Array.from({ length: 50 }, () => ({ type: "mail.attachment", id: attachmentId })),
      links: Array.from({ length: 20 }, () => ({ rel: "download", href: `/api/mail/attachments/${attachmentId}` })),
    };
    expect(Buffer.byteLength(JSON.stringify(messageEnvelope), "utf8")).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);
  });
});

test("every declared Type has a reader open-link case or an explicit reason", async () => {
  const message = {
    id: internalMessageId,
    subject: "Release follow-up",
    preview: "Follow-up",
    hasAttachments: true,
    messageId: null,
    internalDate: timestamp,
    sentAt: null,
    from: [],
    to: [],
    flags: [],
    keywords: [],
    hydrationStatus: "hydrated",
    attachmentsState: "loading" as const,
    remoteAvailable: true,
    folderId: internalFolderId,
    deletedOnServer: false,
    contentType: "text/plain",
    sizeBytes: 123,
    replyTo: [],
    cc: [],
    plainText: "Body",
    sanitizedHtml: null,
    forwardText: "Body",
    selectedHeaders: {},
    sourceAvailable: false,
    mailingList: null,
    remoteContent: { imageIds: [], allowedByRule: false, allowRules: [], sender: null, domain: null },
    delivery: null,
    attachments: [
      { id: internalAttachmentId, filename: "notes.pdf", contentType: "application/pdf", sizeBytes: 123, contentId: null, checksum: null },
    ],
  };
  spyOn(mailboxes, "getMailbox").mockResolvedValue({
    ok: true,
    data: {
      accessScope: "mailbox",
      id: internalMailboxId,
      name: "Support",
      description: null,
      health: "active",
      healthReason: null,
      syncEnabled: true,
      searchBackend: "postgres",
      automaticReplyManagementPermission: "admin",
      draftEditMode: "lock",
      composeSafety: { internalDomains: [], largeRecipientThreshold: 20 },
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  });
  spyOn(resourceParents, "conversation").mockResolvedValue(internalMailboxId);
  spyOn(resourceParents, "message").mockResolvedValue(internalMailboxId);
  spyOn(resourceParents, "attachment").mockResolvedValue({ mailboxId: internalMailboxId, messageId: internalMessageId });
  spyOn(resourceParents, "draft").mockResolvedValue(internalMailboxId);
  spyOn(resourceParents, "comment").mockResolvedValue({ mailboxId: internalMailboxId, conversationId: internalConversationId });
  spyOn(resourceParents, "reminder").mockResolvedValue({ mailboxId: internalMailboxId, conversationId: internalConversationId });
  spyOn(resourceParents, "delivery").mockResolvedValue(internalMailboxId);
  spyOn(messages, "getMessage").mockResolvedValue({ ok: true, data: message });
  spyOn(messages, "listConversationMessages").mockResolvedValue({ ok: true, data: { items: [message], nextCursor: null } });
  spyOn(conversationSummaries, "getConversationSummary").mockResolvedValue({
    ok: true,
    data: summaryState({ summary: "Follow-up", summaryRevision: 1, conversationRevision: 5 }),
  });
  spyOn(collaboration, "getConversationCollaboration").mockResolvedValue({
    ok: true,
    data: { ...collaborationFixture, assignees: [...collaborationFixture.assignees] },
  });
  spyOn(localTags, "getConversationLocalTags").mockResolvedValue({
    ok: true,
    data: { conversationId: internalConversationId, conversationRevision: 5, tags: [] },
  });
  spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: mutableDraftFixture });
  spyOn(collaboration, "getConversationComment").mockResolvedValue({ ok: true, data: commentFixture });
  spyOn(reminders, "getConversationReminder").mockResolvedValue({ ok: true, data: reminderFixture });
  spyOn(attachmentExtraction, "loadAttachmentExtractionMetadata").mockResolvedValue(null);
  spyOn(scheduledSends, "getScheduledSend").mockResolvedValue({
    ok: true,
    data: {
      id: internalConversationId,
      commandId: technicalTargetId,
      draftId: internalDraftId,
      conversationId: internalConversationId,
      intent: "new",
      to: [],
      cc: [],
      bcc: [],
      subject: "Release follow-up",
      bodyPreview: "Body",
      scheduledAt: timestamp,
      nextAttemptAt: null,
      state: "scheduled",
      attempt: 0,
      lastErrorCode: null,
      lastError: null,
      scheduledBy: { kind: "user", displayName: "Ada" },
      createdAt: timestamp,
    },
  });
  const cases: Record<string, { reader: string; read: () => Promise<CapabilityInvocationResult<unknown>> }> = {
    mailbox: { reader: "mailbox.read", read: async () => mailCapabilities.queries["mailbox.read"].run({ id: mailboxId }, context) },
    conversation: {
      reader: "conversation.read",
      read: async () => mailCapabilities.queries["conversation.read"].run({ id: conversationId }, context),
    },
    message: { reader: "message.read", read: async () => mailCapabilities.queries["message.read"].run({ id: messageId }, context) },
    attachment: {
      reader: "attachment.read",
      read: async () => mailCapabilities.queries["attachment.read"].run({ id: attachmentId }, context),
    },
    draft: { reader: "draft.read", read: async () => mailCapabilities.queries["draft.read"].run({ id: draftId }, context) },
    comment: { reader: "comment.read", read: async () => mailCapabilities.queries["comment.read"].run({ id: commentId }, context) },
    reminder: { reader: "reminder.read", read: async () => mailCapabilities.queries["reminder.read"].run({ id: reminderId }, context) },
    delivery: { reader: "delivery.read", read: async () => mailCapabilities.queries["delivery.read"].run({ id: deliveryId }, context) },
  };
  const withoutReader: Record<string, string> = {
    "sender-identity": "Mailbox-scoped configuration: select a From identity through mailbox.identity.list.",
    folder: "Mailbox-scoped selector: folder.list supplies the folder open links.",
    tag: "Mailbox-scoped collaboration label: select through mailbox.tag.list.",
    "mailing-list": "Mailbox-scoped subscription: subscription queries supply bounded open links.",
  };
  expect([...Object.keys(cases), ...Object.keys(withoutReader)].sort()).toEqual(Object.keys(mailCapabilities.types).sort());
  for (const [typeId, type] of Object.entries(mailCapabilities.types)) {
    if (!("reader" in type)) {
      expect(withoutReader[typeId]?.length).toBeGreaterThan(0);
      continue;
    }
    const fixture = cases[typeId];
    if (!fixture) throw new Error(`Missing reader fixture for ${typeId}`);
    expect(fixture.reader).toBe(type.reader);
    const result = await fixture.read();
    if (!result.ok) throw new Error(`${typeId}: ${result.error.message}`);
    assertResourceOpenLink(result.data);
  }
});

test("a created draft is named in refs and its reader opens compose", async () => {
  spyOn(drafts, "materializeDraftSeed").mockResolvedValue({ ok: true, data: mutableDraftFixture });
  spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: mutableDraftFixture });
  spyOn(resourceParents, "draft").mockResolvedValue(internalMailboxId);
  spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });

  // The Assistant and MCP attach the permalink to exactly this ref; `/open` then follows the reader's open link.
  const create = mailCapabilities.actions["draft.create"];
  const created = await create.run(create.input.parse({ senderIdentityId, subject: mutableDraftFixture.subject }), {
    ...context,
    idempotencyKey: "draft-link-test",
  });
  if (!created.ok) throw new Error(created.error.message);
  expect(created.data.refs).toMatchObject([{ type: "mail.draft", id: draftId, title: mutableDraftFixture.subject }]);
  expect(cloudResourceHref({ type: "mail.draft", id: draftId })).toBe(`/open/mail.draft/~${draftId}`);

  const read = await mailCapabilities.queries["draft.read"].run({ id: draftId }, context);
  if (!read.ok) throw new Error(read.error.message);
  expect(assertResourceOpenLink(read.data).href).toBe(`/app/mail/${mailboxId}/compose/${draftId}`);
  expect(read.data.links.filter((link) => link.rel === "edit")).toEqual([]);
});

test("a draft reader without write access opens the read view", async () => {
  spyOn(resourceParents, "draft").mockResolvedValue(internalMailboxId);
  spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: mutableDraftFixture });
  const access = spyOn(mailboxAccess, "requireMailboxAccess").mockImplementation(async (_context, _mailboxId, permission) =>
    permission === "write"
      ? { ok: false, error: { code: "FORBIDDEN", message: "Write denied", status: 403 } }
      : { ok: true, data: { scope: "mailbox", permission } },
  );
  const result = await mailCapabilities.queries["draft.read"].run({ id: draftId }, context);
  if (!result.ok) throw new Error(result.error.message);
  // The mailbox read comes first; the write check only decides whether the edit link is offered.
  expect(access.mock.calls.map((call) => call[2])).toEqual(["read", "write"]);
  expect(assertResourceOpenLink(result.data).href).toBe(`/app/mail/${mailboxId}/drafts/${draftId}`);
  expect(result.data.links).toHaveLength(1);
  expect(result.data.links.filter((link) => link.rel === "edit")).toEqual([]);
});

test("a draft reader without access returns 404 and no link", async () => {
  spyOn(resourceParents, "draft").mockResolvedValue(internalMailboxId);
  spyOn(drafts, "getDraft").mockResolvedValue({
    ok: false,
    error: { code: "NOT_FOUND", message: "Draft not found", status: 404 },
  });
  const result = await mailCapabilities.queries["draft.read"].run({ id: draftId }, context);
  expect(result).toEqual({ ok: false, error: { code: "NOT_FOUND", message: "Draft not found", status: 404 } });
  expect(result).not.toHaveProperty("data");
  expect(result).not.toHaveProperty("links");
});

test("batch status reviews allow assigned writers, bound subjects and run with internal mailbox identity", async () => {
  const access = spyOn(mailboxAccess, "requireMailboxAccess").mockResolvedValue({
    ok: true,
    data: { scope: "assigned", permission: "write", userId },
  });
  const visible = spyOn(mailboxAccess, "requireVisibleConversation").mockResolvedValue({ ok: true, data: undefined });
  const wide = spyOn(mailboxAccess, "requireMailboxPermission");
  const subjects = spyOn(messages, "listConversationMessages").mockResolvedValue({
    ok: true,
    data: { items: [{ subject: "Release follow-up" }], nextCursor: null },
  } as never);
  const action = mailCapabilities.actions["conversation.status.update.batch"];
  const ids = [conversationId, relatedConversationId, "CvB236", "CvB237", "CvB238"];
  spyOn(publicResources, "resolveMailboxPublicIds").mockResolvedValue(ids);
  for (const [status, locale] of [
    ["done", "en"],
    ["open", "de"],
  ] as const) {
    subjects.mockClear();
    const review = await action.review({ conversationIds: ids, status }, { ...context, locale });
    expect(review).toMatchObject({ ok: true, data: { effects: 5, slots: { count: { value: 5 } }, scope: `mailbox:${mailboxId}` } });
    if (review.ok) expect(review.data.sentence.action).toContain(locale === "en" ? "Complete" : "öffnen");
    expect(subjects.mock.calls.length).toBeLessThanOrEqual(3);
    expect(access).toHaveBeenCalledWith(expect.anything(), internalMailboxId, "write");
    expect(wide).not.toHaveBeenCalled();
    expect(visible).toHaveBeenCalledWith(expect.objectContaining({ scope: "assigned" }), ids[0]);
    const data = {
      completion: status,
      results: [
        {
          conversationId,
          status: "ok" as const,
          workStatus: status === "done" ? ("done" as const) : ("needs_action" as const),
          revision: 6,
        },
        { conversationId: relatedConversationId, status: "not_found" as const },
      ],
    };
    const run = spyOn(collaboration, "applyConversationCompletions").mockResolvedValue({ ok: true, data });
    const result = await action.run({ conversationIds: ids, status }, { ...context, locale });
    expect(result).toMatchObject({ ok: true, data: { data } });
    expect(run).toHaveBeenCalledWith({
      context: expect.anything(),
      mailboxId: internalMailboxId,
      conversationIds: ids,
      completion: status,
    });
  }
  expect(
    action.input.safeParse({
      conversationIds: Array.from({ length: 51 }, (_, i) => `Cv${String(i).padStart(4, "0")}`),
      status: "done",
    }).success,
  ).toBeFalse();
  access.mockResolvedValue(fail(err.forbidden("Forbidden")));
  expect((await action.review({ conversationIds: [conversationId], status: "done" }, context)).ok).toBeFalse();
});

test("panel place refs select the owning app's public resource reader", () => {
  const manifest = compileCapabilityManifest("mail", mailCapabilities);
  const ref = { type: "mail.mailbox", id: mailboxId };
  const reader = resolveCapabilityResourceReader(manifest, ref);
  expect(reader?.localId).toBe("mailbox.read");
  expect(mailCapabilities.queries["mailbox.read"].input.parse({ id: ref.id })).toEqual({ id: ref.id });
});

const automationMessageFixture = {
  id: internalMessageId,
  subject: "A message",
  preview: null,
  hasAttachments: false,
  messageId: null,
  internalDate: timestamp,
  sentAt: null,
  from: [],
  to: [],
  flags: [],
  keywords: [],
  hydrationStatus: "complete",
  attachmentsState: "complete" as const,
  remoteAvailable: true,
  folderId: internalFolderId,
};

describe("Mail safe unattended actions", () => {
  test("internal notes reject missing keys and mixed summary and comment fields before reading or writing", async () => {
    const action = mailCapabilities.actions["conversation.note.create"];
    const ordinary = { conversationId, text: "Internal context" };
    const summary = { ...ordinary, summary: true, expectedRevision: 4, expectedSummaryRevision: 2 };
    expect(action.input.parse({ ...ordinary, text: "  Internal context  " })).toEqual(ordinary);
    expect(action.input.parse(summary)).toEqual(summary);
    const write = spyOn(conversationSummaries, "writeAutomatedConversationSummary");
    const comment = spyOn(collaboration, "createConversationComment");
    for (const input of [ordinary, summary]) expect((await action.run(input, context)).ok).toBeFalse();
    for (const input of [
      { ...ordinary, text: "    " },
      { ...ordinary, expectedRevision: 1 },
      { ...ordinary, summary: false, expectedSummaryRevision: 1 },
      { ...summary, expectedRevision: undefined },
      { ...summary, expectedSummaryRevision: undefined },
      { ...summary, referencedMessageId: messageId },
      { ...summary, expectedRevision: 0 },
    ]) {
      expect(action.input.safeParse(input).success).toBeFalse();
      for (const phase of ["review", "run"] as const) {
        expect((await action[phase](input, { ...context, idempotencyKey: "note" })).ok).toBeFalse();
      }
    }
    expect(write).not.toHaveBeenCalled();
    expect(comment).not.toHaveBeenCalled();
  });

  test("automated summary requires an idempotency key and exposes a person-edit skip", async () => {
    const action = mailCapabilities.actions["conversation.note.create"];
    const input = { conversationId, expectedRevision: 4, expectedSummaryRevision: 2, summary: true, text: "Prepared text" };
    const write = spyOn(conversationSummaries, "writeAutomatedConversationSummary").mockResolvedValue({
      ok: true,
      data: {
        value: { ...summaryState(), summary: "Human text", summaryRevision: 2, conversationRevision: 4 },
        skipped: "edited_by_person",
      },
    });
    expect((await action.run(input, context)).ok).toBeFalse();
    expect(write).not.toHaveBeenCalled();
    const result = await action.run(input, { ...context, locale: "de", idempotencyKey: "summary-key" });
    expect(result).toMatchObject({
      ok: true,
      data: { data: { skipped: "edited_by_person" }, summary: "Die Zusammenfassung der Person bleibt unverändert." },
    });
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({
        mailboxId: internalMailboxId,
        conversationId: internalConversationId,
        input: { expectedRevision: 4, expectedSummaryRevision: 2, summary: "Prepared text" },
      }),
    );
    expect(action.policy).toEqual({ silent: "shared" });
  });
  test("summary review preserves the complete proposed text beyond the compact preview budget", async () => {
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [automationMessageFixture], nextCursor: null },
    });
    const summary = `${"Prepared summary 📨\n".repeat(2000)}Final decision`;
    for (const locale of ["de", "en"]) {
      const result = await mailCapabilities.actions["conversation.note.create"].review(
        {
          conversationId,
          expectedRevision: 4,
          expectedSummaryRevision: 2,
          summary: true,
          text: summary,
        },
        { ...context, locale },
      );
      expect(result.ok).toBeTrue();
      if (result.ok) {
        expect(CapabilityActionCallReviewSchema.safeParse(result.data).success).toBeTrue();
        expect(JSON.stringify(result.data.view)).toContain(JSON.stringify(summary).slice(1, -1));
      }
    }
  });
  test("ensure-reference passes a durable idempotency key to Mail", async () => {
    const ensure = spyOn(conversationReferences, "ensureConversationReference").mockResolvedValue({
      ok: true,
      data: { reference: referenceFixture, conversationRevision: 4, created: false },
    });
    const action = mailCapabilities.actions["conversation.reference.ensure"];
    expect((await action.run({ conversationId }, context)).ok).toBeFalse();
    expect(ensure).not.toHaveBeenCalled();
    const result = await action.run({ conversationId }, { ...context, locale: "en", idempotencyKey: "reference-key" });
    expect(result).toMatchObject({ ok: true, data: { data: { value: "REF-42", created: false } } });
    expect(ensure).toHaveBeenCalledWith(expect.objectContaining({ input: { idempotencyKey: expect.stringMatching(/^[a-f0-9]{64}$/) } }));
  });
  test("exact-message triage passes only that internal message and refuses a different conversation", async () => {
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [automationMessageFixture], nextCursor: null },
    });
    const create = spyOn(triage, "createConversationTriageCommands").mockResolvedValue({
      ok: true,
      data: { correlationId: "one-message", commands: [] },
    });
    for (const kind of ["mark", "move"] as const) {
      const target = { conversationId, sourceFolderId: folderId, messageId };
      const action = mailCapabilities.actions[`conversation.${kind}`];
      const input = action.input.parse({
        target,
        ...(kind === "mark" ? { read: true, answered: true, draft: false } : { destination: { kind: "role", role: "archive" } }),
      });
      // The two Actions share the exact target contract; invoke through their declared common seam.
      const result =
        kind === "mark"
          ? await mailCapabilities.actions["conversation.mark"].run(ConversationMarkInputSchema.parse(input), {
              ...context,
              idempotencyKey: `message-${kind}`,
            })
          : await mailCapabilities.actions["conversation.move"].run(ConversationMoveInputSchema.parse(input), {
              ...context,
              idempotencyKey: `message-${kind}`,
            });
      expect(result).toMatchObject({ ok: true, data: { data: { messageId } } });
      expect(create).toHaveBeenLastCalledWith(
        expect.objectContaining({ input: expect.objectContaining({ messageIds: [internalMessageId] }) }),
      );
      if (kind === "mark")
        expect(create).toHaveBeenLastCalledWith(
          expect.objectContaining({
            input: expect.objectContaining({
              change: { addFlags: ["seen", "answered"], removeFlags: ["draft"], addKeywords: [], removeKeywords: [] },
            }),
          }),
        );
    }
    for (const locale of ["en", "de"]) {
      const input = { target: { conversationId, sourceFolderId: folderId, messageId }, answered: true, draft: false };
      const review = await mailCapabilities.actions["conversation.mark"].review(input, { ...context, locale });
      expect(review.ok).toBeTrue();
      const states = locale === "en" ? "answered and not a draft" : "beantwortet und kein Entwurf";
      if (review.ok) {
        expect(review.data.slots.states).toEqual({ kind: "text", value: states });
        expect(review.data.sentence.action).toContain("{states}");
      }
      const marked = await mailCapabilities.actions["conversation.mark"].run(input, {
        ...context,
        locale,
        idempotencyKey: `flags-only-${locale}`,
      });
      expect(marked.ok).toBeTrue();
      if (marked.ok) {
        expect(marked.data.receipt?.slots?.states).toEqual({ kind: "text", value: states });
        expect(marked.data.summary).toContain(states);
        expect(marked.data.summary).toContain(locale === "en" ? "the message" : "Nachricht");
      }
    }
    create.mockClear();
    spyOn(resourceParents, "messageConversation").mockResolvedValue(internalRelatedConversationId);
    const result = await mailCapabilities.actions["conversation.mark"].run(
      { target: { conversationId, sourceFolderId: folderId, messageId }, read: true },
      { ...context, idempotencyKey: "foreign-message" },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(create).not.toHaveBeenCalled();
  });
  test("unassigned-only capability passes the revision fence and preserves a domain conflict", async () => {
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [automationMessageFixture], nextCursor: null },
    });
    spyOn(mailboxAccess, "requireMailboxPermission").mockResolvedValue({ ok: true, data: "write" });
    const assign = spyOn(conversationAssignments, "assignConversation").mockResolvedValue(
      fail(err.conflict("Conversation already has an assignee")),
    );
    const input = {
      conversationId,
      assigneeUserIds: [userId],
      mode: "add" as const,
      onlyIfUnassigned: true,
      expectedRevision: 4,
    };
    const result = await mailCapabilities.actions["conversation.assign"].run(input, context);
    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(assign).toHaveBeenCalledWith(expect.objectContaining({ conversationId, onlyIfUnassigned: true, expectedRevision: 4 }));
  });
  test("single and batch status preserve the requested work state and revisions", async () => {
    spyOn(messages, "listConversationMessages").mockResolvedValue({
      ok: true,
      data: { items: [automationMessageFixture], nextCursor: null },
    });
    const single = spyOn(conversationAssignments, "updateConversationCollaboration").mockResolvedValue({
      ok: true,
      data: { conversationId: internalConversationId, assignees: [], workStatus: "waiting", snoozedUntil: null, revision: 5 },
    });
    const batch = spyOn(collaboration, "applyConversationCompletions").mockResolvedValue({
      ok: true,
      data: { completion: "needs_action", results: [] },
    });
    await mailCapabilities.actions["conversation.status.set"].run({ conversationId, expectedRevision: 4, status: "waiting" }, context);
    expect(single).toHaveBeenCalledWith(expect.objectContaining({ input: { expectedRevision: 4, completion: "waiting" } }));
    await mailCapabilities.actions["conversation.status.set.batch"].run(
      { conversationIds: [conversationId], expectedRevisions: { [conversationId]: 4 }, status: "needs_action" },
      context,
    );
    expect(batch).toHaveBeenCalledWith(expect.objectContaining({ completion: "needs_action", expectedRevisions: { [conversationId]: 4 } }));
  });
});

test.each(["conversation.status.update.batch", "conversation.status.set.batch"] as const)(
  "%s rejects an invisible member before review or mutation",
  async (id) => {
    spyOn(mailboxAccess, "requireMailboxAccess").mockResolvedValue({
      ok: true,
      data: { scope: "assigned", permission: "write", userId },
    });
    spyOn(mailboxAccess, "requireVisibleConversation").mockResolvedValue(fail(err.notFound("Conversation")));
    const assign = spyOn(conversationAssignments, "assignConversations");
    const complete = spyOn(collaboration, "applyConversationCompletions");

    const action = mailCapabilities.actions[id];
    const input = action.input.parse({ conversationIds: [conversationId], status: "done" });
    expect(await action.review(input, context)).toEqual(fail(err.notFound("Conversation")));
    expect(await action.run(input, context)).toEqual(fail(err.notFound("Conversation")));

    expect(assign).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  },
);

test("Code message selection and preview answer unreadable mailboxes like unknown ones", async () => {
  spyOn(mailboxAccess, "requireMailboxAccess").mockResolvedValue(fail(err.forbidden("Access denied")));
  const members = spyOn(publicResources, "resolveMailboxPublicId");
  const read = mock(async () => fail(err.notFound("Message")));
  expect(await selectMailCodeMessages(mailboxId, {}, context)).toEqual(await selectMailCodeMessages("Unknow", {}, context));
  expect(await previewMailCodeMessage(mailboxId, messageId, context, read)).toEqual(
    await previewMailCodeMessage("Unknow", messageId, context, read),
  );
  expect(members).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

test("Code event lookup authorizes before classifying the message", async () => {
  const parent = spyOn(resourceParents, "message").mockResolvedValue(internalMailboxId);
  const access = spyOn(mailboxAccess, "requireMailboxAccess").mockResolvedValue(fail(err.forbidden("Access denied")));
  const unknown = await resolveMailCodeEvent("Unknow", context);
  expect(unknown).toEqual(fail(err.forbidden("Access denied")));
  expect(await resolveMailCodeEvent(messageId, context)).toEqual(unknown);
  access.mockResolvedValue({ ok: true, data: { scope: "assigned", permission: "read", userId } });
  expect(await resolveMailCodeEvent(messageId, context)).toEqual(unknown);
  parent.mockResolvedValue(null);
  expect(await resolveMailCodeEvent(messageId, context)).toEqual(unknown);
});

describe("draft FileRef attachment capability", () => {
  const action = mailCapabilities.actions["draft.attachment.import.v1"];
  const uploadId = "aaaaaaaa-0000-4000-8000-000000000099";
  const upload = {
    id: uploadId,
    draftId: internalDraftId,
    filename: "report.csv",
    contentType: "text/csv",
    byteLength: 4,
    receivedBytes: 0,
    chunkSize: 1024 * 1024,
    state: "uploading" as const,
    attachmentId: null,
    createdAt: "2026-11-11T10:00:00.000Z",
    updatedAt: "2026-11-11T10:00:00.000Z",
  };
  const input = { draftId, expectedRevision: 2, file: { name: "report.csv", mediaType: "text/csv", size: 4 } };
  const caller = { ...context, locale: "en", idempotencyKey: "chat-attachment-one" };
  beforeEach(() => {
    setSystemTime(new Date(upload.createdAt));
    spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: mutableDraftFixture });
  });
  afterEach(() => setSystemTime());

  test("prepares the existing uploader with actor, revision and a stable retry key", async () => {
    const create = spyOn(draftUploads, "createDraftAttachmentUpload").mockResolvedValue({ ok: true, data: upload });
    const first = await action.run(input, caller);
    expect(first).toMatchObject({
      ok: true,
      data: { data: { draftId, uploadId }, stream: { direction: "write", name: "report.csv", size: 4 } },
    });
    await action.run(input, caller);
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      context: { actor: caller.actor, accessSubject: caller.accessSubject },
      mailboxId: internalMailboxId,
      draftId: internalDraftId,
      capability: { expectedRevision: 2 },
    });
    expect(create.mock.calls[0]?.[0].capability?.uploadId).toBe(create.mock.calls[1]?.[0].capability?.uploadId);
    await action.run(input, { ...caller, idempotencyKey: "another-transfer" });
    expect(create.mock.calls[0]?.[0].capability?.uploadId).not.toBe(create.mock.calls[2]?.[0].capability?.uploadId);
  });

  test("preserves source media metadata through preparation while the uploader owns storage sanitization", async () => {
    spyOn(draftUploads, "createDraftAttachmentUpload").mockResolvedValue({
      ok: true,
      data: { ...upload, contentType: "application/octet-stream" },
    });
    const prepared = await action.run({ ...input, file: { ...input.file, mediaType: "text/csv; charset=utf-8" } }, caller);
    expect(prepared).toMatchObject({ ok: true, data: { stream: { mediaType: "text/csv; charset=utf-8" } } });
  });

  test("a cancelled stream stays visibly aborted and cancels rejected bodies", async () => {
    spyOn(draftUploads, "createDraftAttachmentUpload").mockResolvedValue({ ok: true, data: upload });
    spyOn(draftUploads, "claimCapabilityAttachmentWrite").mockResolvedValue(ok());
    spyOn(draftUploads, "capabilityAttachmentUpload").mockResolvedValue({
      ok: true,
      data: {
        upload: { ...upload, state: "cancelled" },
        expectedRevision: 2,
        finalizedRevision: null,
      },
    });
    const attach = spyOn(draftUploads, "uploadDraftAttachmentStream");
    const prepared = await action.run(input, caller);
    if (!prepared.ok || !prepared.data.stream) throw new Error("expected stream");
    expect(await action.stream.status(prepared.data.stream, caller)).toEqual({ state: "aborted" });
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel: () => {
        cancelled = true;
      },
    });
    await expect(action.stream.write(prepared.data.stream, body, caller)).rejects.toMatchObject({ status: 409 });
    expect(cancelled).toBe(true);
    expect(attach).not.toHaveBeenCalled();
  });

  test("completed preparations return a usable receipt stream after the original transfer window", async () => {
    spyOn(draftUploads, "createDraftAttachmentUpload").mockResolvedValue({
      ok: true,
      data: { ...upload, state: "attached", attachmentId: internalDraftAttachmentId },
    });
    setSystemTime(new Date("2026-11-13T10:00:00.000Z"));
    const prepared = await action.run(input, caller);
    expect(prepared).toMatchObject({ ok: true, data: { stream: { expiresAt: "2026-11-14T10:00:00.000Z" } } });
  });

  test("a second writer is refused without cancelling the first writer's reservation", async () => {
    spyOn(draftUploads, "createDraftAttachmentUpload").mockResolvedValue({ ok: true, data: upload });
    spyOn(draftUploads, "capabilityAttachmentUpload").mockResolvedValue({
      ok: true,
      data: { upload, expectedRevision: 2, finalizedRevision: null },
    });
    spyOn(draftUploads, "claimCapabilityAttachmentWrite").mockResolvedValue(fail(err.conflict("Transfer already started")));
    const attach = spyOn(draftUploads, "uploadDraftAttachmentStream");
    const cancel = spyOn(draftUploads, "cancelDraftAttachmentUpload");
    const prepared = await action.run(input, caller);
    if (!prepared.ok || !prepared.data.stream) throw new Error("expected stream");
    await expect(action.stream.write(prepared.data.stream, new Blob(["data"]).stream(), caller)).rejects.toMatchObject({ status: 409 });
    expect(attach).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  test("cancelling during preparation closes the source without an unhandled node error", async () => {
    spyOn(draftUploads, "createDraftAttachmentUpload").mockResolvedValue({ ok: true, data: upload });
    spyOn(draftUploads, "claimCapabilityAttachmentWrite").mockResolvedValue(ok());
    spyOn(draftUploads, "capabilityAttachmentUpload").mockResolvedValue({
      ok: true,
      data: { upload, expectedRevision: 2, finalizedRevision: null },
    });
    const abort = new AbortController();
    const attach = spyOn(draftUploads, "uploadDraftAttachmentStream").mockImplementation(async (params) => {
      abort.abort();
      // The real uploader can still be awaiting its initial database read here.
      await Promise.resolve();
      expect(params.signal?.aborted).toBe(true);
      return fail(err.conflict("Transfer was cancelled"));
    });
    const prepared = await action.run(input, caller);
    if (!prepared.ok || !prepared.data.stream) throw new Error("expected stream");
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel: () => {
        cancelled = true;
      },
    });
    await expect(action.stream.write(prepared.data.stream, body, { ...caller, signal: abort.signal })).rejects.toMatchObject({
      status: 409,
    });
    expect(attach).toHaveBeenCalledTimes(1);
    expect(cancelled).toBe(true);
  });

  test("refuses write denial and excessive size without transferring bytes", async () => {
    const create = spyOn(draftUploads, "createDraftAttachmentUpload").mockResolvedValue(fail(err.forbidden("Access denied")));
    expect(await action.run(input, caller)).toMatchObject({ ok: false, error: { status: 403 } });
    create.mockClear();
    expect(await action.run({ ...input, file: { ...input.file, size: 100 * 1024 * 1024 + 1 } }, caller)).toMatchObject({
      ok: false,
      error: { status: 400 },
    });
    expect(create).not.toHaveBeenCalled();
  });

  test("uses the sibling review sentence and refuses a changed draft", async () => {
    spyOn(drafts, "getDraft").mockResolvedValue({ ok: true, data: mutableDraftFixture });
    const review = await action.review(input, caller);
    expect(review.ok).toBe(true);
    if (!review.ok) throw new Error("expected review");
    expect(CapabilityActionCallReviewSchema.safeParse(review.data).success).toBe(true);
    expect(review.data.sentence.action).toContain("{file}");
    expect(await action.review({ ...input, expectedRevision: 99 }, caller)).toMatchObject({ ok: false, error: { status: 409 } });
  });

  test("a completed stream replays its durable receipt without adding a second attachment", async () => {
    spyOn(draftUploads, "createDraftAttachmentUpload").mockResolvedValue({ ok: true, data: upload });
    spyOn(draftUploads, "claimCapabilityAttachmentWrite").mockResolvedValue(ok());
    let completed = false;
    const read = spyOn(draftUploads, "capabilityAttachmentUpload").mockImplementation(async () => ({
      ok: true,
      data: {
        upload: completed ? { ...upload, state: "attached", attachmentId: internalDraftAttachmentId } : upload,
        expectedRevision: 2,
        finalizedRevision: completed ? 3 : null,
      },
    }));
    const attach = spyOn(draftUploads, "uploadDraftAttachmentStream").mockImplementation(async (params) => {
      const chunks = [];
      for await (const chunk of params.stream) chunks.push(chunk);
      expect(Buffer.concat(chunks).toString()).toBe("data");
      expect(params).toMatchObject({ uploadId, expectedRevision: 2, mailboxId: internalMailboxId, draftId: internalDraftId });
      completed = true;
      return { ok: true, data: mutableDraftFixture };
    });
    const cancel = spyOn(draftUploads, "cancelDraftAttachmentUpload");
    const offer = await action.run(input, caller);
    if (!offer.ok || !offer.data.stream) throw new Error("expected prepared stream");
    const stream = offer.data.stream;
    const receipt = await action.stream.write(stream, new Blob(["data"]).stream(), caller);
    expect(receipt.data).toEqual({ draftId, uploadId, revision: 3 });
    expect(await action.stream.write(stream, new Blob(["data"]).stream(), caller)).toEqual(receipt);
    expect(await action.stream.status(stream, caller)).toEqual({ state: "completed", result: receipt });
    await action.stream.abort(stream, caller);
    expect(attach).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    read.mockResolvedValue(fail(err.forbidden("Access denied")));
    for (const call of [
      () => action.stream.write(stream, new Blob(["data"]).stream(), caller),
      () => action.stream.status(stream, caller),
      () => action.stream.abort(stream, caller),
    ])
      await expect(call()).rejects.toMatchObject({ status: 403 });
  });
});

test("every Query people see says in English and German what it did once it finished", async () => {
  const { mailCapabilityPresentation } = await import("./capability-presentation");
  const visible = Object.entries(mailCapabilities.queries).filter(([, query]) => !("appOnly" in query && query.appOnly));
  const queries = mailCapabilityPresentation.translations.de?.queries ?? {};
  const missing = visible.flatMap(([id]) => {
    const english = mailCapabilityPresentation.doneTitles?.[id];
    const german = (queries as Record<string, { doneTitle?: string }>)[id]?.doneTitle;
    return english && german ? [] : [id];
  });
  expect(missing).toEqual([]);
});
