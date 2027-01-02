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
import * as watchers from "../conversation-watchers";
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
/** Does one step after the other without a pause, whatever anybody else does, until `stop()`. */
const keepDoing = (step: (round: number) => Promise<unknown>) => {
  let on = true;
  const run = (async () => {
    for (let round = 0; on; round++) {
      await step(round);
      await Bun.sleep(1);
    }
  })();
  return async () => {
    on = false;
    await run;
  };
};
/** 0, 1, 2 and so on. */
const upTo = (count: number) => Array.from({ length: count }, (_, index) => index);
/** The changes that a page hears of, in their order, and since when each was published for sure. Before that it is `UNTOLD`. */
type Told = { changeId: string; at: number }[];
const UNTOLD = Number.POSITIVE_INFINITY;
/** How long an open window may still show what is new after the change that takes the access away, as the documentation says. */
const RIGHT_AFTER_MS = 1_000;
/** What the live updates say about their own connection, and nothing about a chat. */
const ABOUT_THE_CONNECTION = ["ready", "progress", "resync"];
/** The chat in the news by which a test knows that everything before it has passed a window. */
const PASSED = { shortId: "Passed" };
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
  const tell = (key: string, chat: { shortId: string }, changeId: string = crypto.randomUUID()) =>
    liveTopic("core").publish({
      data: {
        v: 1,
        k: key,
        d: {
          type: "ai.invalidated",
          changeId,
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
    const frames: { t: string; at: number; data: unknown; news: { changeId: string; conversationId: string } | null }[] = [];
    const seen = { answer: "", answerEnded: 0, socketEnded: 0 };
    const ready = () => frames.some(({ t }) => t === "ready");
    /** When each piece of the answer came. */
    const arrived: number[] = [];
    const pieces = () => [...seen.answer.matchAll(/piece (\d+)\./g)].map((found) => Number(found[1]));
    let socket: WebSocket;
    let ended = "";
    const connect = () => {
      socket = new BunWebSocket(`${server.url.href.replace("http", "ws")}api/ai/live`, { headers: who.headers });
      socket.onmessage = (message) => {
        const at = performance.now();
        const { t, data } = JSON.parse(String(message.data)) as { t: string; data?: unknown };
        const parsed = t === "event" ? AiInvalidationSchema.safeParse(data) : null;
        const { changeId, conversationId } = parsed?.data ?? { changeId: "", conversationId: undefined };
        frames.push({ t, at, data, news: conversationId ? { changeId, conversationId } : null });
      };
      socket.onclose = ({ code, reason }) => {
        // While access keeps changing, the server tells a page to come again, and the page does.
        if (reason === "access_changing" && !ready() && !abort.signal.aborted) return void setTimeout(connect, 50);
        ended = `${code} ${reason}`;
        seen.socketEnded = performance.now();
      };
      socket.onopen = () => socket.send(JSON.stringify({ t: "sub", id: "s", channel: "user", scope: {} }));
    };
    connect();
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
          for await (const piece of response.body!) {
            const at = performance.now();
            seen.answer += decoder.decode(piece, { stream: true });
            for (const count = pieces().length; arrived.length < count; ) arrived.push(at);
          }
        } catch {
          // An end is an end, however the connection goes.
        }
        seen.answerEnded = performance.now();
      })();
      await until("the answer so far", () => seen.answer.includes("event: state"));
    }
    await until("the live updates", () => {
      if (ended && !ready()) throw new Error(`The live updates ended with ${ended}`);
      return ready();
    });
    const news = () => frames.flatMap(({ news }) => (news ? [news.conversationId] : []));
    return {
      seen,
      close,
      news,
      /** Tells this person something of their own and waits for it. Everything that was told before has passed the window then. */
      passed: async () => {
        await tell(`u:${who.id}`, PASSED);
        await until("the own news", () => news().includes(PASSED.shortId));
      },
      /** How often the page was told to read everything again. */
      reloads: () => frames.filter(({ t }) => t === "resync").length,
      /** The pieces of the answer in the order in which they came. */
      pieces,
      /** What came after this moment: pieces of the answer, and every live update, whoever wrote it and whatever it says. */
      after: (moment: number) => ({
        pieces: pieces().filter((_, position) => arrived[position]! > moment),
        told: frames
          .filter(({ t, at, news }) => at > moment && !ABOUT_THE_CONNECTION.includes(t) && news?.conversationId !== PASSED.shortId)
          .map(({ t, data }) => data ?? t),
      }),
      /**
       * Goes through the news of these changes as they came, and fails when one comes twice or out of order. A change can be
       * missing only when the page was told to read everything again once it was published. `last` is the last one that came,
       * and the page knows all before `known`.
       */
      follow: (told: Told) => {
        const positions = new Map(told.map(({ changeId }, position) => [changeId, position]));
        let [last, known] = [-1, 0];
        for (const { t, news, at } of frames) {
          if (t === "resync") known = Math.max(known, told.filter((change) => change.at <= at).length);
          const change = news ? positions.get(news.changeId) : undefined;
          if (change === undefined) continue;
          if (change <= last || change > known) throw new Error(`Change ${change} came after ${last}, and the page knew ${known}`);
          last = change;
          known = Math.max(known, change + 1);
        }
        return { last, known };
      },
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
    const entry = grants.data.access.find(({ principal }) => principal.type === "user" && principal.userId === ben.id);
    await done(revokeAgentAccess({ shortId: agent.shortId, id: entry!.id }, caller));
  };
  type Loss = {
    hold?: Hold;
    ofTheAccount?: true;
    ofTheAgent?: true;
    /** The change names a later moment, from which the access is gone. */
    inMs?: number;
    run: (scene: Scene) => Promise<unknown>;
  };
  const LOSSES: Record<string, Loss> = {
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
      inMs: 1_500,
      run: ({ ben }) =>
        done(providers.local.users.setExpiry({ id: ben.id, profile: "user", accountExpires: new Date(Date.now() + 1_500) })),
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
        // The answer grows and its news go out all the time: before the loss, while it happens, and after it.
        const told: Told = [];
        const stop = keepDoing(async (round) => {
          const change = { changeId: crypto.randomUUID(), at: UNTOLD };
          told.push(change);
          for (const [person, own] of common ? [[ben, chat] as const] : chats) {
            await write(own, `piece ${round}.`);
            await tell(key(person), own, change.changeId);
          }
          change.at = performance.now();
        });
        const bens = open.get(ben)!;
        // Both moments are fixed before anything takes the access away, whatever the windows do then.
        let [begins, over] = [0, 0];
        try {
          for (const window of open.values())
            await until("the news before the loss", () => window.pieces().length > 2 && window.follow(told).last >= 2);
          const reloads = bens.reloads();
          expect({ answer: bens.seen.answerEnded, socket: bens.seen.socketEnded }).toEqual({ answer: 0, socket: 0 });

          begins = performance.now();
          over = begins + (loss.inMs ?? 0) + RIGHT_AFTER_MS;
          await loss.run(scene);
          await until("the end of the answer", () => bens.seen.answerEnded > 0);
          // The live updates also carry what else this person has, so they go on unless the sign-in ended.
          if (loss.ofTheAccount) await until("the end of the live updates", () => bens.seen.socketEnded > 0);
          else if (common) await until("the live updates without the agent", () => bens.reloads() > reloads);
          await until("what comes after the loss", () => told.filter(({ at }) => at !== UNTOLD && at > over).length > 20);
        } finally {
          await stop();
        }
        // It went on in the very moment in which Ben lost the agent.
        expect(told.filter(({ at }) => at > begins && at < bens.seen.answerEnded).length).toBeGreaterThan(0);

        for (const [person, window] of open) {
          if (person === ben || loss.ofTheAgent) continue;
          await until("everything for those who still may", () => {
            return window.pieces().at(-1) === told.length - 1 && window.follow(told).known === told.length;
          });
          expect(window.pieces()).toEqual(upTo(told.length));
          expect(window.seen.answerEnded).toBe(0);
        }
        if (loss.ofTheAgent) for (const window of open.values()) await until("the end for everybody", () => window.seen.answerEnded > 0);
        await davids.passed();
        if (!loss.ofTheAccount) await bens.passed();
        /** What a window heard of the chats here. Everybody also hears of their own main chat, which is new. */
        const newsHere = (window: typeof bens) => window.news().filter((id) => [...chats.values()].some(({ shortId }) => shortId === id));
        expect(newsHere(davids)).toEqual([]);
        // What Ben got before the end has no hole, and nothing follows from after it.
        expect(bens.pieces()).toEqual(upTo(bens.pieces().length));
        const late = bens.after(over);
        expect(late.pieces).toEqual([]);
        // His own channel still says that something changed in the private chat that was his, and no more. Reading it answers 404.
        const changed = { type: "ai.invalidated", conversationId: chat.shortId, domains: ["conversation-detail"] };
        const may =
          common || loss.ofTheAccount ? [] : late.told.map(() => ({ ...changed, changeId: expect.any(String), at: expect.any(String) }));
        expect(late.told).toEqual(may);
        expect(bens.seen.answerEnded).toBeLessThan(over);
        // The same look at Anna's window finds what came then, so it would also find it in his.
        if (others.length && !loss.ofTheAgent) expect(open.get(anna)!.after(over).pieces.length).toBeGreaterThan(0);

        const again = await openStream(ben, chat);
        expect([401, 404]).toContain(again.status);
        expect(await again.text()).not.toContain("piece ");
        for (const window of [...open.values(), davids]) window.close();
      }, 30_000);
    }

  test("the message about a loss never comes: both connections ask again, and only Ben's end", async () => {
    const scene = await prepare("team", "a grant");
    const { anna, ben, agent } = scene;
    const chat = await addChat(ben, agent);
    const [annas, bens] = [await openWindow(anna, chat), await openWindow(ben, chat)];
    const reloads = bens.reloads();
    const silenceMs = 1_000;
    setIdentitySilenceForTest(silenceMs);
    // The answer grows all the time. Its pieces do not end the silence, which is about the changes that Core tells.
    const written: number[] = [];
    let stop = async () => {};
    try {
      // The followers take the shorter time with the next message that they hear.
      await tell(`ai.agent:${agent.id}`, chat);
      await until("the news before the loss", () => annas.news().length > 0 && bens.news().length > 0);
      stop = keepDoing(async (round) => {
        await write(chat, `piece ${round}.`);
        written.push(performance.now());
      });
      await until("the answer before the loss", () => bens.pieces().length > 2);
      // Fixed before the loss. The heartbeat of Core can come in between, and then the silence begins once more.
      const over = performance.now() + 2 * silenceMs + RIGHT_AFTER_MS;
      await sql.begin(async (tx) => {
        await tx`DELETE FROM auth.access WHERE user_id = ${ben.id}::uuid`;
        const held = await tx`UPDATE events.outbox SET next_attempt_at = now() + interval '1 hour'
          WHERE app_id = 'core' AND kind = 'live' AND (payload::text LIKE ${`%${ben.id}%`} OR payload::text LIKE ${`%${agent.id}%`}) RETURNING id`;
        expect(held.length).toBeGreaterThanOrEqual(2);
      });
      await until("what comes after the loss", () => written.filter((at) => at > over).length > 20);
      // Told before the test looks at Ben's window, so live updates that end too late show it to him.
      const change = { changeId: crypto.randomUUID(), at: UNTOLD };
      await tell(`ai.agent:${agent.id}`, chat, change.changeId);
      await until("the last news for Anna", () => annas.follow([change]).last === 0);
      await bens.passed();
      await stop();
      await until("the whole answer for Anna", () => annas.pieces().length === written.length);
      expect(annas.pieces()).toEqual(upTo(written.length));
      expect(annas.seen.answerEnded).toBe(0);
      expect(bens.pieces()).toEqual(upTo(bens.pieces().length));
      expect(bens.after(over)).toEqual({ pieces: [], told: [] });
      expect(bens.reloads()).toBeGreaterThan(reloads);
      expect(bens.seen.answerEnded).toBeGreaterThan(0);
      expect(bens.seen.answerEnded).toBeLessThan(over);
    } finally {
      await stop();
      setIdentitySilenceForTest();
      await sql`DELETE FROM events.outbox WHERE app_id = 'core' AND kind = 'live'
        AND (payload::text LIKE ${`%${ben.id}%`} OR payload::text LIKE ${`%${agent.id}%`})`;
      for (const window of [annas, bens]) window.close();
    }
  }, 30_000);

  for (const name of ["the grant ends", "he leaves the group"])
    test(`${name} while a window opens the answer, and the window gets nothing of it`, async () => {
      const { hold, run } = LOSSES[name]!;
      const scene = await prepare("team", hold!);
      const { anna, ben, agent } = scene;
      const chat = await addChat(ben, agent);
      const [annas, bens] = [await openWindow(anna, chat), await openWindow(ben, chat)];
      // The second window of Ben waits at the step between the question whether he may read the chat and the open stream.
      const [asked, goOn] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const closed = new AbortController();
      const watch = watchers.watchAiConversation;
      const held = spyOn(watchers, "watchAiConversation").mockImplementation(async (...args) => {
        asked.resolve();
        await goOn.promise;
        return watch(...args);
      });
      try {
        const opening = openStream(ben, chat, closed.signal);
        await asked.promise;
        await run(scene);
        // His first window has ended, so the message about the loss has passed the second one.
        await until("the end of the first window", () => bens.seen.answerEnded > 0);
        goOn.resolve();
        const second = await opening;
        // The route let him in before the loss.
        expect(second.status).toBe(200);
        let [got, ended] = ["", false];
        void (async () => {
          const decoder = new TextDecoder();
          try {
            for await (const piece of second.body!) got += decoder.decode(piece, { stream: true });
          } catch {
            // An end is an end, however the connection goes.
          }
          ended = true;
        })();
        await write(chat, "after ");
        await until("the answer for Anna", () => annas.seen.answer.includes("after "));
        await until("the end of the second window", () => ended);
        expect(got).not.toContain("event: state");
        expect(got).not.toContain("after ");
        expect(annas.seen.answerEnded).toBe(0);
        expect(held).toHaveBeenCalledTimes(1);
      } finally {
        goOn.resolve();
        held.mockRestore();
        closed.abort();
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
    const read = (who: Person, before?: number) =>
      fetch(`${server.url}api/ai/conversations/${chat.shortId}/messages?limit=200${before ? `&before=${before}` : ""}`, {
        headers: who.headers,
      });
    const [davids, bens] = [await openWindow(david), await openWindow(ben, chat)];

    // The team writes all the time, and nobody waits for a window before the next line.
    const store = aiConversations.createSessionStore({ conversationId: chat.id });
    const told: Told = [];
    const stop = keepDoing(async (round) => {
      await store.append({ role: "assistant", content: [{ type: "text", text: `Line ${round}.` }] });
      const change = { changeId: crypto.randomUUID(), at: UNTOLD };
      told.push(change);
      await tell(`ai.agent:${agent.id}`, chat, change.changeId);
      change.at = performance.now();
    });
    try {
      await until("the first lines", () => bens.follow(told).last >= 2);
      expect(davids.follow(told).last).toBe(-1);
      await give(david);
      const given = told.length;
      await until("the next lines for David", () => davids.follow(told).last > given + 2);

      const reloads = bens.reloads();
      const over = performance.now() + RIGHT_AFTER_MS;
      await revoke(scene);
      await until("the end for Ben", () => bens.seen.answerEnded > 0 && bens.reloads() > reloads);
      await until("lines without Ben", () => told.filter(({ at }) => at !== UNTOLD && at > over).length > 5);
      expect((await read(ben)).status).toBe(404);
      await bens.passed();
      expect(bens.after(over).told).toEqual([]);
      await give(ben);
      const back = told.length;
      await until("the next lines for Ben", () => bens.follow(told).last > back + 2);
    } finally {
      await stop();
    }
    for (const [who, window] of [[david, davids] as const, [ben, bens] as const]) {
      await until("the last line", () => window.follow(told).last === told.length - 1);
      const lines: number[] = [];
      for (let before: number | undefined, more = true; more; ) {
        const response = await read(who, before);
        expect(response.status).toBe(200);
        const page = (await response.json()) as { messages: { seq: number; message: unknown }[]; hasMore: boolean };
        lines.unshift(...[...JSON.stringify(page.messages).matchAll(/Line (\d+)\./g)].map((found) => Number(found[1])));
        before = page.messages[0]?.seq;
        more = page.hasMore;
      }
      expect(lines).toEqual(upTo(told.length));
      expect((await openWindow(who, chat)).seen.answer).toContain("event: state");
    }
  }, 30_000);

  /** Anna manages the agent, and everybody else of `size` people uses it through one group. */
  const addAudience = async (size: number) => {
    const anna = await addPerson("Anna Example");
    const group = await addGroup();
    const agent = await agents.addTeam({
      grants: [
        { principal: { type: "user", userId: anna.id }, level: "admin" },
        { principal: { type: "group", groupId: group }, level: "read" },
      ],
    });
    const people = [anna];
    while (people.length < size) {
      const person = await addPerson("Example Person");
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${person.id}::uuid, ${group}::uuid)`;
      people.push(person);
    }
    return { anna, agent, people };
  };

  test("one change costs as many queries with 2 open windows as with 50: none", async () => {
    const { anna, agent, people } = await addAudience(50);
    const chat = await addChat(anna, agent);
    const open: Awaited<ReturnType<typeof openWindow>>[] = [];
    for (const person of people) open.push(await openWindow(person, chat));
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

  test("all ratings of a page cost one query for each reader, also when an answer ends in 50 open windows", async () => {
    const { anna, agent, people } = await addAudience(50);
    /** A running answer of 20 messages, of which Anna has rated the first ones with words. */
    const addRated = async (rated: number) => {
      const chat = await addChat(anna, agent);
      const store = aiConversations.createSessionStore({ conversationId: chat.id, turnId: chat.turnId });
      for (const part of upTo(20)) await store.append({ role: "assistant", content: [{ type: "text", text: `Part ${part}` }] });
      const answers = await sql<{ short_id: string }[]>`SELECT short_id FROM ai.messages
        WHERE conversation_id = ${chat.id}::uuid AND role = 'assistant' ORDER BY seq LIMIT ${rated}`;
      expect(answers).toHaveLength(rated);
      for (const { short_id } of answers)
        await done(
          aiConversations.setMessageFeedback({
            conversationId: chat.id,
            messageShortId: short_id,
            userId: anna.id,
            feedback: { rating: "down", reasons: ["incorrect"], comment: "The date is wrong" },
          }),
        );
      return chat;
    };
    const [none, one, all] = [await addRated(0), await addRated(1), await addRated(20)];
    const [noneForTwo, allForTwo] = [await addRated(0), await addRated(20)];
    const open = new Map<Chat, Awaited<ReturnType<typeof openWindow>>[]>();
    for (const [chat, size] of [
      [none, 50],
      [all, 50],
      [noneForTwo, 2],
      [allForTwo, 2],
    ] as const) {
      const windows = [];
      for (const person of people.slice(0, size)) windows.push(await openWindow(person, chat));
      open.set(chat, windows);
    }
    const finish = (chat: Chat) =>
      publishAiWireEvent({
        v: 1,
        type: "turn_finished",
        conversationId: chat.id,
        turnId: chat.turnId,
        attempt: 0,
        seq: ++chat.written,
        status: "completed",
        error: null,
      });
    // The pool of the delivery is one of those that the meter binds anew.
    await stopDelivery?.();
    const meter = await meterSql();
    try {
      const count = (statements: string[]) => ({
        all: statements.length,
        ratings: statements.filter((text) => text.startsWith("SELECT message.id FROM ai.messages message")).length,
      });
      const page = async (who: Person, chat: Chat) => {
        const read = () => fetch(`${server.url}api/ai/conversations/${chat.shortId}/messages`, { headers: who.headers });
        // The first request of a person also fills what the process keeps about them.
        await (await read()).text();
        let body = "";
        const queries = count(
          await meter.during(async () => {
            body = await (await read()).text();
          }),
        );
        return { queries, words: body.split("The date is wrong").length - 1 };
      };
      const pages = {
        none: await page(anna, none),
        one: await page(anna, one),
        all: await page(anna, all),
        "all, for somebody else": await page(people[1]!, all),
      };
      const end = async (chat: Chat) =>
        count(
          await meter.during(async () => {
            await finish(chat);
            await until("the end of the answer in every window", () =>
              open.get(chat)!.every(({ seen }) => seen.answer.includes("event: turn_finished")),
            );
          }),
        );
      const ends = {
        "2 windows, none": await end(noneForTwo),
        "2 windows, all": await end(allForTwo),
        "50 windows, none": await end(none),
        "50 windows, all": await end(all),
      };
      console.log(`MEASURED queries for ratings: ${JSON.stringify({ pages, ends })}`);
      expect(Object.values(pages).map(({ queries, words }) => [queries.ratings, words])).toEqual([
        [0, 0],
        [1, 1],
        [1, 20],
        [1, 0],
      ]);
      // Each window reads the ended answer for its own person, as before.
      expect(Object.values(ends).map(({ ratings }) => ratings)).toEqual([0, 2, 0, 50]);
    } finally {
      await meter.close();
      stopDelivery = await startLiveDelivery("core");
      for (const windows of open.values()) for (const window of windows) window.close();
    }
  }, 120_000);
});
