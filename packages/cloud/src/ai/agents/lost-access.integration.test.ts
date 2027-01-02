import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import type { Principal } from "../../contracts/shared";
import { setIdentitySilenceForTest } from "../../events/app-access";
import { liveTopic, startLiveDelivery } from "../../events/live-delivery";
import { sql } from "../../runtime/clients";
import * as connectionState from "../../runtime/connections";
import { accounts } from "../../services/accounts";
import { setAccountLocked } from "../../services/accounts/admins";
import { useRegisteredTestApp } from "../../services/identity/application.test-fixture";
import { providers } from "../../services/providers";
import { session } from "../../services/session";
import { createTestSession } from "../../services/session/session.test-fixture";
import * as settings from "../../services/settings";
import { publicCloudOrigin } from "../../shared/app-url";
import { aiLive, aiLiveChannels } from "../live";
import { AiInvalidationSchema } from "../live-events";
import { aiRoutes } from "../routes";
import { aiConversations } from "../store";
import { publishAiWireEvent } from "../stream";
import { grantAgentAccess, listAgentGrants, revokeAgentAccess } from "./agent-grants";
import { defaultAgentId, prepareAgents } from "./agents.test-fixture";
import { inBrowser } from "./chat-access.test-fixture";
import type { Agent } from "./contracts";
import type { AgentKind } from "./kinds";
import { deletePersonalAgent } from "./personal-agents";
import { deleteSharedAgent } from "./shared-agents";

/** Bun's client accepts headers; the DOM typing of `WebSocket` does not know them. */
const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;

