import {
  type AuthContext,
  auth,
  expectUserBackedActor,
  getLocale,
  getTimeZone,
  jsonResponse,
  rateLimit,
  requiresAdmin,
  requiresAuth,
  respond,
  validator,
} from "@k2b/cloud/server";
import { oauthScopeByOperation } from "@k2b/cloud/server/middleware/auth";
import { audit, settingsService } from "@k2b/cloud/services";
import { err, fail, ok } from "@k2b/stdlib";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { ChatComposeInputSchema } from "../commands";
import { resolveConversation } from "../conversation-entry";
import { chatMessages } from "../messages";
import { chatRequestContext as context, oauthAllowsWrites } from "../request-context";
import { ChatHealthSchema, chatService } from "../service";
import { auditActor, conversationAccess, messages, requireWriteScope } from "../service/access";
import { attachmentHeaders } from "../service/attachment-content";
import { BadgeSchema, badgeCount } from "../service/badge";
import {
  AddMembersSchema,
  AttachmentParamSchema,
  AttachmentViewSchema,
  ChangeSchema,
  ChangesPageSchema,
  ChangesQuerySchema,
  ChannelQuerySchema,
  ChatSnapshotSchema,
  ConversationPageSchema,
  ConversationParamSchema,
  ConversationQuerySchema,
  ConversationSchema,
  CreateConversationSchema,
  CreateOutcomeSchema,
  CreateThreadSchema,
  DeleteMessageSchema,
  DiscoveryEntriesSchema,
  DiscoveryOptionsSchema,
  DiscoveryPreviewSchema,
  DiscoveryStateSchema,
  DiscoveryUpdateSchema,
  EditMessageSchema,
  FollowingSchema,
  ForResourceSchema,
  ForYouPageSchema,
  ForYouQuerySchema,
  ItemEventsPageSchema,
  ItemEventsQuerySchema,
  LeaveResultSchema,
  LeaveSchema,
  MAX_ATTACHMENT_BYTES,
  MarkUnreadSchema,
  MemberPageSchema,
  MemberParamSchema,
  MemberPreviewSchema,
  MemberQuerySchema,
  MemberRemovalSchema,
  MentionCandidateQuerySchema,
  MentionCandidatesSchema,
  MessagePageSchema,
  MessageParamSchema,
  MessageQuerySchema,
  MessageViewSchema,
  NotificationsSchema,
  NotificationUpdateSchema,
  PeoplePageSchema,
  PeopleQuerySchema,
  PersonalConversationSchema,
  ReactionParamSchema,
  ReactionsSchema,
  ReadAllOutcomeSchema,
  ReadAllSchema,
  ReadSchema,
  ReadUpdateSchema,
  ResourceDiscussionSchema,
  ResourceLocationQuerySchema,
  ResourceLocationSchema,
  SendMessageSchema,
  SharedPageSchema,
  SharedQuerySchema,
  SidebarPreferencesSchema,
  SnapshotQuerySchema,
  SuccessSchema,
  SummaryQuerySchema,
  SystemChatPageSchema,
  SystemChatParamSchema,
  SystemChatQueryInputSchema,
  ThreadListSchema,
  ThreadParamSchema,
  ThreadQuerySchema,
  ThreadSchema,
  UNREAD_TOTAL_CAP,
  UpdateConversationSchema,
  UpdateMemberSchema,
  UpdateThreadSchema,
  UploadAttachmentSchema,
} from "../service/contracts";
import { chatLive } from "../service/live";
import { chatLiveChannels } from "../service/live-channels";
import { allowedPersonal } from "../service/personal";
import { SearchQuerySchema, SearchResultSchema } from "../service/search-contracts";

const invalidInput = (c: Context) => ({ code: "BAD_INPUT", message: chatMessages.resolve([getLocale(c)]).t.invalidInput });
const attachmentTooLarge = (c: Context) =>
  respond(c, {
    ok: false,
    status: 413,
    code: "ATTACHMENT_TOO_LARGE",
    error: chatMessages.resolve([getLocale(c)]).t.attachmentTooLarge,
  });
const audienceUnavailableResponse = jsonResponse(
  z.object({ code: z.literal("AUDIENCE_UNAVAILABLE"), message: z.string() }),
  "Audience counting timed out; retry the request",
);
const description = (summary: string, schema: z.ZodType) =>
  describeRoute({
    tags: ["Chat"],
    summary,
    ...requiresAuth,
    responses: { 200: jsonResponse(schema, summary) },
  });
