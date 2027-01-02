import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { type AiRuntimeTool, aiConversations, createAiShortId } from "@k2b/cloud/ai";
import * as runtime from "@k2b/cloud/ai/runtime";
import { CODE_BOUND_CHAT_ID } from "@k2b/cloud/code";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { type RequestAuthority, userFromActor } from "@k2b/cloud/server";
import { nestedInvocationLeases } from "@k2b/cloud/services/identity";
import { registerNotificationDefinitions } from "@k2b/cloud/services/notifications/catalog";
import * as deliveryRuntime from "@k2b/cloud/services/notifications/runtime";
import { z } from "zod";
import { defaultAgentId, prepareAgents } from "../../../../../scripts/fixtures/agents";
import { useTestAppRegistry } from "../../../../../scripts/fixtures/app-registry";
import { asAccount, inBrowser, inEveryWay, passedOn, WAYS, type Way } from "../../../../../scripts/fixtures/chat-askers";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { openOwnerCodeChatWork } from "./ai-chat-send";
import { chatForCode, chatWriteAuthority, ownedActiveChat } from "./ai-code-chat";
import { createAiNotificationService } from "./ai-notifications";
import { aiCapabilities } from "./capabilities";
import { codeAuthoringServices } from "./code/authoring";
import { codeChatMissing, getCodeChatBinding, readCodeChatBinding, setCodeChatBinding } from "./code/chat-binding";
import { loadCodeChatPages } from "./code/chat-pages";
import { chatPageManifest } from "./code/chat-pages.test-fixture";
import { createCodeAuthoringChatTools } from "./code/chat-tools";
import { createCodeResourceContext } from "./code/permissions";
import { loadCodeVersionReadModel } from "./code/read-model/load";
import { deliverCodeReviewChatFacts, type ReviewChatEffect, startCodeReviewRevision } from "./code/review-chat";
import { enqueueCodeReviewChat } from "./code/review-chat-state";
import { deliverCodeReviewNotice } from "./code/review-notifications";
import { codeSettings } from "./code/settings";
import { listCodeWaiting } from "./code/waiting";
import { app } from "./config";
import type { CoreNotificationSender } from "./notifications";

type Notice = Parameters<CoreNotificationSender["sendCodeReview"]>[0];
const CHATS = ["own", "personal", "team", "private", "otherTeam", "foreign"] as const;
type Chat = (typeof CHATS)[number];
/** What Cloud may do for Anna in each chat while nobody sits there: her private chat is only read. */
const READS: Chat[] = ["own", "personal", "team", "private"];
const USES: Chat[] = ["own", "personal", "team"];
/** Where Code of Anna writes: only in chats of agents that belong to her. */
const OF_HER_AGENTS: Chat[] = ["own", "personal"];

