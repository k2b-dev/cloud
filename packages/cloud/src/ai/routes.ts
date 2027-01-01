import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { CAPABILITY_DISCOVERY_TIMEOUT_MS, capabilityTimeoutMs } from "../_internal/capability-timeout";
import { getApp, listCapabilities } from "../_internal/registry";
import { ErrorResponseSchema } from "../contracts";
import { APPROVAL_CLIENT_HEADER } from "../contracts/approvals";
import { capabilityActionPolicy } from "../contracts/capabilities";
import { pageViewLevel } from "../contracts/capability-view-level";
import {
  type AuthContext,
  auth,
  err,
  fail,
  getLocale,
  getTimeZone,
  jsonResponse,
  ok,
  type RequestActor,
  rateLimit,
  requiresAuth,
  respond,
  v,
} from "../server";
import { appAccessRevalidator, credentialDeadline } from "../server/middleware/app-access";
import { noTransform } from "../server/middleware/no-transform";
import { REQUEST_IDLE_TIMEOUT_SECONDS, setRequestTimeout } from "../server/request-timeout";
import { appAccessAuthority } from "../services/app-access";
import { discoverableAppEntries } from "../services/app-discovery";
import { approvalDecisionChannel, approvals } from "../services/approvals";
import { pendingApprovalReview } from "../services/approvals/question";
import { ImageMetadataError } from "../services/image-metadata";
import { logger } from "../services/logging";
import { coreSettings } from "../services/settings/api";
import { resolveAppIdentityPresentation } from "../shared/app-presentation";
import { readThemeFromCookieHeader } from "../shared/theme";
import { type AiStoredActionReview, isLegacyActionReview, isUnknownActionOutcome, storedActionReview } from "./action-review";
import { AI_WEBSITE_APPROVAL_TOOL } from "./approvals";
import { assistantAiSettingsState, peopleAiModels, resolveAssistantAudioModel, selectAssistantAiModel } from "./assistant-models";
import { AI_AUDIO_MAX_BYTES } from "./audio-format";
import { buildAiCapabilityCatalog, buildAiCapabilityHistoryCatalog } from "./capabilities";
import { checkAiCapability, resolveAiCapabilityActor } from "./capability-execution";
import { userVisibleTextFromMessage } from "./chat/message-utils";
import { aiChatMessages } from "./chat/messages";
import { getAiChatQuotas } from "./chat-quotas";
import { createAiChoiceRoutes } from "./choice-routes";
import { AiChoiceConflict } from "./choices";
import { AI_CLIENT_TOOL_ACTION_MAX_BYTES, aiClientToolOutputSchemas } from "./client-tool-results";
import { watchAiConversation } from "./conversation-watchers";
import { bindAiCurrentView } from "./current-view";
import { createCloudAiLocalBashTool, createCloudAiLocalTools, createConfiguredDefaultCloudAiTools } from "./default-tools";
import { enqueueAiDictation } from "./dictation-runtime";
import { AiDictationConflict, AiDictationListSchema, AiDictationStartSchema, aiDictations } from "./dictations";
import { aiDraftQuotes, aiDraftTurnContent } from "./draft-content";
import { normalizeAiUploadMediaType } from "./file-media-type";
import { aiProjectFilePathFromMount } from "./file-mount";
import { AI_FILES_MAX_FILE_BYTES_DEFAULT, aiFileStore, decodeAiFileContent, guessAiMediaType, normalizeAiFilePath } from "./files-store";
import { createAiFormRoutes } from "./form-routes";
import { AiFormConflict } from "./forms";
import {
  AiCompactionInputSchema,
  AiCreateConversationInputSchema,
  AiInitialConversationDraftInputSchema,
  AiMessageFeedbackInputSchema,
  AiMessageForkInputSchema,
  AiMessageRetryInputSchema,
  AiRemoveQueuedMessageQuerySchema,
  AiSaveConversationDraftInputSchema,
  AiSteerInputSchema,
  AiSubmitConversationDraftInputSchema,
  aiDraftContentProblem,
  aiInputToUserMessage,
  aiTurnInputToContent,
  toAiActionFailureResponse,
  toAiErrorResponse,
} from "./http";
import { AI_MESSAGE_SEARCH_TEXT_MAX_CHARS } from "./limits";
import { aiLive, subscribeAiConversationAccess } from "./live";
import { AI_LOCAL_TOOL_NAMES, AiLocalClientSchema } from "./local-tool-contracts";
import { aiMaintenanceJobs } from "./maintenance";
import { aiMapRoutes } from "./map-routes";
import { AI_MEMORY_CONTENT_MAX_CHARS, aiMemories } from "./memories";
import { aiMemoryLearningRuns } from "./memory-learning-runs";
import { createCloudAiMemoryTool } from "./memory-tool";
import type { AiOriginViewer } from "./message-origin";
import {
  AiMessageQueueConflict,
  AiQueuedMessageTooLarge,
  editQueuedMessage,
  enqueueChatMessage,
  listQueuedMessages,
  mayChangeQueuedMessage,
  moveQueuedMessageIntoDraft,
  queuedMessageAccepted,
  queuedMessageReceipt,
  updateQueuedMessage,
} from "./message-queue";
import { dismissAiNextMessage } from "./next-message-store";
import { type AiPageReader, aiMessagesForPage, aiTurnForPage } from "./page-view-level";
import { loadPlaceAssistant } from "./place-assistant";
import { AiConversationPlaceFilterSchema } from "./place-filter";
import { placeAssistantRoutes } from "./place-routes";
import { AI_ABOUT_LIMITS, AI_ANSWER_STYLES, aiActorUser, aiPrefsUserId, aiUserPrefs } from "./prefs";
import { aiProjects } from "./projects";
import type { AiResourceContext } from "./projects-authorization";
import { projectPublicAiStoredMessages, publicAiStoredMessages } from "./public-projection";
import { publicAiToolInput } from "./public-tool-input";
import { AiQuotaError } from "./quotas";
import { type AiMessageQuote, aiQuoteModelText } from "./quote-markers";
import { AiQuoteError, type AiQuoteErrorReason, resolveAiQuotes } from "./quote-sources";
import { AiRecentResourceSchema, listAiRecentResources } from "./recent-resources";
import { RECENT_SENT_REF_LIMIT } from "./recent-sent-refs";
import { aiRefusalMessages } from "./refusal-messages";
import { type AiChatRequestContext, resolveAiChatRequestContext as resolveContext } from "./request-context";
import { isConversationResourceCursor } from "./resource-refs";
import {
  AiTurnActionSchema,
  abortAiTurn,
  enqueueExistingAiTurn,
  listPendingAiTurnActions,
  notifyAiConversationUnwatched,
  prepareAiChatTurn,
  sendQueuedAiChatMessageNow,
  submitAiChatTurn,
  submitAiCompaction,
  submitAiTurnAction,
  wakeAiMessageQueue,
} from "./runtime";
import { readAiSettingsState, selectAiModelProfile } from "./settings";
import { AI_SHORT_ID_PATTERN } from "./short-id";
import { selectAiSkillCatalog } from "./skill-catalog";
import { createCloudAiLoadSkillTool, createCloudAiSearchSkillsTool } from "./skill-tool";
import { aiSkills } from "./skills";
import {
  AI_TOOL_CHECK_STALE_MS,
  AiConversationCreationError,
  AiConversationRestoreConflict,
  AiDraftFileChanged,
  aiConversations,
  claimAiToolCheck,
  readAiToolCheck,
  settleAiToolCheck,
} from "./store";
import { createAiConversationStreamResponse, loadAiStreamState } from "./stream";
import { composeAiSystemPrompt } from "./system-prompt";
import { aiToolAudit } from "./tool-audit";
import { aiToolPromptHints } from "./tools";
import { AI_TURN_WRITE_FORBIDDEN, mayWriteIntoAiTurn } from "./turn-writer";
import type { AiConversation, AiStoredMessage, AiTurn } from "./types";
import { isAiSettingsError } from "./validate";
import { isAiViewFile } from "./view-block";
import { nameViewReferences } from "./view-names";
import { aiWakeupRoutes } from "./wakeup-routes";

const retryInstruction = (mode: "retry" | "details" | "concise"): string | null => {
  if (mode === "details") return "Answer the user's request again with more detail and specificity.";
  if (mode === "concise") return "Answer the user's request again more concisely.";
  return null;
};

const ConversationListQuerySchema = z
  .object({
    q: z.string().trim().max(200).optional(),
    place: AiConversationPlaceFilterSchema.optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
    archived: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .optional(),
    done: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .optional(),
    status: z.enum(["running", "needs_attention", "failed", "unread"]).optional(),
    projectId: z.string().regex(AI_SHORT_ID_PATTERN).optional(),
    unassigned: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .optional(),
  })
  .refine((input) => !(input.projectId && input.unassigned), "Choose a Project or unassigned chats, not both.");

const ConversationPageQuerySchema = ConversationListQuerySchema.extend({
  page: z.coerce.number().int().min(1).optional(),
  perPage: z.coerce.number().int().min(1).max(50).optional(),
});

const ConversationMetadataInputSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  pinned: z.boolean().optional(),
});

const ConversationProjectInputSchema = z.object({
  onlyUnassigned: z.boolean().optional(),
  projectId: z.string().regex(AI_SHORT_ID_PATTERN).nullable(),
});

