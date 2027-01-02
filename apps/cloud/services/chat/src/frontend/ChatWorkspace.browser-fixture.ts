import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CloudResourceRef } from "@k2b/cloud/contracts";
import type { Server, ServerWebSocket } from "bun";
import { z } from "zod";
import { recordTestServer } from "../../../../../../packages/ui/test/browser";
import { iconFontFile, iconSheet } from "../../../../../../packages/ui/test/icon-font";
import { chatMessages } from "../messages";
import {
  AddMembersSchema,
  type AttachmentView,
  CHANGES_PAGE_SIZE,
  ChangeSchema,
  CONVERSATION_PAGE_SIZE,
  ConversationQuerySchema,
  ConversationSchema,
  CreateConversationSchema,
  CreateOutcomeSchema,
  CreateThreadSchema,
  ExistingMatchSchema,
  type ForYouItemSchema,
  type ItemEventSchema,
  LeaveResultSchema,
  LeaveSchema,
  MAX_EXISTING_MATCHES,
  MAX_THREADS,
  MarkUnreadSchema,
  MEMBER_PAGE_SIZE,
  MemberPageSchema,
  MemberPreviewSchema,
  type MemberPrincipal,
  MemberQuerySchema,
  MemberRemovalSchema,
  MemberSchema,
  type MessageViewSchema,
  type NotificationsSchema,
  NotificationUpdateSchema,
  PEOPLE_PAGE_SIZE,
  PeoplePageSchema,
  PeopleQuerySchema,
  PermissionSchema,
  PersonalConversationSchema,
  READ_ALL_BATCH,
  READ_ALL_CONFIRM_FROM,
  ReadAllSchema,
  ReadSchema,
  readStart,
  SendMessageSchema,
  SidebarPreferencesSchema,
  SuccessSchema,
  type SystemMessage,
  type ThreadListSchema,
  type ThreadSchema,
  UNREAD_CAP,
  UpdateConversationSchema,
  UpdateMemberSchema,
  UpdateThreadSchema,
} from "../service/contracts";
import { messagePreview } from "../system-messages";
import type { ChatWorkspaceProps } from "./ChatWorkspace.island";

type Conversation = z.infer<typeof ConversationSchema>;
type Message = z.infer<typeof MessageViewSchema>;
type Person = { id: string; name: string };
type ServiceAccount = {
  id: string;
  name: string;
  status?: "active" | "disabled";
  /** Whose it is: a person's, or an object's. Without one it belongs to the organization. */
  owner?: Person | "object";
};
type Group = { id: string; name: string; size: number };
type Member = z.infer<typeof MemberSchema>;
type Permission = z.infer<typeof PermissionSchema>;
/** A thread as the in-memory server keeps it: the viewer's read state lives on the thread. */
type ThreadEntry = {
  resource?: z.infer<typeof ThreadSchema>["resource"];
  following?: boolean;
  id: string;
  name: string;
  description: string | null;
  archived: boolean;
  read: { lastReadSeq: number | null; unreadFromSeq: number | null } | null;
  createdAt: string;
  lastActivityAt: string;
};
type Chat = {
  discovery?: {
    principal: { type: "authenticated" } | { type: "group"; groupId: string };
    permission: "read" | "write";
    displayName: string;
  }[];
  conversation: Conversation;
  messages: Message[];
  members: Member[];
  archived: boolean;
  threads: ThreadEntry[];
};
type Subscription = { socket: ServerWebSocket<unknown>; id: string; channel: string; scope: { conversation?: string } };

/** Midday in Berlin keeps even the longest seeded history on one fixed calendar day. */
export const chatTestNow = new Date("2026-10-14T10:00:00.000Z");

/**
 * Starts the page's wall clock at the harness clock and lets it flow from there; each new document starts again at that
 * instant. Only `Date` changes: Playwright's `clock` also replaces timers, animation frames, and `performance`, and
 * WebKit then stops reporting reads in the read-state tests.
 */
export const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

export const viewer: Person = { id: "11111111-1111-4111-8111-111111111111", name: "Robin Example" };
export const nora: Person = { id: "22222222-2222-4222-8222-222222222222", name: "Nora Weber" };
export const tobias: Person = { id: "33333333-3333-4333-8333-333333333333", name: "Tobias Brandt" };

const threadId = (chat: string, index: number) => `T${chat.slice(-3)}${index.toString(36).padStart(2, "0")}`;

const ui = new URL("../../../../../../packages/ui/", import.meta.url).pathname;
const buildHarness = async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const outputDirectory = await mkdtemp(resolve(tmpdir(), "chat-harness-"));
  try {
    const build = await Bun.build({
      entrypoints: [new URL("./ChatWorkspace.browser-harness.tsx", import.meta.url).pathname],
      target: "browser",
      format: "esm",
      splitting: true,
      outdir: outputDirectory,
      naming: { entry: "harness.js", chunk: "[name]-[hash].[ext]" },
      conditions: ["browser"],
      plugins: [
        {
          name: "solid-chat-workspace-test",
          setup(builder) {
            // Exercise the current shared component source without a separate UI build.
            builder.onResolve({ filter: /^@k2b\/ui$/ }, () => ({ path: resolve(ui, "src/index.ts") }));
            builder.onResolve({ filter: /^@k2b\/ui\/v2$/ }, () => ({ path: resolve(ui, "src/v2/index.ts") }));
            builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
              const result = await transformAsync(await Bun.file(path).text(), {
                filename: path,
                babelrc: false,
                configFile: false,
                presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
              });
              return { contents: result.code, loader: "js" };
            });
          },
        },
      ],
    });
    if (!build.success) throw new AggregateError(build.logs, "Chat workspace harness build failed");
    return new Map<string, string>(
      await Promise.all(build.outputs.map(async (output) => [`/${output.path.split("/").pop()}`, await output.text()] as const)),
    );
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
};
const buildCss = async (entry: string): Promise<string> => {
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../../../packages/cloud/", import.meta.url).pathname))
  ).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