/** The places of Core that ask the one rule for a chat (#7541), each for the person of the chat and for everybody else. */
databaseSuite()("the answers of Core about a chat for its person and for somebody else", () => {
  useTestAppRegistry(["core", "assistant"]);
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let settings: ReturnType<typeof spyOn<typeof codeSettings, "get">>;
  const agents = prepareAgents();
  let anna: string;
  let ben: string;
  let clara: string;
  let annasAgent: string;
  let teamId: string;
  let teamAccount: string;
  /**
   * By the kind of the chat: of Anna's default agent, of a further agent of hers, of a team in which she has "Use", her
   * private chat, of a team in which she has nothing, and the chat of Ben. Clara has "Manage" in the team and at the agent
   * of the private chat.
   */
  const chats = {} as Record<Chat, { id: string; shortId: string }>;
  let ordinal = 0;

  const addChat = async (agentId: string, privateTo: string | null = null) => {
    const shortId = createAiShortId();
    const [chat] = await sql<{ id: string }[]>`INSERT INTO ai.conversations (short_id, title, agent_id, private_to, is_main)
      VALUES (${shortId}, 'Example chat', ${agentId}::uuid, ${privateTo}::uuid, ${privateTo !== null}) RETURNING id`;
    if (!chat) throw new Error("The prepared chat is missing");
    return { id: chat.id, shortId };
  };
  beforeAll(async () => {
    database = await useMigratedDatabase("core_chat_owner_answers");
    settings = spyOn(codeSettings, "get").mockResolvedValue(1);
    await registerNotificationDefinitions(app.meta.id, app.notifications);
    [anna, ben, clara] = [
      await agents.addPerson("Anna Example"),
      await agents.addPerson("Ben Example"),
      await agents.addPerson("Clara Example"),
    ];
    const grants = [
      { principal: { type: "user" as const, userId: anna }, level: "read" as const },
      { principal: { type: "user" as const, userId: clara }, level: "admin" as const },
    ];
    const team = await agents.addTeam({ grants });
    chats.own = await addChat(await defaultAgentId(anna));
    const personal = await agents.addPersonal(anna);
    [annasAgent, teamId, teamAccount] = [personal.accountId, team.id, team.accountId];
    chats.personal = await addChat(personal.id);
    chats.team = await addChat(team.id);
    chats.private = await addChat((await agents.addPrivateChats({ grants })).id, anna);
    chats.otherTeam = await addChat((await agents.addTeam()).id);
    chats.foreign = await addChat(await defaultAgentId(ben));
  }, 60_000);
  afterAll(async () => {
    settings?.mockRestore();
    await database?.drop();
  }, 60_000);

  const whileAnnaIs = async <T>(state: "locked" | "expired", ask: () => Promise<T>): Promise<T> => {
    await (state === "locked"
      ? sql`UPDATE auth.users SET status = 'locked' WHERE id = ${anna}::uuid`
      : sql`UPDATE auth.users SET account_expires = '2020-01-01T00:00:00Z' WHERE id = ${anna}::uuid`);
    try {
      return await ask();
    } finally {
      await sql`UPDATE auth.users SET status = 'active', account_expires = NULL WHERE id = ${anna}::uuid`;
    }
  };
  /** The kinds of chat for which a place says yes. */
  const chatsWhere = async (ask: (chat: { id: string; shortId: string }) => Promise<boolean>) => {
    const found: Chat[] = [];
    for (const kind of CHATS) if (await ask(chats[kind])) found.push(kind);
    return found;
  };
  /** Checks a place that answers for Anna: in exactly these chats, and nowhere while her account is locked or expired. */
  const expectOnly = async (expected: Chat[], ask: (chat: { id: string; shortId: string }) => Promise<boolean>) => {
    expect(await chatsWhere(ask)).toEqual(expected);
    for (const state of ["locked", "expired"] as const) expect(await whileAnnaIs(state, () => chatsWhere(ask))).toEqual([]);
  };
  const signal = () => AbortSignal.timeout(20_000);

  /** Code of Anna that is bound to this chat, with one version that came from there and is decided. */
  const addCode = async (chat: { id: string }, outcome: "approved" | "changes_requested" = "approved") => {
    const codeId = `c_answer${String(++ordinal).padStart(3, "0")}`;
    const versionId = crypto.randomUUID();
    const manifest = {
      ...chatPageManifest,
      permissions: [{ operation: "core.ai.chat.send", target: { type: "core.ai.chat", id: null }, file: "code.ts", line: 1 }],
    };
    await sql`INSERT INTO code.codes (id, owner_kind, owner_user_id, title, created_by, chat_conversation_id)
      VALUES (${codeId}, 'person', ${anna}::uuid, 'Weekly report', ${anna}::uuid, ${chat.id}::uuid)`;
    await sql`INSERT INTO code.versions (id, code_id, number, source_files, bundle, source_hash, bundle_hash, manifest, source_bytes, bundle_bytes, created_by)
      VALUES (${versionId}::uuid, ${codeId}, 1, '{"code.ts":"fixture"}', 'fixture', ${"a".repeat(64)}, ${"b".repeat(64)},
        ${JSON.stringify(manifest)}::text::jsonb, 7, 7, ${anna}::uuid)`;
    const origin = { kind: "ai_chat", conversationId: chat.id, automaticAfterReview: false, cardAnchor: "tool-submit" };
    await sql`INSERT INTO code.version_submissions (version_id, code_id, binding, origin, locale)
      VALUES (${versionId}::uuid, ${codeId}, '{}', ${JSON.stringify(origin)}::text::jsonb, 'en')`;
    await sql.begin(async (tx) => {
      await tx`INSERT INTO code.version_decisions (version_id, binding, approved, sole_admin, decided_by, decided_via, auth_epoch, outcome, comment)
        VALUES (${versionId}::uuid, '{}', ${outcome === "approved"}, false, ${ben}::uuid, 'session', 0, ${outcome}, 'Please look again')`;
      await enqueueCodeReviewChat(versionId, "decision", tx);
    });
    return { codeId, versionId };
  };
  const addTurn = async (chatId: string, status: string, runConfig: Record<string, unknown>) => {
    const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status, completed_at, run_config)
      VALUES (${createAiShortId()}, ${chatId}::uuid, ${status}, CASE WHEN ${status}::text = 'completed' THEN now() END,
        ${JSON.stringify({ kind: "chat", ...runConfig })}::text::jsonb) RETURNING id`;
    if (!turn) throw new Error("The prepared turn is missing");
    return turn.id;
  };

  test("Code writes only into chats of its person's own agents, and never into an archived one", async () => {
    const finds = (person: string) => async (chat: { shortId: string }) =>
      (await chatForCode({ storedPersonId: person }, chat.shortId, sql, "en")).ok;
    await expectOnly(OF_HER_AGENTS, finds(anna));
    expect(await chatsWhere(finds(ben))).toEqual(["foreign"]);
    // Clara manages the team, and no agent of her own has a chat here.
    expect(await chatsWhere(finds(clara))).toEqual([]);
    await sql`UPDATE ai.conversations SET archived_at = now() WHERE id = ${chats.own.id}::uuid`;
    expect(await chatsWhere(finds(anna))).toEqual(["personal"]);
    await sql`UPDATE ai.conversations SET archived_at = NULL WHERE id = ${chats.own.id}::uuid`;
  });

  test("the refusal names the rule to somebody who may open the chat, and is silent about every other one", async () => {
    const answers = async (person: string, locale: string) => {
      const found = {} as Record<Chat, unknown>;
      for (const kind of CHATS) {
        const answer = await chatForCode({ storedPersonId: person }, chats[kind].shortId, sql, locale);
        found[kind] = answer.ok ? "writes" : { code: answer.error.code, status: answer.error.status, message: answer.error.message };
      }
      return found;
    };
    const missing = { code: "NOT_FOUND", status: 404, message: "Chat not found" };
    const shared = (message: string) => ({ code: "chat_of_shared_agent", status: 403, message });
    const en = shared(
      "Code writes only into chats of agents that belong to you alone. This chat belongs to a shared agent. Change the Code so that it writes into a chat of one of your own agents.",
    );
    const de = shared(
      "Code schreibt nur in Chats von Agenten, die dir allein gehören. Dieser Chat gehört zu einem geteilten Agenten. Ändere den Code so, dass er in einen Chat eines deiner eigenen Agenten schreibt.",
    );
    const ofAnna = { own: "writes", personal: "writes", otherTeam: missing, foreign: missing };
    expect(await answers(anna, "en")).toEqual({ ...ofAnna, team: en, private: en });
    expect(await answers(anna, "de")).toEqual({ ...ofAnna, team: de, private: de });
    // Clara also manages the agent of Anna's private chat, and learns nothing about this chat.
    const ofClara = { own: missing, personal: missing, private: missing, otherTeam: missing, foreign: missing };
    expect(await answers(clara, "en")).toEqual({ ...ofClara, team: en });
    expect(await chatForCode({ storedPersonId: anna }, "NoSuchChat", sql, "en")).toMatchObject({ ok: false, error: missing });
  });

  test("Code that Gustav creates in a chat is bound to it only where it may write later", async () => {
    const boundTo = async (chat: { id: string; shortId: string }) => {
      const { config } = await codeAuthoringServices.init(
        { title: "Weekly report" },
        {
          authority: await inBrowser(anna),
          locale: "en",
          requestId: "chat-owner-answers",
          submissionOrigin: { kind: "ai_chat", conversationId: chat.id, cardAnchor: "tool-init", automaticAfterReview: false },
        },
      );
      const [code] = await sql<{ chat: string | null }[]>`SELECT chat_conversation_id AS chat FROM code.codes WHERE id = ${config.codeId}`;
      expect([null, chat.id]).toContain(code?.chat ?? null);
      return code?.chat === chat.id;
    };
    expect(await chatsWhere(boundTo)).toEqual(OF_HER_AGENTS);
  });

  test("Gustav learns from code_init that Code starts without a chat, and why", async () => {
    const tools: AiRuntimeTool[] = createCodeAuthoringChatTools();
    const tool = tools.find(({ def }) => def.name === "code_init");
    if (!tool || !("location" in tool) || tool.location !== "server") throw new Error("Missing server tool");
    const { actor } = await inBrowser(anna);
    const unexpected = async () => {
      throw new Error("Creating Code asks nobody");
    };
    const initIn = async (chat: { id: string }) => {
      const turnId = await addTurn(chat.id, "completed", { input: "Build Code", actor });
      const result = await tool.run(tool.def.inputSchema.parse({ title: "Weekly report" }), {
        actor,
        conversationId: chat.id,
        turnId,
        callId: "init",
        locale: "en",
        signal: signal(),
        requestApproval: unexpected,
        requestClientTool: unexpected,
      });
      await sql`DELETE FROM ai.turns WHERE id = ${turnId}::uuid`;
      return z.object({ config: z.object({ codeId: z.string() }), startsWithoutChat: z.string().optional() }).parse(result);
    };
    const withoutChat: Chat[] = [];
    for (const kind of READS) {
      const { startsWithoutChat } = await initIn(chats[kind]);
      if (startsWithoutChat === undefined) continue;
      expect(startsWithoutChat).toContain("belongs to a shared agent");
      withoutChat.push(kind);
    }
    expect(withoutChat).toEqual(["team", "private"]);
  });

  test("the owner of a Code chooses only a chat where it may write", async () => {
    const { codeId } = await addCode(chats.own);
    const context = createCodeResourceContext({ authority: await inBrowser(anna), locale: "de", requestId: "chat-owner-answers" });
    const choose = async (kind: Chat) => {
      const { revision } = await getCodeChatBinding({ codeId }, context);
      return setCodeChatBinding({ codeId, chatId: chats[kind].shortId, revision }, context).then(
        ({ chat }) => chat,
        (error: unknown) => error,
      );
    };
    expect(await choose("personal")).toMatchObject({ state: "available", id: chats.personal.shortId });
    for (const kind of ["team", "private"] as const)
      expect(await choose(kind)).toMatchObject({
        code: "FORBIDDEN",
        message:
          "Code schreibt nur in Chats von Agenten, die dir allein gehören. Dieser Chat gehört zu einem geteilten Agenten. Wähle einen Chat eines deiner eigenen Agenten.",
      });
    for (const kind of ["otherTeam", "foreign"] as const)
      expect(await choose(kind)).toMatchObject({ code: "NOT_FOUND", message: "Chat not found." });
    expect((await getCodeChatBinding({ codeId }, context)).chat).toMatchObject({ id: chats.personal.shortId });
  });

  /** A call of a capability of Core for this request. */
  const callFor = (authority: RequestAuthority): CapabilityExecutionContext => ({
    authority,
    actor: authority.actor,
    accessSubject: authority.accessSubject,
    user: userFromActor(authority.actor),
    locale: "en",
    requestId: "chat-owner-answers",
    origin: "http",
    signal: signal(),
  });
  const waysOf = async (personId: string, agentAccountId: string) =>
    Object.entries(await inEveryWay(personId, agentAccountId)) as [Way, RequestAuthority][];

  test("a message goes into every chat that the request may use, and into a private chat only from the person", async () => {
    const finds = (authority: RequestAuthority) => async (chat: { shortId: string }) =>
      (await ownedActiveChat(authority, chat.shortId, sql)) !== null;
    for (const [way, authority] of await waysOf(anna, annasAgent)) {
      expect([way, await chatsWhere(finds(authority))]).toEqual([way, WAYS[way].inPerson ? READS : USES]);
      for (const state of ["locked", "expired"] as const)
        expect([way, state, await whileAnnaIs(state, () => chatsWhere(finds(authority)))]).toEqual([way, state, []]);
    }
    expect(await chatsWhere(finds(await inBrowser(ben)))).toEqual(["foreign"]);
    expect(await chatsWhere(finds(await inBrowser(clara)))).toEqual(["team"]);
  });

  type Found = (context: CapabilityExecutionContext, chat: { id: string; shortId: string }) => Promise<boolean>;
  const page = { limit: 20 };
  const QUERIES: Record<string, Found> = {
    "ai.chats.search": async (context, chat) => {
      const found = await aiCapabilities.queries["ai.chats.search"].run({ ...page, query: "", archived: false }, context);
      return found.ok && found.data.data.some(({ ref }) => ref.id === chat.shortId);
    },
    "ai.chat.read": async (context, chat) => {
      const found = await aiCapabilities.queries["ai.chat.read"].run({ ...page, id: chat.shortId }, context);
      return found.ok && found.data.data.chat.id === chat.shortId;
    },
    "ai.chat.search": async (context, chat) =>
      (await aiCapabilities.queries["ai.chat.search"].run({ ...page, chatId: chat.shortId, query: "Example" }, context)).ok,
    "ai.chat.resources": async (context, chat) => {
      const found = await aiCapabilities.queries["ai.chat.resources"].run({ ...page, chatId: chat.shortId }, context);
      return found.ok && found.data.data.resources.some(({ ref }) => ref.id === chat.shortId);
    },
    "ai.chats.resources": async (context, chat) => {
      const found = await aiCapabilities.queries["ai.chats.resources"].run(page, context);
      return found.ok && found.data.data.some(({ ref }) => ref.id === chat.shortId);
    },
    "ai.open_questions": async (context, chat) => {
      const found = await aiCapabilities.queries["ai.open_questions"].run({ timeZone: "UTC", kind: "secret" }, context);
      return found.ok && found.data.data.items.some(({ conversationId }) => conversationId === chat.shortId);
    },
  };

  /** These list the chats of the default agent only. */
  const LISTS = ["ai.chats.search", "ai.chats.resources"];

  test("each query about chats answers for the person in every way, and for nobody else", async () => {
    for (const [kind, { id, shortId }] of Object.entries(chats)) {
      await aiConversations.indexConversationResources({
        conversationId: id,
        resources: [{ ref: { type: "example.item", id: shortId }, title: "Example" }],
      });
      const person = kind === "foreign" ? ben : anna;
      const turnId = await addTurn(id, "waiting_for_action", { actor: { kind: "user", user: { id: person } } });
      const block = { kind: "tool", name: "code_secret", callId: "secret", status: "awaiting_client" };
      await sql`UPDATE ai.turns SET live_blocks = ${JSON.stringify([block])}::text::jsonb WHERE id = ${turnId}::uuid`;
      await sql`INSERT INTO ai.pending_actions (conversation_id, turn_id, call_id, kind, status, tool_name, args, approval_scope)
        VALUES (${id}::uuid, ${turnId}::uuid, 'secret', 'client_tool', 'pending', 'code_secret', '{"name":"EXAMPLE"}'::jsonb, 'code_secret')`;
    }
    const ways = await waysOf(anna, annasAgent);
    const others = { ben: await inBrowser(ben), clara: await inBrowser(clara), account: await asAccount(teamAccount) };
    for (const [name, finds] of Object.entries(QUERIES)) {
      const ask = (authority: RequestAuthority) => chatsWhere((chat) => finds(callFor(authority), chat));
      const shown: Chat[] = LISTS.includes(name) ? ["own"] : READS;
      for (const [way, authority] of ways) expect([name, way, await ask(authority)]).toEqual([name, way, shown]);
      for (const state of ["locked", "expired"] as const)
        for (const [way, authority] of ways.slice(0, 1))
          expect([name, way, state, await whileAnnaIs(state, () => ask(authority))]).toEqual([name, way, state, []]);
      expect([name, await ask(others.ben)]).toEqual([name, ["foreign"]]);
      // Who manages an agent reads the chats of its team, and no private chat. The question there waits for Anna alone.
      const shownToManager: Chat[] = LISTS.includes(name) || name === "ai.open_questions" ? [] : ["team"];
      expect([name, await ask(others.clara)]).toEqual([name, shownToManager]);
      expect([name, await ask(others.account)]).toEqual([name, []]);
      expect([name, await finds({ ...callFor(others.ben), authority: undefined }, chats.foreign)]).toEqual([name, false]);
    }
    await sql`DELETE FROM ai.turns WHERE status = 'waiting_for_action'`;
  });

  test("a chat says to whoever reads it whether they may write there", async () => {
    const permissionIn = async (authority: RequestAuthority, kind: Chat) => {
      const found = await aiCapabilities.queries["ai.chat.read"].run({ ...page, id: chats[kind].shortId }, callFor(authority));
      return found.ok ? found.data.data.view.permission : null;
    };
    for (const [way, authority] of await waysOf(anna, annasAgent))
      for (const kind of READS)
        expect([way, kind, await permissionIn(authority, kind)]).toEqual([
          way,
          kind,
          kind === "private" && !WAYS[way].inPerson ? "read" : "write",
        ]);
    // A chat has no access of its own to manage, also not for somebody who manages its agent.
    expect(await permissionIn(await inBrowser(clara), "team")).toBe("write");
    expect(await permissionIn(await inBrowser(clara), "private")).toBeNull();
    await sql`UPDATE ai.conversations SET archived_at = now() WHERE id = ${chats.own.id}::uuid`;
    expect(await permissionIn(await inBrowser(anna), "own")).toBe("write");
    await sql`UPDATE ai.conversations SET archived_at = NULL WHERE id = ${chats.own.id}::uuid`;
  });

  test("a message names the chat that it came from only to somebody who may read that one as well", async () => {
    const origins = {
      private: { kind: "chat", id: chats.private.shortId, turnId: "tUrn22" },
      own: { kind: "chat", id: chats.own.shortId, turnId: "tUrn23" },
      person: { kind: "person", id: anna },
    } as const;
    for (const origin of Object.values(origins))
      await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, kind, role, message, search_text, meta)
        VALUES (${createAiShortId()}, ${chats.team.id}::uuid, (SELECT COALESCE(max(seq), 0) + 1 FROM ai.messages WHERE conversation_id = ${chats.team.id}::uuid),
          'message', 'user', '{"role":"user","content":[{"type":"text","text":"Example plan"}]}'::jsonb, 'Example plan',
          ${JSON.stringify({ writerOrigin: origin })}::text::jsonb)`;
    for (const [person, seen] of [
      [anna, Object.values(origins)],
      [clara, [undefined, undefined, origins.person]],
    ] as const) {
      const context = callFor(await inBrowser(person));
      const read = await aiCapabilities.queries["ai.chat.read"].run({ ...page, id: chats.team.shortId }, context);
      const found = await aiCapabilities.queries["ai.chat.search"].run(
        { ...page, chatId: chats.team.shortId, query: "Example plan" },
        context,
      );
      // The search begins with the newest message.
      for (const answer of [read, found])
        expect(answer.ok && answer.data.data.messages.toSorted((a, b) => a.seq - b.seq).map(({ origin }) => origin)).toEqual([...seen]);
    }
    await sql`DELETE FROM ai.messages WHERE conversation_id = ${chats.team.id}::uuid`;
  });

  test("a sent message that is asked for by its ID names its chat only to somebody who may read that one as well", async () => {
    const origins = {
      private: { kind: "chat", id: chats.private.shortId, turnId: "tUrn32" },
      own: { kind: "chat", id: chats.own.shortId, turnId: "tUrn33" },
      person: { kind: "person", id: anna },
    } as const;
    const sent: string[] = [];
    for (const origin of Object.values(origins)) {
      const id = crypto.randomUUID();
      await sql`INSERT INTO ai.chat_send_receipts (id, account_id, operation, key_hash, input_hash, conversation_id, chat_id, origin, turn_trigger, queued_message_id)
        VALUES (${id}::uuid, ${anna}::uuid, 'ai.chat.send', ${id}, ${id}, ${chats.team.id}::uuid, ${chats.team.shortId},
          ${JSON.stringify(origin)}::text::jsonb, ${JSON.stringify({ kind: "person", id: anna })}::text::jsonb, ${id}::uuid)`;
      sent.push(id);
    }
    for (const [person, seen] of [
      [anna, Object.values(origins)],
      [clara, [undefined, undefined, origins.person]],
    ] as const) {
      const context = callFor(await inBrowser(person));
      const found: unknown[] = [];
      for (const message of sent) {
        const read = await aiCapabilities.queries["ai.chat.read"].run({ ...page, id: chats.team.shortId, message }, context);
        const told = read.ok && "message" in read.data.data ? read.data.data.message : undefined;
        // Everybody who reads the chat learns what became of the message.
        expect(told).toMatchObject({ id: message, chatId: chats.team.shortId, status: "cancelled" });
        found.push(told?.origin);
      }
      expect(found).toEqual([...seen]);
    }
    await sql`DELETE FROM ai.chat_send_receipts WHERE conversation_id = ${chats.team.id}::uuid`;
  });

  test("a program that reads or searches a chat gets no rating and none of its words", async () => {
    await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, kind, role, message, search_text, feedback_rating, feedback_reasons, feedback_comment,
        feedback_updated_at)
      VALUES (${createAiShortId()}, ${chats.team.id}::uuid, (SELECT COALESCE(max(seq), 0) + 1 FROM ai.messages WHERE conversation_id = ${chats.team.id}::uuid),
        'message', 'assistant', '{"role":"assistant","content":[{"type":"text","text":"Example answer"}]}'::jsonb, 'Example answer',
        -1, ARRAY['incomplete'], 'The price is missing', now())`;
    for (const person of [anna, clara]) {
      const context = callFor(await inBrowser(person));
      const read = await aiCapabilities.queries["ai.chat.read"].run({ ...page, id: chats.team.shortId }, context);
      const found = await aiCapabilities.queries["ai.chat.search"].run(
        { ...page, chatId: chats.team.shortId, query: "Example answer" },
        context,
      );
      for (const answer of [read, found]) {
        const text = JSON.stringify(answer);
        expect(text).toContain("Example answer");
        expect(text).not.toMatch(/The price is missing|incomplete|feedback/);
      }
    }
    await sql`DELETE FROM ai.messages WHERE conversation_id = ${chats.team.id}::uuid`;
  });

  test("a turn writes into another chat only for somebody who reads the chat of the turn", async () => {
    const lease = spyOn(nestedInvocationLeases, "read");
    try {
      const writes = (authority: RequestAuthority, personId: string) => async (chat: { id: string }) => {
        const turnId = await addTurn(chat.id, "running", { input: "Example", turnTrigger: { kind: "person", id: personId } });
        lease.mockResolvedValue({
          appId: "mail",
          origin: "assistant",
          deadline: 9_999_999_999_999,
          assistantTurn: { conversationId: chat.id, turnId },
        });
        const allowed = await chatWriteAuthority({ ...callFor(authority), origin: "assistant" }, sql);
        await sql`DELETE FROM ai.turns WHERE id = ${turnId}::uuid`;
        return allowed.ok;
      };
      await expectOnly(READS, writes(await passedOn(await inBrowser(anna)), anna));
      expect(await chatsWhere(writes(await passedOn(await inBrowser(ben)), ben))).toEqual(["foreign"]);
      expect(await chatsWhere(writes(await passedOn(await inBrowser(clara)), clara))).toEqual(["team"]);
    } finally {
      lease.mockRestore();
    }
  });

  test("a binding holds as long as the chat belongs to an agent of the owner of the Code", async () => {
    const bound = new Map<string, string>();
    for (const kind of CHATS) bound.set(chats[kind].id, (await addCode(chats[kind])).codeId);
    const codeOf = (chat: { id: string }) => bound.get(chat.id) ?? "";
    await expectOnly(OF_HER_AGENTS, async (chat) => !(await codeChatMissing(codeOf(chat))));
    await expectOnly(OF_HER_AGENTS, async (chat) => (await readCodeChatBinding(codeOf(chat), sql))?.chat?.short_id === chat.shortId);
  });

  test("the limit for messages of Code counts what runs for its person, also in the chat of a team and while they are locked", async () => {
    const countsFor = (person: string) => async (chat: { id: string }) => {
      const id = crypto.randomUUID();
      const runConfig = { codeOrigin: {}, actor: { kind: "user", user: { id: anna } } };
      await sql`INSERT INTO ai.queued_messages (id, conversation_id, submission, content, status, automation_source)
        VALUES (${id}::uuid, ${chat.id}::uuid, ${JSON.stringify({ runConfig })}::text::jsonb, '[]', 'pending', 'automation:example')`;
      const queued = await openOwnerCodeChatWork(person, sql);
      await sql`DELETE FROM ai.queued_messages WHERE id = ${id}::uuid`;
      const turnId = await addTurn(chat.id, "running", runConfig);
      const running = await openOwnerCodeChatWork(person, sql);
      await sql`DELETE FROM ai.turns WHERE id = ${turnId}::uuid`;
      expect(running).toBe(queued);
      return queued;
    };
    expect(await chatsWhere(countsFor(anna))).toEqual([...CHATS]);
    for (const other of [ben, clara]) expect(await chatsWhere(countsFor(other))).toEqual([]);
    expect(await whileAnnaIs("locked", () => chatsWhere(countsFor(anna)))).toEqual([...CHATS]);
  });

  test("an answer is announced to the person of the chat, and in a team to whoever gave the task and may still read it", async () => {
    // The notification is stored as always, only nothing carries it to a browser.
    const enqueue = spyOn(deliveryRuntime, "enqueueNotificationDeliveries").mockResolvedValue();
    const service = createAiNotificationService(app.notifications);
    /** Who hears of an answer in this chat after a task of this person. */
    const toldAfterTaskOf = async (person: string, kind: Chat) => {
      const turnId = await addTurn(chats[kind].id, "completed", { actor: { kind: "user", user: { id: person } } });
      await service.notifyTurnCompleted(turnId);
      const events = await sql<{ recipient_user_id: string }[]>`SELECT recipient_user_id FROM notifications.events
        WHERE idempotency_key = ${`turn:${turnId}`}`;
      expect(events.length).toBeLessThanOrEqual(1);
      return events[0]?.recipient_user_id ?? null;
    };
    try {
      const recipients: Record<string, string | null> = {};
      for (const kind of CHATS) recipients[kind] = await toldAfterTaskOf(anna, kind);
      expect(recipients).toEqual({ own: anna, personal: anna, team: anna, private: anna, otherTeam: null, foreign: ben });
      expect(await toldAfterTaskOf(clara, "team")).toBe(clara);
      // Somebody who is gone hears nothing, and nobody of the team in their place.
      expect(await toldAfterTaskOf(ben, "team")).toBeNull();
      expect(await toldAfterTaskOf(crypto.randomUUID(), "team")).toBeNull();
      for (const state of ["locked", "expired"] as const) expect(await whileAnnaIs(state, () => toldAfterTaskOf(anna, "team"))).toBeNull();
    } finally {
      enqueue.mockRestore();
    }
  });

  test("a turn learns the pages of Code from a chat that its person reads", async () => {
    for (const kind of CHATS) {
      const { codeId, versionId } = await addCode(chats[kind]);
      await sql`UPDATE code.codes SET state = 'active', active_version_id = ${versionId}::uuid WHERE id = ${codeId}`;
    }
    const names = (userId: string) => async (chat: { id: string }) =>
      (await loadCodeChatPages({ conversationId: chat.id, userId, signal: signal() })).length > 0;
    await expectOnly(READS, names(anna));
    // The Code is Anna's, so a chat alone opens nothing to somebody else.
    for (const other of [ben, clara]) expect(await chatsWhere(names(other))).toEqual([]);
  });

  test("what waits is listed from the chats that the person reads, and the notice links to them", async () => {
    const versions = new Map<string, string>();
    for (const kind of CHATS) versions.set(chats[kind].id, (await addCode(chats[kind])).versionId);
    const versionOf = (chat: { id: string }) => versions.get(chat.id) ?? "";
    const waits = (ownerUserId: string) => async (chat: { id: string; shortId: string }) => {
      const list = await listCodeWaiting(
        { asker: { storedPersonId: ownerUserId }, ownerUserId, locale: "en", timeZone: "UTC", versionId: versionOf(chat) },
        signal(),
      );
      expect(list.items.every((item) => item.conversationId === chat.shortId)).toBe(true);
      return list.count === 1;
    };
    await expectOnly(READS, waits(anna));
    for (const other of [ben, clara]) expect(await chatsWhere(waits(other))).toEqual([]);

    const sent: Notice[] = [];
    const sender = {
      sendCodeReview: async (notice: Notice) => {
        sent.push(notice);
        return { status: "sent" as const, deliveries: [] };
      },
    };
    const notify = (chat: { id: string }) =>
      deliverCodeReviewNotice(
        {
          id: crypto.randomUUID(),
          attempts: 1,
          version_id: versionOf(chat),
          kind: "decided",
          recipient_id: anna,
          recipient_cursor: "00000000-0000-0000-0000-000000000000",
        },
        sender,
      );
    const linked = await chatsWhere(async (chat) => {
      await notify(chat);
      return sent.at(-1)?.targetHref?.startsWith(`/app/assistant?conversation=${chat.shortId}&`) === true;
    });
    // Without the chat the notice still arrives, only without the link into it.
    expect(sent).toHaveLength(CHATS.length);
    expect(linked).toEqual(READS);
    for (const state of ["locked", "expired"] as const) await whileAnnaIs(state, () => notify(chats.own));
    expect(sent).toHaveLength(CHATS.length);
  });

  test("a request sees the chat of a Code only as long as its account may read there", async () => {
    await sql`UPDATE code.codes SET state = 'deleting'`;
    const codes = new Map<string, { codeId: string; versionId: string }>();
    for (const kind of CHATS) codes.set(chats[kind].id, await addCode(chats[kind]));
    const codeOf = (chat: { id: string }) => {
      const code = codes.get(chat.id);
      if (!code) throw new Error("The prepared Code is missing");
      return code;
    };
    const waiting = async (authority: RequestAuthority, kind: "code_activate" | "code_attention") => {
      const found = await aiCapabilities.queries["ai.open_questions"].run({ timeZone: "UTC", kind }, callFor(authority));
      if (!found.ok) throw new Error(found.error.message);
      return found.data.data;
    };
    const waits = async (authority: RequestAuthority) => {
      const { count, items } = await waiting(authority, "code_activate");
      expect(count).toBe(items.length);
      return chatsWhere(async (chat) => items.some((item) => item.id === `code:${codeOf(chat).versionId}`));
    };
    const forCode = (authority: RequestAuthority) =>
      createCodeResourceContext({ authority, locale: "en", requestId: "chat-owner-answers" });
    const binding = async (authority: RequestAuthority) =>
      (await getCodeChatBinding({ codeId: codeOf(chats.own).codeId }, forCode(authority))).chat;
    /** What the description of its version says about the same chat. */
    const described = async (authority: RequestAuthority) => {
      const words = await loadCodeVersionReadModel(codeOf(chats.own), forCode(authority));
      return {
        named: words.mayDo.items.map((item) => item.target?.ref.id),
        missing: words.notices.items.some(({ code }) => code === "chat_missing"),
        leaks: JSON.stringify(words).includes(chats.own.shortId),
      };
    };
    const withChat = { named: [chats.own.shortId], missing: false, leaks: true };
    const offered = async (authority: RequestAuthority) => {
      const { items } = await waiting(authority, "code_attention");
      return items.find((item) => item.id === `code-attention:${codeOf(chats.own).codeId}`)?.archivedChat?.id;
    };

    for (const [way, authority] of await waysOf(anna, annasAgent)) expect([way, await waits(authority)]).toEqual([way, READS]);
    const [browser, agent] = [await inBrowser(anna), await asAccount(annasAgent, anna)];
    expect(await binding(agent)).toMatchObject({ state: "available", id: chats.own.shortId });
    expect(await described(agent)).toEqual(withChat);
    await sql`UPDATE ai.conversations SET archived_at = now() WHERE id = ${chats.own.id}::uuid`;
    expect(await offered(agent)).toBe(chats.own.shortId);

    // The request of the agent goes on, but its account is switched off now.
    await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${annasAgent}::uuid`;
    try {
      expect(await offered(agent)).toBeUndefined();
      expect(await offered(browser)).toBe(chats.own.shortId);
      await sql`UPDATE ai.conversations SET archived_at = NULL WHERE id = ${chats.own.id}::uuid`;
      expect(await waits(agent)).toEqual([]);
      expect(await waits(browser)).toEqual(READS);
      // The same answer as for a chat that was deleted.
      expect(await binding(agent)).toEqual({ state: "unavailable", reason: "deleted" });
      expect(await binding(browser)).toMatchObject({ state: "available", id: chats.own.shortId });
      expect(await described(agent)).toEqual({ named: [CODE_BOUND_CHAT_ID], missing: true, leaks: false });
      expect(await described(browser)).toEqual(withChat);
      const choose = async (authority: RequestAuthority) =>
        setCodeChatBinding({ codeId: codeOf(chats.own).codeId, chatId: chats.personal.shortId, revision: 0 }, forCode(authority));
      await expect(choose(agent)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await choose(browser)).toMatchObject({ chat: { state: "available", id: chats.personal.shortId } });
    } finally {
      await sql`UPDATE auth.service_accounts SET status = 'active' WHERE id = ${annasAgent}::uuid`;
      await sql`UPDATE ai.conversations SET archived_at = NULL WHERE id = ${chats.own.id}::uuid`;
    }
  });

  /** Prepares the turn of a revision without a model, and ends what was started. */
  const withPreparedTurns = async (run: () => Promise<void>) => {
    const prepare = spyOn(runtime, "prepareAiChatTurn").mockImplementation(async (input) => ({
      conversationId: input.conversationId,
      modelId: "fixture",
      runConfig: { kind: "chat", input: input.input, actor: input.actor },
      userMessage: input.userMessage,
      truncateFromSeq: undefined,
      expectedDraftRevision: undefined,
      resources: undefined,
      retrySourceTurnId: undefined,
    }));
    const enqueue = spyOn(runtime, "enqueueExistingAiTurn").mockResolvedValue(undefined);
    try {
      await run();
    } finally {
      prepare.mockRestore();
      enqueue.mockRestore();
      await sql`UPDATE ai.turns SET status = 'completed', completed_at = now() WHERE completed_at IS NULL`;
    }
  };
  const deliverDecision = async (versionId: string) => {
    await deliverCodeReviewChatFacts(
      await sql<ReviewChatEffect[]>`SELECT * FROM code.review_chat_outbox WHERE version_id = ${versionId}::uuid AND kind = 'decision'`,
    );
  };

  test("a decision reaches every chat that its person reads, and a revision starts only where they use it", async () => {
    await withPreparedTurns(async () => {
      const outcomes: Partial<Record<Chat, unknown>> = {};
      for (const kind of ["own", "personal", "team", "private", "foreign"] as const) {
        const { versionId } = await addCode(chats[kind], "changes_requested");
        await deliverDecision(versionId);
        // An admitted revision reports "later" to its outbox, which keeps the check for its end.
        await startCodeReviewRevision(versionId).catch(() => {});
        [outcomes[kind]] = await sql`SELECT state, decision_message_id IS NOT NULL AS delivered FROM code.review_chat_work
          WHERE version_id = ${versionId}::uuid`;
      }
      expect(outcomes).toEqual({
        own: { state: "running", delivered: true },
        personal: { state: "running", delivered: true },
        team: { state: "running", delivered: true },
        private: { state: "skipped", delivered: true },
        foreign: { state: "skipped", delivered: false },
      });
    });
  });

  const grantOfTeam = (from: string, to: string) => sql`UPDATE auth.access SET user_id = ${to}::uuid
    WHERE user_id = ${from}::uuid AND id IN (SELECT access_id FROM ai.agent_access WHERE agent_id = ${teamId}::uuid)`;
  const LOSSES = {
    "her account is locked": {
      lose: () => sql`UPDATE auth.users SET status = 'locked' WHERE id = ${anna}::uuid`,
      giveBack: () => sql`UPDATE auth.users SET status = 'active' WHERE id = ${anna}::uuid`,
      decision: "access_lost",
    },
    "the agent of the team is taken from her": {
      lose: () => grantOfTeam(anna, ben),
      giveBack: () => grantOfTeam(ben, anna),
      decision: "conversation_gone",
    },
  };
  test.each(Object.entries(LOSSES))(
    "whoever waits for the chat of Anna decides on her rights after the wait: %s",
    async (_, { lose, giveBack, decision }) => {
      /** The work waits for the chat, which somebody else holds. Anna loses her right in this time. */
      const whileItWaits = async (work: () => Promise<unknown>) => {
        const order: string[] = [];
        try {
          // The second one starts when the first one waits for the chat or has ended, so a work that never waited comes first.
          await inLockOrder(
            (holder) => holder`SELECT id FROM ai.conversations WHERE id = ${chats.team.id}::uuid FOR UPDATE`,
            [
              async () => {
                await work();
                order.push("the work ended");
              },
              async () => {
                await lose();
                order.push("Anna lost her right");
              },
            ],
          );
          expect(order).toEqual(["Anna lost her right", "the work ended"]);
        } finally {
          await giveBack();
        }
      };
      const workOf = async (versionId: string) =>
        (
          await sql`SELECT state, reason, decision_message_id IS NOT NULL AS delivered FROM code.review_chat_work
            WHERE version_id = ${versionId}::uuid`
        )[0];

      const found: unknown[] = [];
      for (const asker of [{ storedPersonId: anna }, await inBrowser(anna)])
        await whileItWaits(async () => {
          found.push(await sql.begin((tx) => ownedActiveChat(asker, chats.team.shortId, tx, { lock: true })));
        });
      expect(found).toEqual([null, null]);

      const decided = await addCode(chats.team, "changes_requested");
      await whileItWaits(() => deliverDecision(decided.versionId));
      expect(await workOf(decided.versionId)).toEqual({ state: "skipped", reason: decision, delivered: false });

      await withPreparedTurns(async () => {
        const revised = await addCode(chats.team, "changes_requested");
        await deliverDecision(revised.versionId);
        await whileItWaits(() => startCodeReviewRevision(revised.versionId));
        expect(await workOf(revised.versionId)).toEqual({ state: "skipped", reason: "conversation_gone", delivered: true });
        expect(await sql`SELECT 1 FROM ai.turns WHERE conversation_id = ${chats.team.id}::uuid AND completed_at IS NULL`).toHaveLength(0);
      });
    },
  );
});