const MessagesPageQuerySchema = z.object({
  before: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const MessagesSearchQuerySchema = MessagesPageQuerySchema.extend({ q: z.string().trim().min(1).max(500) });
const resourcesQuerySchema = (scope: "conversation" | "user") =>
  z.object({
    q: z.string().trim().max(500).optional(),
    cursor: z
      .string()
      .min(1)
      .max(2_048)
      .refine((value) => isConversationResourceCursor(value, scope), "Invalid resource cursor")
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  });
const ConversationResourcesQuerySchema = resourcesQuerySchema("conversation");
const ConversationSourcesQuerySchema = ConversationResourcesQuerySchema.extend({
  /** Kinds separated by commas, for example `web,activity,resource`. */
  kind: z
    .string()
    .max(64)
    .transform((value) => value.split(","))
    .pipe(z.array(z.enum(["result", "web", "file", "resource", "activity"])).min(1))
    .optional(),
  observed: z.enum(["true", "false"]).optional(),
});
const UserResourcesQuerySchema = resourcesQuerySchema("user");

const FilesListQuerySchema = z.object({
  prefix: z.string().optional(),
  /** Pages by path: pass the last path of a page as `after`. Without `limit`, every file comes newest first. */
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  after: z.string().max(4096).optional(),
});
const FilePathQuerySchema = z.object({ path: z.string().min(1) });
/** `view=1` reads a view file for the chat: its references named for the reading person (`view-names.ts`). */
const FileContentQuerySchema = FilePathQuerySchema.extend({ view: z.literal("1").optional() });
const FileDeleteQuerySchema = FilePathQuerySchema.extend({ recursive: z.enum(["true", "false"]).optional() });
const FileWriteSchema = z.object({
  path: z.string().min(1),
  content: z.string().max(12_000_000),
  encoding: z.enum(["utf8", "base64"]).default("utf8"),
});
const FileRenameSchema = z.object({ from: z.string().min(1), to: z.string().min(1) });

const AiUserPrefsInputSchema = z.object({
  memoryEnabled: z.boolean().optional(),
  suggestNextMessage: z.boolean().optional(),
  memoryLearningEnabled: z.boolean().optional(),
  about: z
    .object({
      name: z.string().max(AI_ABOUT_LIMITS.name).optional(),
      role: z.string().max(AI_ABOUT_LIMITS.role).optional(),
      answerStyle: z.enum(AI_ANSWER_STYLES).nullable().optional(),
    })
    .strict()
    .optional(),
});

const MemoryListQuerySchema = z.object({
  offset: z.coerce.number().int().nonnegative().optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
const MemoryLearningChangeSchema = z.object({
  action: z.enum(["added", "updated", "merged", "retired"]),
  kind: z.string(),
  content: z.string(),
  previousContent: z.string().optional(),
  resourceRef: z.object({ type: z.string(), id: z.string() }).optional(),
});
const MemoryLearningRunPageSchema = z.object({
  runs: z.array(
    z.object({
      id: z.string(),
      conversationId: z.string().nullable(),
      conversationTitle: z.string(),
      kind: z.enum(["turn", "workflow"]),
      status: z.enum(["running", "ok", "skipped", "failed"]),
      modelId: z.string().nullable(),
      durationMs: z.number().int().nullable(),
      addedCount: z.number().int(),
      updatedCount: z.number().int(),
      mergedCount: z.number().int(),
      retiredCount: z.number().int(),
      inputTokens: z.number().int().nullable(),
      outputTokens: z.number().int().nullable(),
      accountedTokens: z.number().int(),
      changes: z.array(MemoryLearningChangeSchema),
      error: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
  page: z.number().int().min(1).optional().describe("The page number, when the page was asked for by number."),
  perPage: z.number().int(),
  total: z.number().int(),
  nextCursor: z.string().nullable().describe("The last run's id while older runs follow (pass it as `before`), else null."),
});
const MemoryLearningRunsQuerySchema = z
  .object({
    before: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .optional()
      .describe("The runs after this one: the `nextCursor` of the page before. New runs never shift these pages."),
    page: z.coerce
      .number()
      .int()
      .min(1)
      .optional()
      .describe("Page number from the newest run. A new run moves every later page by one entry; `before` is the stable way."),
    perPage: z.coerce.number().int().min(1).max(50).optional(),
  })
  .refine((query) => query.before === undefined || query.page === undefined, {
    message: "Give either before or page, not both.",
  });
const MemoryCreateSchema = z.object({
  kind: z.enum(["fact", "preference"]),
  content: z.string().trim().min(1).max(AI_MEMORY_CONTENT_MAX_CHARS),
  priority: z.enum(["normal", "pinned"]).optional(),
});
const MemoryUpdateSchema = MemoryCreateSchema.partial().refine((value) => Object.keys(value).length > 0, "Pass a changed field.");
const MemoryIdSchema = z.string().regex(AI_SHORT_ID_PATTERN);

const resourceContext = (c: Context<AuthContext>): AiResourceContext => ({ actor: c.get("actor"), accessSubject: c.get("accessSubject") });

const notFound = (c: Context<AuthContext>) => respond(c, fail(err.notFound("Conversation")));
const refusalText = (c: Context<AuthContext>) => aiRefusalMessages.resolve([getLocale(c)]).t;
const draftFileChanged = (c: Context<AuthContext>, error: AiDraftFileChanged) =>
  respond(c, { ok: false, error: refusalText(c).draftFileChanged(error), status: 400, code: "draft_file_changed" });
/** What stopped "Try again", in the person's words: the chat shows it where they pressed the button. */
const retryFailure = (c: Context<AuthContext>, error: unknown): unknown => {
  const reason = aiChatMessages(getLocale(c)).turnErrorReason;
  if (error instanceof AiQuotaError && error.code === "quota_exhausted") return new AiQuotaError(error.code, reason({ code: error.code }));
  // Only the refusals about images name `modelId`; they already come in the language of the request.
  if (!isAiSettingsError(error) || error.aiError.fields?.modelId) return error;
  const message = reason({ code: "not_allowed" });
  return Object.assign(new Error(message), { aiError: { ...error.aiError, message } });
};
const fileNotFound = (c: Context<AuthContext>) => respond(c, fail(err.notFound("File")));

const publicConversation = (conversation: AiConversation, projectId: string | null = null) => ({
  ...conversation,
  id: conversation.shortId,
  projectId: conversation.projectId ? projectId : null,
});
const publicConversations = async (conversations: AiConversation[], subject: AiResourceContext) => {
  const projectIds = conversations.flatMap((conversation) => (conversation.projectId ? [conversation.projectId] : []));
  const shortIds = await aiProjects.resolveShortIds(projectIds, subject);
  return conversations.map((conversation) =>
    publicConversation(conversation, conversation.projectId ? (shortIds.get(conversation.projectId) ?? null) : null),
  );
};
const publicConversationFor = async (conversation: AiConversation, subject: AiResourceContext) =>
  (await publicConversations([conversation], subject))[0]!;
const publicMemories = async (userId: string, memories: Awaited<ReturnType<typeof aiMemories.list>>) => {
  const sourceIds = memories.flatMap((memory) => (memory.sourceConversationId ? [memory.sourceConversationId] : []));
  const sourceShortIds = await aiMemories.resolveSourceConversationShortIds(userId, sourceIds);
  return memories.map((memory) => ({
    ...memory,
    id: memory.shortId,
    sourceConversationId: memory.sourceConversationId ? (sourceShortIds.get(memory.sourceConversationId) ?? null) : null,
  }));
};
const publicMemory = async (userId: string, memory: Awaited<ReturnType<typeof aiMemories.create>>) =>
  (await publicMemories(userId, [memory]))[0]!;

/** Fire-and-forget: remember the model this user actually ran a turn with (preselected for new chats). */
const rememberLastUsedModel = (actor: RequestActor, model: import("../shared/ai-models").AiModelRequest | undefined): void => {
  const userId = aiPrefsUserId(actor);
  if (!userId || !model) return;
  void aiUserPrefs.update(userId, { selection: model }).catch(() => undefined);
};

/** The chat page that asks: it draws up to the level it names and reads newer blocks as text. */
const pageReader = (c: Context<AuthContext>): AiPageReader => ({ viewLevel: pageViewLevel(c.req.raw.headers), locale: getLocale(c) });

const conversationDetail = async (
  conversation: AiConversation,
  subject: AiResourceContext,
  originViewer: AiOriginViewer & { locale: string },
  page: AiPageReader,
) => {
  const [state, timeline, publicView] = await Promise.all([
    loadAiStreamState(conversation, subject.actor?.kind === "user" ? subject.actor.user.id : null, originViewer),
    aiConversations.listConversationTimeline({ conversationId: conversation.id }),
    publicConversationFor(conversation, subject),
  ]);
  return {
    conversation: publicView,
    messages: aiMessagesForPage(state.messages, page).map((message) => ({ ...message, id: message.shortId })),
    hasMoreMessages: state.hasMoreMessages ?? false,
    activeTurn: state.activeTurn && aiTurnForPage(state.activeTurn, page),
    timeline,
  };
};

const publicTurn = (turn: AiTurn, conversationId: string): AiTurn => ({ ...turn, id: turn.shortId, conversationId });
const publicEnrichmentRun = (run: Awaited<ReturnType<typeof aiConversations.listEnrichmentRuns>>[number], conversationId: string) => ({
  ...run,
  id: `${conversationId}:${run.createdAt}`,
  conversationId,
});
const publicPendingAction = (
  action: Awaited<ReturnType<typeof listPendingAiTurnActions>>[number],
  conversationId: string,
  turnId: string,
) => ({ ...action, args: publicAiToolInput(action.name, action.args), conversationId, turnId });

/** Ends the answer that waits for the person, unless the retry names a newest message (`seen`) of an older turn. */
const prepareConversationForMessageRetry = async (
  conversationId: string,
  actor: RequestActor,
  seen?: Pick<AiStoredMessage, "loopId">,
): Promise<"ready" | "busy" | "changed"> => {
  const active = await aiConversations.getActiveTurn({ conversationId });
  if (!active) return "ready";
  if (seen && seen.loopId !== active.turn.id) return "changed";
  if (active.turn.status !== "waiting_for_action") return "busy";
  await abortAiTurn({ conversationId, turnId: active.turn.id, actor, reason: "retry" });
  return (await aiConversations.getActiveTurn({ conversationId })) ? "busy" : "ready";
};

const prepareLaunchDraft = async (
  body: z.infer<typeof AiCreateConversationInputSchema>,
  subject: AiResourceContext | null,
  authority: import("../server").RequestAuthority | null = null,
) => {
  const content = [...(body.draft?.content ?? [])];
  if (body.skills?.length && body.allowedTools && !body.allowedTools.includes("load_skill")) {
    return fail(err.badInput("Linked Skills require load_skill in allowedTools."));
  }
  for (const name of new Set(body.skills ?? [])) {
    const skill = await aiSkills.getByName(name, subject, "read", authority);
    if (!skill?.enabled) return fail(err.badInput(`Skill is unavailable: ${name}`));
    if (!content.some((part) => part.type === "resource" && part.ref.type === "core.ai.skill" && part.ref.id === skill.shortId)) {
      content.push({ type: "resource", ref: { type: "core.ai.skill", id: skill.shortId }, title: skill.name, icon: "ti ti-sparkles" });
    }
  }
  const draft = AiInitialConversationDraftInputSchema.safeParse({ content });
  return draft.success ? ok(draft.data) : fail(err.badInput("Too many draft attachments or content parts."));
};

export const __aiRoutesTest = { prepareConversationForMessageRetry, prepareLaunchDraft };

/** The person's message for a quote the server refused, in the request's language; the stable code travels beside it. */
const aiQuoteErrorText = (reason: AiQuoteErrorReason, locale: string): string => {
  const t = aiChatMessages(locale);
  if (reason === "missing") return t.quoteMissing;
  if (reason === "not_quotable") return t.quoteNotQuotable;
  if (reason === "mismatch") return t.quoteMismatch;
  return t.quoteTooLong({ max: new Intl.NumberFormat(locale).format(AI_MESSAGE_SEARCH_TEXT_MAX_CHARS) });
};
export const aiRoutes = (() => {
  const loadConversation = async (c: Context<AuthContext>, ctx: AiChatRequestContext, archived = false): Promise<AiConversation | null> => {
    const conversationId = c.req.param("conversationId");
    if (!conversationId) return null;
    return aiConversations.getConversationByShortId({
      shortId: conversationId,
      ownerUserId: ctx.ownerUserId,
      archived,
    });
  };

  const loadTurn = (conversation: AiConversation, shortId: string | undefined): Promise<AiTurn | null> =>
    shortId ? aiConversations.getTurnByShortId({ conversationId: conversation.id, shortId }) : Promise.resolve(null);

  return (
    new Hono<AuthContext>()
      .use("*", noTransform())
      .use(rateLimit())
      .use("*", auth.requireRole("authenticated"))
      .route("/places", placeAssistantRoutes)
      .route("/conversations", aiMapRoutes)
      .route("/conversations", aiWakeupRoutes)
      .route(
        "/conversations",
        createAiFormRoutes({
          resolveContext,
          submit: async (c, ctx, target) => {
            const conversation = await loadConversation(c, ctx);
            if (!conversation) return c.json({ status: "expired" });
            const source = await loadTurn(conversation, target.turnId);
            if (!source) throw new AiFormConflict("form_closed");
            const project = conversation.projectId ? await aiProjects.snapshot(conversation.projectId, resourceContext(c)) : null;
            if (conversation.projectId && !project) return c.json({ status: "expired" });
            const prepared = await prepareAiChatTurn({
              assistantChat: true,
              signedInSession: true,
              writerOrigin: ctx.actor.kind === "user" ? { kind: "person", id: ctx.actor.user.id } : undefined,
              turnTrigger: ctx.actor.kind === "user" ? { kind: "person", id: ctx.actor.user.id } : undefined,
              conversationId: conversation.id,
              chatId: conversation.shortId,
              input: "Form",
              userMessage: { role: "user", content: [{ type: "text", text: "Form" }] },
              actor: ctx.actor,
              locale: getLocale(c),
              theme: readThemeFromCookieHeader(c.req.header("cookie")),
              timeZone: getTimeZone(c),
              modelPolicy: ctx.modelPolicy,
              project: project ?? undefined,
              expectedProjectId: conversation.projectId,
              toolSource: { kind: "default", appTools: true },
              toolApprovalContext: ctx.toolApprovalContext,
            });
            const catalog = buildAiCapabilityCatalog(await discoverableAppEntries(appAccessAuthority(c), await listCapabilities()));
            const result = await aiConversations.submitChatTurn({ ...prepared, form: { ...target, turnId: source.id, catalog } });
            await enqueueExistingAiTurn({ conversationId: conversation.id, turnId: result.turn.id }).catch(() => undefined);
            // The chat's normal turn owns the new result card and any Action approval.
            return c.json({ status: "done", summary: getLocale(c).startsWith("de") ? "Übernommen" : "Accepted" });
          },
        }),
      )
      .route(
        "/conversations",
        createAiChoiceRoutes({
          resolveContext,
          submit: async (c, ctx, target) => {
            const conversation = await loadConversation(c, ctx);
            if (!conversation) return notFound(c);
            const source = await loadTurn(conversation, target.turnId);
            if (!source) throw new AiChoiceConflict("choice_closed");
            const previous = await aiConversations.getTurnRunConfig({ conversationId: conversation.id, turnId: source.id });
            const project = conversation.projectId ? await aiProjects.snapshot(conversation.projectId, resourceContext(c)) : null;
            if (conversation.projectId && !project) return respond(c, fail(err.notFound("Project")));
            // Prepare model, quota, and file snapshot before taking the conversation lock. The store replaces this
            // placeholder with the text and provenance derived from the raw result while holding that lock.
            const prepared = await prepareAiChatTurn({
              assistantChat: true,
              signedInSession: true,
              writerOrigin: ctx.actor.kind === "user" ? { kind: "person", id: ctx.actor.user.id } : undefined,
              turnTrigger: ctx.actor.kind === "user" ? { kind: "person", id: ctx.actor.user.id } : undefined,
              conversationId: conversation.id,
              chatId: conversation.shortId,
              input: "Choice",
              userMessage: { role: "user", content: [{ type: "text", text: "Choice" }] },
              actor: ctx.actor,
              locale: previous?.kind !== "compact" ? (previous?.locale ?? getLocale(c)) : getLocale(c),
              theme: readThemeFromCookieHeader(c.req.header("cookie")),
              timeZone: getTimeZone(c),
              modelPolicy: ctx.modelPolicy,
              project: project ?? undefined,
              expectedProjectId: conversation.projectId,
              toolSource: { kind: "default", appTools: true },
              toolApprovalContext: ctx.toolApprovalContext,
            });
            const catalog = buildAiCapabilityCatalog(await discoverableAppEntries(appAccessAuthority(c), await listCapabilities()));
            const result = await aiConversations.submitChatTurn({ ...prepared, choice: { ...target, turnId: source.id, catalog } });
            // Admission is durable. The normal sweep recovers a failed wake-up without accepting the choice twice.
            await enqueueExistingAiTurn({ conversationId: conversation.id, turnId: result.turn.id }).catch(() => undefined);
            return respond(
              c,
              ok({
                turn: publicTurn(result.turn, conversation.shortId),
                message: projectPublicAiStoredMessages(
                  [result.message],
                  conversation.shortId,
                  new Map([
                    [result.turn.id, result.turn.shortId],
                    [source.id, source.shortId],
                  ]),
                )[0]!,
              }),
              201,
            );
          },
        }),
      )
      .get("/status", async (c) => {
        const [status, enabled] = await Promise.all([
          assistantAiSettingsState(c.get("accessSubject")),
          coreSettings.get<boolean>("ai.openai_api_enabled"),
        ]);
        return respond(c, ok({ ...status, openaiApi: { enabled } }));
      })
      .get("/quotas", async (c) => {
        c.header("Cache-Control", "no-store");
        return c.json(await getAiChatQuotas(c.get("accessSubject")));
      })
      .get("/models", async (c) => {
        return respond(c, ok(await peopleAiModels(c.get("accessSubject"))));
      })
      .get("/prefs", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const userId = aiPrefsUserId(ctx.actor);
        if (!userId) return respond(c, fail(err.forbidden("AI preferences require a user context.")));
        return respond(c, ok(await aiUserPrefs.get(userId)));
      })
      .put("/prefs", v("json", AiUserPrefsInputSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const userId = aiPrefsUserId(ctx.actor);
        if (!userId) return respond(c, fail(err.forbidden("AI preferences require a user context.")));
        return respond(c, ok(await aiUserPrefs.update(userId, c.req.valid("json"))));
      })
      .get(
        "/memories",
        describeRoute({
          tags: ["AI"],
          summary: "List or search personal memories",
          description:
            "The current user's memories, pinned first and then newest first, or by relevance when `q` is set. `limit` sets the page size (default 20, maximum 50). `offset` skips that many entries of the ordered results as they are at the time of each request: a memory that is added, changed or removed between two requests shifts the later pages, so restart at `offset=0` after such a change.",
          ...requiresAuth,
        }),
        v("query", MemoryListQuerySchema),
        async (c) => {
          const ctx = await resolveContext(c);
          if (ctx instanceof Response) return ctx;
          const userId = aiPrefsUserId(ctx.actor);
          if (!userId) return respond(c, fail(err.forbidden("AI memories require a user context.")));
          const query = c.req.valid("query");
          return respond(
            c,
            ok(await publicMemories(userId, await aiMemories.list({ userId, query: query.q, limit: query.limit, offset: query.offset }))),
          );
        },
      )
      .get(
        "/memory-learning-runs",
        describeRoute({
          tags: ["AI"],
          summary: "List personalization learning runs",
          description:
            "The current user's learning runs, newest first. Page with `before` (the `nextCursor` of the page before): new runs never shift those pages. `page` counts from the newest run, so a new run moves every later page by one entry. Give one of the two; both answer 400.",
          ...requiresAuth,
          responses: {
            200: jsonResponse(MemoryLearningRunPageSchema, "One page of learning runs"),
            400: jsonResponse(ErrorResponseSchema, "Both `before` and `page`, or an invalid value"),
            401: jsonResponse(ErrorResponseSchema, "Authentication required"),
            403: jsonResponse(ErrorResponseSchema, "No user context"),
          },
        }),
        v("query", MemoryLearningRunsQuerySchema),
        async (c) => {
          const ctx = await resolveContext(c);
          if (ctx instanceof Response) return ctx;
          const userId = aiPrefsUserId(ctx.actor);
          if (!userId) return respond(c, fail(err.forbidden("AI personalization activity requires a user context.")));
          return respond(c, ok(await aiMemoryLearningRuns.list({ userId, ...c.req.valid("query") })));
        },
      )
      .post("/memories", v("json", MemoryCreateSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const userId = aiPrefsUserId(ctx.actor);
        if (!userId) return respond(c, fail(err.forbidden("AI memories require a user context.")));
        const body = c.req.valid("json");
        return respond(
          c,
          ok(await publicMemory(userId, await aiMemories.create({ userId, ...body, priority: body.priority ?? "pinned", source: "user" }))),
        );
      })
      .patch("/memories/:memoryId", v("json", MemoryUpdateSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const userId = aiPrefsUserId(ctx.actor);
        if (!userId) return respond(c, fail(err.forbidden("AI memories require a user context.")));
        const memoryId = MemoryIdSchema.safeParse(c.req.param("memoryId"));
        if (!memoryId.success) return respond(c, fail(err.badInput("Invalid memory id.")));
        const memory = await aiMemories.updateByShortId(userId, memoryId.data, { ...c.req.valid("json"), source: "user" });
        return memory ? respond(c, ok(await publicMemory(userId, memory))) : respond(c, fail(err.notFound("Memory")));
      })
      .delete("/memories/:memoryId", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const userId = aiPrefsUserId(ctx.actor);
        if (!userId) return respond(c, fail(err.forbidden("AI memories require a user context.")));
        const memoryId = MemoryIdSchema.safeParse(c.req.param("memoryId"));
        if (!memoryId.success) return respond(c, fail(err.badInput("Invalid memory id.")));
        return (await aiMemories.deleteByShortId(userId, memoryId.data))
          ? respond(c, ok({ deleted: true }))
          : respond(c, fail(err.notFound("Memory")));
      })
      .get("/prefs/system-prompt", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const user = aiActorUser(ctx.actor);
        if (!user) return respond(c, fail(err.forbidden("AI preferences require a user context.")));

        const clientKind = c.req.query("clientKind");
        const parsedClient =
          clientKind === undefined
            ? undefined
            : AiLocalClientSchema.safeParse({
                kind: clientKind,
                name: c.req.query("clientName"),
                cwd: c.req.query("cwd"),
                os: c.req.query("os"),
                shell: c.req.query("shell"),
                localTools: c.req.query("localTools"),
              });
        if (parsedClient && !parsedClient.success)
          return respond(c, fail(err.badInput(`Invalid local client: ${parsedClient.error.issues[0]?.message}`)));
        const client = parsedClient?.success ? parsedClient.data : undefined;
        const prefs = await aiUserPrefs.get(user.id);
        const memoryEnabled = Boolean(prefs?.memoryEnabled);
        const memory = memoryEnabled ? await aiMemories.selectHot(user.id, "") : null;
        const state = await readAiSettingsState();
        let previewProfile: ReturnType<typeof selectAiModelProfile> | null = null;
        if (state.ok && state.enabled) {
          try {
            previewProfile = selectAiModelProfile(state, ctx.modelPolicy, prefs.selection ?? undefined);
          } catch {
            /* The prompt preview remains available without a usable model. */
          }
        }
        const toolsSupported = Boolean(previewProfile?.capabilities.includes("tools"));
        const availableSkills = toolsSupported
          ? (await aiSkills.list(resourceContext(c), { authority: appAccessAuthority(c) })).filter((skill) => skill.enabled)
          : [];
        const skillCatalog = selectAiSkillCatalog(
          availableSkills.filter((skill) => !skill.manualOnly).map(({ name, description }) => ({ name, description })),
          previewProfile?.contextWindow ?? 0,
          "",
        );
        const tools = toolsSupported
          ? [
              ...(await createConfiguredDefaultCloudAiTools({
                accessSubject: c.get("accessSubject"),
                allowedDataBoundaries: ctx.modelPolicy.allowedDataBoundaries,
              })),
              ...(client?.localTools === "ask" ? [createCloudAiLocalBashTool(), ...createCloudAiLocalTools()] : []),
              ...(memoryEnabled ? [createCloudAiMemoryTool()] : []),
              ...(availableSkills.length ? [createCloudAiLoadSkillTool(resourceContext(c), appAccessAuthority(c))] : []),
              ...(skillCatalog.omitted > 0 ? [createCloudAiSearchSkillsTool(resourceContext(c), [], appAccessAuthority(c))] : []),
            ]
          : [];
        const memoryToolEnabled = tools.some((tool) => tool.def.name === "memory");
        const timeZone = String((await coreSettings.get<string>("app.timezone")) || "").trim() || "UTC";
        const promptLocale = getLocale(c);
        const prompt = composeAiSystemPrompt({
          globalInstructions: state.globalInstructions,
          localClient: client
            ? { client, cloudUrl: (await coreSettings.get<string>("app.url")) || "", instructions: state.localClientInstructions }
            : undefined,
          user,
          memoryEnabled,
          memoryToolEnabled,
          toolDiscoveryEnabled: toolsSupported,
          appToolsEnabled: toolsSupported,
          toolHints: aiToolPromptHints(tools),
          skills: skillCatalog.skills,
          omittedSkillCount: skillCatalog.omitted,
          memory: memory?.text,
          about: prefs.about,
          timeZone,
          locale: promptLocale,
          skillCreatorAvailable: availableSkills.some((skill) => skill.name === "skill-creator" && !skill.manualOnly),
        });
        return respond(c, ok({ prompt, renderedAt: new Date().toISOString() }));
      })
      .get(
        "/resources/recent",
        describeRoute({
          tags: ["AI"],
          summary: "List recently sent resources",
          description: "Up to eight recently sent refs, with current reader-authorized metadata. Unreadable resources are omitted.",
          ...requiresAuth,
          responses: {
            200: jsonResponse(
              z.object({ resources: z.array(AiRecentResourceSchema).max(RECENT_SENT_REF_LIMIT) }),
              "Current recent resources",
            ),
            401: jsonResponse(ErrorResponseSchema, "Authentication required"),
            403: jsonResponse(ErrorResponseSchema, "AI context unavailable"),
          },
        }),
        // Titles come from app readers, so a scoped token needs the read scope the capability routes ask for.
        auth.requireOAuthScope("read", "admin"),
        async (c) => {
          c.header("Cache-Control", "no-store");
          const ctx = await resolveContext(c);
          if (ctx instanceof Response) return ctx;
          setRequestTimeout(c, Math.ceil(CAPABILITY_DISCOVERY_TIMEOUT_MS / 1000) + REQUEST_IDLE_TIMEOUT_SECONDS);
          try {
            const resources = await listAiRecentResources({
              ownerUserId: ctx.ownerUserId,
              authority: auth.getAuthority(c),
              locale: getLocale(c),
              signal: c.req.raw.signal,
            });
            return respond(c, ok({ resources }));
          } finally {
            setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
          }
        },
      )
      .get("/resources", v("query", UserResourcesQuerySchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const query = c.req.valid("query");
        return respond(
          c,
          ok(
            await aiConversations.listUserConversationResources({
              ownerUserId: ctx.ownerUserId,
              search: query.q,
              before: query.cursor,
              limit: query.limit,
            }),
          ),
        );
      })
      .get("/conversations", v("query", ConversationListQuerySchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const query = c.req.valid("query");
        const project = query.projectId ? await aiProjects.getByShortId(query.projectId, resourceContext(c), "read") : null;
        if (query.projectId && !project) return respond(c, fail(err.notFound("Project")));
        return respond(
          c,
          ok(
            await publicConversations(
              await aiConversations.listConversations({
                ownerUserId: ctx.ownerUserId,
                search: query.q,
                place: query.place,
                archived: query.archived,
                done: query.done,
                status: query.status,
                projectId: project?.id,
                unassigned: query.unassigned,
                limit: query.limit,
              }),
              resourceContext(c),
            ),
          ),
        );
      })
      .get("/conversations/page", v("query", ConversationPageQuerySchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const query = c.req.valid("query");
        const project = query.projectId ? await aiProjects.getByShortId(query.projectId, resourceContext(c), "read") : null;
        if (query.projectId && !project) return respond(c, fail(err.notFound("Project")));
        const page = await aiConversations.listConversationsPage({
          ownerUserId: ctx.ownerUserId,
          search: query.q,
          place: query.place,
          archived: query.archived,
          done: query.done,
          status: query.status,
          projectId: project?.id,
          unassigned: query.unassigned,
          page: query.page ?? 1,
          perPage: query.perPage ?? 20,
        });
        return respond(c, ok({ ...page, items: await publicConversations(page.items, resourceContext(c)) }));
      })
      .get("/conversations/counts", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        return respond(c, ok(await aiConversations.getConversationCounts({ ownerUserId: ctx.ownerUserId })));
      })
      .post("/conversations", v("json", AiCreateConversationInputSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const body = c.req.valid("json");
        if (body.place) {
          const place = await loadPlaceAssistant(c, body.place);
          if (place.state === "consent_required") return respond(c, fail(err.forbidden("Allow Assistant to see the current place first.")));
          if (place.state !== "available") return respond(c, fail(err.notFound("Place")));
          try {
            const conversation = await aiConversations.createPlaceConversation({
              requestId: body.requestId,
              ownerUserId: ctx.ownerUserId,
              place: { ref: body.place, title: place.title },
              draft: body.draft!.content,
            });
            const project = conversation.projectId ? await aiProjects.get(conversation.projectId, resourceContext(c), "read") : null;
            if (conversation.projectId && !project) return respond(c, fail(err.notFound("Project")));
            return respond(c, ok(publicConversation(conversation, project?.shortId ?? null)), 201);
          } catch (error) {
            if (error instanceof AiConversationCreationError) {
              return respond(c, fail(error.reason === "conflict" ? err.conflict(error.message) : err.notFound("Conversation")));
            }
            throw error;
          }
        }
        const project = body.projectId ? await aiProjects.getByShortId(body.projectId, resourceContext(c), "read") : null;
        if (body.projectId && !project) return respond(c, fail(err.notFound("Project")));
        const draft = await prepareLaunchDraft(body, resourceContext(c), appAccessAuthority(c));
        if (!draft.ok) return respond(c, draft);
        const requestedCapabilityTools = (body.preloadTools ?? []).filter(
          (requested): requested is { appId: string; kind: "query" | "action"; id: string } => "appId" in requested,
        );
        let catalog: ReturnType<typeof buildAiCapabilityCatalog> = [];
        if (requestedCapabilityTools.length) {
          try {
            catalog = buildAiCapabilityCatalog(await discoverableAppEntries(appAccessAuthority(c), await listCapabilities()));
          } catch {
            return respond(c, fail(err.internal("The live capability catalog is unavailable.")));
          }
        }
        const builtInNames = new Set(
          (
            await createConfiguredDefaultCloudAiTools({
              accessSubject: c.get("accessSubject"),
              allowedDataBoundaries: ctx.modelPolicy.allowedDataBoundaries,
            })
          ).map((tool) => tool.def.name),
        );
        const preloadTools = (body.preloadTools ?? []).map((requested) => {
          if ("name" in requested) return builtInNames.has(requested.name) ? requested.name : null;
          return (
            catalog.find(
              (candidate) =>
                candidate.appId === requested.appId && candidate.kind === requested.kind && candidate.operation.localId === requested.id,
            )?.name ?? null
          );
        });
        const unavailable = preloadTools.findIndex((name) => !name);
        if (unavailable >= 0) {
          const requested = body.preloadTools![unavailable]!;
          const label = "name" in requested ? requested.name : `${requested.appId}.${requested.id}`;
          return respond(c, fail(err.badInput(`Tool is unavailable: ${label}`)));
        }
        if (body.allowedTools && preloadTools.some((name) => !body.allowedTools!.includes(name!))) {
          return respond(c, fail(err.badInput("Preloaded tools must be included in allowedTools.")));
        }
        try {
          const conversation = await aiConversations.createConversation({
            requestId: body.requestId,
            ownerUserId: ctx.ownerUserId,
            title: body.title,
            // An untitled chat, such as one from `cld assistant chats create`, is named in the caller's language.
            defaultTitle: aiChatMessages(getLocale(c)).newChat,
            projectId: project?.id,
            draft: draft.data.content,
            preloadTools: preloadTools.map((name) => name!),
            allowedTools: body.allowedTools,
            launchedByAppId: body.launchedByAppId,
          });
          // A replay may return a conversation assigned to a Project since creation.
          const currentProject = conversation.projectId ? await aiProjects.get(conversation.projectId, resourceContext(c), "read") : null;
          if (conversation.projectId && !currentProject) return respond(c, fail(err.notFound("Project")));
          return respond(c, ok(publicConversation(conversation, currentProject?.shortId ?? null)), 201);
        } catch (error) {
          if (error instanceof AiConversationCreationError) {
            return respond(
              c,
              fail(
                error.reason === "conflict"
                  ? err.conflict(error.message)
                  : err.notFound(error.reason === "project_unavailable" ? "Project" : "Conversation"),
              ),
            );
          }
          throw error;
        }
      })
      .get("/conversations/:conversationId", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        return respond(
          c,
          ok(
            await conversationDetail(
              conversation,
              resourceContext(c),
              {
                userId: ctx.ownerUserId,
                authority: appAccessAuthority(c),
                locale: getLocale(c),
              },
              pageReader(c),
            ),
          ),
        );
      })
      .get(
        "/conversations/:conversationId/submission/:draftRevision",
        v("param", z.object({ conversationId: z.string().regex(AI_SHORT_ID_PATTERN), draftRevision: z.coerce.number().int().min(0) })),
        async (c) => {
          const ctx = await resolveContext(c);
          if (ctx instanceof Response) return ctx;
          const conversation = await loadConversation(c, ctx);
          if (!conversation) return notFound(c);
          if (conversation.projectId && !(await aiProjects.get(conversation.projectId, resourceContext(c), "read"))) return notFound(c);
          const submission = await aiConversations.getDraftSubmission({
            conversationId: conversation.id,
            ownerUserId: ctx.ownerUserId,
            revision: c.req.valid("param").draftRevision,
          });
          // Null is deliberately not a claim that the request was rejected.
          return respond(c, ok({ submission }));
        },
      )
      .get("/conversations/:conversationId/messages", v("query", MessagesPageQuerySchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const query = c.req.valid("query");
        const page = await aiConversations.listMessagesPage({
          conversationId: conversation.id,
          beforeSeq: query.before,
          limit: query.limit ?? 50,
        });
        return respond(
          c,
          ok({
            ...page,
            messages: aiMessagesForPage(
              await publicAiStoredMessages(page.messages, conversation, ctx.actor.kind === "user" ? ctx.actor.user.id : null, {
                userId: ctx.ownerUserId,
                authority: appAccessAuthority(c),
                locale: getLocale(c),
              }),
              pageReader(c),
            ),
          }),
        );
      })
      .get("/conversations/:conversationId/messages/search", v("query", MessagesSearchQuerySchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const query = c.req.valid("query");
        const page = await aiConversations.searchConversationMessages({
          conversationId: conversation.id,
          query: query.q,
          beforeSeq: query.before,
          limit: query.limit ?? 50,
        });
        return respond(
          c,
          ok({
            ...page,
            messages: aiMessagesForPage(
              await publicAiStoredMessages(page.messages, conversation, undefined, {
                userId: ctx.ownerUserId,
                authority: appAccessAuthority(c),
                locale: getLocale(c),
              }),
              pageReader(c),
            ),
          }),
        );
      })
      .delete("/conversations/:conversationId/messages/:messageId/suggested-next-message", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation || ctx.actor.kind !== "user") return notFound(c);
        return (await dismissAiNextMessage({
          conversationId: conversation.id,
          messageShortId: c.req.param("messageId") ?? "",
          userId: ctx.actor.user.id,
        }))
          ? respond(c, ok({ dismissed: true }))
          : notFound(c);
      })
      .put("/conversations/:conversationId/messages/:messageId/feedback", v("json", AiMessageFeedbackInputSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const messageId = c.req.param("messageId") ?? "";
        if (!messageId) return respond(c, fail(err.badInput("Invalid message id.")));
        const input = c.req.valid("json");
        const feedback = await aiConversations.setMessageFeedback({
          conversationId: conversation.id,
          messageShortId: messageId,
          feedback: {
            rating: input.rating,
            reasons: input.reasons,
            comment: input.comment ?? null,
          },
        });
        return feedback ? respond(c, ok({ feedback })) : respond(c, fail(err.notFound("Assistant message")));
      })
      .delete("/conversations/:conversationId/messages/:messageId/feedback", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const messageId = c.req.param("messageId") ?? "";
        if (!messageId) return respond(c, fail(err.badInput("Invalid message id.")));
        return (await aiConversations.clearMessageFeedback({
          conversationId: conversation.id,
          messageShortId: messageId,
        }))
          ? respond(c, ok({ deleted: true }))
          : respond(c, fail(err.notFound("Assistant message")));
      })
      .get("/conversations/:conversationId/resources", v("query", ConversationResourcesQuerySchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        return respond(
          c,
          ok(
            await aiConversations.listConversationResources({
              conversationId: conversation.id,
              search: c.req.valid("query").q,
              before: c.req.valid("query").cursor,
              limit: c.req.valid("query").limit,
            }),
          ),
        );
      })
      .get("/conversations/:conversationId/sources", v("query", ConversationSourcesQuerySchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const query = c.req.valid("query");
        return respond(
          c,
          ok(
            await aiConversations.listConversationSources({
              conversationId: conversation.id,
              search: query.q,
              before: query.cursor,
              limit: query.limit,
              kinds: query.kind,
              observed: query.observed === "true",
            }),
          ),
        );
      })
      .get("/conversations/:conversationId/timeline", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        return respond(c, ok(await aiConversations.listConversationTimeline({ conversationId: conversation.id })));
      })
      .patch("/conversations/:conversationId", v("json", ConversationMetadataInputSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const body = c.req.valid("json");
        const updated = await aiConversations.updateConversationMetadata({
          conversationId: conversation.id,
          ownerUserId: ctx.ownerUserId,
          title: body.title,
          description: body.description,
          pinned: body.pinned,
        });
        if (!updated) return notFound(c);
        return respond(c, ok(await publicConversationFor(updated, resourceContext(c))));
      })
      .put("/conversations/:conversationId/project", v("json", ConversationProjectInputSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const body = c.req.valid("json");
        const project = body.projectId ? await aiProjects.getByShortId(body.projectId, resourceContext(c), "read") : null;
        if (body.projectId && !project) return respond(c, fail(err.notFound("Project")));
        const result = await aiConversations.setConversationProject({
          conversationId: conversation.id,
          ownerUserId: ctx.ownerUserId,
          projectId: project?.id ?? null,
          onlyUnassigned: body.onlyUnassigned,
        });
        if (!result.ok) {
          if (result.reason === "already_assigned") return respond(c, fail(err.conflict("This chat already belongs to a Project.")));
          if (result.reason === "active_turn") {
            return respond(c, fail(err.conflict("Wait for the active turn before changing the Project.")));
          }
          return notFound(c);
        }
        return respond(c, ok(await publicConversationFor(result.conversation, resourceContext(c))));
      })
      .post("/conversations/:conversationId/pin", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const updated = await aiConversations.setConversationPinned({
          conversationId: conversation.id,
          ownerUserId: ctx.ownerUserId,
          pinned: true,
        });
        return updated ? respond(c, ok(await publicConversationFor(updated, resourceContext(c)))) : notFound(c);
      })
      .delete("/conversations/:conversationId/pin", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const updated = await aiConversations.setConversationPinned({
          conversationId: conversation.id,
          ownerUserId: ctx.ownerUserId,
          pinned: false,
        });
        return updated ? respond(c, ok(await publicConversationFor(updated, resourceContext(c)))) : notFound(c);
      })
      .put("/conversations/:conversationId/done", v("json", z.object({ done: z.boolean().nullable() })), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const result = await aiConversations.setConversationDone({
          conversationId: conversation.id,
          ownerUserId: ctx.ownerUserId,
          done: c.req.valid("json").done,
        });
        if (!result.ok)
          return result.reason === "active_turn"
            ? respond(c, fail(err.conflict("Stop the current response before marking this chat done.")))
            : notFound(c);
        return respond(c, ok(await publicConversationFor(result.conversation, resourceContext(c))));
      })
      .post(
        "/conversations/:conversationId/archive",
        describeRoute({
          tags: ["AI"],
          summary: "Archive a chat",
          description: "Discards pending and failed queued messages. Restoring does not recover those messages.",
          ...requiresAuth,
          responses: {
            200: jsonResponse(
              z.object({
                ok: z.literal(true),
                discardedQueuedMessages: z
                  .number()
                  .int()
                  .nonnegative()
                  .describe("Number of queued messages discarded by this archive operation."),
              }),
              "Chat archived",
            ),
            401: jsonResponse(ErrorResponseSchema, "Authentication required"),
            404: jsonResponse(ErrorResponseSchema, "Chat not found"),
            409: jsonResponse(ErrorResponseSchema, "Stop the active turn or answer its decision before archiving"),
          },
        }),
        async (c) => {
          const ctx = await resolveContext(c);
          if (ctx instanceof Response) return ctx;
          const conversation = await loadConversation(c, ctx);
          if (!conversation) return notFound(c);
          const active = await aiConversations.getActiveTurn({ conversationId: conversation.id });
          const archived =
            !active &&
            (await aiConversations.archiveConversation({
              conversationId: conversation.id,
              ownerUserId: ctx.ownerUserId,
            }));
          if (!archived) {
            const blocker = active ?? (await aiConversations.getActiveTurn({ conversationId: conversation.id }));
            if (!blocker) return notFound(c);
            // The transaction may have met a turn promoted after the first read. Give the same conflict in that race.
            return respond(
              c,
              fail(
                err.conflict(
                  blocker.turn.status === "waiting_for_action"
                    ? "This chat waits for a decision. Answer or stop it, then archive the chat."
                    : "Stop the current response before archiving this chat.",
                ),
              ),
            );
          }
          return respond(c, ok({ ok: true, discardedQueuedMessages: archived.discardedQueuedMessages }));
        },
      )
      .post("/conversations/:conversationId/restore", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx, true);
        if (!conversation) return notFound(c);
        try {
          const restored = await aiConversations.restoreConversation({
            conversationId: conversation.id,
            ownerUserId: ctx.ownerUserId,
          });
          return restored ? respond(c, ok(await publicConversationFor(restored, resourceContext(c)))) : notFound(c);
        } catch (error) {
          if (error instanceof AiConversationRestoreConflict) return respond(c, fail(err.conflict(error.message)));
          throw error;
        }
      })
      .post("/conversations/:conversationId/viewed", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const viewed = await aiConversations.markConversationViewed({
          conversationId: conversation.id,
          ownerUserId: ctx.ownerUserId,
        });
        return viewed ? respond(c, ok({ ok: true })) : notFound(c);
      })
      .get("/conversations/:conversationId/queue", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        return conversation
          ? respond(
              c,
              ok(
                await listQueuedMessages(conversation.id, {
                  userId: ctx.actor.kind === "user" ? ctx.actor.user.id : null,
                  authority: appAccessAuthority(c),
                  locale: getLocale(c),
                }),
              ),
            )
          : notFound(c);
      })
      .patch(
        "/conversations/:conversationId/queue/:messageId",
        v("json", z.object({ text: z.string().trim().min(1).max(20000) }).strict()),
        async (c) => {
          const ctx = await resolveContext(c);
          if (ctx instanceof Response) return ctx;
          const conversation = await loadConversation(c, ctx);
          if (!conversation || !z.uuid().safeParse(c.req.param("messageId")).success) return notFound(c);
          if (ctx.actor.kind !== "user") return respond(c, fail(err.forbidden("Only the author may edit a queued message.")));
          try {
            const edited = await editQueuedMessage(conversation.id, c.req.param("messageId") ?? "", c.req.valid("json").text, {
              signedInSession: ctx.signedInSession,
              author: ctx.actor,
            });
            if (edited === "forbidden") return respond(c, fail(err.forbidden(AI_TURN_WRITE_FORBIDDEN)));
            return edited === "edited" ? respond(c, ok({ ok: true })) : notFound(c);
          } catch (error) {
            if (error instanceof AiQueuedMessageTooLarge) return respond(c, fail(err.badInput(error.message)));
            throw error;
          }
        },
      )
      .delete("/conversations/:conversationId/queue/:messageId", v("query", AiRemoveQueuedMessageQuerySchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation || !z.uuid().safeParse(c.req.param("messageId")).success) return notFound(c);
        const { draftRevision } = c.req.valid("query");
        const id = c.req.param("messageId") ?? "";
        let draft: AiConversation["draft"] | null = null;
        try {
          if (draftRevision === undefined) {
            if (!(await updateQueuedMessage(conversation.id, id, "cancel"))) return notFound(c);
          } else {
            const replaced = { ownerUserId: ctx.ownerUserId, expectedRevision: Number(draftRevision) };
            draft = await moveQueuedMessageIntoDraft(conversation.id, id, replaced);
            if (!draft) return notFound(c);
          }
        } catch (error) {
          if (error instanceof AiDraftFileChanged) return draftFileChanged(c, error);
          if (error instanceof AiMessageQueueConflict && error.code === "draft_changed")
            return respond(c, fail({ ...err.conflict(refusalText(c).draftChanged), code: error.code }));
          throw error;
        }
        wakeAiMessageQueue(conversation.id);
        return respond(c, ok({ ok: true, draft }));
      })
      .post("/conversations/:conversationId/queue/:messageId/retry", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation || !z.uuid().safeParse(c.req.param("messageId")).success) return notFound(c);
        if (!(await mayChangeQueuedMessage(conversation.id, c.req.param("messageId") ?? "", ctx.actor)))
          return respond(c, fail(err.forbidden(AI_TURN_WRITE_FORBIDDEN)));
        if (!(await updateQueuedMessage(conversation.id, c.req.param("messageId") ?? "", "retry"))) return notFound(c);
        wakeAiMessageQueue(conversation.id);
        return respond(c, ok({ ok: true }));
      })
      .post("/conversations/:conversationId/queue/:messageId/send-now", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        const id = c.req.param("messageId") ?? "";
        if (!conversation || !z.uuid().safeParse(id).success) return notFound(c);
        if (!(await mayChangeQueuedMessage(conversation.id, id, ctx.actor)))
          return respond(c, fail(err.forbidden(AI_TURN_WRITE_FORBIDDEN)));
        try {
          const receipt = await sendQueuedAiChatMessageNow(conversation.id, id);
          return receipt ? respond(c, ok(receipt)) : notFound(c);
        } catch (error) {
          if (error instanceof AiMessageQueueConflict) return respond(c, fail(err.conflict(error.message)));
          return toAiErrorResponse(c, error);
        }
      })
      .get("/conversations/:conversationId/queue/:messageId/send-now", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        const id = c.req.param("messageId") ?? "";
        if (!conversation || !z.uuid().safeParse(id).success) return notFound(c);
        const receipt = await queuedMessageReceipt(conversation.id, id);
        return receipt ? respond(c, ok(receipt)) : notFound(c);
      })
      .put("/conversations/:conversationId/draft", v("json", AiSaveConversationDraftInputSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const body = c.req.valid("json");
        try {
          const saved = await aiConversations.saveDraft({
            conversationId: conversation.id,
            ownerUserId: ctx.ownerUserId,
            expectedRevision: body.expectedRevision,
            content: body.content,
          });
          if (!saved.ok) {
            return saved.reason === "conflict"
              ? respond(c, fail(err.conflict("The conversation draft changed in another session.")))
              : notFound(c);
          }
          return respond(c, ok(saved.draft));
        } catch (error) {
          if (error instanceof AiDraftFileChanged) return draftFileChanged(c, error);
          return respond(c, fail(err.badInput(error instanceof Error ? error.message : "Invalid conversation draft.")));
        }
      })
      .post("/conversations/:conversationId/turns", v("json", AiSubmitConversationDraftInputSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const body = c.req.valid("json");
        if (body.queueId && (await queuedMessageAccepted(conversation.id, body.queueId))) return respond(c, ok({ queued: true }));
        if (conversation.draft.revision !== body.draftRevision) {
          return respond(c, fail(err.conflict("The conversation draft changed in another session.")));
        }
        if (conversation.draft.content.length === 0) return respond(c, fail(err.badInput("The conversation draft is empty.")));
        const currentView =
          body.currentView && ctx.signedInSession && ctx.actor.kind === "user"
            ? await bindAiCurrentView(ctx.actor.user.id, body.currentView)
            : null;
        if (body.currentView && !currentView) return respond(c, fail(err.forbidden("Page sharing is unavailable.")));
        const resourceParts = conversation.draft.content.filter((part) => part.type === "resource");
        // Each quote must stand in a message of this chat; whose words they are comes from that message.
        let quotes: AiMessageQuote[];
        try {
          quotes = await resolveAiQuotes(conversation.id, aiDraftQuotes(conversation.draft.content), aiConversations);
        } catch (error) {
          if (error instanceof AiQuoteError)
            return respond(c, { ok: false, error: aiQuoteErrorText(error.reason, getLocale(c)), status: 400, code: error.message });
          throw error;
        }
        const turnContent = aiDraftTurnContent(conversation.draft.content, quotes);
        const { input, message } = aiInputToUserMessage(aiTurnInputToContent({ content: turnContent }));
        const project = conversation.projectId ? await aiProjects.snapshot(conversation.projectId, resourceContext(c)) : null;
        if (conversation.projectId && !project) return respond(c, fail(err.notFound("Project")));
        try {
          const submission = {
            assistantChat: true as const,
            writerOrigin: ctx.actor.kind === "user" ? { kind: "person" as const, id: ctx.actor.user.id } : undefined,
            turnTrigger: ctx.actor.kind === "user" ? { kind: "person" as const, id: ctx.actor.user.id } : undefined,
            ...(!ctx.signedInSession ? { sourceRestricted: true as const } : {}),
            ...(ctx.signedInSession ? { signedInSession: true as const } : {}),
            conversationId: conversation.id,
            chatId: conversation.shortId,
            input,
            userMessage: message,
            actor: ctx.actor,
            locale: getLocale(c),
            theme: readThemeFromCookieHeader(c.req.header("cookie")),
            timeZone: getTimeZone(c),
            model: body.model ?? project?.defaultModel ?? undefined,
            modelPolicy: ctx.modelPolicy,
            project: project ?? undefined,
            clientToolIds: body.clientToolIds,
            client: body.client,
            localContext: body.localContext,
            ...(currentView ? { currentView } : {}),
            toolSource: { kind: "default" as const, appTools: true },
            toolApprovalContext: ctx.toolApprovalContext,
            expectedDraftRevision: body.draftRevision,
            expectedProjectId: conversation.projectId,
            ...(quotes.length ? { quotes } : {}),
            resources: resourceParts.map((part) => ({ ref: part.ref, title: part.title, icon: part.icon, href: part.href })),
            expectedFiles: conversation.draft.content.flatMap((part) =>
              part.type === "file" ? [{ path: part.path, version: part.version }] : [],
            ),
          };
          if (body.queueId) {
            await enqueueChatMessage(body.queueId, await prepareAiChatTurn(submission), conversation.draft.content);
            wakeAiMessageQueue(conversation.id);
            return respond(c, ok({ queued: true }));
          }
          const result = await submitAiChatTurn(submission);
          rememberLastUsedModel(ctx.actor, body.model);
          return respond(
            c,
            ok({
              turn: publicTurn(result.turn, conversation.shortId),
              message: projectPublicAiStoredMessages(
                [result.message],
                conversation.shortId,
                new Map([[result.turn.id, result.turn.shortId]]),
              )[0]!,
            }),
            201,
          );
        } catch (error) {
          if (error instanceof AiMessageQueueConflict)
            return respond(c, fail({ ...err.conflict(error.message), ...(error.code ? { code: error.code } : {}) }));
          return toAiErrorResponse(c, error);
        }
      })
      .post("/conversations/:conversationId/turns/:turnId/steer", v("json", AiSteerInputSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const turn = await loadTurn(conversation, c.req.param("turnId"));
        if (!turn) return notFound(c);
        const body = c.req.valid("json");
        const result = await aiConversations.enqueueTurnSteer({
          conversationId: conversation.id,
          turnId: turn.id,
          clientRequestId: body.clientRequestId,
          text: body.message,
          signedInSession: ctx.signedInSession,
          actor: ctx.actor,
        });
        if (!result.ok) {
          if (result.reason === "not_found") return respond(c, fail(err.notFound("Turn")));
          if (result.reason === "forbidden") return respond(c, fail(err.forbidden(AI_TURN_WRITE_FORBIDDEN)));
          if (result.reason === "not_chat") return respond(c, fail(err.badInput("Compaction turns cannot be steered.")));
          return respond(c, fail(err.conflict("This turn is no longer active.")));
        }
        return respond(c, ok(result.steer), 201);
      })
      .post("/conversations/:conversationId/messages/:messageId/retry", v("json", AiMessageRetryInputSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation)
          return respond(c, fail({ ...err.notFound("Conversation"), message: aiChatMessages(getLocale(c)).streamNotFound }));
        const messageId = c.req.param("messageId") ?? "";

        const messages = await aiConversations.listMessages({ conversationId: conversation.id });
        const body = c.req.valid("json");
        const newestSeen = messages.find((m) => m.shortId === body.newestMessageId);
        const chatChanged = () => respond(c, fail({ ...err.conflict(refusalText(c).chatChanged), code: "chat_changed" }));
        // Before the retry ends a turn that waits. The store compares again under the lock, right before it deletes.
        const goneOn = (seen: AiStoredMessage) =>
          messages.some(
            (m) => m.seq > seen.seq && !m.meta?.chatDone && (m.message.role === "user" || m.loopId === null || m.loopId !== seen.loopId),
          );
        if (body.newestMessageId && (!newestSeen || goneOn(newestSeen))) return chatChanged();
        const target = messages.find((m) => m.shortId === messageId);
        if (!target || target.kind !== "message" || target.message.role !== "user") {
          return respond(c, fail(err.badInput(refusalText(c).messageGone)));
        }
        if (target.compactedAt) {
          return respond(c, fail(err.badInput(refusalText(c).messageGone)));
        }
        // A form's answer already ran its Action. Sent again as text, it could make the assistant repeat that.
        if (target.meta?.form) return respond(c, fail(err.conflict("A form is answered once. Send a new message instead.")));

        // The quotes of the message stay as the server checked them; edited text from the client never carries any.
        const quotes = target.meta?.quotes ?? [];
        const edited = body.content?.length ? aiTurnInputToContent({ content: body.content }) : null;
        const content = edited
          ? [
              ...(typeof edited === "string" ? [{ type: "text" as const, text: edited }] : edited),
              ...quotes.map((quote) => ({ type: "text" as const, text: aiQuoteModelText(quote) })),
            ]
          : target.message.content;
        const { input, message } = aiInputToUserMessage(content as never);
        // The bound counts the person's own words, as on send: attached items and the checked quotes' model text are
        // not words, the quotes count by their passage.
        const problem = aiDraftContentProblem([
          { type: "text", text: userVisibleTextFromMessage(message, quotes) },
          ...quotes.map((quote) => ({ type: "quote" as const, messageId: quote.messageId, text: quote.text })),
        ]);
        if (problem) return respond(c, fail(err.badInput(problem)));
        const instruction = retryInstruction(body.mode);
        const systemPrompt = instruction ?? undefined;
        const originalRunConfig = target.loopId
          ? await aiConversations.getTurnRunConfig({ conversationId: conversation.id, turnId: target.loopId })
          : null;
        const originalProject = originalRunConfig?.kind !== "compact" ? originalRunConfig?.project : undefined;
        const currentProject = originalProject?.id ? await aiProjects.getByShortId(originalProject.id, resourceContext(c)) : null;
        const texts = aiChatMessages(getLocale(c));
        if (originalProject && !currentProject)
          return respond(c, fail({ ...err.notFound("Project"), message: texts.turnErrorReason({ code: "not_allowed" }) }));

        try {
          const model = await selectAssistantAiModel(
            c.get("accessSubject"),
            body.model ?? originalProject?.defaultModel ?? undefined,
            ctx.modelPolicy,
          );
          const ready = await prepareConversationForMessageRetry(conversation.id, ctx.actor, newestSeen);
          if (ready === "changed") return chatChanged();
          if (ready === "busy") return respond(c, fail(err.conflict(texts.retryWhileAnswering)));
          const result = await submitAiChatTurn({
            assistantChat: true,
            // Editing makes the message the person's own (the store writes the person as its writer); retrying keeps
            // its writer. Either way the person's retry runs on their own allowance, without the Code's budget attribution.
            writerOrigin: !edited && originalRunConfig?.kind !== "compact" ? originalRunConfig?.writerOrigin : undefined,
            turnTrigger: ctx.actor.kind === "user" ? { kind: "person" as const, id: ctx.actor.user.id } : undefined,
            send: originalRunConfig?.kind !== "compact" ? originalRunConfig?.send : undefined,
            ...(!ctx.signedInSession || (originalRunConfig?.kind !== "compact" && originalRunConfig?.sourceRestricted)
              ? { sourceRestricted: true as const }
              : {}),
            ...(ctx.signedInSession ? { signedInSession: true as const } : {}),
            conversationId: conversation.id,
            chatId: conversation.shortId,
            input,
            userMessage: message,
            actor: ctx.actor,
            locale: getLocale(c),
            theme: readThemeFromCookieHeader(c.req.header("cookie")),
            timeZone: getTimeZone(c),
            model,
            modelPolicy: ctx.modelPolicy,
            systemPrompt,
            project: originalProject,
            toolSource: { kind: "default", appTools: true },
            toolApprovalContext: ctx.toolApprovalContext,
            truncateFromSeq: target.seq,
            newestSeenMessageId: newestSeen?.id,
            ...(quotes.length ? { quotes } : {}),
            fileSnapshot: originalRunConfig?.kind !== "compact" ? originalRunConfig?.files : undefined,
            retrySourceTurnId: target.loopId ?? undefined,
            ...(body.content?.length ? { retryEdited: true as const } : {}),
            // Local context and tools belong to the retrying client, not the original workspace.
            clientToolIds:
              body.clientToolIds ??
              (originalRunConfig?.kind !== "compact"
                ? originalRunConfig?.clientToolIds?.filter((id) => id !== "local_bash" && !AI_LOCAL_TOOL_NAMES.some((name) => name === id))
                : undefined),
            client: body.client,
            localContext: body.client
              ? {
                  instructions: body.localContext?.instructions ?? [],
                  skills: body.localContext?.skills ?? [],
                  selectedSkills: originalRunConfig?.kind !== "compact" ? (originalRunConfig?.localContext?.selectedSkills ?? []) : [],
                }
              : undefined,
          });
          rememberLastUsedModel(ctx.actor, body.model);
          return respond(
            c,
            ok({
              turn: publicTurn(result.turn, conversation.shortId),
              message: projectPublicAiStoredMessages(
                [result.message],
                conversation.shortId,
                new Map([[result.turn.id, result.turn.shortId]]),
              )[0]!,
            }),
            201,
          );
        } catch (error) {
          if (error instanceof AiMessageQueueConflict) {
            if (error.code === "chat_changed") return chatChanged();
            // The chat shows this where the person pressed "Try again".
            const text =
              error.code === "queue_waiting"
                ? refusalText(c).queueWaiting
                : error.code === "queue_held"
                  ? refusalText(c).queueHeld
                  : texts.streamNotFound;
            return respond(c, fail({ ...err.conflict(text), ...(error.code ? { code: error.code } : {}) }));
          }
          // Another window started an answer in the meantime.
          if (error instanceof Error && error.message.includes("idx_ai_turns_one_active"))
            return respond(c, fail(err.conflict(texts.retryWhileAnswering)));
          return toAiErrorResponse(c, retryFailure(c, error));
        }
      })
      .post("/conversations/:conversationId/messages/:messageId/fork", v("json", AiMessageForkInputSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const messageId = c.req.param("messageId") ?? "";

        const messages = await aiConversations.listMessages({ conversationId: conversation.id });
        const target = messages.find((m) => m.shortId === messageId);
        if (!target) return respond(c, fail(err.notFound("Message")));
        if (target.compactedAt) {
          return respond(c, fail(err.badInput("This message was compacted out of the model context and cannot be forked.")));
        }

        const body = c.req.valid("json");
        if (conversation.projectId && !(await aiProjects.get(conversation.projectId, resourceContext(c), "read"))) {
          return respond(c, fail(err.notFound("Project")));
        }
        const forked = await aiConversations.forkConversation({
          sourceConversationId: conversation.id,
          throughSeq: target.seq,
          ownerUserId: ctx.ownerUserId,
          title: body.title ?? conversation.title,
        });
        return respond(
          c,
          ok(
            await conversationDetail(
              forked,
              resourceContext(c),
              {
                userId: ctx.ownerUserId,
                authority: appAccessAuthority(c),
                locale: getLocale(c),
              },
              pageReader(c),
            ),
          ),
        );
      })
      .get("/conversations/:conversationId/enrichment", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const [status, runs] = await Promise.all([
          aiConversations.getEnrichmentStatus({ conversationId: conversation.id }),
          aiConversations.listEnrichmentRuns({ conversationId: conversation.id }),
        ]);
        return respond(c, ok({ status, runs: runs.map((run) => publicEnrichmentRun(run, conversation.shortId)) }));
      })
      .post("/conversations/:conversationId/reindex", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        await aiMaintenanceJobs.submitConversationReindex(conversation.id);
        return respond(c, ok({ queued: true }), 201);
      })
      .post("/conversations/:conversationId/compact", v("json", AiCompactionInputSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const body = c.req.valid("json");
        try {
          const result = await submitAiCompaction({
            conversationId: conversation.id,
            actor: ctx.actor,
            model: body.model,
            modelPolicy: ctx.modelPolicy,
          });
          return respond(c, ok({ turn: publicTurn(result.turn, conversation.shortId) }), 201);
        } catch (error) {
          return toAiErrorResponse(c, error);
        }
      })
      .post("/conversations/:conversationId/turns/:turnId/abort", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const turn = await loadTurn(conversation, c.req.param("turnId"));
        if (!turn) return notFound(c);
        await abortAiTurn({ conversationId: conversation.id, turnId: turn.id, actor: ctx.actor });
        return respond(c, ok({ ok: true }));
      })
      .post("/conversations/:conversationId/turns/:turnId/calls/:callId/check", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        // The check runs with the person's session authority, so a scoped token or another client cannot borrow it.
        if (ctx.actor.kind !== "user" || !ctx.signedInSession)
          return respond(c, fail(err.forbidden("Action outcome checks require a signed-in session.")));
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const turn = await loadTurn(conversation, c.req.param("turnId"));
        const callId = c.req.param("callId");
        if (!turn || !callId) return notFound(c);
        // The stored outcome becomes part of the turn, so the same writer rule as for tool results applies.
        if (
          !mayWriteIntoAiTurn(
            ctx.actor,
            (await aiConversations.getTurnRunConfig({ conversationId: conversation.id, turnId: turn.id }))?.actor,
          )
        )
          return respond(c, fail(err.forbidden(AI_TURN_WRITE_FORBIDDEN)));
        const target = { conversationId: conversation.id, turnId: turn.id, callId };
        // The app's Query may take its whole budget; the request must outlast it.
        setRequestTimeout(c, Math.ceil(capabilityTimeoutMs("query") / 1000) + REQUEST_IDLE_TIMEOUT_SECONDS);
        try {
          const messages = await aiConversations.listTurnMessages({
            conversationId: conversation.id,
            loopId: turn.id,
            includeCompacted: true,
          });
          const message = messages.find(
            ({ message }) =>
              message.role === "assistant" && message.content.some((block) => block.type === "tool_call" && block.id === callId),
          );
          if (!message) return notFound(c);
          const review = message.meta?.toolReviews?.[callId];
          const previous = message.meta?.toolChecks?.[callId];
          if (!review || !("sentence" in review) || !review.check) return respond(c, fail(err.conflict("This call has no outcome check.")));
          if (!previous) {
            // An unknown tool result ends executor recovery for this call, even while its turn is live. Without
            // a result, only a terminal cut-off call may be checked. Both paths require evidence of dispatch.
            const terminal = turn.status === "completed" || turn.status === "failed" || turn.status === "aborted";
            const result = messages.find(({ message }) => message.role === "tool_result" && message.callId === callId)?.message;
            const eligible = result
              ? result.role === "tool_result" && result.isError === true && isUnknownActionOutcome(result.result)
              : terminal;
            if (!eligible || !(await aiToolAudit.hasCapabilityDispatch(target)))
              return respond(c, fail(err.conflict("This call has no outcome check.")));
          }
          // A settled check answers again as it was stored, so a client whose last response got lost can recover
          // without running the Query again.
          if (previous?.state === "done" || previous?.state === "not_done") return respond(c, ok(previous));
          const block =
            message.message.role === "assistant"
              ? message.message.content.find((block) => block.type === "tool_call" && block.id === callId)
              : undefined;
          const catalog = buildAiCapabilityHistoryCatalog(await discoverableAppEntries(appAccessAuthority(c), await listCapabilities()));
          const presentation = message.meta?.toolPresentations?.[callId];
          const entry = catalog.find(
            (entry) =>
              entry.kind === "action" &&
              (entry.name === (block?.type === "tool_call" ? block.name : undefined) ||
                entry.providerName === (block?.type === "tool_call" ? block.name : undefined)) &&
              (!presentation || presentation.appId === entry.appId),
          );
          if (!entry) return respond(c, fail(err.conflict("The Action's app is unavailable. Try the check again when it returns.")));
          const authority = await resolveAiCapabilityActor({
            conversationId: conversation.id,
            persistedActor: ctx.actor,
            store: aiConversations,
          });
          // One check at a time per call, across Core replicas and the executor: the claim is one conditional write,
          // and no transaction stays open while the app's Query runs.
          const claimedAt = new Date().toISOString();
          const claimed = await claimAiToolCheck({
            ...target,
            first: !previous,
            at: claimedAt,
            staleBefore: new Date(Date.now() - AI_TOOL_CHECK_STALE_MS).toISOString(),
          });
          if (!claimed) {
            const stored = await readAiToolCheck(target);
            if (stored?.state === "done" || stored?.state === "not_done") return respond(c, ok(stored));
            return respond(c, fail(err.conflict("An outcome check is already running for this call.")));
          }
          const answered = await checkAiCapability({
            ...target,
            entry,
            check: review.check,
            catalog,
            authority,
            // The receipt joins the stored review's sentence, so it is asked for in that language.
            locale: review.locale,
            context: { callId, signal: c.req.raw.signal },
          });
          if (await settleAiToolCheck({ ...target, claimedAt, check: answered })) return respond(c, ok(answered));
          // The claim went stale and a newer check took over; its stored result is the answer.
          const stored = await readAiToolCheck(target);
          return stored && stored.state !== "checking"
            ? respond(c, ok(stored))
            : respond(c, fail(err.conflict("An outcome check is already running for this call.")));
        } finally {
          setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
        }
      })
      .post(
        "/conversations/:conversationId/turns/:turnId/actions/:callId",
        bodyLimit({ maxSize: AI_CLIENT_TOOL_ACTION_MAX_BYTES }),
        v("json", AiTurnActionSchema),
        async (c) => {
          const ctx = await resolveContext(c);
          if (ctx instanceof Response) return ctx;
          const conversation = await loadConversation(c, ctx);
          if (!conversation) return notFound(c);
          const turn = await loadTurn(conversation, c.req.param("turnId"));
          const callId = c.req.param("callId");
          if (!turn || !callId) return notFound(c);
          const action = c.req.valid("json");
          if (action.type === "tool_result") {
            const pending = await aiConversations.getPendingTurnAction({ conversationId: conversation.id, turnId: turn.id, callId });
            const schema = pending?.kind === "client_tool" ? aiClientToolOutputSchemas.get(pending.name) : undefined;
            if (schema) {
              const parsed = schema.safeParse(action.result);
              if (!parsed.success)
                return respond(c, fail(err.badInput(`Invalid ${pending?.name} result: ${parsed.error.issues[0]?.message}`)));
              action.result = parsed.data;
            }
          }
          const result = await submitAiTurnAction({
            conversationId: conversation.id,
            turnId: turn.id,
            callId,
            action,
            decidedBy: {
              userId: ctx.ownerUserId,
              via: approvalDecisionChannel({
                credentialKind: c.get("credentialKind"),
                actor: ctx.actor,
                client: c.req.header(APPROVAL_CLIENT_HEADER),
              }),
            },
            toolApprovalContext: ctx.toolApprovalChangeContext,
            signedInSession: ctx.signedInSession,
            actor: ctx.actor,
          });
          if (!result.ok) return toAiActionFailureResponse(c, result);
          return respond(c, ok({ ok: true }));
        },
      )
      .get("/conversations/:conversationId/pending-actions/:turnId", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const turn = await loadTurn(conversation, c.req.param("turnId"));
        if (!turn) return notFound(c);
        const scope = { conversationId: conversation.id, turnId: turn.id };
        const actions = await listPendingAiTurnActions(scope);
        if (!actions.some((action) => action.type === "approval_request"))
          return respond(c, ok(actions.map((action) => publicPendingAction(action, conversation.shortId, turn.shortId))));
        const [records, reviews, config] = await Promise.all([
          aiConversations.listPendingActionRecords(scope),
          aiConversations.listTurnToolReviews(scope),
          aiConversations.getTurnRunConfig(scope),
        ]);
        const locale = config?.kind !== "compact" ? (config?.locale ?? getLocale(c)) : getLocale(c);
        let capabilities: Promise<Awaited<ReturnType<typeof listCapabilities>> | null> | undefined;
        const presented = await Promise.all(
          actions.map(async (action) => {
            const result = publicPendingAction(action, conversation.shortId, turn.shortId);
            if (action.type !== "approval_request") return result;
            const record = records.find((record) => record.callId === action.callId);
            const request = record?.approvalId ? await approvals.get(record.approvalId, undefined, true) : null;
            const reviewCallId = record?.kind === "custom_approval" ? action.callId.replace(/-approval-[0-9]+$/, "") : action.callId;
            const stored = reviews.get(record?.rememberToolName === AI_WEBSITE_APPROVAL_TOOL ? action.callId : reviewCallId);
            let review: AiStoredActionReview | null = stored && !isLegacyActionReview(stored) ? stored : null;
            if (!review && request) {
              review = pendingApprovalReview({ storedReview: null, details: request.details });
              if (review && !isLegacyActionReview(review) && !review.ask) {
                // As the approvals page: the declared reason when the review names none, read once per listing.
                capabilities ??= listCapabilities().catch(() => null);
                const manifest = (await capabilities)?.find((entry) => entry.appId === request.appId)?.manifest;
                review = storedActionReview(review, manifest ? capabilityActionPolicy(manifest, request.action) : undefined);
              }
            }
            const appId = request?.appId;
            // The name is presentation: a registry that cannot answer leaves the app ID, never the waiting approvals unread.
            const app = appId && appId !== "assistant" ? await getApp(appId).catch(() => null) : null;
            return {
              ...result,
              ...(review && !isLegacyActionReview(review) ? { review } : {}),
              app: {
                id: appId ?? "assistant",
                name: app ? resolveAppIdentityPresentation(app, locale).name : appId && appId !== "assistant" ? appId : "Cloud",
              },
              chatTitle: conversation.title,
              ...(request ? { expiresAt: request.expiresAt.toISOString() } : {}),
            };
          }),
        );
        return respond(c, ok(presented));
      })
      .get("/conversations/:conversationId/stream", async (c) => {
        // Capture before domain admission so a concurrent archive cannot be missed.
        const accessCursor = await aiLive.cursor();
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const actor = c.get("actor");
        const proof = c.get("credentialProof");
        const deadline = credentialDeadline(c);
        const credentialCurrent = appAccessRevalidator(c, { id: "core" }, deadline);
        let initialCheck = true;
        c.set("appAccessGuard", { eventOnly: true });
        return createAiConversationStreamResponse({
          originViewer: { userId: ctx.ownerUserId, authority: appAccessAuthority(c), locale: getLocale(c) },
          viewerUserId: ctx.actor.kind === "user" ? ctx.actor.user.id : null,
          conversation,
          page: pageReader(c),
          signal: c.req.raw.signal,
          subscribeAccess: (changed, close) => {
            const stopAccess = subscribeAiConversationAccess({
              conversationId: conversation.id,
              after: accessCursor,
              subject: {
                userId: ctx.ownerUserId,
                sid: proof?.kind === "session" ? proof.sid : undefined,
                serviceAccountId: actor.kind === "service_account" ? actor.serviceAccount.id : undefined,
              },
              changed,
              failed: close,
            });
            const stopExpiry = deadline.watch(close);
            return () => {
              stopAccess();
              stopExpiry();
            };
          },
          // Only a signed-in tab shows approvals in the page; other readers, such as `cld`, leave notices and pushes as they are.
          ...(ctx.signedInSession
            ? { watch: await watchAiConversation(conversation.id, () => notifyAiConversationUnwatched(conversation.id)) }
            : {}),
          // The actor is a request-time snapshot: re-authenticate its
          // credential first, so a revoked session or API key ends the stream,
          // then re-check ownership and resource scope of the conversation.
          revalidate: async () => {
            const initial = initialCheck;
            initialCheck = false;
            if (!(await credentialCurrent())) return false;
            // The cursor predates the authorized snapshot: domain events replay
            // any concurrent change. Admission only needs a fresh credential.
            if (initial) return true;
            const current = await resolveContext(c);
            if (current instanceof Response) return false;
            return Boolean(await loadConversation(c, current));
          },
        });
      })

      // ── Conversation files ─────────────────────────────────────────────
      .get("/conversations/:conversationId/files", v("query", FilesListQuerySchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const query = c.req.valid("query");
        const files = await aiFileStore.list({
          conversationId: conversation.id,
          prefix: query.prefix ?? "/",
          ...(query.limit ? { limit: query.limit, after: query.after } : {}),
        });
        return respond(c, ok({ files, totalBytes: await aiFileStore.totalBytes(conversation.id) }));
      })
      .post("/conversations/:conversationId/dictations", bodyLimit({ maxSize: AI_AUDIO_MAX_BYTES + 65_536 }), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        try {
          const form = await c.req.formData();
          const file = form.get("file");
          if (!(file instanceof File)) return respond(c, fail(err.badInput("Attach one audio recording.")));
          const options = AiDictationStartSchema.parse({
            operationId: form.get("operationId"),
            language: form.get("language") ?? undefined,
          });
          const dictation = await aiDictations.start({
            ...options,
            conversationId: conversation.id,
            userId: ctx.ownerUserId,
            bytes: new Uint8Array(await file.arrayBuffer()),
            resolveModel: () => resolveAssistantAudioModel(c.get("accessSubject"), ctx.modelPolicy.allowedDataBoundaries),
          });
          await enqueueAiDictation(dictation.id).catch(() => undefined); // The DB sweep heals failed delivery.
          return respond(c, ok(dictation));
        } catch (error) {
          return respond(
            c,
            fail(
              error instanceof AiDictationConflict
                ? err.conflict(error.message)
                : err.badInput(error instanceof Error ? error.message : "Recording upload failed."),
            ),
          );
        }
      })
      .post("/conversations/:conversationId/dictations/discard", v("json", z.object({ operationId: z.uuid() })), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        return respond(
          c,
          ok(
            await aiDictations.discardOperation({
              conversationId: conversation.id,
              userId: ctx.ownerUserId,
              operationId: c.req.valid("json").operationId,
            }),
          ),
        );
      })
      .get("/conversations/:conversationId/dictations", v("query", AiDictationListSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        return respond(
          c,
          ok(await aiDictations.list({ ...c.req.valid("query"), conversationId: conversation.id, userId: ctx.ownerUserId })),
        );
      })
      .get("/conversations/:conversationId/dictations/:dictationId", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const result = await aiDictations.get({
          conversationId: conversation.id,
          userId: ctx.ownerUserId,
          id: z.string().regex(AI_SHORT_ID_PATTERN).parse(c.req.param("dictationId")),
        });
        return result ? respond(c, ok(result)) : notFound(c);
      })
      .post("/conversations/:conversationId/dictations/:dictationId/apply", v("json", AiSaveConversationDraftInputSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        try {
          return respond(
            c,
            ok(
              await aiDictations.apply({
                ...c.req.valid("json"),
                conversationId: conversation.id,
                userId: ctx.ownerUserId,
                id: z.string().regex(AI_SHORT_ID_PATTERN).parse(c.req.param("dictationId")),
              }),
            ),
          );
        } catch (error) {
          return respond(
            c,
            fail(
              error instanceof AiDictationConflict
                ? err.conflict(error.message)
                : err.badInput(error instanceof Error ? error.message : "Dictation could not be inserted."),
            ),
          );
        }
      })
      .post(
        "/conversations/:conversationId/dictations/:dictationId/action",
        v("json", z.object({ action: z.enum(["discard", "retry"]) })),
        async (c) => {
          const ctx = await resolveContext(c);
          if (ctx instanceof Response) return ctx;
          const conversation = await loadConversation(c, ctx);
          if (!conversation) return notFound(c);
          const input = {
            conversationId: conversation.id,
            userId: ctx.ownerUserId,
            id: z.string().regex(AI_SHORT_ID_PATTERN).parse(c.req.param("dictationId")),
          };
          if (c.req.valid("json").action === "discard") await aiDictations.discard(input);
          else {
            await aiDictations.retry(input);
            await enqueueAiDictation(input.id).catch(() => undefined);
          }
          return respond(c, ok({ success: true }));
        },
      )
      .post("/conversations/:conversationId/files", async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);

        const form = await c.req.formData().catch(() => null);
        const file = form?.get("file");
        if (!(file instanceof File)) return respond(c, fail(err.badInput("Missing 'file' field")));
        if (file.size > AI_FILES_MAX_FILE_BYTES_DEFAULT) {
          return respond(c, fail(err.badInput(`File exceeds the ${Math.floor(AI_FILES_MAX_FILE_BYTES_DEFAULT / (1024 * 1024))} MB limit`)));
        }
        const name = (file.name || "upload").replaceAll("/", "_").replaceAll("\\", "_").replaceAll("\0", "").slice(0, 160) || "upload";
        const directory = form?.get("directory") ?? "/";
        if (typeof directory !== "string") return respond(c, fail(err.badInput("Invalid directory")));
        const path = normalizeAiFilePath(`${directory.replace(/\/$/, "")}/${name}`);
        if (!path) return respond(c, fail(err.badInput("Invalid file name")));
        if (aiProjectFilePathFromMount(path) !== null) return respond(c, fail(err.badInput("The /project namespace is reserved.")));

        try {
          const stat = await aiFileStore.createUserUpload({
            conversationId: conversation.id,
            path,
            bytes: new Uint8Array(await file.arrayBuffer()),
            mediaType: normalizeAiUploadMediaType(path, file.type),
          });
          return respond(c, ok({ file: stat }));
        } catch (error) {
          if (error instanceof ImageMetadataError)
            return respond(c, { ok: false, error: aiChatMessages(getLocale(c)).malformedImage, status: 422, code: error.code });
          logger("ai:files").warn("Conversation upload failed", {
            code: "file_upload_failed",
            conversationId: conversation.id,
            errorType: error instanceof Error ? error.name : "unknown",
          });
          return respond(c, fail(err.badInput(error instanceof Error ? error.message : "Upload failed")));
        }
      })
      .get("/conversations/:conversationId/files/content", v("query", FileContentQuerySchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const query = c.req.valid("query");
        const path = normalizeAiFilePath(query.path);
        if (!path) return fileNotFound(c);
        const stored = await aiFileStore.read({ conversationId: conversation.id, path });
        if (!stored) return fileNotFound(c);
        const filename = path.slice(path.lastIndexOf("/") + 1).replaceAll('"', "");
        // The chat reads a view with its references named for this reader; the stored file and a download stay as written.
        const bytes =
          query.view === "1" && isAiViewFile({ path, origin: stored.origin })
            ? await nameViewReferences(stored.bytes, { authority: auth.getAuthority(c), locale: getLocale(c), signal: c.req.raw.signal })
            : stored.bytes;
        return c.body(bytes as unknown as ArrayBuffer, 200, {
          "Content-Type": stored.mediaType || "application/octet-stream",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Content-Length": String(bytes.byteLength),
          "X-Cloud-Ai-File-Origin": stored.origin,
          "Cache-Control": "private, no-store",
        });
      })
      .delete("/conversations/:conversationId/files", v("query", FileDeleteQuerySchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const query = c.req.valid("query");
        const path = normalizeAiFilePath(query.path);
        if (!path) return fileNotFound(c);
        // A folder goes with everything below it, never the whole chat at once.
        const recursive = query.recursive === "true";
        if (recursive && path === "/") return respond(c, fail(err.badInput("Choose a folder below /.")));
        const removed = await aiFileStore.remove({ conversationId: conversation.id, path, recursive });
        if (removed === 0) return fileNotFound(c);
        return respond(c, ok({ deleted: true }));
      })
      .put("/conversations/:conversationId/files/content", v("json", FileWriteSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const body = c.req.valid("json");
        const path = normalizeAiFilePath(body.path);
        if (!path) return respond(c, fail(err.badInput("Use an absolute conversation file path.")));
        if (aiProjectFilePathFromMount(path) !== null) return respond(c, fail(err.badInput("The /project namespace is reserved.")));
        const existing = await aiFileStore.stat({ conversationId: conversation.id, path });
        try {
          await aiFileStore.write({
            conversationId: conversation.id,
            path,
            bytes: decodeAiFileContent(body.content, body.encoding),
            mediaType: guessAiMediaType(path),
            origin: existing?.origin ?? "user",
            allowUserOverwrite: existing?.origin === "user",
          });
        } catch (error) {
          if (error instanceof ImageMetadataError)
            return respond(c, { ok: false, error: aiChatMessages(getLocale(c)).malformedImage, status: 422, code: error.code });
          return respond(c, fail(err.badInput(error instanceof Error ? error.message : "Failed to write file")));
        }
        return respond(c, ok({ file: await aiFileStore.stat({ conversationId: conversation.id, path }) }));
      })
      .post("/conversations/:conversationId/files/rename", v("json", FileRenameSchema), async (c) => {
        const ctx = await resolveContext(c);
        if (ctx instanceof Response) return ctx;
        const conversation = await loadConversation(c, ctx);
        if (!conversation) return notFound(c);
        const body = c.req.valid("json");
        const from = normalizeAiFilePath(body.from);
        const to = normalizeAiFilePath(body.to);
        if (!from || !to) return respond(c, fail(err.badInput("Use absolute conversation file paths.")));
        if (aiProjectFilePathFromMount(to) !== null) return respond(c, fail(err.badInput("The /project namespace is reserved.")));
        const renamed = await aiFileStore.rename({ conversationId: conversation.id, from, to });
        if (renamed === "not_found") return notFound(c);
        if (renamed === "conflict") return respond(c, fail(err.conflict(`File "${to}" already exists`)));
        return respond(c, ok({ renamed: true }));
      })
  );
})();

export type AiRoutes = typeof aiRoutes;