// The fonts Core serves, so rows have their real heights and icons show.
const uiDist = dirname(fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css")));
const fonts = async () => (await Bun.file(resolve(uiDist, "onest.css")).text()).replaceAll("./fonts/", "/fonts/") + iconSheet();

const chatId = (index: number) => `Chat${index.toString(36).padStart(2, "0")}`;
const messageId = (chat: string, seq: number) => `${chat}${String(seq).padStart(4, "0")}`;

/**
 * A browser page with the real chat workspace against an in-memory chat server: the REST routes the island uses and
 * the live socket. Tests add messages from others with `receive`, which the server stores and delivers live like
 * the chat app does, and make the next sends fail with `failSends`.
 */
export const startChatHarness = async (
  options: { client?: boolean; autoMount?: boolean; renderPage?: (request: Request) => Promise<Response> } = {},
) => {
  const started = performance.now();
  const now = () => new Date(chatTestNow.getTime() + (performance.now() - started));
  const [harness, css, fontCss] = await Promise.all([
    options.client === false ? new Map<string, string>() : buildHarness(),
    Promise.all([
      // Production order (define-app.ts): the layer statement, the app's stylesheet, then Cloud's global one, so an
      // app selector that only ties with a shared one loses here as it does in production.
      buildCss(resolve(import.meta.dir, "../styles/app.css")),
      buildCss(resolve(import.meta.dir, "../../../../../../packages/cloud/src/styles/global.css")),
    ]).then((parts) => ["@layer properties, theme, base, components, utilities;", ...parts].join("\n")),
    fonts(),
  ]);
  const chats = new Map<string, Chat>();
  const createIntents = new Map<string, string>();
  const people = new Map([viewer, nora, tobias].map((person) => [person.id, person]));
  const groups = new Map<string, Group>();
  const serviceAccounts = new Map<string, ServiceAccount>();
  const subscriptions: Subscription[] = [];
  const events: { cursor: number; channel: string; chat: string; data: unknown }[] = [];
  let cursor = 0;
  let nextChat = 0;
  let nextAccess = 0;
  let nextPerson = 0;
  let failing = 0;
  let refusingQuotes = 0;
  // While set, a send waits to be stored and delivered live, then waits again before the server answers it.
  let heldSends: { stored: Promise<void>; answered: Promise<void> } | null = null;
  let failingReactions = 0;
  let failingMutations = 0;
  const reactionRequests: { method: string; messageId: string; emoji?: string }[] = [];
  let failingUnread = 0;
  // Notification level writes; the next ones can fail.
  let failingNotifications = 0;
  const notificationWrites: z.infer<typeof NotificationUpdateSchema>[] = [];
  let failingThreads = 0;
  let failingShared = 0;
  // Uploaded files of the made-up server: bytes and view, like chat.attachments; the next uploads can fail.
  const uploads = new Map<string, { view: AttachmentView; bytes: ArrayBuffer }>();
  let failingUploads = 0;
  const discarded: string[] = [];
  // Changes the owning app reports for a Space or notebook chat, as GET …/events answers them.
  const itemEvents = new Map<string, z.infer<typeof ItemEventSchema>[]>();
  let failingItemEvents = 0;
  /** Every read of a chat's shared list, in order. */
  const sharedReads: string[] = [];
  let failingSystems = 0;
  let systemThreadPageSize = 100;
  const systemRequests: { path: string; query: Record<string, string> }[] = [];
  const containers = new Map<string, { ref: CloudResourceRef; name: string; chat: string | null }>();
  // Elements of a made-up "spaces" app that messages can share; a card reads them with the viewer's access.
  const elements = new Map<
    string,
    {
      id: string;
      title: string;
      context: string;
      readable: boolean;
      type?: string;
      parent?: CloudResourceRef;
      kind?: "task" | "event" | "note";
      done?: boolean;
      status?: string;
    }
  >();
  let readerCalls = 0;
  const query = (localId: string) => ({
    localId,
    title: "Read a task",
    description: "Reads one task.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    dataSchema: { type: "object", properties: {}, additionalProperties: true },
    schemaHash: "0".repeat(64),
    openWorld: false,
  });
  const catalog = {
    protocolVersion: 2,
    apps: [
      {
        appId: "spaces",
        appName: "Spaces",
        appIcon: "ti ti-layout-kanban",
        appDescription: "",
        manifest: {
          protocolVersion: 2,
          appId: "spaces",
          manifestHash: "0".repeat(64),
          types: [
            { localId: "task", title: "Task", description: "A task.", icon: "ti ti-circle", color: "emerald", reader: "task.read" },
            { localId: "item", title: "Item", description: "An item.", icon: "ti ti-circle", reader: "task.read" },
          ],
          queries: [query("task.read")],
          actions: [],
          commands: [],
        },
      },
    ],
    page: { hasMore: false },
  };
  const reads: { chat: string; seq: number }[] = [];
  // Which part of the chat each read named: "general", "all", or a thread.
  const readViews: { chat: string; seq: number; thread: string }[] = [];
  const posted: {
    chat: string;
    clientId: string;
    body: string;
    thread?: string;
    replyTo?: string;
    quotes?: { message: string; text: string }[];
    refs?: CloudResourceRef[];
    attachments?: string[];
    mentions?: { start: number; end: number; principal: { type: string; id: string } }[];
  }[] = [];
  const discoveryUpdates: { entries: unknown[]; name?: string; purpose?: string; revision?: string }[] = [];

  /** What the server refuses an audience for, in its words. */
  const refuseDiscovery = (entries: readonly Pick<NonNullable<Chat["discovery"]>[number], "principal">[]) => {
    const refused = entries.some(({ principal }) => principal.type === "authenticated" && !allowAuthenticated)
      ? "authenticatedDiscoveryDisabled"
      : entries.some(({ principal }) => principal.type === "group" && !groups.has(principal.groupId))
        ? "groupUnavailable"
        : undefined;
    return refused && Response.json({ code: "BAD_INPUT", message: chatMessages.resolve(["en"]).t[refused] }, { status: 400 });
  };

  const ownerOf = ({ owner }: ServiceAccount): Pick<Member, "serviceAccountOwner" | "serviceAccountOwnerName" | "yours"> =>
    typeof owner === "object"
      ? { serviceAccountOwner: "person", serviceAccountOwnerName: owner.name, ...(owner.id === viewer.id ? { yours: true } : {}) }
      : { serviceAccountOwner: owner ?? "organization" };
  const principalId = (principal: MemberPrincipal) =>
    principal.type === "user" ? principal.userId : principal.type === "group" ? principal.groupId : principal.serviceAccountId;
  const makeMember = (principal: MemberPrincipal, permission: Permission, addedAt: string): Member => {
    const id = principalId(principal);
    const group = principal.type === "group" ? groups.get(id) : undefined;
    return MemberSchema.parse({
      accessId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(++nextAccess).padStart(12, "0")}`,
      principal,
      displayName:
        principal.type === "user" ? people.get(id)!.name : principal.type === "group" ? group!.name : serviceAccounts.get(id)!.name,
      ...(principal.type === "service_account" ? ownerOf(serviceAccounts.get(id)!) : {}),
      guest: false,
      deactivated: false,
      groupSize: group?.size ?? null,
      permission,
      addedAt,
    });
  };
  const managers = (chat: Chat) =>
    chat.members.filter((member) => member.principal.type !== "group" && !member.deactivated && member.permission === "admin").length;
  const refreshMembers = (chat: Chat) => {
    const others = chat.members.filter((member) => member.principal.type !== "user" || member.principal.userId !== viewer.id);
    const derived =
      others.length === 0
        ? "You"
        : others.length === 1
          ? others[0]!.displayName
          : // Like the server's titles: three names, then an ellipsis.
            [
              ...others
                .slice(0, 3)
                .map((member) => (member.principal.type === "group" ? member.displayName : member.displayName.split(" ")[0])),
              ...(others.length > 3 ? ["…"] : []),
            ].join(", ");
    chat.conversation = {
      ...chat.conversation,
      title: chat.conversation.name ?? derived,
      memberCount: chat.members.reduce((count, member) => count + (member.groupSize ?? 1), 0),
    };
  };
  const entryFor = (chat: Chat, principal: MemberPrincipal) =>
    chat.members.find((member) => member.principal.type === principal.type && principalId(member.principal) === principalId(principal));
  const joiningMembers = (chat: Chat, members: MemberPrincipal[]) => members.filter((principal) => !entryFor(chat, principal));
  /** As the server: whoever is there already changes nothing, unless it is a paused account, which only its owner adds again. */
  const refuseMembers = (members: MemberPrincipal[], chat?: Chat) => {
    const refused = members.some((principal) => {
      const entry = chat && entryFor(chat, principal);
      if (principal.type !== "service_account" || (entry && !entry.atRest)) return false;
      const account = serviceAccounts.get(principal.serviceAccountId);
      return !account || account.status === "disabled" || (typeof account.owner === "object" && account.owner.id !== viewer.id);
    });
    return refused && Response.json({ code: "BAD_INPUT", message: chatMessages.resolve(["en"]).t.memberUnavailable }, { status: 400 });
  };

  const deliver = (channel: string, chat: string, data: unknown) => {
    cursor += 1;
    events.push({ cursor, channel, chat, data });
    for (const subscription of subscriptions) {
      if (subscription.channel !== channel || (channel === "conversation" && subscription.scope.conversation !== chat)) continue;
      subscription.socket.send(JSON.stringify({ t: "event", id: subscription.id, cursor: `c.${cursor}`, data }));
    }
  };
  // Each thread reads from its own position, falling back to where the viewer joined; General from the chat's.
  const startOf = (chat: Chat, thread: string | null) => {
    const read = chat.conversation.read;
    if (read === null) return null;
    if (thread === null) return readStart(read);
    const own = chat.threads.find((entry) => entry.id === thread)?.read ?? null;
    return readStart({ lastReadSeq: own?.lastReadSeq ?? null, unreadFromSeq: own?.unreadFromSeq ?? null, joinedSeq: read.joinedSeq });
  };
  const unreadIn = (chat: Chat, thread: string | null) => {
    const start = startOf(chat, thread);
    return start === null
      ? 0
      : Math.min(
          UNREAD_CAP,
          chat.messages.filter(
            (message) => message.thread === thread && message.seq > start && message.kind === "text" && message.author.id !== viewer.id,
          ).length,
        );
  };
  const lastIn = (chat: Chat, thread: string | null) => {
    const message = chat.messages.findLast((entry) => entry.thread === thread && entry.kind === "text" && !entry.deletedAt);
    return message
      ? { id: message.id, author: message.author, preview: messagePreview(message.body ?? ""), createdAt: message.createdAt }
      : null;
  };
  const threadList = (chat: Chat): z.infer<typeof ThreadListSchema> => ({
    general: { unread: unreadIn(chat, null), lastMessage: lastIn(chat, null) },
    items: [...chat.threads]
      .sort(
        (a, b) =>
          Number(a.archived) - Number(b.archived) ||
          (a.archived ? a.name.localeCompare(b.name) : b.lastActivityAt.localeCompare(a.lastActivityAt)),
      )
      .map(
        (thread): z.infer<typeof ThreadSchema> => ({
          ...(thread.following === undefined ? {} : { following: thread.following }),
          resource: thread.resource,
          id: thread.id,
          name: thread.name,
          description: thread.description,
          archived: thread.archived,
          unread: unreadIn(chat, thread.id),
          read: thread.read,
          lastMessage: lastIn(chat, thread.id),
          lastActivityAt: thread.lastActivityAt,
          createdAt: thread.createdAt,
        }),
      ),
  });
  /** As the server: a place's General stream brings its four most recent discussions, its cards, not the directory. */
  const generalCards = (chat: Chat, view: string) => {
    const list = threadList(chat);
    if (chat.conversation.kind !== "system" || view !== "general") return list;
    const recent = [...list.items].sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || a.id.localeCompare(b.id));
    return { ...list, items: recent.slice(0, 4), nextCursor: recent.length > 4 ? recent[3]!.id : null };
  };
  const project = (chat: Chat) => {
    const unread = [null, ...chat.threads.map((thread) => thread.id)].reduce((sum, thread) => sum + unreadIn(chat, thread), 0);
    chat.conversation = {
      ...chat.conversation,
      threads: chat.threads.filter((thread) => !thread.archived).length,
      unread: Math.min(UNREAD_CAP, unread),
    };
    return chat.conversation;
  };
  const update = (id: string, changed: boolean, touched: readonly string[] = []) => {
    const chat = chats.get(id)!;
    const conversation = project(chat);
    if (!conversation.read) throw new Error("Read update has no participant");
    const threads = touched.map((thread) => {
      const entry = chat.threads.find((candidate) => candidate.id === thread)!;
      return {
        id: thread,
        lastReadSeq: entry.read?.lastReadSeq ?? null,
        unreadFromSeq: entry.read?.unreadFromSeq ?? null,
        unread: unreadIn(chat, thread),
      };
    });
    const data = { threads, conversationId: id, ...conversation.read, unread: conversation.unread, asOfRev: conversation.rev };
    if (changed) deliver("me", id, { type: "read", ...data });
    return data;
  };
  // The same monotonic rule as General, on a thread's own read state.
  const readThread = (chat: Chat, thread: ThreadEntry, seq: number) => {
    const s = Math.min(seq, chat.messages.length);
    const state = thread.read ?? { lastReadSeq: null, unreadFromSeq: null };
    const last = Math.max(state.lastReadSeq ?? s, s);
    const from = state.unreadFromSeq;
    const next = from !== null && s >= from ? (s + 1 <= last ? s + 1 : null) : from;
    const changed = thread.read === null || state.lastReadSeq !== last || from !== next;
    thread.read = { lastReadSeq: last, unreadFromSeq: next };
    return changed;
  };
  const read = (id: string, seq: number, view = "general") => {
    const chat = chats.get(id)!;
    if (view !== "general") {
      const targets = view === "all" ? chat.threads : chat.threads.filter((thread) => thread.id === view);
      const touched = targets.filter((thread) => readThread(chat, thread, seq)).map((thread) => thread.id);
      if (view !== "all") return update(id, touched.length > 0, touched);
      const general = readGeneral(id, seq);
      return touched.length ? update(id, true, touched) : general;
    }
    return readGeneral(id, seq);
  };
  const readGeneral = (id: string, seq: number) => {
    const chat = chats.get(id)!;
    const previous = chat.conversation.read;
    const s = Math.min(seq, chat.messages.length);
    const state = previous ?? { lastReadSeq: s, unreadFromSeq: null, joinedSeq: s };
    const last = Math.max(state.lastReadSeq ?? s, s);
    const from = state.unreadFromSeq;
    const next = from !== null && s >= from ? (s + 1 <= last ? s + 1 : null) : from;
    chat.conversation = { ...chat.conversation, read: { ...state, lastReadSeq: last, unreadFromSeq: next } };
    return update(id, previous === null || state.lastReadSeq !== last || from !== next);
  };
  const markUnread = (id: string, message?: string) => {
    const chat = chats.get(id)!;
    const target = message
      ? chat.messages.find((item) => item.id === message)
      : chat.messages.findLast((item) => item.kind === "text" && item.author.id !== viewer.id);
    if (message && !target) return null;
    const thread = target?.thread ? chat.threads.find((entry) => entry.id === target.thread) : undefined;
    if (thread && target) {
      const base = Math.max(thread.read?.lastReadSeq ?? 0, chat.conversation.read?.joinedSeq ?? 0);
      const changed = target.seq <= base && target.seq !== thread.read?.unreadFromSeq;
      if (changed) thread.read = { lastReadSeq: thread.read?.lastReadSeq ?? null, unreadFromSeq: target.seq };
      return update(id, changed, [thread.id]);
    }
    const previous = chat.conversation.read;
    const state = previous ?? { lastReadSeq: null, unreadFromSeq: null, joinedSeq: chat.messages.length };
    const from = target?.seq ?? chat.messages.length;
    const base = Math.max(state.lastReadSeq ?? 0, state.joinedSeq);
    const changed = from >= 1 && from <= base && from !== state.unreadFromSeq;
    chat.conversation = { ...chat.conversation, read: { ...state, unreadFromSeq: changed ? from : state.unreadFromSeq } };
    return update(id, previous === null || changed);
  };
  const append = (
    chat: string,
    author: Person,
    body: string,
    at: Date,
    kind: "text" | "system" = "text",
    target: {
      thread?: string | null;
      replyTo?: string;
      quotes?: { message: string; text: string }[];
      refs?: CloudResourceRef[];
      attachments?: AttachmentView[];
      clientId?: string;
    } = {},
  ) => {
    const entry = chats.get(chat)!;
    const seq = entry.messages.length + 1;
    const rev = entry.conversation.rev + 1;
    const original = target.replyTo ? entry.messages.find((message) => message.id === target.replyTo) : undefined;
    // As on the server, quotes and a reply lie in one thread, which the message goes to.
    const quoted = (target.quotes ?? []).map((quote) => ({
      quote,
      source: entry.messages.find((message) => message.id === quote.message)!,
    }));
    const thread = original ? original.thread : quoted.length ? quoted[0]!.source.thread : (target.thread ?? null);
    const message: Message = {
      via: null,
      clientId: target.clientId ?? null,
      reactions: [],
      mentions: [],
      refs: target.refs ?? [],
      attachments: target.attachments ?? [],
      thread,
      replyTo: original
        ? { id: original.id, author: original.author, preview: original.body ?? "", attachments: original.attachments }
        : null,
      quotes: quoted.map(({ quote, source }) => ({ id: source.id, author: source.author, text: quote.text })),
      id: messageId(chat, seq),
      conversationId: chat,
      seq,
      rev,
      kind,
      author: { type: "user", ...author },
      body: kind === "text" ? body : null,
      system: kind === "system" ? { code: "conversation_created", params: {} } : null,
      systemText: kind === "system" ? `${author.name} created the chat.` : null,
      createdAt: at.toISOString(),
    };
    entry.messages.push(message);
    const owner = thread ? entry.threads.find((candidate) => candidate.id === thread) : undefined;
    if (owner && kind === "text") owner.lastActivityAt = message.createdAt;
    entry.conversation = {
      ...entry.conversation,
      rev,
      ...(kind === "text"
        ? {
            lastActivityAt: message.createdAt,
            lastMessage: {
              thread: thread ? { id: thread, name: entry.threads.find((candidate) => candidate.id === thread)!.name } : null,
              id: message.id,
              author: message.author,
              preview: messagePreview(body),
              createdAt: message.createdAt,
            },
          }
        : {}),
    };
    project(entry);
    return message;
  };
  // Who reacted with which emoji, per message; the viewer's views count them and mark their own.
  const reactors = new Map<string, Map<string, Set<string>>>();
  const reactionView = (messageId: string) =>
    [...(reactors.get(messageId) ?? new Map<string, Set<string>>())]
      .filter(([, people]) => people.size > 0)
      .map(([emoji, people]) => ({ emoji, count: people.size, own: people.has(viewer.id) }));
  /** Adds or removes a reaction as the server does: the message's revision moves and a hint goes out. */
  const setReaction = (chat: string, messageId: string, personId: string, emoji: string, on: boolean) => {
    const entry = chats.get(chat)!;
    const message = entry.messages.find((candidate) => candidate.id === messageId);
    if (!message) return false;
    const byEmoji = reactors.get(messageId) ?? new Map<string, Set<string>>();
    reactors.set(messageId, byEmoji);
    const people = byEmoji.get(emoji) ?? new Set<string>();
    byEmoji.set(emoji, people);
    if (people.has(personId) === on) return true;
    if (on) people.add(personId);
    else people.delete(personId);
    const rev = entry.conversation.rev + 1;
    entry.conversation = { ...entry.conversation, rev };
    message.rev = rev;
    message.reactions = reactionView(messageId);
    deliver("conversation", chat, { type: "reactions", conversationId: chat, messageId, rev });
    return true;
  };
  const publish = (message: Message) => {
    const { systemText: _, ...live } = message;
    deliver("conversation", message.conversationId, { type: "message", message: live });
    const { conversationId, id, seq, rev, kind, author, createdAt } = message;
    deliver("list", conversationId, {
      type: "summary",
      thread: message.thread,
      conversationId,
      id,
      seq,
      rev,
      kind,
      author,
      createdAt,
      preview: messagePreview(message.body ?? ""),
      mention: false,
    });
  };
  const announce = (chat: string, system: SystemMessage, text: string) => {
    const message = append(chat, viewer, "", new Date(chats.get(chat)!.conversation.lastActivityAt), "system");
    message.system = system;
    message.systemText = text;
    publish(message);
  };
  const revoke = (chat: string) => {
    publish(append(chat, nora, "", now(), "system"));
    chats.delete(chat);
    deliver("me", chat, { type: "membership", conversationId: chat });
  };

  /** A chat with `count` messages, alternating between the viewer and the others, one every `spacing` minutes. */
  const addChat = (options: {
    members: Person[];
    name?: string;
    count: number;
    end: Date;
    spacing?: number;
    permission?: Permission;
    unread?: number;
  }) => {
    const id = chatId(++nextChat);
    for (const person of options.members) people.set(person.id, person);
    const members = [...new Map([viewer, ...options.members].map((person) => [person.id, person])).values()];
    const others = options.members.filter((member) => member.id !== viewer.id);
    const title =
      options.name ??
      (others.length === 0 ? "You" : others.length === 1 ? others[0]!.name : others.map((member) => member.name.split(" ")[0]).join(", "));
    const spacing = (options.spacing ?? 3) * 60_000;
    const start = new Date(options.end.getTime() - options.count * spacing);
    chats.set(id, {
      conversation: {
        notifications: null,
        mentionsUnread: 0,
        threads: 0,
        channel: false,
        member: true,
        id,
        name: options.name ?? null,
        icon: null,
        purpose: null,
        title,
        memberCount: members.length,
        unread: 0,
        read: { lastReadSeq: null, unreadFromSeq: null, joinedSeq: 0 },
        archived: false,
        pinnedRank: null,
        withGuests: false,
        peerDeactivated: false,
        rev: 0,
        permission: options.permission ?? "admin",
        createdAt: start.toISOString(),
        lastActivityAt: start.toISOString(),
        lastMessage: null,
      },
      messages: [],
      members: members.map((person) =>
        makeMember(
          { type: "user", userId: person.id },
          person.id === viewer.id ? (options.permission ?? "admin") : "write",
          start.toISOString(),
        ),
      ),
      archived: false,
      threads: [],
    });
    append(id, viewer, "", start, "system");
    const lines = [
      "Morning! Did the delivery arrive?",
      "Yes, at 7. Two boxes are damaged.",
      "Can you send photos to the supplier?",
      "Already done. They answer **today**.",
      "Great, thanks. Then we keep the plan for Thursday.",
      "One more thing: the invoice lists 12 chairs, we ordered 10. I will ask them to correct it before we pay anything.",
    ];
    for (let index = 1; index < options.count; index += 1) {
      const author = index % 3 === 0 ? viewer : (others[index % others.length] ?? viewer);
      append(id, author, lines[index % lines.length]!, new Date(start.getTime() + index * spacing));
    }
    const chat = chats.get(id)!;
    const incoming = chat.messages.filter((message) => message.kind === "text" && message.author.id !== viewer.id);
    const firstUnread = options.unread ? incoming.slice(-options.unread)[0] : undefined;
    chat.conversation.read = { lastReadSeq: firstUnread ? firstUnread.seq - 1 : chat.messages.length, unreadFromSeq: null, joinedSeq: 0 };
    project(chat);
    return id;
  };

  const page = (chat: Chat, query: URLSearchParams) => {
    const before = query.get("before");
    const after = query.get("after");
    const view = query.get("thread");
    const all = chat.messages;
    const selected = view ? all.filter((message) => (view === "general" ? message.thread === null : message.thread === view)) : all;
    const items = after
      ? selected.filter((message) => message.seq > Number(after)).slice(0, 50)
      : selected.filter((message) => (before ? message.seq < Number(before) : true)).slice(-50);
    return {
      items,
      seqHead: all.length,
      rev: chat.conversation.rev,
      from: after ? Number(after) + 1 : items.length === 50 ? items[0]!.seq : 1,
      to: before ? Number(before) - 1 : after && items.length === 50 ? items.at(-1)!.seq : all.length,
    };
  };
  let allowAuthenticated = true;
  let collapsed: string[] = [];
  // "For you" as the server answers it, set by the test; failing reads answer 503.
  let forYou: z.infer<typeof ForYouItemSchema>[] = [];
  let failingForYou = 0;
  const forYouFails = () => {
    if (failingForYou <= 0) return false;
    failingForYou -= 1;
    return true;
  };
  // The list's search as the server answers it: member chats and Space or notebook chats by title, their named threads,
  // and the Spaces and notebooks without a chat that a test adds; at most eight.
  let emptyContainerHits: { ref: { type: "spaces.space" | "notebooks.notebook"; id: string }; name: string }[] = [];
  let searchSystemUnavailable = false;
  let failingSearch = 0;
  const searchQueries: string[] = [];
  const list = (archived = false, unread = false, ids?: string[], cursor?: z.infer<typeof ConversationQuerySchema>["cursor"]) => {
    const items = [...chats.values()]
      .map((chat) => chat.conversation)
      .filter(
        (row) =>
          row.kind !== "system" &&
          row.member &&
          row.archived === archived &&
          (!ids || ids.includes(row.id)) &&
          (!unread || row.unread > 0 || row.read?.unreadFromSeq != null) &&
          (!cursor ||
            (row.pinnedRank ?? 2147483647) > cursor.rank ||
            ((row.pinnedRank ?? 2147483647) === cursor.rank &&
              (row.lastActivityAt < cursor.at || (row.lastActivityAt === cursor.at && row.id < cursor.id)))),
      )
      .sort(
        (a, b) =>
          (a.pinnedRank ?? 2147483647) - (b.pinnedRank ?? 2147483647) ||
          b.lastActivityAt.localeCompare(a.lastActivityAt) ||
          b.id.localeCompare(a.id),
      );
    const page = items.slice(0, CONVERSATION_PAGE_SIZE);
    const last = page.at(-1);
    return {
      items: page,
      forYouUnread: forYou.filter((item) => item.unread).length,
      nextCursor:
        items.length > CONVERSATION_PAGE_SIZE && last
          ? JSON.stringify({ at: last.lastActivityAt, id: last.id, rank: last.pinnedRank ?? 2147483647 })
          : null,
    };
  };
  const snapshot = (id: string, focus: string | null, view = "all") => {
    const chat = chats.get(id);
    if (!chat) return null;
    if (view !== "all" && view !== "general" && !chat.threads.some((thread) => thread.id === view)) return null;
    const selected =
      view === "all" ? chat.messages : chat.messages.filter((message) => message.thread === (view === "general" ? null : view));
    const target = focus ? selected.find((message) => message.id === focus) : undefined;
    // The first unread position among the threads the view shows.
    const views = view === "all" ? [null, ...chat.threads.map((thread) => thread.id)] : [view === "general" ? null : view];
    const firstUnread = selected.find(
      (message) =>
        message.kind === "text" &&
        message.author.id !== viewer.id &&
        views.includes(message.thread) &&
        message.seq > (startOf(chat, message.thread) ?? Number.POSITIVE_INFINITY),
    );
    const position = target ? target.seq : !focus && firstUnread ? firstUnread.seq : null;
    const items = position === null ? selected.slice(-50) : selected.filter((message) => message.seq < position + 25).slice(-50);
    return {
      cursor: `c.${cursor}`,
      conversation: chat.conversation,
      threads: generalCards(chat, view),
      page: {
        items,
        seqHead: chat.messages.length,
        rev: chat.conversation.rev,
        from: items.length === 50 ? items[0]!.seq : 1,
        to: position === null ? chat.messages.length : Math.min(position + 24, chat.messages.length),
      },
      focus: target?.id ?? null,
    };
  };

  const viewProps = (
    address: {
      chat?: string;
      message?: string;
      panel?: string;
      thread?: string;
      threadsPage?: boolean;
      channelsPage?: boolean;
      /** The "For you" page; the server read its first page unless "For you" fails. */
      forYouPage?: boolean;
      query?: string;
      archived?: boolean;
      filter?: "all" | "unread";
    },
    options: { guest?: boolean } = {},
  ): ChatWorkspaceProps => {
    const view = address.thread ?? "all";
    const open = address.chat ? snapshot(address.chat, address.message ?? null, view) : null;
    return {
      channelsPage: address.channelsPage,
      channelQuery: address.query,
      forYouPage: address.forYouPage,
      // The server's first page is a read like any other, so a failing read makes it absent.
      forYouInitial: address.forYouPage ? (forYouFails() ? null : { items: forYou, nextCursor: null }) : undefined,
      cursor: `c.${cursor}`,
      sidebar: list(address.archived, address.filter === "unread"),
      archived: address.archived,
      filter: address.filter,
      collapsed: SidebarPreferencesSchema.parse({ collapsed }).collapsed,
      view,
      threadsPage: address.threadsPage ?? false,
      open: open && { threads: open.threads, conversation: open.conversation, page: open.page, focus: open.focus },
      chatId: address.chat ?? null,
      guest: options.guest ?? false,
      panel: open && address.panel === "info" ? "info" : null,
      viewerId: viewer.id,
      dateConfig: { locale: "en", timeZone: "Europe/Berlin", firstDayOfWeek: 1 },
      now: now().toISOString(),
    };
  };

  // A page request that times out then says whether it reached this server (#2109).
  const recorder = recordTestServer();
  const server = Bun.serve<unknown, never>({
    port: 0,
    hostname: "127.0.0.1",
    fetch: recorder.record(async (request: Request, bun: Server<unknown>) => {
      const url = new URL(request.url);
      if (url.pathname === "/api/chat/live")
        return bun.upgrade(request, { data: undefined }) ? undefined : new Response("upgrade failed", { status: 400 });
      if (url.pathname === "/__props") {
        const target = new URL(url.searchParams.get("path") ?? "/app/chat", "https://chat.test");
        const match = /^\/(?:app\/chat(?:\/panel)?|pwa\/chat)\/c\/([^/]+)(?:\/t\/([^/]+)|(\/threads))?(?:\/m\/([^/]+))?/.exec(
          target.pathname,
        );
        return Response.json({
          ...viewProps({
            chat: match?.[1],
            thread: match?.[2],
            threadsPage: !!match?.[3],
            message: match?.[4],
            channelsPage: /\/channels$/.test(target.pathname),
            query: target.searchParams.get("q") ?? "",
            panel: target.searchParams.get("panel") ?? undefined,
            archived: target.pathname.endsWith("/archive") || target.searchParams.get("list") === "archive",
            filter:
              (target.searchParams.get("listFilter") ??
                (chats.get(match?.[1] ?? "")?.conversation.kind === "system" ? null : target.searchParams.get("filter"))) === "unread"
                ? "unread"
                : "all",
          }),
          embedded: target.pathname === "/app/chat/panel" || target.pathname.startsWith("/app/chat/panel/"),
          app: target.pathname === "/pwa/chat" || target.pathname.startsWith("/pwa/chat/"),
        });
      }
      if (harness.has(url.pathname))
        return new Response(harness.get(url.pathname), { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
      if (url.pathname === "/styles.css") return new Response(css, { headers: { "Content-Type": "text/css; charset=utf-8" } });
      // Cloud's own logo, as Core serves it, so the shell in the pictures is the real one.
      if (url.pathname === "/branding/logo")
        return new Response(Bun.file(resolve(import.meta.dir, "../../../../../../packages/cloud/public/logo.svg")), {
          headers: { "Content-Type": "image/svg+xml" },
        });
      if (url.pathname === "/fonts.css") return new Response(fontCss, { headers: { "Content-Type": "text/css; charset=utf-8" } });
      // @k2b/ui v2 for the pages on it, as the Layout loads it beside the global stylesheet.
      if (url.pathname === "/v2.css")
        return new Response(Bun.file(resolve(ui, "src/v2/v2.css")), { headers: { "Content-Type": "text/css; charset=utf-8" } });
      if (url.pathname.startsWith("/icon-font/")) return new Response(Bun.file(iconFontFile(url.pathname)));
      if (url.pathname.startsWith("/fonts/")) return new Response(Bun.file(resolve(uiDist, `.${url.pathname}`)));
      if (url.pathname === "/api/accounts/entities" && request.method === "GET") {
        const search = (url.searchParams.get("search") ?? "").toLowerCase();
        const kinds = (url.searchParams.get("kinds") ?? "user,group").split(",");
        const excludedUsers = (url.searchParams.get("exclude_user_ids") ?? "").split(",");
        const excludedServices = (url.searchParams.get("exclude_service_account_ids") ?? "").split(",");
        const excludedGroups = (url.searchParams.get("exclude_group_ids") ?? "").split(",");
        const owner = url.searchParams.get("service_account_owner");
        const status = url.searchParams.get("service_account_status");
        const perPage = Number(url.searchParams.get("per_page") ?? 10);
        const items = [
          ...[...serviceAccounts.values()]
            .filter(
              (account) =>
                kinds.includes("service_account") &&
                !excludedServices.includes(account.id) &&
                account.name.toLowerCase().includes(search) &&
                (!status || status === (account.status ?? "active")) &&
                // As the server: only the person who owns an account finds it.
                (typeof account.owner === "object" ? owner === "me" && account.owner.id === viewer.id : owner !== "me") &&
                (owner !== "organization" || !account.owner),
            )
            .map((account) => ({
              kind: "service_account",
              serviceAccount: {
                id: account.id,
                name: account.name,
                kind: account.owner === "object" ? "resource_bound" : account.owner ? null : "standalone",
                serviceAccountOwner: ownerOf(account).serviceAccountOwner,
                status: account.status ?? "active",
                appId: null,
                resourceType: null,
                resourceId: null,
              },
            })),
          ...[...people.values()]
            .filter((person) => kinds.includes("user") && !excludedUsers.includes(person.id) && person.name.toLowerCase().includes(search))
            .map((person) => ({
              kind: "user",
              user: { id: person.id, displayName: person.name, uid: person.name.toLowerCase().replaceAll(" ", "."), mail: null },
            })),
          ...[...groups.values()]
            .filter((group) => kinds.includes("group") && !excludedGroups.includes(group.id) && group.name.toLowerCase().includes(search))
            .map((group) => ({ kind: "group", group: { id: group.id, name: group.name, description: null } })),
        ];
        return Response.json({
          items: items.slice(0, perPage),
          pagination: { total: items.length, page: 1, per_page: perPage, has_next: items.length > perPage },
        });
      }
      if (url.pathname === "/api/chat/preferences") {
        if (request.method === "PUT") {
          collapsed = SidebarPreferencesSchema.parse(await request.json()).collapsed;
          deliver("me", "", { type: "preferences", collapsed });
        }
        return Response.json({ collapsed });
      }
      const notificationsMatch = /^\/api\/chat\/conversations\/([^/]+)\/notifications$/.exec(url.pathname);
      if (notificationsMatch && request.method === "PUT") {
        const chat = chats.get(notificationsMatch[1]!);
        if (!chat?.conversation.notifications) return Response.json({ message: "Not found" }, { status: 404 });
        const input = NotificationUpdateSchema.parse(await request.json());
        notificationWrites.push(input);
        if (failingNotifications > 0) {
          failingNotifications--;
          return Response.json({ code: "INTERNAL", message: "The level was not saved." }, { status: 500 });
        }
        const current = chat.conversation.notifications;
        const hours = input.level === "none" ? { "1h": 1, "8h": 8, "1w": 168, forever: null }[input.for] : null;
        const next: z.infer<typeof NotificationsSchema> =
          input.level === "default"
            ? { ...current, level: current.defaultLevel, choice: null, until: null }
            : input.level === "none"
              ? {
                  ...current,
                  level: "none",
                  choice: "none",
                  until: hours === null ? null : new Date(now().getTime() + hours * 3_600_000).toISOString(),
                }
              : { ...current, level: input.level, choice: input.level, until: null };
        chat.conversation = { ...chat.conversation, notifications: next };
        deliver("me", "", { type: "notifications" });
        return Response.json(next);
      }
      const followMatch = /^\/api\/chat\/conversations\/([^/]+)\/threads\/([^/]+)\/follow$/.exec(url.pathname);
      if (followMatch && (request.method === "PUT" || request.method === "DELETE")) {
        const thread = chats.get(followMatch[1]!)?.threads.find((item) => item.id === followMatch[2]);
        if (!thread) return Response.json({ message: "Not found" }, { status: 404 });
        thread.following = request.method === "PUT";
        return Response.json({ following: thread.following });
      }
      const personalMatch = /^\/api\/chat\/conversations\/([^/]+)\/personal$/.exec(url.pathname);
      if (personalMatch && request.method === "PUT") {
        const chat = chats.get(personalMatch[1]!);
        if (!chat) return Response.json({ message: "Not found" }, { status: 404 });
        const patch = PersonalConversationSchema.parse(await request.json());
        const target = patch.before ?? patch.after;
        if (
          target &&
          (target === chat.conversation.id ||
            ![...chats.values()].some((entry) => entry.conversation.id === target && entry.conversation.pinnedRank !== null))
        )
          return Response.json({ code: "BAD_INPUT", message: "The pinned list changed" }, { status: 400 });
        if (patch.archived !== undefined) chat.conversation.archived = patch.archived;
        if (patch.pinned === false) chat.conversation.pinnedRank = null;
        if (patch.pinned === true) {
          const pins = [...chats.values()]
            .filter((entry) => entry.conversation.pinnedRank !== null)
            .sort((a, b) => a.conversation.pinnedRank! - b.conversation.pinnedRank!);
          const old = pins.indexOf(chat);
          const remaining = pins.filter((entry) => entry !== chat);
          const index = patch.after
            ? remaining.findIndex((entry) => entry.conversation.id === patch.after) + 1
            : patch.before
              ? remaining.findIndex((entry) => entry.conversation.id === patch.before)
              : patch.before === undefined && old >= 0
                ? old
                : remaining.length;
          remaining.splice(index, 0, chat);
          remaining.forEach((entry, rank) => {
            entry.conversation.pinnedRank = rank;
          });
        }
        deliver("me", chat.conversation.id, { type: "personal" });
        return Response.json(chat.conversation);
      }
      if (url.pathname === "/api/chat/people" && request.method === "GET") {
        const { search, cursor } = PeopleQuerySchema.parse(Object.fromEntries(url.searchParams));
        const coMembers = new Set(
          [...chats.values()].flatMap((chat) =>
            chat.members.flatMap((member) => (member.principal.type === "user" ? [member.principal.userId] : [])),
          ),
        );
        const matches = [...people.values()]
          .filter(
            (person) =>
              person.id !== viewer.id && coMembers.has(person.id) && person.name.toLowerCase().includes(search?.toLowerCase() ?? ""),
          )
          .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id))
          .filter(
            (person) =>
              !cursor ||
              person.name.toLowerCase().localeCompare(cursor.name) > 0 ||
              (person.name.toLowerCase() === cursor.name && person.id > cursor.id),
          );
        const items = matches.slice(0, PEOPLE_PAGE_SIZE).map((person) => ({ id: person.id, displayName: person.name }));
        const last = items.at(-1);
        return Response.json(
          PeoplePageSchema.parse({
            items,
            nextCursor:
              matches.length > PEOPLE_PAGE_SIZE && last ? JSON.stringify({ name: last.displayName.toLowerCase(), id: last.id }) : null,
          }),
        );
      }
      // The Cloud element picker's search and the reader behind a card, for elements of a made-up "spaces" app.
      if (url.pathname === "/api/chat/system-chats") {
        systemRequests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
        if (failingSystems-- > 0) return Response.json({ message: "Unavailable" }, { status: 503 });
        return Response.json({
          items: [...containers.values()]
            .filter((item) => !url.searchParams.has("cursors") || JSON.parse(url.searchParams.get("cursors") ?? "{}")[item.ref.type] !== "")
            .map((item) => ({
              ref: item.ref,
              name: item.name,
              typeTitle: "Collection",
              icon: "ti ti-box",
              conversation: item.chat ? (chats.get(item.chat)?.conversation ?? null) : null,
            })),
          cursors: Object.fromEntries([...containers.values()].map((item) => [item.ref.type, ""])),
          skipped: [],
        });
      }
      // The discussion about a container the host page shares: GET finds it and creates nothing, POST starts it.
      if (url.pathname === "/api/chat/system-chats/for-resource") {
        systemRequests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
        const ref =
          request.method === "POST"
            ? ((await request.json()) as { ref: CloudResourceRef }).ref
            : { type: url.searchParams.get("type") ?? "", id: url.searchParams.get("id") ?? "" };
        const container = containers.get(`${ref.type}:${ref.id}`);
        if (!container) return Response.json({ code: "NOT_FOUND", message: "Unavailable" }, { status: 404 });
        if (request.method === "GET") {
          const chat = container.chat ? chats.get(container.chat) : undefined;
          return Response.json({
            conversation: chat?.conversation.id ?? null,
            thread: null,
            item: false,
            title: container.name,
            canWrite: true,
          });
        }
        if (!container.chat) {
          container.chat = addChat({ members: [viewer], name: container.name, count: 0, end: now() });
          systemize(container.chat, ref);
        }
        const chat = chats.get(container.chat)!;
        return Response.json({ conversation: chat.conversation, thread: null, title: container.name });
      }
      const systemOpen = /^\/api\/chat\/system-chats\/([^/]+)\/([^/]+)\/open$/.exec(url.pathname);
      if (systemOpen && request.method === "POST") {
        systemRequests.push({ path: url.pathname, query: {} });
        const container = containers.get(`${decodeURIComponent(systemOpen[1]!)}:${systemOpen[2]}`);
        const chat = container?.chat ? chats.get(container.chat) : undefined;
        return chat ? Response.json(chat.conversation) : Response.json({ message: "Unavailable" }, { status: 404 });
      }
      if (url.pathname === "/api/search") {
        systemRequests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
        const query = (url.searchParams.get("q") ?? "").toLowerCase();
        const results = [...elements.values()]
          .filter(
            (element) =>
              element.readable &&
              element.title.toLowerCase().includes(query) &&
              (!url.searchParams.has("scope_id") ||
                (element.parent?.id === url.searchParams.get("scope_id") && element.parent.type === url.searchParams.get("scope_type"))),
          )
          .map((element) => ({
            appId: "spaces",
            appName: "Spaces",
            appIcon: "ti ti-layout-kanban",
            readable: true,
            ref: { type: element.type ?? "spaces.task", id: element.id },
            title: element.title,
            preview: element.context || undefined,
            href: element.kind === "note" ? `/app/notebooks/notes/${element.id}` : `/app/spaces/task/${element.id}`,
          }));
        const lines = [
          { type: "start", query, apps: [{ id: "spaces", name: "Spaces", icon: "ti ti-layout-kanban" }], providers: ["spaces"] },
          { type: "provider", provider: "spaces", status: "ok", results, ms: 1 },
          { type: "done", status: "complete", count: results.length },
        ];
        return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), {
          headers: { "content-type": "application/x-ndjson; charset=utf-8" },
        });
      }
      if (url.pathname === "/api/capabilities/v1/catalog") return Response.json(catalog);
      if (url.pathname === "/api/capabilities/v1/queries/spaces/task.read" && request.method === "POST") {
        readerCalls += 1;
        const { input } = z.object({ input: z.object({ id: z.string() }) }).parse(await request.json());
        const element = elements.get(input.id);
        if (!element?.readable) return Response.json({ code: "FORBIDDEN", message: "No access" }, { status: 403 });
        return Response.json({
          data: { id: element.id },
          refs: [
            {
              type: "spaces.task",
              id: element.id,
              title: element.title,
              icon: "ti ti-circle",
              ...(element.context ? { context: element.context } : {}),
              ...(element.status ? { status: element.status } : {}),
            },
          ],
          links: [{ rel: "open", href: `/app/spaces/task/${element.id}` }],
        });
      }
      if (url.pathname === "/api/chat/channels/options") return Response.json({ allowAuthenticated });
      if (url.pathname === "/api/chat/channels") {
        const q = (url.searchParams.get("q") ?? "").toLowerCase();
        return Response.json({
          items: [...chats.values()]
            .filter(
              (chat) =>
                chat.conversation.channel &&
                (allowAuthenticated || chat.discovery?.some((entry) => entry.principal.type === "group")) &&
                `${chat.conversation.title} ${chat.conversation.purpose}`.toLowerCase().includes(q),
            )
            .map((chat) => project(chat))
            .sort((a, b) => a.title.localeCompare(b.title)),
          nextCursor: null,
        });
      }
      if (url.pathname === "/api/chat/search" && request.method === "GET") {
        const q = (url.searchParams.get("q") ?? "").trim();
        searchQueries.push(q);
        if (failingSearch > 0) {
          failingSearch -= 1;
          return Response.json({ message: "Unavailable" }, { status: 503 });
        }
        const match = (name: string) => name.toLowerCase().includes(q.toLowerCase());
        const items: unknown[] = [];
        for (const chat of chats.values()) {
          const row = chat.conversation;
          const ref = row.resource;
          // Without Spaces and Notebooks, their chats and item threads cannot be checked, so none come back.
          if (row.kind === "system" && searchSystemUnavailable) continue;
          if (row.kind === "system" && (ref?.type === "spaces.space" || ref?.type === "notebooks.notebook")) {
            if (match(row.title)) items.push({ kind: "system", ref, name: row.title, icon: row.icon ?? "ti ti-box", conversation: row });
          } else if (row.member && match(row.title)) items.push({ kind: "chat", conversation: row });
          if (row.kind !== "system" && !row.member) continue;
          for (const thread of chat.threads)
            if (!thread.archived && match(thread.name))
              items.push({
                kind: "thread",
                conversation: { id: row.id, title: row.title, kind: row.kind === "system" ? "system" : "chat" },
                thread: {
                  id: thread.id,
                  name: thread.name,
                  ...(thread.resource ? { resource: { icon: thread.resource.icon, done: thread.resource.done } } : {}),
                },
              });
        }
        if (!searchSystemUnavailable)
          for (const hit of emptyContainerHits)
            if (match(hit.name)) items.push({ kind: "system", ...hit, icon: "ti ti-box", conversation: null });
        return Response.json({ items: items.slice(0, 8), ...(searchSystemUnavailable ? { systemUnavailable: true } : {}) });
      }
      if (url.pathname === "/api/chat/for-you" && request.method === "GET") {
        if (forYouFails()) return Response.json({ message: "Unavailable" }, { status: 503 });
        return Response.json({ items: forYou, nextCursor: null });
      }
      const candidates = /^\/api\/chat\/conversations\/([^/]+)\/mention-candidates$/.exec(url.pathname);
      if (candidates && request.method === "GET") {
        const query = (url.searchParams.get("q") ?? "").toLowerCase();
        const chat = chats.get(candidates[1]!);
        const items = (chat?.members ?? [])
          .flatMap((member) =>
            member.principal.type === "user" && member.principal.userId !== viewer.id
              ? [{ principal: { type: "user" as const, id: member.principal.userId }, name: member.displayName, agent: false }]
              : [],
          )
          .filter((candidate) =>
            candidate.name
              .toLowerCase()
              .split(/\s+/)
              .some((word) => word.startsWith(query)),
          );
        return Response.json({ items });
      }
      if (url.pathname === "/api/chat/conversations" && request.method === "GET") {
        const query = ConversationQuerySchema.parse(Object.fromEntries(url.searchParams));
        return Response.json(list(query.archived === "true", query.unread === "true", query.ids, query.cursor));
      }
      if (url.pathname === "/api/chat/conversations" && request.method === "POST") {
        const input = CreateConversationSchema.parse(await request.json());
        const replay = input.createKey && createIntents.get(input.createKey);
        if (replay)
          return Response.json(CreateOutcomeSchema.parse({ outcome: "created", conversation: chats.get(replay)!.conversation }), {
            status: 201,
          });
        const refusal = refuseDiscovery(input.discovery ?? []) || refuseMembers(input.members);
        if (refusal) return refusal;
        const direct = new Set([viewer.id, ...input.members.flatMap((principal) => (principal.type === "user" ? [principal.userId] : []))]);
        if (!input.discovery?.length && !input.allowDuplicate && input.members.every((principal) => principal.type === "user")) {
          const matches = [...chats.values()]
            .filter(
              (chat) =>
                chat.members.length === direct.size &&
                chat.members.every((member) => member.principal.type === "user" && direct.has(member.principal.userId)),
            )
            .sort(
              (a, b) =>
                b.conversation.lastActivityAt.localeCompare(a.conversation.lastActivityAt) ||
                b.conversation.id.localeCompare(a.conversation.id),
            )
            .slice(0, MAX_EXISTING_MATCHES)
            .map((chat) => ExistingMatchSchema.parse({ ...chat.conversation, archived: chat.archived }));
          if (matches.length) return Response.json(CreateOutcomeSchema.parse({ outcome: "existing", matches }));
        }
        // A new chat is the newest one, also within the same millisecond as the latest activity.
        const latest = [...chats.values()].reduce((at, chat) => Math.max(at, Date.parse(chat.conversation.lastActivityAt)), 0);
        const id = addChat({
          members: [...direct].map((id) => people.get(id)!),
          name: input.name ?? undefined,
          count: 1,
          end: new Date(Math.max(latest + 1, now().getTime())),
          spacing: 0,
        });
        if (input.createKey) createIntents.set(input.createKey, id);
        const chat = chats.get(id)!;
        chat.conversation = {
          ...chat.conversation,
          icon: input.icon ?? null,
          purpose: input.purpose ?? null,
          channel: !!input.discovery?.length,
        };
        chat.discovery = input.discovery?.map((entry) => ({
          ...entry,
          displayName: entry.principal.type === "authenticated" ? "All signed-in people" : groups.get(entry.principal.groupId)!.name,
        }));
        for (const principal of input.members.filter((principal) => principal.type !== "user"))
          chat.members.push(makeMember(principal, "write", chat.conversation.createdAt));
        refreshMembers(chat);
        publish(chat.messages[0]!);
        deliver("me", id, { type: "membership", conversationId: id });
        return Response.json(CreateOutcomeSchema.parse({ outcome: "created", conversation: chat.conversation }), { status: 201 });
      }
      if (url.pathname === "/api/chat/conversations/read-all" && request.method === "POST") {
        const { confirmed } = ReadAllSchema.parse(await request.json());
        const candidates = () =>
          [...chats.values()]
            .filter((chat) => project(chat).unread > 0 || chat.conversation.read?.unreadFromSeq != null)
            .sort(
              (a, b) =>
                b.conversation.lastActivityAt.localeCompare(a.conversation.lastActivityAt) ||
                b.conversation.id.localeCompare(a.conversation.id),
            );
        const batch = candidates().slice(0, confirmed ? READ_ALL_BATCH : READ_ALL_CONFIRM_FROM);
        if (!confirmed && batch.length >= READ_ALL_CONFIRM_FROM) return Response.json({ outcome: "confirm" });
        for (const chat of batch) read(chat.conversation.id, chat.messages.length, "all");
        return Response.json({ outcome: "done", marked: batch.length, more: candidates().length > 0 });
      }
      const mutation = /^\/api\/chat\/conversations\/([^/]+)\/messages\/([^/]+)$/.exec(url.pathname);
      if (mutation && (request.method === "PATCH" || request.method === "DELETE")) {
        if (failingMutations > 0) {
          failingMutations--;
          return Response.json({ message: "Unavailable" }, { status: 503 });
        }
        const entry = chats.get(mutation[1]!);
        const message = entry?.messages.find((item) => item.id === mutation[2]);
        if (!entry || !message) return Response.json({ code: "NOT_FOUND", message: "Unavailable" }, { status: 404 });
        const body = z.object({ revision: z.number(), body: z.string().optional() }).parse(await request.json());
        if (body.revision !== (message.contentRevision ?? 0))
          return Response.json({ code: "MESSAGE_CHANGED", message: "Message changed" }, { status: 409 });
        message.rev = ++entry.conversation.rev;
        message.contentRevision = (message.contentRevision ?? 0) + 1;
        if (request.method === "PATCH") {
          message.body = body.body!;
          message.editedAt = now().toISOString();
        } else {
          message.body = null;
          message.deletedAt = now().toISOString();
          message.attachments = [];
          message.refs = [];
          message.reactions = [];
        }
        // A deleted original leaves its quotes without text; readers learn it from the original's own change.
        if (message.deletedAt)
          for (const quoting of entry.messages)
            quoting.quotes = quoting.quotes?.map((quote) =>
              "id" in quote && quote.id === message.id ? { deleted: true as const } : quote,
            );
        for (const reply of entry.messages)
          if (reply.replyTo && "id" in reply.replyTo && reply.replyTo.id === message.id)
            reply.replyTo = message.deletedAt ? { deleted: true } : { ...reply.replyTo, preview: message.body ?? "" };
        if (entry.conversation.lastMessage?.id === message.id) {
          if (!message.deletedAt) entry.conversation.lastMessage.preview = messagePreview(message.body ?? "");
          else {
            const latest = entry.messages.findLast((row) => row.kind === "text" && !row.deletedAt);
            entry.conversation.lastMessage = latest
              ? {
                  id: latest.id,
                  author: latest.author,
                  preview: messagePreview(latest.body ?? ""),
                  createdAt: latest.createdAt,
                  thread: latest.thread
                    ? { id: latest.thread, name: entry.threads.find((thread) => thread.id === latest.thread)!.name }
                    : null,
                }
              : null;
          }
        }
        deliver("conversation", mutation[1]!, { type: "message-changed", conversationId: mutation[1]! });
        deliver("list", mutation[1]!, { type: "message-changed", conversationId: mutation[1]! });
        return Response.json(message);
      }
      const reaction = /^\/api\/chat\/conversations\/([^/]+)\/messages\/([^/]+)\/reactions(?:\/([^/]+))?$/.exec(url.pathname);
      if (reaction) {
        const [, chat, messageId, emoji] = reaction;
        if (!chats.has(chat!)) return Response.json({ code: "NOT_FOUND", message: "Chat not found." }, { status: 404 });
        reactionRequests.push({ method: request.method, messageId: messageId!, emoji: emoji ? decodeURIComponent(emoji) : undefined });
        if (request.method === "GET")
          return Response.json({
            items: reactionView(messageId!).map((item) => ({
              ...item,
              people: [...(reactors.get(messageId!)?.get(item.emoji) ?? [])].map((id) => people.get(id)?.name ?? "Someone"),
            })),
          });
        if (failingReactions > 0) {
          failingReactions -= 1;
          return Response.json({ message: "Reactions are unavailable." }, { status: 503 });
        }
        const done = setReaction(chat!, messageId!, viewer.id, decodeURIComponent(emoji!), request.method === "PUT");
        return done
          ? new Response(null, { status: 204 })
          : Response.json({ code: "NOT_FOUND", message: "Message not found." }, { status: 404 });
      }
      const match = /^\/api\/chat\/conversations\/([^/]+)(?:\/([a-z]+)(?:\/([^/]+))?)?$/.exec(url.pathname);
      if (match) {
        const [, id, part, accessId] = match;
        const chat = chats.get(id!);
        if (!chat) return Response.json({ code: "NOT_FOUND", message: "Chat not found." }, { status: 404 });
        if (part === "discovery") {
          const key = (entries: NonNullable<Chat["discovery"]>) =>
            entries
              .map((entry) => `${entry.principal.type === "group" ? entry.principal.groupId : "authenticated"}:${entry.permission}`)
              .sort()
              .join(",");
          const revision = new Bun.CryptoHasher("sha256").update(key(chat.discovery ?? [])).digest("hex");
          if (request.method === "GET")
            return Response.json({
              revision,
              entries: (chat.discovery ?? []).map((entry, index) => ({
                ...entry,
                displayName:
                  entry.principal.type === "authenticated"
                    ? "All signed-in people"
                    : (groups.get(entry.principal.groupId)?.name ?? "Directory group"),
                accessId: `cccccccc-cccc-4ccc-8ccc-${String(index).padStart(12, "0")}`,
              })),
              allowAuthenticated,
              audienceCount: chat.discovery?.length ? 42 : 0,
            });
          const input = (await request.json()) as {
            entries: NonNullable<Chat["discovery"]>;
            name?: string;
            purpose?: string;
            revision?: string;
          };
          discoveryUpdates.push(input);
          const refusal = refuseDiscovery(input.entries);
          if (refusal) return refusal;
          if (input.revision !== undefined && input.revision !== revision)
            return Response.json(
              {
                code: "DISCOVERY_CHANGED",
                message: "Someone changed who can find this channel in the meantime. Check the current settings and save again.",
              },
              { status: 409 },
            );
          const discoveryChanged = key(chat.discovery ?? []) !== key(input.entries);
          const detailsChanged =
            (input.name !== undefined && input.name !== chat.conversation.name) ||
            (input.purpose !== undefined && input.purpose !== chat.conversation.purpose);
          chat.discovery = input.entries;
          chat.conversation = {
            ...chat.conversation,
            channel: !!input.entries.length,
            name: input.name ?? chat.conversation.name,
            title: input.name ?? chat.conversation.title,
            purpose: input.purpose ?? chat.conversation.purpose,
          };
          if (detailsChanged)
            announce(id!, { code: "details_changed", params: { name: input.name, purpose: input.purpose } }, "Details changed.");
          if (discoveryChanged) announce(id!, { code: "discovery_changed", params: { count: input.entries.length } }, "Discovery changed.");
          return Response.json(project(chat));
        }
        if (part === "join") {
          if (!chat.conversation.member) {
            const permission = chat.discovery?.some((entry) => entry.permission === "write") ? "write" : "read";
            chat.members.push(makeMember({ type: "user", userId: viewer.id }, permission, now().toISOString()));
            chat.conversation = { ...chat.conversation, member: true, permission, memberCount: chat.conversation.memberCount + 1 };
            chat.conversation.rev++;
            // As the server: a channel's subscriptions change its members without a timeline line.
            const update = { type: "membership" as const, conversationId: id! };
            deliver("conversation", id!, update);
            deliver("list", id!, update);
            deliver("me", id!, { type: "membership", conversationId: id! });
          }
          return Response.json(project(chat));
        }
        if ((request.method === "PATCH" && !part) || (part === "members" && request.method !== "GET")) {
          if (chat.conversation.permission !== "admin")
            return Response.json({ code: "FORBIDDEN", message: "Manage permission is required." }, { status: 403 });
        }
        if (part === "threads") {
          const thread = accessId ? chat.threads.find((entry) => entry.id === accessId) : undefined;
          if (request.method === "GET" && !accessId) {
            const page = threadList(chat);
            if (chat.conversation.kind !== "system") return Response.json(page);
            systemRequests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
            if (url.searchParams.get("short") === "true") {
              const selected = url.searchParams.get("selected");
              const selectedItem = page.items.find((item) => item.id === selected);
              const items = page.items.filter((item, index) => index < 4 || item.unread > 0 || item.id === selected);
              return Response.json({
                ...page,
                items: [...(selectedItem ? [selectedItem] : []), ...items.filter((item) => item.id !== selected)].slice(0, MAX_THREADS),
                nextCursor: null,
              });
            }
            const cursor = url.searchParams.get("cursor");
            const start = cursor ? page.items.findIndex((item) => item.id === cursor) + 1 : 0;
            const candidates = page.items.slice(start, start + systemThreadPageSize);
            const q = (url.searchParams.get("q") ?? "").toLowerCase();
            const filter = url.searchParams.get("filter");
            return Response.json({
              ...page,
              items: candidates.filter(
                (item) =>
                  `${item.name} ${item.description}`.toLowerCase().includes(q) &&
                  (filter !== "done" || item.resource?.done) &&
                  (filter !== "open" || !item.resource?.done) &&
                  (filter !== "unread" || item.unread > 0),
              ),
              nextCursor: start + systemThreadPageSize < page.items.length ? candidates.at(-1)!.id : null,
            });
          }
          if (accessId === "for-resource" && request.method === "POST") {
            systemRequests.push({ path: url.pathname, query: {} });
            if (chat.conversation.permission === "read") return Response.json({ message: "Forbidden" }, { status: 403 });
            if (failingThreads-- > 0) return Response.json({ message: "Unavailable" }, { status: 503 });
            const input = z.object({ ref: z.object({ type: z.string(), id: z.string() }) }).parse(await request.json());
            const element = elements.get(input.ref.id);
            if (
              !element?.readable ||
              element.parent?.id !== chat.conversation.resource?.id ||
              element.parent?.type !== chat.conversation.resource?.type
            )
              return Response.json({ message: "Unavailable" }, { status: 404 });
            let thread = chat.threads.find((thread) => thread.resource?.ref.id === input.ref.id);
            if (!thread) {
              thread = {
                id: threadId(id!, chat.threads.length + 1),
                name: element.title,
                description: element.context,
                archived: false,
                read: null,
                createdAt: chatTestNow.toISOString(),
                lastActivityAt: chatTestNow.toISOString(),
                resource: {
                  ref: input.ref,
                  title: element.title,
                  permission: "read",
                  typeTitle: element.kind === "note" ? "Note" : "Item",
                  icon: element.kind === "note" ? "ti ti-note" : "ti ti-package",
                  done: element.done ?? false,
                  status: element.status ?? undefined,
                  href: element.kind === "note" ? `/app/notebooks/notes/${element.id}` : `/app/spaces/task/${element.id}`,
                },
              };
              chat.threads.push(thread);
              project(chat);
            }
            return Response.json(threadList(chat).items.find((item) => item.id === thread.id));
          }
          if (chat.conversation.permission !== "admin")
            return Response.json({ code: "FORBIDDEN", message: "Manage permission is required." }, { status: 403 });
          if (failingThreads > 0) {
            failingThreads -= 1;
            return Response.json({ message: "Unavailable" }, { status: 503 });
          }
          const taken = (name: string, except?: string) =>
            chat.threads.some((entry) => entry.id !== except && entry.name.toLowerCase() === name.toLowerCase());
          if (request.method === "POST" && !accessId) {
            const input = CreateThreadSchema.parse(await request.json());
            if (taken(input.name))
              return Response.json({ code: "THREAD_NAME_TAKEN", message: "A thread with this name already exists." }, { status: 409 });
            const created: ThreadEntry = {
              id: threadId(id!, chat.threads.length + 1),
              name: input.name,
              description: input.description ?? null,
              archived: false,
              read: null,
              createdAt: now().toISOString(),
              lastActivityAt: now().toISOString(),
            };
            chat.threads.push(created);
            announce(
              id!,
              { code: "thread_created", params: { thread: { id: created.id, name: created.name } } },
              `${viewer.name} created the thread “${created.name}”`,
            );
            project(chat);
            deliver("conversation", id!, { type: "threads", conversationId: id });
            deliver("list", id!, { type: "threads", conversationId: id });
            return Response.json(
              threadList(chat).items.find((entry) => entry.id === created.id),
              { status: 201 },
            );
          }
          if (request.method === "PATCH" && thread) {
            const input = UpdateThreadSchema.parse(await request.json());
            if (input.name !== undefined && taken(input.name, thread.id))
              return Response.json({ code: "THREAD_NAME_TAKEN", message: "A thread with this name already exists." }, { status: 409 });
            const from = thread.name;
            if (input.name !== undefined) thread.name = input.name;
            if (input.description !== undefined) thread.description = input.description;
            if (input.archived !== undefined) thread.archived = input.archived;
            project(chat);
            if (input.name !== undefined && input.name !== from) {
              const line = append(id!, viewer, "", now(), "system", { thread: thread.id });
              line.system = { code: "thread_renamed", params: { from, to: thread.name } };
              line.systemText = `${viewer.name} renamed “${from}” to “${thread.name}”`;
              publish(line);
            }
            deliver("conversation", id!, { type: "threads", conversationId: id });
            deliver("list", id!, { type: "threads", conversationId: id });
            return Response.json(threadList(chat).items.find((entry) => entry.id === thread.id));
          }
          return Response.json({ code: "NOT_FOUND", message: "Thread not found." }, { status: 404 });
        }
        if (!part && request.method === "PATCH") {
          const input = UpdateConversationSchema.parse(await request.json());
          chat.conversation = {
            ...chat.conversation,
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.icon !== undefined ? { icon: input.icon } : {}),
            ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
          };
          refreshMembers(chat);
          announce(id!, { code: "details_changed", params: input }, `${viewer.name} changed the chat details.`);
          return Response.json(ConversationSchema.parse(chat.conversation));
        }
        if (part === "members" && !accessId && request.method === "GET") {
          const { q, cursor } = MemberQuerySchema.parse(Object.fromEntries(url.searchParams));
          const matches = chat.members
            .filter((member) => member.displayName.toLowerCase().includes(q?.toLowerCase() ?? ""))
            .sort((a, b) => a.displayName.toLowerCase().localeCompare(b.displayName.toLowerCase()) || a.accessId.localeCompare(b.accessId))
            .filter(
              (member) =>
                !cursor ||
                member.displayName.toLowerCase().localeCompare(cursor.name) > 0 ||
                (member.displayName.toLowerCase() === cursor.name && member.accessId > cursor.id),
            );
          const own = chat.members.find((member) => member.principal.type === "user" && member.principal.userId === viewer.id);
          // As the server: only whoever manages the chat learns whose account it is.
          const items = matches
            .slice(0, MEMBER_PAGE_SIZE)
            .map((member) => (own?.permission === "admin" ? member : { ...member, serviceAccountOwnerName: undefined }));
          const last = items.at(-1);
          return Response.json(
            MemberPageSchema.parse({
              items,
              nextCursor:
                matches.length > MEMBER_PAGE_SIZE && last
                  ? JSON.stringify({ name: last.displayName.toLowerCase(), id: last.accessId })
                  : null,
              managers: managers(chat),
              self: own ? { accessId: own.accessId, permission: own.permission, active: !own.deactivated } : null,
            }),
          );
        }
        if (part === "members" && request.method === "POST" && (!accessId || accessId === "preview")) {
          const { members } = AddMembersSchema.parse(await request.json());
          const refusal = refuseMembers(members, chat);
          if (refusal) return refusal;
          const renewed = members.flatMap((principal) => entryFor(chat, principal) ?? []).filter((entry) => entry.atRest);
          const additions = joiningMembers(chat, members);
          const throughGroups = additions.reduce(
            (count, principal) => count + (principal.type === "group" ? groups.get(principal.groupId)!.size : 0),
            0,
          );
          const joining = additions.filter((principal) => principal.type !== "group").length + throughGroups;
          if (accessId === "preview")
            return Response.json(
              MemberPreviewSchema.parse({
                joining,
                throughGroups,
                memberCount: chat.conversation.memberCount + joining,
                renewed: renewed.length ? renewed.map((entry) => principalId(entry.principal)) : undefined,
              }),
            );
          // Adding a paused account again keeps its entry, and nobody reads that somebody joined.
          for (const entry of renewed) entry.atRest = undefined;
          const added = additions.map((principal) => makeMember(principal, "write", chat.conversation.lastActivityAt));
          chat.members.push(...added);
          refreshMembers(chat);
          const users = added
            .filter((member) => member.principal.type !== "group")
            .map((member) => ({ id: principalId(member.principal), name: member.displayName }));
          const addedGroups = added
            .filter((member) => member.principal.type === "group")
            .map((member) => ({ id: principalId(member.principal), name: member.displayName }));
          if (users.length)
            announce(
              id!,
              { code: "members_added", params: { members: users } },
              `${viewer.name} added ${users.map((person) => person.name).join(", ")}.`,
            );
          if (addedGroups.length)
            announce(
              id!,
              { code: "groups_added", params: { groups: addedGroups } },
              `${viewer.name} added ${addedGroups.map((group) => group.name).join(", ")}.`,
            );
          return Response.json(ChangeSchema.parse({ added: added.length + renewed.length }));
        }
        if (part === "members" && accessId && (request.method === "PATCH" || request.method === "DELETE")) {
          const member = chat.members.find((entry) => entry.accessId === accessId);
          if (!member) return Response.json({ code: "NOT_FOUND", message: "Member not found." }, { status: 404 });
          const permission = request.method === "PATCH" ? UpdateMemberSchema.parse(await request.json()).permission : null;
          if (
            member.principal.type !== "group" &&
            !member.deactivated &&
            member.permission === "admin" &&
            permission !== "admin" &&
            managers(chat) === 1
          )
            return Response.json(
              { code: "LAST_MANAGER", message: "The chat must keep at least one member with Manage permission." },
              { status: 409 },
            );
          const person = { id: principalId(member.principal), name: member.displayName };
          if (permission) {
            member.permission = permission;
            if (member.principal.type === "user" && member.principal.userId === viewer.id)
              chat.conversation = { ...chat.conversation, permission };
            announce(id!, { code: "permission_changed", params: { member: person, permission } }, `${person.name}'s permission changed.`);
          } else {
            chat.members = chat.members.filter((entry) => entry !== member);
            refreshMembers(chat);
            if (member.principal.type === "user" && member.principal.userId === viewer.id) revoke(id!);
            else
              announce(
                id!,
                member.principal.type === "group"
                  ? { code: "group_removed", params: { group: person } }
                  : { code: "member_removed", params: { member: person } },
                `${viewer.name} removed ${person.name}.`,
              );
          }
          return Response.json(
            permission ? SuccessSchema.parse({ success: true }) : MemberRemovalSchema.parse({ success: true, keptThroughGroup: false }),
          );
        }
        if (part === "leave" && request.method === "POST") {
          const { successor } = LeaveSchema.parse(await request.json());
          const own = chat.members.find((member) => member.principal.type === "user" && member.principal.userId === viewer.id)!;
          const lastManager = own.permission === "admin" && !own.deactivated && managers(chat) === 1;
          if (lastManager && !successor)
            return Response.json(
              { code: "CONFLICT", message: "Choose another direct member as successor before leaving as the last manager." },
              { status: 409 },
            );
          const next = successor
            ? chat.members.find(
                (member) => member.accessId === successor && member !== own && member.principal.type !== "group" && !member.deactivated,
              )
            : undefined;
          if (successor && !next)
            return Response.json({ code: "BAD_INPUT", message: "Choose another direct member as successor." }, { status: 400 });
          if (lastManager && next) next.permission = "admin";
          chat.members = chat.members.filter((member) => member !== own);
          refreshMembers(chat);
          if (chat.conversation.channel) {
            chat.conversation = { ...chat.conversation, member: false, permission: "read", rev: chat.conversation.rev + 1 };
            // As the server: a channel's subscriptions change its members without a timeline line.
            const update = { type: "membership" as const, conversationId: id! };
            deliver("conversation", id!, update);
            deliver("list", id!, update);
            deliver("me", id!, { type: "membership", conversationId: id! });
          } else revoke(id!);
          return Response.json(LeaveResultSchema.parse({ success: true, keptThroughGroup: false, canRejoin: !!chat.discovery?.length }));
        }
        if (part === "read" && request.method === "POST") {
          const { seq, thread } = ReadSchema.parse(await request.json());
          // Closing a browser context does not drain a read whose body is still arriving.
          // A reset may have removed this chat while request.json() yielded.
          if (chats.get(id!) !== chat) return Response.json({ code: "NOT_FOUND", message: "Chat not found." }, { status: 404 });
          reads.push({ chat: id!, seq });
          readViews.push({ chat: id!, seq, thread });
          return Response.json(read(id!, seq, thread));
        }
        if (part === "unread" && request.method === "POST") {
          if (failingUnread > 0) {
            failingUnread -= 1;
            return Response.json({ message: "Unavailable" }, { status: 503 });
          }
          const { message } = MarkUnreadSchema.parse(await request.json());
          const data = markUnread(id!, message);
          return data ? Response.json(data) : Response.json({ code: "NOT_FOUND", message: "Message not found." }, { status: 404 });
        }
        if (part === "attachments" && request.method === "POST" && !accessId) {
          if (failingUploads > 0) {
            failingUploads -= 1;
            return Response.json({ message: "Unavailable" }, { status: 503 });
          }
          const file = (await request.formData()).get("file");
          if (!(file instanceof File)) return Response.json({ code: "BAD_INPUT", message: "Invalid input." }, { status: 400 });
          const attachment = `A${String(uploads.size + 1).padStart(5, "0")}`;
          const image = file.type.startsWith("image/");
          const view: AttachmentView = {
            id: attachment,
            name: file.name,
            mimeType: file.type || "application/octet-stream",
            size: file.size,
            kind: image ? "image" : "file",
            ...(image ? { width: 400, height: 300 } : {}),
            href: `/api/chat/conversations/${id}/attachments/${attachment}`,
          };
          uploads.set(attachment, { view, bytes: await file.arrayBuffer() });
          return Response.json(view, { status: 201 });
        }
        if (part === "attachments" && request.method === "DELETE" && accessId) {
          discarded.push(accessId);
          uploads.delete(accessId);
          return Response.json({ success: true });
        }
        if (part === "attachments" && request.method === "GET" && accessId) {
          const stored = uploads.get(accessId);
          return stored
            ? new Response(stored.bytes, { headers: { "Content-Type": stored.view.mimeType } })
            : Response.json({ code: "NOT_FOUND", message: "Attachment not found." }, { status: 404 });
        }
        if (part === "events" && request.method === "GET") {
          if (failingItemEvents > 0) {
            failingItemEvents -= 1;
            return Response.json({ items: [], nextCursor: null, unavailable: true });
          }
          const thread = url.searchParams.get("thread") ?? "all";
          const after = url.searchParams.get("after");
          const before = url.searchParams.get("before");
          const items = (itemEvents.get(id!) ?? [])
            .filter((event) => thread === "all" || ("id" in event.thread && event.thread.id === thread))
            .filter((event) => (!after || event.at > after) && (!before || event.at < before))
            .toSorted((a, b) => b.at.localeCompare(a.at));
          return Response.json({ items, nextCursor: null });
        }
        if (!part) return Response.json(chat.conversation);
        if (part === "snapshot") {
          const open = snapshot(id!, url.searchParams.get("message"), url.searchParams.get("thread") ?? "all");
          return open ? Response.json(open) : Response.json({ code: "NOT_FOUND", message: "Thread not found." }, { status: 404 });
        }
        if (part === "shared" && request.method === "GET") {
          sharedReads.push(chat.conversation.id);
          if (failingShared > 0) {
            failingShared -= 1;
            return Response.json({ message: "Unavailable" }, { status: 503 });
          }
          const kind = url.searchParams.get("kind") ?? "all";
          const thread = url.searchParams.get("thread");
          const items = chat.messages
            .filter((message) => message.kind === "text" && (!thread || (message.thread ?? "general") === thread))
            .toReversed()
            .flatMap((message) => {
              const meta = {
                messageId: message.id,
                seq: message.seq,
                thread: message.thread,
                author: message.author,
                createdAt: message.createdAt,
              };
              const links = [...(message.body ?? "").matchAll(/https?:\/\/[^\s)]+/g)].map((found) => ({
                kind: "link" as const,
                url: found[0],
                ...meta,
              }));
              const elements = message.refs.map((ref) => ({ kind: "element" as const, ref, ...meta }));
              const files = message.attachments.map((attachment) => ({
                kind: attachment.kind === "image" ? ("image" as const) : ("document" as const),
                attachment,
                ...meta,
              }));
              return [
                ...(kind === "all" || kind === "elements" ? elements : []),
                ...(kind === "all" || kind === "links" ? links : []),
                ...files.filter(
                  (file) =>
                    kind === "all" || (kind === "images" ? file.kind === "image" : kind === "documents" && file.kind === "document"),
                ),
              ];
            });
          const offset = Number(url.searchParams.get("cursor") ?? 0);
          const next = offset + 30 < items.length ? String(offset + 30) : null;
          return Response.json({ items: items.slice(offset, offset + 30), nextCursor: next });
        }
        if (part === "changes") {
          const after = Number(url.searchParams.get("afterRev"));
          const messages = chat.messages.filter((message) => message.rev > after).slice(0, CHANGES_PAGE_SIZE);
          const more = messages.length === CHANGES_PAGE_SIZE;
          return Response.json({
            rev: more ? messages.at(-1)!.rev : chat.conversation.rev,
            more,
            conversation: chat.conversation,
            messages,
          });
        }
        if (part === "messages" && request.method === "GET") return Response.json(page(chat, url.searchParams));
        if (part === "messages" && request.method === "POST") {
          const input = SendMessageSchema.parse(await request.json());
          posted.push({ chat: id!, ...input });
          if (failing > 0) {
            failing -= 1;
            return Response.json({ message: "Unavailable" }, { status: 503 });
          }
          const thread = input.thread ? chat.threads.find((entry) => entry.id === input.thread) : undefined;
          if (input.thread && !thread) return Response.json({ code: "NOT_FOUND", message: "Thread not found." }, { status: 404 });
          if (thread?.archived)
            return Response.json({ code: "THREAD_ARCHIVED", message: "Restore this thread before sending a message." }, { status: 409 });
          const held = heldSends;
          await held?.stored;
          // As the server refuses a quote whose message changed or went: a final 400, not a failure to retry.
          if (refusingQuotes > 0 && input.quotes?.length) {
            refusingQuotes -= 1;
            await held?.answered;
            return Response.json({ code: "BAD_INPUT", message: "A quote is not in its message." }, { status: 400 });
          }
          const message = append(id!, viewer, input.body, now(), "text", {
            clientId: input.clientId,
            thread: input.thread ?? null,
            replyTo: input.replyTo,
            quotes: input.quotes,
            refs: input.refs ?? [],
            attachments: (input.attachments ?? []).flatMap((attachment) => {
              const stored = uploads.get(attachment);
              return stored ? [stored.view] : [];
            }),
          });
          publish(message);
          await held?.answered;
          return Response.json(message, { status: 201 });
        }
      }
      if (url.pathname.startsWith("/api/")) return Response.json({ message: "Not part of this harness" }, { status: 404 });
      if (options.renderPage) return options.renderPage(request);
      const theme = url.searchParams.get("theme") === "dark" ? "dark" : "light";
      return new Response(
        `<!doctype html><html class="${theme}" style="--app-accent:#7c3aed"><head><meta charset="utf-8">` +
          '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' +
          '<link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="/styles.css"></head><body class="k2b-ui" style="margin:0">' +
          '<div id="root" style="position:fixed;inset:0;display:flex;flex-direction:column"></div>' +
          // Every weight and the icon font load with the page, so a font swap never moves rows during a test.
          '<div aria-hidden="true" style="position:absolute;visibility:hidden"><b>a</b><b style="font-weight:600">a</b><span style="font-weight:500">a</span><em>a</em>' +
          '<span>a</span><i class="ti ti-check"></i></div>' +
          (options.client === false ? "" : '<script type="module" src="/harness.js"></script>') +
          (options.client !== false && options.autoMount
            ? `<script>window.addEventListener('load',async()=>{const props=await(await fetch('/__props?path='+encodeURIComponent(location.pathname+location.search))).json();window.mountChat(props,new URLSearchParams(location.search).get('locale')||'en')})</script>`
            : "") +
          "</body></html>",
        { headers: { "Content-Type": "text/html" } },
      );
    }),
    websocket: {
      message(socket, raw) {
        const frame = z
          .object({
            t: z.string(),
            id: z.string(),
            channel: z.string().optional(),
            scope: z.object({ conversation: z.string().optional() }).optional(),
            after: z.string().optional(),
          })
          .parse(JSON.parse(String(raw)));
        if (frame.t === "sub") {
          subscriptions.push({ socket, id: frame.id, channel: frame.channel!, scope: frame.scope ?? {} });
          const after = Number(frame.after?.slice(2) ?? cursor);
          for (const event of events) {
            if (
              event.cursor <= after ||
              event.channel !== frame.channel ||
              (event.channel === "conversation" && event.chat !== frame.scope?.conversation)
            )
              continue;
            socket.send(JSON.stringify({ t: "event", id: frame.id, cursor: `c.${event.cursor}`, data: event.data }));
          }
          // Match live-engine.replayTo: replay first, then confirm the current watermark.
          socket.send(JSON.stringify({ t: "ready", id: frame.id, cursor: `c.${cursor}` }));
        }
        if (frame.t === "unsub") {
          const index = subscriptions.findIndex((subscription) => subscription.socket === socket && subscription.id === frame.id);
          if (index >= 0) subscriptions.splice(index, 1);
        }
      },
      close(socket) {
        for (let index = subscriptions.length - 1; index >= 0; index -= 1)
          if (subscriptions[index]!.socket === socket) subscriptions.splice(index, 1);
      },
    },
  });

  /** A chat becomes the system conversation of a container. */
  function systemize(id: string, ref: CloudResourceRef) {
    const chat = chats.get(id)!;
    chat.conversation = {
      ...chat.conversation,
      kind: "system",
      channel: false,
      member: false,
      resource: ref,
      summaryCursor: null,
      icon: "ti ti-box",
      discussionItemType: ref.type === "notebooks.notebook" ? "notebooks.note" : "spaces.item",
    };
    containers.set(`${ref.type}:${ref.id}`, { ref, name: chat.conversation.title, chat: id });
  }
  recorder.listen(server.url);
  return {
    url: server.url.href,
    // Exercise request-body races directly, without relying on browser/network timing.
    fetch: (request: Request) => server.fetch(request),
    now,
    addChat,
    systemRequests,
    setSystem: (id: string, ref: CloudResourceRef) => systemize(id, ref),
    emptyContainer: (ref: CloudResourceRef, name: string) => containers.set(`${ref.type}:${ref.id}`, { ref, name, chat: null }),
    systemElement: (element: {
      id: string;
      title: string;
      parent: CloudResourceRef;
      kind?: "task" | "event" | "note";
      done?: boolean;
      status?: string;
    }) => {
      elements.set(element.id, {
        ...element,
        context: element.title,
        readable: true,
        type: element.parent.type === "notebooks.notebook" ? "notebooks.note" : "spaces.item",
      });
    },
    /** The viewer's level in a chat, as the server derives it; `null` hides the Info section. */
    setNotifications: (id: string, notifications: z.infer<typeof NotificationsSchema> | null, mentionsUnread = 0) => {
      const chat = chats.get(id)!;
      chat.conversation = { ...chat.conversation, notifications, mentionsUnread };
    },
    failNotifications: (count = 1) => {
      failingNotifications = count;
    },
    notificationWrites,
    followThread: (chat: string, thread: string, following: boolean) => {
      chats.get(chat)!.threads.find((item) => item.id === thread)!.following = following;
    },
    resourceThread: (chat: string, thread: string, resource: NonNullable<z.infer<typeof ThreadSchema>["resource"]>) => {
      chats.get(chat)!.threads.find((item) => item.id === thread)!.resource = resource;
    },
    failSystemChats: (count = 1) => {
      failingSystems = count;
    },
    systemPageSize: (count: number) => {
      systemThreadPageSize = count;
    },
    setAllowAuthenticated: (allowed: boolean) => {
      allowAuthenticated = allowed;
    },
    addChannel: (name: string, purpose: string, member = false, permission: "read" | "write" = "write") => {
      const id = addChat({ name, members: [nora], count: 3, end: now(), spacing: 1 });
      const chat = chats.get(id)!;
      chat.discovery = [{ principal: { type: "authenticated" }, permission, displayName: "All signed-in people" }];
      if (!member) chat.members = chat.members.filter((entry) => entry.principal.type !== "user" || entry.principal.userId !== viewer.id);
      chat.conversation = {
        ...chat.conversation,
        channel: true,
        purpose,
        member,
        permission: member ? "admin" : "read",
        memberCount: chat.members.length,
      };
      return id;
    },
    addServiceAccount: (account: ServiceAccount) => {
      serviceAccounts.set(account.id, account);
    },
    /** Makes an account a member that gets nothing now, as when its owner no longer manages the chat. */
    addPausedAccount: (chat: string, id: string, permission: Permission = "write") => {
      const entry = chats.get(chat)!;
      entry.members.push({
        ...makeMember({ type: "service_account", serviceAccountId: id }, permission, entry.conversation.createdAt),
        atRest: true,
      });
      refreshMembers(entry);
    },
    /** Adds a person to the directory available to the member pickers. */
    addPerson: (person: Person) => {
      people.set(person.id, person);
    },
    /** Adds a group with a deterministic size to the directory. */
    addGroup: (group: Group) => {
      groups.set(group.id, group);
    },
    /** Deletes a group, which also takes it out of every channel's audience. */
    deleteGroup: (id: string) => {
      groups.delete(id);
      for (const chat of chats.values())
        chat.discovery = chat.discovery?.filter((entry) => entry.principal.type !== "group" || entry.principal.groupId !== id);
    },
    /** Adds `count` deterministic direct members with Write permission. */
    seedMembers: (chat: string, count: number) => {
      const entry = chats.get(chat)!;
      const existing = entry.members.filter((member) => member.displayName.startsWith("Member ")).length;
      for (let index = 1; index <= count; index += 1) {
        const person = {
          id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(++nextPerson).padStart(12, "0")}`,
          name: `Member ${String(existing + index).padStart(3, "0")}`,
        };
        people.set(person.id, person);
        entry.members.push(makeMember({ type: "user", userId: person.id }, "write", entry.conversation.createdAt));
      }
      refreshMembers(entry);
    },
    /** Sets the viewer's direct permission and the conversation's projected permission. */
    setPermission: (chat: string, permission: Permission) => {
      const entry = chats.get(chat)!;
      const own = entry.members.find((member) => member.principal.type === "user" && member.principal.userId === viewer.id)!;
      own.permission = PermissionSchema.parse(permission);
      entry.conversation = { ...entry.conversation, permission: own.permission };
    },
    /** Sets the viewer's archived flag reported by duplicate-chat matches. */
    archive: (chat: string, archived: boolean) => {
      chats.get(chat)!.archived = archived;
      chats.get(chat)!.conversation.archived = archived;
    },
    /** Returns the current member entries for assertions. */
    members: (chat: string): Member[] => chats.get(chat)?.members ?? [],
    posted,
    reactionRequests,
    failMutations: (count = 1) => {
      failingMutations = count;
    },
    /** Someone else reacts, as the server would tell the open chat. */
    react: (chat: string, messageId: string, personId: string, emoji: string, on = true) =>
      setReaction(chat, messageId, personId, emoji, on),
    /** The next reaction changes fail. */
    failReactions: (count = 1) => {
      failingReactions = count;
    },
    discoveryUpdates,
    /** Changes who can find a channel, as another admin would. */
    setDiscovery: (chat: string, entries: NonNullable<Chat["discovery"]>) => {
      chats.get(chat)!.discovery = entries;
    },
    /** An element of the made-up "spaces" app; `readable: false` makes its card "not available". */
    addElement: (element: { id: string; title: string; context?: string; status?: string; readable?: boolean }) => {
      elements.set(element.id, { context: "", readable: true, ...element });
      return { type: "spaces.task", id: element.id } satisfies CloudResourceRef;
    },
    /** Grants or takes away the viewer's access to an element of the made-up "spaces" app. */
    setReadable: (id: string, readable: boolean) => {
      const element = elements.get(id);
      if (element) element.readable = readable;
    },
    /** A message from someone else that shares elements, delivered live. */
    receiveShared: (chat: string, author: Person, body: string, refs: CloudResourceRef[]) =>
      publish(append(chat, author, body, now(), "text", { refs })),
    /** What "For you" answers from now on; `notify` sends the reader's content-free live hint. */
    setForYou: (items: z.infer<typeof ForYouItemSchema>[], notify = false) => {
      forYou = items;
      if (notify) deliver("me", "", { type: "for-you" });
    },
    /** A Space or notebook nobody has written in yet, found by the list's search. */
    searchContainer: (ref: { type: "spaces.space" | "notebooks.notebook"; id: string }, name: string) => {
      emptyContainerHits.push({ ref, name });
    },
    /** Spaces and Notebooks do not answer the list's search; the other hits still come. */
    failSearchSystem: (failing = true) => {
      searchSystemUnavailable = failing;
    },
    /** The next searches fail as a whole. */
    failSearch: (times = 1) => {
      failingSearch = times;
    },
    searchQueries,
    /** The next "For you" reads fail. */
    failForYou: (times = 1) => {
      failingForYou = times;
    },
    sharedReads,
    /** The next shared lists fail. */
    failShared: (times = 1) => {
      failingShared = times;
    },
    /** Uploads the reader removed before sending, as the server was asked to discard them. */
    discarded,
    /** The next uploads fail. */
    failUploads: (times = 1) => {
      failingUploads = times;
    },
    readerCalls: () => readerCalls,
    reads,
    readViews,
    chatCount: () => chats.size,
    /** Advances the viewer's read state on another device, without recording a page report. */
    readElsewhere: read,
    /** Isolates scenarios; IDs stay unique so a closing page cannot report against a later chat. */
    /** Changes of the chat's items, as the owning app reports them. */
    addItemEvents: (chat: string, list: z.infer<typeof ItemEventSchema>[]) => {
      itemEvents.set(chat, [...(itemEvents.get(chat) ?? []), ...list]);
    },
    /** The next item event reads answer that the owning app is unavailable. */
    failItemEvents: (times = 1) => {
      failingItemEvents = times;
    },
    reset: () => {
      uploads.clear();
      notificationWrites.length = 0;
      failingNotifications = 0;
      discarded.length = 0;
      failingUploads = 0;
      itemEvents.clear();
      failingItemEvents = 0;
      forYou = [];
      failingForYou = 0;
      emptyContainerHits = [];
      searchSystemUnavailable = false;
      failingSearch = 0;
      searchQueries.length = 0;
      sharedReads.length = 0;
      collapsed = [];
      allowAuthenticated = true;
      chats.clear();
      createIntents.clear();
      people.clear();
      for (const person of [viewer, nora, tobias]) people.set(person.id, person);
      groups.clear();
      serviceAccounts.clear();
      nextAccess = 0;
      nextPerson = 0;
      events.length = 0;
      reads.length = 0;
      readViews.length = 0;
      posted.length = 0;
      reactionRequests.length = 0;
      reactors.clear();
      failingReactions = 0;
      discoveryUpdates.length = 0;
      failing = 0;
      heldSends = null;
      failingUnread = 0;
      failingThreads = 0;
      failingShared = 0;
      elements.clear();
      containers.clear();
      systemRequests.length = 0;
      failingSystems = 0;
      systemThreadPageSize = 100;
      readerCalls = 0;
    },
    /** Lets tests await the live connection before publishing. */
    subscribed: (chat?: string) =>
      ["list", "me", ...(chat ? ["conversation"] : [])].every((channel) =>
        subscriptions.some(
          (subscription) => subscription.channel === channel && (channel !== "conversation" || subscription.scope.conversation === chat),
        ),
      ),
    /** Simulates an expired live replay cursor using the production resync frame. */
    resync: (chat: string) => {
      for (const subscription of subscriptions)
        if (subscription.channel === "conversation" && subscription.scope.conversation === chat)
          subscription.socket.send(JSON.stringify({ t: "resync", id: subscription.id, cursor: `c.${cursor}` }));
    },
    /** Makes the next `count` sends fail with 503. */
    failSends: (count = 1) => {
      failing = count;
    },
    /**
     * Holds the next sends: `store` lets the server store them and deliver them live, `answer` lets it answer them, so
     * a test decides whether the live message or the answer comes first.
     */
    holdSends: () => {
      const stored = Promise.withResolvers<void>();
      const answered = Promise.withResolvers<void>();
      heldSends = { stored: stored.promise, answered: answered.promise };
      return {
        store: () => stored.resolve(),
        answer: () => {
          heldSends = null;
          stored.resolve();
          answered.resolve();
        },
      };
    },
    /** Makes the next `count` thread creations or changes fail with 503. */
    failThreads: (count = 1) => {
      failingThreads = count;
    },
    /**
     * Adds a thread with `count` messages from others, the last `unread` of them unread, one every three minutes up to
     * `end`. Returns the thread's ID.
     */
    addThread: (
      chat: string,
      options: { name: string; description?: string; count?: number; unread?: number; archived?: boolean; end?: Date },
    ) => {
      const entry = chats.get(chat)!;
      const id = threadId(chat, entry.threads.length + 1);
      const end = options.end ?? now();
      const count = options.count ?? 0;
      entry.threads.push({
        id,
        name: options.name,
        description: options.description ?? null,
        archived: options.archived ?? false,
        read: null,
        createdAt: new Date(end.getTime() - (count + 1) * 180_000).toISOString(),
        lastActivityAt: new Date(end.getTime() - (count + 1) * 180_000).toISOString(),
      });
      const authors = [nora, tobias];
      for (let index = 0; index < count; index += 1)
        append(
          chat,
          authors[index % 2]!,
          `${options.name}: update ${index + 1}`,
          new Date(end.getTime() - (count - index) * 180_000),
          "text",
          {
            thread: id,
          },
        );
      const thread = entry.threads.find((candidate) => candidate.id === id)!;
      const incoming = entry.messages.filter((message) => message.thread === id && message.author.id !== viewer.id);
      const first = options.unread ? incoming.slice(-options.unread)[0] : undefined;
      thread.read = { lastReadSeq: first ? first.seq - 1 : entry.messages.length, unreadFromSeq: null };
      // General keeps its own read state: everything in it stays read.
      if (entry.conversation.read && !first) entry.conversation.read = { ...entry.conversation.read };
      project(entry);
      return id;
    },
    /** Stores a message from another person in a thread, or as a reply, and delivers it live. */
    receiveIn: (chat: string, author: Person, body: string, target: { thread?: string; replyTo?: string }) =>
      publish(append(chat, author, body, now(), "text", target)),
    /** The viewer's state of a thread for assertions. */
    thread: (chat: string, id: string) => chats.get(chat)?.threads.find((entry) => entry.id === id),
    /** Makes the next `count` "mark unread" requests fail with 503. */
    /** Refuses the next `count` sends that carry quotes with 400, as when the quoted message changed. */
    refuseQuotes: (count = 1) => {
      refusingQuotes = count;
    },
    failUnread: (count = 1) => {
      failingUnread = count;
    },
    /** Stores a message from another person and delivers it live. */
    receive: (chat: string, author: Person, body: string, via: "assistant" | "mcp" | null = null) => {
      const message = append(chat, author, body, now());
      message.via = via;
      publish(message);
    },
    /** Renames a chat and announces it live with a system message, as a details change does. */
    rename: (chat: string, title: string) => {
      const entry = chats.get(chat)!;
      entry.conversation = { ...entry.conversation, name: title, title };
      announce(chat, { code: "details_changed", params: { name: title } }, `${viewer.name} changed the chat details.`);
    },
    /** Announces a system message and then answers 404 for the chat, as removing the reader does. */
    revoke,
    messageId,
    /** The island's props for an address, as the server renders them. */
    props: viewProps,
    stop: () => {
      recorder.stop();
      server.stop(true);
    },
  };
};