const until = async (what: string, condition: () => boolean, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Not reached: ${what}`);
    await Bun.sleep(5);
  }
};
const done = async <T extends { ok: boolean }>(run: Promise<T>) => {
  const result = await run;
  if (!result.ok) throw new Error(JSON.stringify(result));
};

/** The two connections of an open page, over real sockets with a real session, while one of its people loses the agent. */
suiteFor(
  "database",
  "nats",
  "valkey",
)("an open window and the end of an access", () => {
  const agents = prepareAgents();
  const live = aiLive.routes(aiLiveChannels);
  let server: ReturnType<typeof Bun.serve>;
  let origin = "";
  let stopDelivery: (() => Promise<void>) | null = null;
  let restore = () => {};
  const windows: { close: () => void }[] = [];

  beforeAll(async () => {
    origin = publicCloudOrigin(await settings.get<string>("app.url"));
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      development: false,
      fetch: new Hono().route("/api/ai/live", live).route("/api/ai", aiRoutes).fetch,
      websocket,
    });
    // Only Core ends an agent.
    const connections = connectionState.connections;
    const asCore = spyOn(connectionState, "connections").mockImplementation(() => ({ ...connections(), appId: "core" }));
    restore = () => asCore.mockRestore();
    // Earlier test files leave updates that nobody has published yet.
    await sql`DELETE FROM events.outbox WHERE kind = 'live' AND app_id = 'core'`;
    stopDelivery = await startLiveDelivery("core");
  });
  afterAll(async () => {
    for (const window of windows) window.close();
    await stopDelivery?.();
    await server?.stop(true);
    await agents.cleanUp();
    restore();
  });
  useRegisteredTestApp("core");

  const addPerson = async (name: string) => {
    const id = await agents.addPerson(name);
    await defaultAgentId(id);
    const headers = {
      cookie: `session_token=${await createTestSession(id)}`,
      origin,
      "x-forwarded-for": uniqueCallerAddress(),
    };
    return { id, headers };
  };
  type Person = Awaited<ReturnType<typeof addPerson>>;
  type Chat = { id: string; shortId: string; turnId: string; written: number };

  const addGroup = async () => {
    const name = `example-${crypto.randomUUID()}`;
    const [group] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`;
    return group!.id;
  };

  /** A chat in which an answer runs. */
  const addChat = async (who: Person, agent: Agent): Promise<Chat> => {
    const asker = await inBrowser(who.id);
    const { id, shortId } = await aiConversations.createConversation({ asker, agentShortId: agent.shortId });
    const { turn } = await aiConversations.submitChatTurn({
      conversationId: id,
      asker,
      modelId: "example",
      runConfig: { kind: "chat", input: "Quote for linen", actor: asker.actor, toolSource: { kind: "none" } },
      userMessage: { role: "user", content: [{ type: "text", text: "Quote for linen" }] },
    });
    return { id, shortId, turnId: turn.id, written: 0 };
  };
  /** The next piece of the answer. */
  const write = (chat: Chat, text: string) =>
    publishAiWireEvent({
      v: 1,
      type: "block_delta",
      conversationId: chat.id,
      turnId: chat.turnId,
      attempt: 0,
      seq: ++chat.written,
      blockId: "text",
      blockKind: "text",
      delta: text,
    });
  /** What Core tells everybody whose page shows this chat. */
  const tell = (key: string, chat: { shortId: string }) =>
    liveTopic("core").publish({
      data: {
        v: 1,
        k: key,
        d: {
          type: "ai.invalidated",
          changeId: crypto.randomUUID(),
          conversationId: chat.shortId,
          domains: ["conversation-detail"],
          at: new Date().toISOString(),
        },
      },
    });

  const openStream = (who: Person, chat: { shortId: string }, signal?: AbortSignal) =>
    fetch(`${server.url}api/ai/conversations/${chat.shortId}/stream`, {
      headers: { ...who.headers, accept: "text/event-stream" },
      signal,
    });

  /** The live updates of a page, and the answer in the chat that it shows. */
  const openWindow = async (who: Person, chat?: Chat) => {
    const abort = new AbortController();
    const socket = new BunWebSocket(`${server.url.href.replace("http", "ws")}api/ai/live`, { headers: who.headers });
    const frames: { t: string; data?: unknown }[] = [];
    const seen = { answer: "", answerEnded: 0, socketEnded: 0 };
    socket.onmessage = (message) => void frames.push(JSON.parse(String(message.data)));
    socket.onclose = () => {
      seen.socketEnded = Date.now();
    };
    socket.onopen = () => socket.send(JSON.stringify({ t: "sub", id: "s", channel: "user", scope: {} }));
    const close = () => {
      abort.abort();
      socket.close();
    };
    windows.push({ close });
    if (chat) {
      const response = await openStream(who, chat, abort.signal);
      expect(response.status).toBe(200);
      void (async () => {
        const decoder = new TextDecoder();
        try {
          for await (const piece of response.body!) seen.answer += decoder.decode(piece, { stream: true });
        } catch {
          // An end is an end, however the connection goes.
        }
        seen.answerEnded = Date.now();
      })();
      await until("the answer so far", () => seen.answer.includes("event: state"));
    }
    await until("the live updates", () => frames.some(({ t }) => t === "ready"));
    return {
      seen,
      close,
      news: () =>
        frames.flatMap(({ t, data }) => {
          const news = t === "event" ? AiInvalidationSchema.safeParse(data) : null;
          return news?.success && news.data.conversationId ? [news.data.conversationId] : [];
        }),
      /** How often the page was told to read everything again. */
      reloads: () => frames.filter(({ t }) => t === "resync").length,
    };
  };

  type Hold = "a grant" | "a grant to manage" | "a group" | "a group in a group";
  /** Anna manages and keeps the agent, Ben loses it, Clara uses it directly, and David has nothing of it. */
  const prepare = async (kind: AgentKind, hold: Hold) => {
    const [anna, ben, clara, david] = [
      await addPerson("Anna Example"),
      await addPerson("Ben Example"),
      await addPerson("Clara Example"),
      await addPerson("David Example"),
    ];
    const [outer, inner] = [await addGroup(), await addGroup()];
    if (hold === "a group") await done(accounts.groups.addMember({ id: outer, user: ben.id }));
    if (hold === "a group in a group") {
      await done(accounts.groups.addMember({ id: outer, group: inner }));
      await done(accounts.groups.addMember({ id: inner, user: ben.id }));
    }
    const direct = (who: Person): Principal => ({ type: "user", userId: who.id });
    const grants = [
      { principal: direct(anna), level: "admin" as const },
      { principal: direct(clara), level: "read" as const },
      hold.startsWith("a grant")
        ? { principal: direct(ben), level: hold === "a grant" ? ("read" as const) : ("admin" as const) }
        : { principal: { type: "group" as const, groupId: outer }, level: "read" as const },
    ];
    const agent =
      kind === "personal"
        ? await agents.addPersonal(ben.id)
        : kind === "team"
          ? await agents.addTeam({ grants })
          : await agents.addPrivateChats({ grants });
    return { anna, ben, clara, david, agent, outer, inner };
  };
  type Scene = Awaited<ReturnType<typeof prepare>>;

  /** Every way in which a person loses an agent. Each is the change as Cloud makes it, and it returns when it has happened. */
  const revoke = async ({ anna, ben, agent }: Scene) => {
    const caller = { authority: await inBrowser(anna.id) };
    const grants = await listAgentGrants({ shortId: agent.shortId }, caller);
    if (!grants.ok) throw new Error(grants.error.message);
    const entry = grants.data.find(({ principal }) => principal.type === "user" && principal.userId === ben.id);
    await done(revokeAgentAccess({ shortId: agent.shortId, id: entry!.id }, caller));
  };
  const LOSSES: Record<string, { hold?: Hold; ofTheAccount?: true; ofTheAgent?: true; run: (scene: Scene) => Promise<unknown> }> = {
    "the grant ends": { hold: "a grant", run: revoke },
    "the grant to manage ends": { hold: "a grant to manage", run: revoke },
    "he leaves the group": { hold: "a group", run: ({ ben, outer }) => done(accounts.groups.removeMember({ id: outer, user: ben.id })) },
    "the group is deleted": { hold: "a group", run: ({ outer }) => done(accounts.groups.remove({ id: outer })) },
    "he leaves the group inside": {
      hold: "a group in a group",
      run: ({ ben, inner }) => done(accounts.groups.removeMember({ id: inner, user: ben.id })),
    },
    "the group inside leaves": {
      hold: "a group in a group",
      run: ({ outer, inner }) => done(accounts.groups.removeMember({ id: outer, group: inner })),
    },
    "his account is locked": { ofTheAccount: true, run: ({ ben }) => done(setAccountLocked({ id: ben.id, locked: true })) },
    "his account expires": {
      ofTheAccount: true,
      run: async ({ ben }) => {
        const end = new Date(Date.now() + 1_500);
        await done(providers.local.users.setExpiry({ id: ben.id, profile: "user", accountExpires: end }));
        await until("the end of the account", () => Date.now() >= end.getTime());
      },
    },
    "his account is deleted": {
      ofTheAccount: true,
      run: ({ anna, ben }) => done(providers.local.users.remove({ id: ben.id, actor: { userId: anna.id, uid: "anna" } })),
    },
    "his session ends": { ofTheAccount: true, run: ({ ben }) => session.revokeAllForUser(ben.id) },
    "the agent is deleted": {
      ofTheAgent: true,
      run: async ({ anna, ben, agent }) =>
        done(
          agent.ownerUserId
            ? deletePersonalAgent({ userId: ben.id, shortId: agent.shortId })
            : deleteSharedAgent({ shortId: agent.shortId }, { authority: await inBrowser(anna.id) }),
        ),
    },
  };

  for (const kind of ["personal", "team", "private_chats"] as const)
    for (const [name, loss] of Object.entries(LOSSES)) {
      // Nobody else has anything of a personal agent, so there is no grant that could end.
      if (kind === "personal" && loss.hold) continue;
      test(`${kind}: ${name}, and the open window of Ben shows nothing more`, async () => {
        const scene = await prepare(kind, loss.hold ?? "a grant");
        const { anna, ben, clara, david, agent } = scene;
        const chat = await addChat(ben, agent);
        const common = kind === "team";
        const others = kind === "personal" ? [] : [anna, clara];
        const chats = new Map<Person, Chat>([[ben, chat]]);
        for (const other of others) chats.set(other, common ? chat : await addChat(other, agent));
        const key = (of: Person) => (common ? `ai.agent:${agent.id}` : `u:${of.id}`);
        const open = new Map<Person, Awaited<ReturnType<typeof openWindow>>>();
        for (const [person, own] of chats) open.set(person, await openWindow(person, own));
        const davids = await openWindow(david);
        expect((await openStream(david, chat)).status).toBe(404);
        const say = async (text: string) => {
          for (const [person, own] of common ? [[ben, chat] as const] : chats) {
            await write(own, text);
            await tell(key(person), own);
          }
        };

        // Every connection is open and brings something before the loss.
        await say("before ");
        for (const [person, window] of open)
          await until("the news before the loss", () => {
            return window.seen.answer.includes("before ") && window.news().includes(chats.get(person)!.shortId);
          });
        const bens = open.get(ben)!;
        const reloads = bens.reloads();
        expect({ answer: bens.seen.answerEnded, socket: bens.seen.socketEnded }).toEqual({ answer: 0, socket: 0 });

        await loss.run(scene);
        await until("the end of the answer", () => bens.seen.answerEnded > 0);
        // The live updates also carry what else this person has, so they go on unless the sign-in ended.
        if (loss.ofTheAccount) await until("the end of the live updates", () => bens.seen.socketEnded > 0);
        else if (common) await until("the live updates without the agent", () => bens.reloads() > reloads);

        /** What a window heard of the chats here. Everybody also hears of their own main chat, which is new. */
        const newsHere = (window: typeof bens) => window.news().filter((id) => [...chats.values()].some(({ shortId }) => shortId === id));
        const before = { answer: bens.seen.answer, news: newsHere(bens).length };
        await say("after ");
        for (const [person, window] of open) {
          if (person === ben || loss.ofTheAgent) continue;
          await until("the news of those who still may", () => {
            return window.seen.answer.includes("after ") && window.news().filter((id) => id === chats.get(person)!.shortId).length >= 2;
          });
          expect(window.seen.answerEnded).toBe(0);
        }
        if (loss.ofTheAgent) for (const window of open.values()) await until("the end for everybody", () => window.seen.answerEnded > 0);
        // David hears of his own chat, so everything before it has passed his window.
        await tell(`u:${david.id}`, { shortId: "Davids" });
        await until("the own news of David", () => davids.news().includes("Davids"));
        expect(newsHere(davids)).toEqual([]);
        expect(bens.seen.answer).toBe(before.answer);
        expect(bens.seen.answer).not.toContain("after ");
        if (common) expect(newsHere(bens)).toHaveLength(before.news);

        const again = await openStream(ben, chat);
        expect([401, 404]).toContain(again.status);
        expect(await again.text()).not.toContain("before ");
        for (const window of [...open.values(), davids]) window.close();
      }, 30_000);
    }

  test("the message about a loss never comes: both connections ask again, and only Ben's end", async () => {
    const scene = await prepare("team", "a grant");
    const { anna, ben, agent } = scene;
    const chat = await addChat(ben, agent);
    const [annas, bens] = [await openWindow(anna, chat), await openWindow(ben, chat)];
    const reloads = bens.reloads();
    setIdentitySilenceForTest(1_000);
    try {
      // The followers take the shorter time with the next message that they hear.
      await tell(`ai.agent:${agent.id}`, chat);
      await until("the news before the loss", () => annas.news().length > 0 && bens.news().length > 0);
      await sql.begin(async (tx) => {
        await tx`DELETE FROM auth.access WHERE user_id = ${ben.id}::uuid`;
        const held = await tx`UPDATE events.outbox SET next_attempt_at = now() + interval '1 hour'
          WHERE app_id = 'core' AND kind = 'live' AND (payload::text LIKE ${`%${ben.id}%`} OR payload::text LIKE ${`%${agent.id}%`}) RETURNING id`;
        expect(held.length).toBeGreaterThanOrEqual(2);
      });
      await until("the end of the connections", () => bens.seen.answerEnded > 0 && bens.reloads() > reloads);
      await write(chat, "after ");
      await until("the answer for Anna", () => annas.seen.answer.includes("after "));
      expect(annas.seen.answerEnded).toBe(0);
      expect(bens.seen.answer).not.toContain("after ");
    } finally {
      setIdentitySilenceForTest();
      await sql`DELETE FROM events.outbox WHERE app_id = 'core' AND kind = 'live'
        AND (payload::text LIKE ${`%${ben.id}%`} OR payload::text LIKE ${`%${agent.id}%`})`;
      for (const window of [annas, bens]) window.close();
    }
  }, 30_000);

  test("whoever gets the agent hears the next change without a reload, and reads what was written while it was away", async () => {
    const scene = await prepare("team", "a grant");
    const { anna, ben, david, agent } = scene;
    const chat = await addChat(anna, agent);
    const caller = { authority: await inBrowser(anna.id) };
    const give = (who: Person) =>
      done(grantAgentAccess({ shortId: agent.shortId, principal: { type: "user", userId: who.id }, permission: "read" }, caller));
    const [davids, bens] = [await openWindow(david), await openWindow(ben, chat)];

    await give(david);
    await until("the new agent", () => davids.reloads() > 0);
    await tell(`ai.agent:${agent.id}`, chat);
    await until("the next change", () => davids.news().includes(chat.shortId));
    expect((await openWindow(david, chat)).seen.answer).toContain("event: state");

    await revoke(scene);
    await until("the end of the answer", () => bens.seen.answerEnded > 0);
    await aiConversations.createSessionStore({ conversationId: chat.id }).append({
      role: "assistant",
      content: [{ type: "text", text: "Written while Ben was away" }],
    });
    const messages = () => fetch(`${server.url}api/ai/conversations/${chat.shortId}/messages`, { headers: ben.headers });
    expect((await messages()).status).toBe(404);
    await give(ben);
    const all = await messages();
    expect(all.status).toBe(200);
    expect(await all.text()).toContain("Written while Ben was away");
    expect((await openWindow(ben, chat)).seen.answer).toContain("event: state");
  }, 30_000);

  test("one change costs as many queries with 2 open windows as with 50: none", async () => {
    const anna = await addPerson("Anna Example");
    const group = await addGroup();
    const agent = await agents.addTeam({
      grants: [
        { principal: { type: "user", userId: anna.id }, level: "admin" },
        { principal: { type: "group", groupId: group }, level: "read" },
      ],
    });
    const chat = await addChat(anna, agent);
    const open = [await openWindow(anna, chat)];
    while (open.length < 50) {
      const person = await addPerson("Example Person");
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${person.id}::uuid, ${group}::uuid)`;
      open.push(await openWindow(person, chat));
    }
    // The pool of the delivery is one of those that the meter binds anew.
    await stopDelivery?.();
    const meter = await meterSql();
    try {
      const counts: Record<number, string[]> = {};
      for (const people of [50, 2]) {
        for (const window of open.splice(people)) {
          window.close();
          await until("the end of a window", () => window.seen.answerEnded > 0 && window.seen.socketEnded > 0);
        }
        const text = `for all ${people} `;
        const heard = (window: (typeof open)[number]) => window.news().filter((id) => id === chat.shortId).length;
        const before = open.map(heard);
        counts[people] = await meter.during(async () => {
          await write(chat, text);
          await tell(`ai.agent:${agent.id}`, chat);
          await until("the change in every window", () =>
            open.every((window, position) => window.seen.answer.includes(text) && heard(window) === before[position]! + 1),
          );
        });
      }
      expect(counts).toEqual({ 2: [], 50: [] });
    } finally {
      await meter.close();
      stopDelivery = await startLiveDelivery("core");
      for (const window of open) window.close();
    }
  }, 60_000);
});