const app = new Hono<AuthContext>()
  .use(rateLimit())
  .put(
    "/admin/settings/:key",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Chat Admin"],
      summary: "Update a Chat setting",
      ...requiresAuth,
      responses: {
        200: { description: "Setting updated" },
        400: jsonResponse(z.object({ code: z.string().optional(), message: z.string() }), "Invalid setting or value"),
        403: jsonResponse(z.object({ code: z.string().optional(), message: z.string() }), "Cloud admin required"),
      },
    }),
    validator("json", z.object({ value: z.unknown(), replaceUnreadable: z.boolean().optional() })),
    async (c) => {
      const key = c.req.param("key") ?? "";
      if (!key.startsWith("chat.")) return respond(c, fail(err.badInput("Unknown Chat setting")));
      const body = c.req.valid("json");
      return respond(
        c,
        await settingsService.entry.update({
          key,
          ...body,
          audit: {
            action: "settings.update",
            outcome: "allowed",
            actor: { userId: expectUserBackedActor(c).id },
            target: { type: "setting", id: key },
          },
        }),
      );
    },
  )
  .get("/badge", auth.requireRole("authenticated"), description("Read the Chat badge count", BadgeSchema), async (c) =>
    respond(c, ok({ count: await badgeCount(context(c)) })),
  )
  .get(
    "/admin/health",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Chat"],
      summary: "Read the chat app's operational health",
      ...requiresAdmin,
      responses: { 200: jsonResponse(ChatHealthSchema, "Health snapshot") },
    }),
    async (c) => respond(c, ok(await chatService.health())),
  )
  .route("/live", chatLive.routes(chatLiveChannels))
  .get(
    "/people/:userId",
    auth.requireRole("user", "guest"),
    description("Resolve a person selectable in New chat without creating a chat", PeoplePageSchema.shape.items.element),
    validator("param", ChatComposeInputSchema, invalidInput),
    async (c) => respond(c, chatService.conversations.resolvePerson({ ...context(c), input: c.req.valid("param") })),
  )
  .get(
    "/people",
    auth.requireRole("authenticated"),
    description("Find people you share a chat with", PeoplePageSchema),
    validator("query", PeopleQuerySchema, invalidInput),
    async (c) => {
      const { search, cursor } = c.req.valid("query");
      return respond(
        c,
        chatService.conversations.people({ ...context(c), query: { search, ...(cursor ? { cursor: JSON.stringify(cursor) } : {}) } }),
      );
    },
  )
  .get(
    "/for-you",
    auth.requireRole("authenticated"),
    describeRoute({
      tags: ["Chat"],
      summary: "Read mentions and replies addressed to you across Chat",
      ...requiresAuth,
      description:
        "Newest first, up to 30 candidate messages per page. Mention wins over reply for a message satisfying both. Current conversation and item access apply; follow nextCursor even on empty pages. Opaque cursors accept at most 256 characters.",
      responses: {
        200: jsonResponse(ForYouPageSchema, "Authorized mentions and replies"),
        400: jsonResponse(z.object({ code: z.literal("BAD_INPUT"), message: z.string() }), "Invalid cursor"),
        403: jsonResponse(z.object({ code: z.literal("FORBIDDEN"), message: z.string() }), "Personal feed unavailable for this credential"),
      },
    }),
    validator("query", ForYouQuerySchema, invalidInput),
    async (c) => respond(c, chatService.forYou.list({ ...context(c), query: c.req.valid("query") })),
  )
  .get(
    "/preferences",
    auth.requireRole("authenticated"),
    description("Read your sidebar preferences", SidebarPreferencesSchema),
    async (c) => respond(c, chatService.personal.preferences(context(c))),
  )
  .put(
    "/preferences",
    auth.requireRole("authenticated"),
    description("Save your sidebar preferences", SidebarPreferencesSchema),
    validator("json", SidebarPreferencesSchema, invalidInput),
    async (c) => respond(c, chatService.personal.savePreferences({ ...context(c), input: c.req.valid("json") })),
  )
  .put(
    "/conversations/:conversation/personal",
    auth.requireRole("authenticated"),
    description("Archive or order your pinned chat", ConversationSchema),
    validator("param", ConversationParamSchema, invalidInput),
    validator("json", PersonalConversationSchema, invalidInput),
    async (c) => {
      const input = context(c);
      if (!allowedPersonal(input)) return respond(c, fail(err.forbidden(messages(input).forbidden)));
      const admission = await resolveConversation({ ...input, conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(c, chatService.personal.update({ ...admission.data, input: c.req.valid("json") }));
    },
  )
  .get(
    "/search",
    auth.requireRole("authenticated"),
    describeRoute({
      tags: ["Chat"],
      summary: "Search your chats, subscribed channels, containers and named threads",
      ...requiresAuth,
      description:
        "Trim q to 1–100 characters. Returns at most eight literal, case-insensitive name matches: exact, prefix, word, then substring; recent activity breaks ties. Archived chats sort last. Provider container queries receive the text filter and a limit of eight. An unfiltered eight-container page per provider scopes item discovery. Item titles come from authorized readers on at most 60 recently active threads in caller-listed containers. Discovery, lists, readers and summaries share 60 calls, 4 MiB and a ten-second deadline. System summaries with remaining item candidates have summaryCursor: empty string; empty directories have null. Owner failures retain other results and set systemUnavailable: true. Uses the standard list request limiter and cancels further work on disconnect.",
      responses: {
        200: jsonResponse(SearchResultSchema, "Ranked hits with optional system-search failure"),
        400: jsonResponse(z.object({ code: z.literal("BAD_INPUT"), message: z.string() }), "Invalid search query"),
        429: jsonResponse(z.object({ message: z.string() }), "Request rate limit reached"),
      },
    }),
    validator("query", SearchQuerySchema, invalidInput),
    async (c) => respond(c, chatService.search({ ...context(c), query: c.req.valid("query") })),
  )
  .get(
    "/system-chats",
    auth.requireRole("authenticated"),
    describeRoute({
      tags: ["Chat"],
      summary: "List visible discussion containers with their system chats",
      ...requiresAuth,
      description:
        "Discovers discussion providers from the catalog and reads a fair page of authorized containers. Send cursors as a JSON object keyed by container type; an empty string marks an exhausted provider. Position objects contain a provider cursor of at most 2048 characters and an optional page offset; send them back unchanged to continue skipped providers. Items carry the type presentation. Catalog pages, container lists, item readers and summaries share 60 calls, 4 MiB and a ten-second deadline. Follow summaryCursor for partial summaries.",
      responses: { 200: jsonResponse(SystemChatPageSchema, "Visible containers and independent source cursors") },
    }),
    validator("query", SystemChatQueryInputSchema, invalidInput),
    async (c) => respond(c, chatService.systemChats.list({ ...context(c), query: c.req.valid("query") })),
  )
  .post(
    "/system-chats/:resourceType/:resourceId/open",
    auth.requireRole("authenticated"),
    describeRoute({
      tags: ["Chat"],
      summary: "Open or create a system chat idempotently",
      ...requiresAuth,
      description:
        "Container reader permission read/write/manage (or admin) maps to Chat read/write/admin, capped by the caller's existing credential scopes. The first open creates a participant at the current message head. Chat does not create or edit container access grants. Access decisions expire in Valkey after 60 seconds.",
      responses: {
        200: jsonResponse(ConversationSchema, "Opened system conversation"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Container unavailable or not readable"),
      },
    }),
    validator("param", SystemChatParamSchema, invalidInput),
    async (c) => {
      const result = await chatService.systemChats.open({ ...context(c), ...c.req.valid("param") });
      return respond(c, result.ok ? ok(result.data.conversation) : result);
    },
  )
  .get(
    "/system-chats/for-resource",
    auth.requireRole("authenticated"),
    describeRoute({
      tags: ["Chat"],
      summary: "Find the discussion about a resource without creating it",
      ...requiresAuth,
      description:
        "Reads where the discussion about a container or item is: `conversation` and `thread` stay null until someone writes, and nothing is created. `canWrite` says whether the caller may start it. The ref selects only: the item and container readers authorize the caller.",
      responses: {
        200: jsonResponse(ResourceLocationSchema, "Discussion location"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Resource unavailable or not readable"),
      },
    }),
    validator("query", ResourceLocationQuerySchema, invalidInput),
    async (c) =>
      respond(c, chatService.systemChats.locate({ ...context(c), ref: c.req.valid("query"), credentialWrites: oauthAllowsWrites(c) })),
  )
  .post(
    "/system-chats/for-resource",
    auth.requireRole("authenticated"),
    describeRoute({
      tags: ["Chat"],
      summary: "Open the discussion about a resource idempotently",
      ...requiresAuth,
      description:
        "Starts or returns the discussion about a resource. For a container type of a discussion provider, opens its system chat like the open route. For an item type, opens its container's chat and the item's thread; starting the thread needs write access to the container. The ref selects only: the item and container readers authorize the caller.",
      responses: {
        200: jsonResponse(ResourceDiscussionSchema, "Opened discussion"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Resource unavailable or not readable"),
      },
    }),
    validator("json", ForResourceSchema, invalidInput),
    async (c) => respond(c, chatService.systemChats.openFor({ ...context(c), ref: c.req.valid("json").ref })),
  )
  .get(
    "/channels/options",
    auth.requireRole("authenticated"),
    description("Read channel audience options", DiscoveryOptionsSchema),
    async (c) => respond(c, chatService.channels.options()),
  )
  .get(
    "/channels",
    auth.requireRole("authenticated"),
    description("Browse discoverable channels", ConversationPageSchema),
    validator("query", ChannelQuerySchema, invalidInput),
    async (c) =>
      respond(
        c,
        chatService.channels.browse({
          ...context(c),
          query: { ...c.req.valid("query"), cursor: c.req.valid("query").cursor ? JSON.stringify(c.req.valid("query").cursor) : undefined },
        }),
      ),
  )
  .post(
    "/channels/preview",
    oauthScopeByOperation,
    auth.requireRole("authenticated"),
    auth.requireOAuthScope("write", "admin"),
    describeRoute({
      tags: ["Chat"],
      summary: "Count the discovery audience",
      ...requiresAuth,
      responses: { 200: jsonResponse(DiscoveryPreviewSchema, "Audience count"), 503: audienceUnavailableResponse },
    }),
    validator("query", ConversationParamSchema.partial(), invalidInput),
    validator("json", DiscoveryEntriesSchema, invalidInput),
    async (c) => {
      const conversationId = c.req.valid("query").conversation;
      if (conversationId === undefined) return respond(c, chatService.channels.preview({ ...context(c), input: c.req.valid("json") }));
      const admission = await resolveConversation({ ...context(c), conversationId });
      return respond(c, admission.ok ? chatService.channels.preview({ ...admission.data, input: c.req.valid("json") }) : admission);
    },
  )
  .get(
    "/conversations/:conversation/discovery",
    auth.requireRole("authenticated"),
    describeRoute({
      tags: ["Chat"],
      summary: "Read channel discovery settings",
      ...requiresAuth,
      responses: { 200: jsonResponse(DiscoveryStateSchema, "Discovery settings"), 503: audienceUnavailableResponse },
    }),
    validator("param", ConversationParamSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(c, chatService.channels.get(admission.data));
    },
  )
  .put(
    "/conversations/:conversation/discovery",
    auth.requireRole("authenticated"),
    description("Change channel discovery settings", ConversationSchema),
    validator("param", ConversationParamSchema, invalidInput),
    validator("json", DiscoveryUpdateSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(c, chatService.channels.update({ ...admission.data, input: c.req.valid("json") }));
    },
  )
  .post(
    "/conversations/:conversation/join",
    auth.requireRole("authenticated"),
    description("Join a discoverable channel", ConversationSchema),
    validator("param", ConversationParamSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(c, chatService.channels.join(admission.data));
    },
  )
  .use("/conversations", auth.requireRole("authenticated"))
  .use("/conversations/*", auth.requireRole("authenticated"))
  .get(
    "/conversations/:conversation/notifications",
    description("Read your effective chat notification level", NotificationsSchema),
    validator("param", ConversationParamSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(c, chatService.notificationPreferences.get(admission.data));
    },
  )
  .put(
    "/conversations/:conversation/notifications",
    describeRoute({
      tags: ["Chat"],
      summary: "Set your chat notification level",
      ...requiresAuth,
      description:
        "Requires a participant row and current read access. Only none accepts for: 1h, 8h, 1w or forever. Expired mutes resolve to the current default. The server computes expiry.",
      responses: {
        200: jsonResponse(NotificationsSchema, "Saved notification choice"),
        403: jsonResponse(z.object({ code: z.string(), message: z.string() }), "Membership required"),
        404: jsonResponse(z.object({ code: z.string(), message: z.string() }), "Chat unavailable"),
      },
    }),
    validator("param", ConversationParamSchema, invalidInput),
    validator("json", NotificationUpdateSchema, invalidInput),
    async (c) => {
      const input = context(c);
      const scope = requireWriteScope(input);
      if (!scope.ok) return respond(c, scope);
      const admission = await resolveConversation({ ...input, conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(
        c,
        chatService.notificationPreferences.set({
          ...admission.data,
          input: c.req.valid("json"),
        }),
      );
    },
  )
  .put(
    "/conversations/:conversation/threads/:thread/follow",
    description("Follow an item discussion in a system chat", FollowingSchema),
    validator("param", ThreadParamSchema, invalidInput),
    async (c) => {
      const input = context(c);
      const scope = requireWriteScope(input);
      if (!scope.ok) return respond(c, scope);
      const admission = await resolveConversation({ ...input, conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(
        c,
        chatService.threadFollows.set({
          ...admission.data,
          threadId: c.req.valid("param").thread,
          following: true,
        }),
      );
    },
  )
  .delete(
    "/conversations/:conversation/threads/:thread/follow",
    description("Stop following an item discussion in a system chat", FollowingSchema),
    validator("param", ThreadParamSchema, invalidInput),
    async (c) => {
      const input = context(c);
      const scope = requireWriteScope(input);
      if (!scope.ok) return respond(c, scope);
      const admission = await resolveConversation({ ...input, conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(
        c,
        chatService.threadFollows.set({
          ...admission.data,
          threadId: c.req.valid("param").thread,
          following: false,
        }),
      );
    },
  )
  .post(
    "/conversations",
    describeRoute({
      tags: ["Chat"],
      summary: "Create a chat or find chats with the same direct members",
      description:
        "Pass an optional createKey UUID for safe retries of one immutable create intent per access subject. A successful key is retained for the lifetime of the chat and subject; replay returns the current chat only with current read access. Changed normalized input returns 409. Existing-match responses do not reserve the key. Callers without a key keep the member-match behavior and have no retry guarantee for groups or allowDuplicate.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(CreateOutcomeSchema, "Existing chats"),
        201: jsonResponse(CreateOutcomeSchema, "Created chat or authorized replay"),
        409: jsonResponse(z.object({ code: z.literal("CONFLICT"), message: z.string() }), "Create key already used with different input"),
        // The request limiter answers without a code; only the new-chat limit sends RATE_LIMITED.
        429: jsonResponse(
          z.object({ code: z.literal("RATE_LIMITED").optional(), message: z.string() }),
          "Request or new-chat rate limit reached",
        ),
      },
    }),
    validator("json", CreateConversationSchema, invalidInput),
    async (c) => {
      const result = await chatService.conversations.create({ ...context(c), input: c.req.valid("json") });
      return respond(c, result, result.ok && result.data.outcome === "created" ? 201 : 200);
    },
  )
  .get(
    "/conversations",
    description("List your chats", ConversationPageSchema),
    validator("query", ConversationQuerySchema, invalidInput),
    async (c) => {
      // The transport validator decodes the cursor; the service validates its own public input.
      const { cursor, archived, unread, ids } = c.req.valid("query");
      return respond(
        c,
        chatService.conversations.list({
          ...context(c),
          query: { archived, unread, ...(ids ? { ids: ids.join(",") } : {}), ...(cursor ? { cursor: JSON.stringify(cursor) } : {}) },
        }),
      );
    },
  )
  .get(
    "/conversations/unread-count",
    description(
      "Count unread messages in all your chats, up to 100, with a line for the Cloud app's Start",
      z.object({ count: z.number().int().min(0).max(UNREAD_TOTAL_CAP), text: z.string() }),
    ),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const total = await chatService.readState.unreadTotal(context(c));
      if (!total.ok) return respond(c, total);
      const { t } = chatMessages.resolve([getLocale(c)]);
      const { count } = total.data;
      return respond(c, ok({ count, text: count ? t.summaryUnread({ count }) : t.summaryAllRead }));
    },
  )
  .post(
    "/conversations/read-all",
    description("Mark your unread chats read", ReadAllOutcomeSchema),
    validator("json", ReadAllSchema, invalidInput),
    async (c) => {
      const { confirmed, cursor } = c.req.valid("json");
      return respond(
        c,
        chatService.readState.readAll({ ...context(c), input: { confirmed, ...(cursor ? { cursor: JSON.stringify(cursor) } : {}) } }),
      );
    },
  )
  .post(
    "/conversations/:conversation/read",
    description("Advance your read position", ReadUpdateSchema),
    validator("param", ConversationParamSchema, invalidInput),
    validator("json", ReadSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(c, chatService.readState.read({ ...admission.data, input: c.req.valid("json") }));
    },
  )
  .post(
    "/conversations/:conversation/unread",
    description("Mark a chat unread for yourself", ReadUpdateSchema),
    validator("param", ConversationParamSchema, invalidInput),
    validator("json", MarkUnreadSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(
        c,
        chatService.readState.markUnread({
          ...admission.data,
          input: c.req.valid("json"),
        }),
      );
    },
  )
  .get(
    "/conversations/:conversation",
    description("Read a chat and one bounded summary page", ConversationSchema),
    validator("param", ConversationParamSchema, invalidInput),
    validator("query", SummaryQuerySchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(c, chatService.conversations.get({ ...admission.data, ...c.req.valid("query") }));
    },
  )
  .get(
    "/conversations/:conversation/snapshot",
    describeRoute({
      tags: ["Chat"],
      summary: "Open a chat: details, a page of history, and the live cursor",
      ...requiresAuth,
      responses: {
        200: jsonResponse(ChatSnapshotSchema, "Chat snapshot"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Chat not found"),
      },
    }),
    validator("param", ConversationParamSchema, invalidInput),
    validator("query", SnapshotQuerySchema, invalidInput),
    async (c) => {
      const cursor = await chatLive.cursor();
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      const result = await chatService.messages.snapshot({
        ...admission.data,
        messageId: c.req.valid("query").message,
        thread: c.req.valid("query").thread,
      });
      return respond(c, result.ok ? ok({ cursor, ...result.data }) : result);
    },
  )
  .patch(
    "/conversations/:conversation",
    description("Change chat details", ConversationSchema),
    validator("param", ConversationParamSchema, invalidInput),
    validator("json", UpdateConversationSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(
        c,
        chatService.conversations.update({
          ...admission.data,
          input: c.req.valid("json"),
        }),
      );
    },
  )
  .get(
    "/conversations/:conversation/threads",
    describeRoute({
      tags: ["Chat"],
      summary: "List chat threads, including archived threads",
      ...requiresAuth,
      description:
        "System chats inspect at most 60 candidate threads per page, limited further by the shared provider budget, ordered by latest activity with thread-ID ties. Reader visibility, open/done/unread and q filters apply within that page. Follow nextCursor even when items is empty. Resource title, context, status and completion come from the reader standard view. Regular chats retain their activity/archive ordering.",
      responses: {
        200: jsonResponse(ThreadListSchema, "Authorized thread page"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Conversation not readable"),
      },
    }),
    validator("param", ConversationParamSchema, invalidInput),
    validator("query", ThreadQuerySchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(c, chatService.threads.list({ ...admission.data, query: c.req.valid("query") }));
    },
  )
  .post(
    "/conversations/:conversation/threads",
    describeRoute({
      tags: ["Chat"],
      summary: "Create a chat thread",
      ...requiresAuth,
      responses: {
        200: jsonResponse(ThreadSchema, "Idempotent retry"),
        201: jsonResponse(ThreadSchema, "Created thread"),
        403: jsonResponse(z.object({ code: z.literal("FORBIDDEN"), message: z.string() }), "Chat admin permission required"),
        409: jsonResponse(
          z.object({ code: z.enum(["THREAD_NAME_TAKEN", "THREAD_LIMIT", "THREADS_UNAVAILABLE", "CONFLICT"]), message: z.string() }),
          "Name, limit, channel or create intent conflict",
        ),
      },
    }),
    validator("param", ConversationParamSchema, invalidInput),
    validator("json", CreateThreadSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      const result = await chatService.threads.create({
        ...admission.data,
        input: c.req.valid("json"),
      });
      return result.ok ? respond(c, ok(result.data.thread), result.data.created ? 201 : 200) : respond(c, result);
    },
  )
  .post(
    "/conversations/:conversation/threads/for-resource",
    describeRoute({
      tags: ["Chat"],
      summary: "Open an item thread idempotently using its reader",
      ...requiresAuth,
      description:
        "Requires container write access and a successful item reader. The item's reader-provided parent must match this system chat. Repeated calls return the same thread without a thread_created message. Manual create, rename, archive and member edits are refused for system chats.",
      responses: {
        200: jsonResponse(ThreadSchema, "Created or existing item thread"),
        403: jsonResponse(z.object({ code: z.literal("FORBIDDEN"), message: z.string() }), "Container write permission required"),
        404: jsonResponse(
          z.object({ code: z.literal("NOT_FOUND"), message: z.string() }),
          "Container or item not readable, or item belongs elsewhere",
        ),
      },
    }),
    validator("param", ConversationParamSchema, invalidInput),
    validator("json", ForResourceSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      const result = await chatService.threads.forResource({
        ...admission.data,
        input: c.req.valid("json"),
      });
      return result.ok ? respond(c, ok(result.data.thread)) : respond(c, result);
    },
  )
  .patch(
    "/conversations/:conversation/threads/:thread",
    describeRoute({
      tags: ["Chat"],
      summary: "Rename, describe, archive or restore a chat thread",
      ...requiresAuth,
      responses: {
        200: jsonResponse(ThreadSchema, "Updated thread"),
        403: jsonResponse(z.object({ code: z.literal("FORBIDDEN"), message: z.string() }), "Chat admin permission required"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Thread not in this chat"),
        409: jsonResponse(
          z.object({ code: z.literal("THREAD_NAME_TAKEN"), message: z.string() }),
          "Name already used, including archived threads",
        ),
      },
    }),
    validator("param", ThreadParamSchema, invalidInput),
    validator("json", UpdateThreadSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(
        c,
        chatService.threads.update({
          ...admission.data,
          threadId: c.req.valid("param").thread,
          input: c.req.valid("json"),
        }),
      );
    },
  )
  .post(
    "/conversations/:conversation/attachments",
    describeRoute({
      tags: ["Chat"],
      summary: "Upload one image or document for a message",
      ...requiresAuth,
      description:
        "Multipart file and optional thread. Requires the same write access as sending. Maximum 10 MiB per file, 20 unsent uploads per subject per conversation, and 20 uploads per subject per minute. Unsent uploads expire after 24 hours.",
      responses: {
        201: jsonResponse(AttachmentViewSchema, "Uploaded attachment"),
        400: jsonResponse(z.object({ code: z.string(), message: z.string() }), "Invalid file or thread"),
        403: jsonResponse(z.object({ code: z.string(), message: z.string() }), "Write permission required"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Conversation or thread unavailable"),
        409: jsonResponse(
          z.object({ code: z.enum(["ATTACHMENT_LIMIT", "THREAD_ARCHIVED"]), message: z.string() }),
          "Unsent budget reached or thread archived",
        ),
        413: jsonResponse(z.object({ code: z.literal("ATTACHMENT_TOO_LARGE"), message: z.string() }), "File too large"),
        422: jsonResponse(z.object({ code: z.literal("MALFORMED_IMAGE"), message: z.string() }), "Image container unreadable"),
        429: {
          ...jsonResponse(z.object({ code: z.string().optional(), message: z.string() }), "Upload rate limit reached"),
          headers: { "Retry-After": { description: "Seconds until retry", schema: { type: "integer", minimum: 1 } } },
        },
      },
    }),
    validator("param", ConversationParamSchema, invalidInput),
    bodyLimit({ maxSize: MAX_ATTACHMENT_BYTES + 64 * 1024, onError: attachmentTooLarge }),
    async (c, next) => {
      const length = Number(c.req.header("content-length") ?? 0);
      if (Number.isFinite(length) && length > MAX_ATTACHMENT_BYTES + 64 * 1024) return attachmentTooLarge(c);
      await next();
    },
    validator("form", UploadAttachmentSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      const { file, thread } = c.req.valid("form");
      if (file.size > MAX_ATTACHMENT_BYTES) return attachmentTooLarge(c);
      const result = await chatService.attachments.upload({
        ...admission.data,
        thread,
        filename: file.name,
        mimeType: file.type,
        content: new Uint8Array(await file.arrayBuffer()),
      });
      if (!result.ok && "retryAfter" in result) c.header("Retry-After", String(result.retryAfter));
      return respond(c, result, result.ok ? 201 : undefined);
    },
  )
  .get(
    "/conversations/:conversation/attachments/:attachment",
    describeRoute({
      tags: ["Chat"],
      summary: "Download a message attachment",
      ...requiresAuth,
      description:
        "Requires current message visibility, including resource-thread access. An unsent upload is visible only to its uploader. Raster images render inline; other files download. Responses use private no-store caching, nosniff and a sandbox CSP.",
      responses: {
        200: {
          description: "Attachment bytes",
          content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
          headers: {
            "Content-Type": { description: "Raster image MIME type, otherwise application/octet-stream", schema: { type: "string" } },
            "Content-Disposition": { description: "Inline raster image or attachment with encoded filename", schema: { type: "string" } },
            "Cache-Control": { schema: { type: "string", enum: ["private, no-store"] } },
            "X-Content-Type-Options": { schema: { type: "string", enum: ["nosniff"] } },
            "Content-Security-Policy": { schema: { type: "string" } },
          },
        },
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Attachment unavailable"),
      },
    }),
    validator("param", AttachmentParamSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      const param = c.req.valid("param");
      const result = await chatService.attachments.download({
        ...admission.data,
        conversationId: param.conversation,
        attachmentId: param.attachment,
      });
      if (!result.ok) return respond(c, result);
      return new Response(result.data.stream, {
        headers: {
          ...attachmentHeaders(result.data.attachment),
          "Content-Length": String(result.data.attachment.size),
        },
      });
    },
  )
  .delete(
    "/conversations/:conversation/attachments/:attachment",
    describeRoute({
      tags: ["Chat"],
      summary: "Discard an unsent upload",
      ...requiresAuth,
      description:
        "Deletes the caller's own upload that no message uses yet, so it stops counting toward the 20 unsent files per chat. Repeating it, a sent file and another person's upload answer the same success without changing anything.",
      responses: {
        200: jsonResponse(SuccessSchema, "Discarded or already gone"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Chat not found"),
      },
    }),
    validator("param", AttachmentParamSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      const param = c.req.valid("param");
      return respond(
        c,
        await chatService.attachments.discard({ ...admission.data, conversationId: param.conversation, attachmentId: param.attachment }),
      );
    },
  )
  .post(
    "/conversations/:conversation/messages",
    describeRoute({
      tags: ["Chat"],
      summary: "Post a Markdown message",
      description:
        "Accepts up to 20 non-overlapping mentions with UTF-16 start/end offsets and a typed principal { type: user | service_account, id: UUID } from mention-candidates. Ranges select the typed display name inside the unchanged body. Invalid ranges return BAD_INPUT. Ordinary chat/channel targets must be current readers through direct or group membership; system targets only need to be active eligible principals. Mentions of principals who cannot read the thread are dropped; the message is still posted. Message views and live events include current mention names. Also accepts up to 10 Cloud resource refs, deduplicated in input order. Accepts up to 10 unique unsent attachment IDs uploaded by the same access subject in this conversation. An empty body requires at least one ref or attachment. Attachments bind atomically with the message. Refs are stored without resolving their resources. A clientId retry returns the stored content with the caller's current reactions.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageViewSchema, "Idempotent retry"),
        201: jsonResponse(MessageViewSchema, "Posted message"),
        400: jsonResponse(z.object({ code: z.string(), message: z.string() }), "Invalid input or reply thread mismatch"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Chat, thread or reply target not found"),
        409: jsonResponse(z.object({ code: z.literal("THREAD_ARCHIVED"), message: z.string() }), "Thread is archived"),
        429: {
          ...jsonResponse(
            z.object({ code: z.literal("RATE_LIMITED").optional(), message: z.string() }),
            "Send or request rate limit reached",
          ),
          headers: { "Retry-After": { description: "Seconds until retry", schema: { type: "integer", minimum: 1 } } },
        },
      },
    }),
    validator("param", ConversationParamSchema, invalidInput),
    validator("json", SendMessageSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      const result = await chatService.messages.send({
        ...admission.data,
        input: c.req.valid("json"),
      });
      if (!result.ok) {
        if ("retryAfter" in result) c.header("Retry-After", String(result.retryAfter));
        return respond(c, result);
      }
      return respond(c, ok(result.data.message), result.data.created ? 201 : 200);
    },
  )
  .get(
    "/conversations/:conversation/shared",
    describeRoute({
      tags: ["Chat"],
      summary: "List shared images, documents, links and Cloud elements",
      description:
        "Newest messages first, up to 30 items per page. Within a message, refs precede links, then attachments in upload order. Omit thread for the whole chat or use general. Pass nextCursor unchanged with the same filters. Images and documents include only attachments from visible messages. Resource refs confer no access; resolve them with the reader's session.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SharedPageSchema, "Shared items and opaque continuation cursor"),
        400: jsonResponse(z.object({ code: z.string(), message: z.string() }), "Invalid filter or cursor"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Chat or thread not found"),
      },
    }),
    validator("param", ConversationParamSchema, invalidInput),
    validator("query", SharedQuerySchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(
        c,
        chatService.shared.list({
          ...admission.data,
          query: c.req.valid("query"),
        }),
      );
    },
  )
  .get(
    "/conversations/:conversation/events",
    auth.requireRole("authenticated"),
    describeRoute({
      tags: ["Chat"],
      summary: "Read item events in a system conversation",
      ...requiresAuth,
      description:
        "Reads the owning application's activity with the request's caller. Only system conversations are supported. Select an item thread or all (default). Newest first, at most 100 rows. Follow nextCursor with cursor; before and after are exclusive ISO datetime bounds. Events do not affect messages, unread state, previews, or notifications. An unavailable owner returns an empty page with unavailable: true; denied access returns 404.",
      responses: {
        200: jsonResponse(ItemEventsPageSchema, "Item events and continuation cursor"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Conversation or thread not readable"),
      },
    }),
    validator("param", ConversationParamSchema, invalidInput),
    validator("query", ItemEventsQuerySchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, fail({ code: "NOT_FOUND", status: 404, message: messages(context(c)).notFound }));
      return respond(
        c,
        chatService.itemEvents.list({
          ...admission.data,
          timeZone: getTimeZone(c),
          query: c.req.valid("query"),
        }),
      );
    },
  )
  .get(
    "/conversations/:conversation/messages",
    description("Page through chat history", MessagePageSchema),
    validator("param", ConversationParamSchema, invalidInput),
    validator("query", MessageQuerySchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(c, chatService.messages.list({ ...admission.data, query: c.req.valid("query") }));
    },
  )
  .patch(
    "/conversations/:conversation/messages/:message",
    description("Edit your own message within ten minutes", MessageViewSchema),
    validator("param", MessageParamSchema, invalidInput),
    validator("json", EditMessageSchema, invalidInput),
    async (c) => {
      const input = context(c);
      const scope = requireWriteScope(input);
      if (!scope.ok) return respond(c, scope);
      const admission = await resolveConversation({ ...input, conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(
        c,
        chatService.messages.edit({
          ...admission.data,
          messageId: c.req.valid("param").message,
          input: c.req.valid("json"),
        }),
      );
    },
  )
  .delete(
    "/conversations/:conversation/messages/:message",
    description("Delete your own message within ten minutes", MessageViewSchema),
    validator("param", MessageParamSchema, invalidInput),
    validator("json", DeleteMessageSchema, invalidInput),
    async (c) => {
      const input = context(c);
      const scope = requireWriteScope(input);
      if (!scope.ok) return respond(c, scope);
      const admission = await resolveConversation({ ...input, conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(
        c,
        chatService.messages.delete({
          ...admission.data,
          messageId: c.req.valid("param").message,
          input: c.req.valid("json"),
        }),
      );
    },
  )
  .get(
    "/conversations/:conversation/messages/:message/reactions",
    describeRoute({
      tags: ["Chat"],
      summary: "Read message reactions",
      ...requiresAuth,
      description: "First-reaction order, with up to 10 newest display names per emoji. Requires message read access.",
      responses: {
        200: jsonResponse(ReactionsSchema, "Reactions for this viewer"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Message unavailable"),
      },
    }),
    validator("param", MessageParamSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, fail({ code: "NOT_FOUND", status: 404, message: messages(context(c)).messageNotFound }));
      return respond(
        c,
        chatService.reactions.list({
          ...admission.data,
          messageId: c.req.valid("param").message,
        }),
      );
    },
  )
  .put(
    "/conversations/:conversation/messages/:message/reactions/:emoji",
    describeRoute({
      tags: ["Chat"],
      summary: "Add a message reaction",
      ...requiresAuth,
      description:
        "Idempotent. Only another sender’s message can receive a new reaction. Requires message read access and write/admin credential scope. One emoji grapheme, at most 32 UTF-8 bytes.",
      responses: {
        204: { description: "Reaction state saved" },
        400: jsonResponse(z.object({ code: z.string(), message: z.string() }), "Invalid emoji"),
        403: jsonResponse(z.object({ code: z.string(), message: z.string() }), "Own message or credential lacks write scope"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Message unavailable"),
        409: jsonResponse(
          z.object({ code: z.enum(["REACTION_PERSON_LIMIT", "REACTION_MESSAGE_LIMIT"]), message: z.string() }),
          "Reaction budget reached",
        ),
        429: {
          ...jsonResponse(z.object({ code: z.string().optional(), message: z.string() }), "Chat write rate limit reached"),
          headers: { "Retry-After": { description: "Seconds until retry", schema: { type: "integer", minimum: 1 } } },
        },
      },
    }),
    validator("param", ReactionParamSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, fail({ code: "NOT_FOUND", status: 404, message: messages(context(c)).messageNotFound }));
      const param = c.req.valid("param");
      const result = await chatService.reactions.set({
        ...admission.data,
        conversationId: param.conversation,
        messageId: param.message,
        emoji: param.emoji,
        on: true,
      });
      if (!result.ok) {
        if ("retryAfter" in result) c.header("Retry-After", String(result.retryAfter));
        return respond(c, result);
      }
      return c.body(null, 204);
    },
  )
  .delete(
    "/conversations/:conversation/messages/:message/reactions/:emoji",
    describeRoute({
      tags: ["Chat"],
      summary: "Remove a message reaction",
      ...requiresAuth,
      description:
        "Idempotent. Only another sender’s message can receive a new reaction. Requires message read access and write/admin credential scope. One emoji grapheme, at most 32 UTF-8 bytes.",
      responses: {
        204: { description: "Reaction state saved" },
        400: jsonResponse(z.object({ code: z.string(), message: z.string() }), "Invalid emoji"),
        403: jsonResponse(z.object({ code: z.string(), message: z.string() }), "Credential lacks write scope"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Message unavailable"),
        409: jsonResponse(
          z.object({ code: z.enum(["REACTION_PERSON_LIMIT", "REACTION_MESSAGE_LIMIT"]), message: z.string() }),
          "Reaction budget reached",
        ),
        429: {
          ...jsonResponse(z.object({ code: z.string().optional(), message: z.string() }), "Chat write rate limit reached"),
          headers: { "Retry-After": { description: "Seconds until retry", schema: { type: "integer", minimum: 1 } } },
        },
      },
    }),
    validator("param", ReactionParamSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, fail({ code: "NOT_FOUND", status: 404, message: messages(context(c)).messageNotFound }));
      const param = c.req.valid("param");
      const result = await chatService.reactions.set({
        ...admission.data,
        conversationId: param.conversation,
        messageId: param.message,
        emoji: param.emoji,
        on: false,
      });
      if (!result.ok) {
        if ("retryAfter" in result) c.header("Retry-After", String(result.retryAfter));
        return respond(c, result);
      }
      return c.body(null, 204);
    },
  )
  .get(
    "/conversations/:conversation/messages/:message",
    description("Read a message and its sequence position", MessageViewSchema),
    validator("param", MessageParamSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(
        c,
        chatService.messages.get({
          ...admission.data,
          messageId: c.req.valid("param").message,
        }),
      );
    },
  )
  .get(
    "/conversations/:conversation/changes",
    describeRoute({
      tags: ["Chat"],
      summary: "Catch up with chat changes",
      ...requiresAuth,
      responses: {
        200: jsonResponse(ChangesPageSchema, "Changes and snapshot watermark"),
        409: jsonResponse(
          z.object({ code: z.literal("RESYNC_REQUIRED"), message: z.string() }),
          "Watermark exceeds the restored chat head",
        ),
      },
    }),
    validator("param", ConversationParamSchema, invalidInput),
    validator("query", ChangesQuerySchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(c, chatService.messages.changes({ ...admission.data, query: c.req.valid("query") }));
    },
  )
  .get(
    "/conversations/:conversation/mention-candidates",
    describeRoute({
      tags: ["Chat"],
      summary: "Find mention candidates in a conversation",
      ...requiresAuth,
      description:
        "Up to 20 active principals as { principal: { type, id }, name, agent }, excluding the caller. Direct members plus conversation authors; system chats list authors only. q matches name or word prefixes case-insensitively and accepts at most 100 characters. thread defaults to general. Uses the same request limiter as member searches.",
      responses: {
        200: jsonResponse(MentionCandidatesSchema, "Mention candidates"),
        400: jsonResponse(z.object({ code: z.literal("BAD_INPUT"), message: z.string() }), "Invalid search or thread selector"),
        404: jsonResponse(z.object({ code: z.literal("NOT_FOUND"), message: z.string() }), "Chat or thread unavailable"),
      },
    }),
    validator("param", ConversationParamSchema, invalidInput),
    validator("query", MentionCandidateQuerySchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(
        c,
        chatService.mentions.candidates({
          ...admission.data,
          query: c.req.valid("query"),
        }),
      );
    },
  )
  .get(
    "/conversations/:conversation/members",
    description("Read people and group chat members", MemberPageSchema),
    validator("param", ConversationParamSchema, invalidInput),
    validator("query", MemberQuerySchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      const { q, cursor } = c.req.valid("query");
      return respond(
        c,
        chatService.conversations.members.list({
          ...admission.data,
          query: { q, ...(cursor ? { cursor: JSON.stringify(cursor) } : {}) },
        }),
      );
    },
  )
  .post(
    "/conversations/:conversation/members/preview",
    auth.readOnly,
    description("Preview people joining a chat through people and groups", MemberPreviewSchema),
    validator("param", ConversationParamSchema, invalidInput),
    validator("json", AddMembersSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      return respond(
        c,
        chatService.conversations.members.preview({
          ...admission.data,
          input: c.req.valid("json"),
        }),
      );
    },
  )
  .post(
    "/conversations/:conversation/members",
    description("Add people and groups to a chat", ChangeSchema),
    validator("param", ConversationParamSchema, invalidInput),
    validator("json", AddMembersSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      const management = await conversationAccess(admission.data, "admin");
      if (!management.ok) {
        await audit.recordResult({
          action: "chat.member.add",
          actor: auditActor(admission.data.actor),
          target: { type: "chat_conversation", id: admission.data.conversationId },
          requestId: admission.data.requestId,
          result: management,
        });
        return respond(c, management);
      }
      return respond(
        c,
        chatService.conversations.members.add({
          ...admission.data,
          input: c.req.valid("json"),
        }),
      );
    },
  )
  .patch(
    "/conversations/:conversation/members/:accessId",
    description("Change a direct member's permission", SuccessSchema),
    validator("param", MemberParamSchema, invalidInput),
    validator("json", UpdateMemberSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      const management = await conversationAccess(admission.data, "admin");
      if (!management.ok) {
        await audit.recordResult({
          action: "chat.member.update",
          actor: auditActor(admission.data.actor),
          target: { type: "chat_conversation", id: admission.data.conversationId },
          requestId: admission.data.requestId,
          result: management,
        });
        return respond(c, management);
      }
      return respond(
        c,
        chatService.conversations.members.update({
          ...admission.data,
          accessId: c.req.valid("param").accessId,
          input: c.req.valid("json"),
        }),
      );
    },
  )
  .delete(
    "/conversations/:conversation/members/:accessId",
    description("Remove a person or group member", MemberRemovalSchema),
    validator("param", MemberParamSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      const management = await conversationAccess(admission.data, "admin");
      if (!management.ok) {
        await audit.recordResult({
          action: "chat.member.remove",
          actor: auditActor(admission.data.actor),
          target: { type: "chat_conversation", id: admission.data.conversationId },
          requestId: admission.data.requestId,
          result: management,
        });
        return respond(c, management);
      }
      return respond(
        c,
        chatService.conversations.members.remove({
          ...admission.data,
          accessId: c.req.valid("param").accessId,
        }),
      );
    },
  )
  .post(
    "/conversations/:conversation/leave",
    description("Leave a chat, handing over management when needed", LeaveResultSchema),
    validator("param", ConversationParamSchema, invalidInput),
    validator("json", LeaveSchema, invalidInput),
    async (c) => {
      const admission = await resolveConversation({ ...context(c), conversationId: c.req.valid("param").conversation });
      if (!admission.ok) return respond(c, admission);
      const input = c.req.valid("json");
      const management = await conversationAccess(admission.data, input.successor ? "admin" : "read");
      if (!management.ok) {
        await audit.recordResult({
          action: "chat.member.leave",
          actor: auditActor(admission.data.actor),
          target: { type: "chat_conversation", id: admission.data.conversationId },
          requestId: admission.data.requestId,
          result: management,
        });
        return respond(c, management);
      }
      return respond(
        c,
        chatService.conversations.leave({
          ...admission.data,
          input,
        }),
      );
    },
  );

export default app;
export type ApiType = typeof app;
