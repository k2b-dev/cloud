// Where a chat comes from (#7686): its request names the agent, or it belongs to the default agent of the person for whom
// the request runs. Whatever arrives twice or at the same moment creates one chat.

import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { inLockOrder } from "../../../../scripts/fixtures/lock-order";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import type { RequestAuthority } from "../server/middleware/auth";
import { deletePerson } from "../services/account-lifecycle/delete-person";
import { settleBackgroundIndexBuilds } from "../services/concurrent-index";
import { serviceAccounts } from "../services/service-accounts";
import { prepareAgents } from "./agents/agents.test-fixture";
import { asAccount, inBrowser, inEveryWay, WAYS } from "./agents/chat-access.test-fixture";
import { deletePersonalAgent, makeDefaultAgent } from "./agents/personal-agents";
import { aiFileStore } from "./files-store";
import { draftOf } from "./message-drafts.test-fixture";
import { AiConversationCreationError } from "./new-chat";
import { createAiShortId } from "./short-id";
import { aiConversations } from "./store";

if (testInfra.database) {
  const database = await useMigratedDatabase("ai_new_chat");
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await sql.close();
    await database.drop();
  }, 60_000);
}

databaseSuite()("where a chat comes from", () => {
  const agents = prepareAgents();
  let anna: string;
  let ben: string;
  beforeEach(async () => {
    anna = await agents.addPerson("Anna Example");
    ben = await agents.addPerson("Ben Example");
  });
  afterEach(() => agents.cleanUp());

  type Request = Omit<Parameters<typeof aiConversations.createConversation>[0], "asker">;
  /** The chat that this request creates or finds, or why there is none. */
  const create = (asker: RequestAuthority, request: Request = {}) =>
    aiConversations.createConversation({ asker, ...request }).then(
      (chat) => chat.id,
      (error: unknown) => {
        if (error instanceof AiConversationCreationError) return error.reason;
        throw error;
      },
    );
  const chatsOf = (agentId: string) =>
    sql<{ id: string; private_to: string | null; is_main: boolean }[]>`SELECT id, private_to, is_main FROM ai.conversations
      WHERE agent_id = ${agentId}::uuid ORDER BY is_main DESC, created_at, id`;
  const agentsOf = (person: string) =>
    sql<{ id: string; name: string; is_default: boolean }[]>`SELECT id, name, is_default FROM ai.agents
      WHERE owner_user_id = ${person}::uuid ORDER BY created_at, id`;
  const agentOf = async (chat: string) => (await sql`SELECT agent_id FROM ai.conversations WHERE id = ${chat}::uuid`)[0]?.agent_id;
  const use = (...people: string[]) => people.map((userId) => ({ principal: { type: "user" as const, userId }, level: "read" as const }));
  const requestId = () => crypto.randomUUID();

  test("somebody without an agent gets their one agent with the first chat, however they ask and also four times at once", async () => {
    for (const way of Object.keys(WAYS) as (keyof typeof WAYS)[]) {
      const person = await agents.addPerson("Clara Example");
      // An account of hers without an agent stands for the one of an agent here, so nothing gives Clara an agent before.
      const account = await serviceAccounts.createUserDelegated({ name: "Example account", delegatedUserId: person });
      if (!account.ok) throw new Error(account.error.message);
      const asker = (await inEveryWay(person, account.data.id))[way];
      expect(await agentsOf(person)).toHaveLength(0);
      const chats = await Promise.all(Array.from({ length: 4 }, () => create(asker)));
      const [agent, ...more] = await agentsOf(person);
      expect({ way, agent, more }).toMatchObject({ way, agent: { name: "Gustav", is_default: true }, more: [] });
      expect(new Set(chats).size).toBe(4);
      expect((await chatsOf(agent!.id)).filter((chat) => !chat.is_main).map((chat) => chat.id)).toEqual(expect.arrayContaining(chats));
    }
  });

  test("the request runs for its own person, also when somebody else is signed in beside them", async () => {
    const [annas, bens] = [await agents.addPersonal(anna), await agents.addPersonal(ben)];
    const [one, two] = await Promise.all([create(await inBrowser(anna)), create(await inBrowser(ben))]);
    expect([await agentOf(one), await agentOf(two)]).toEqual([annas.id, bens.id]);
  });

  test("a request names its agent, and for everybody who may not use it there is no such agent", async () => {
    const second = [await agents.addPersonal(anna), await agents.addPersonal(anna)][1]!;
    const team = await agents.addTeam({ grants: use(anna) });
    const [here, there] = [await inBrowser(anna), await inBrowser(ben)];
    for (const agent of [second, team]) {
      const chat = await create(here, { agentShortId: agent.shortId });
      expect(await agentOf(chat)).toBe(agent.id);
      expect(await create(there, { agentShortId: agent.shortId })).toBe("no_agent");
      expect((await chatsOf(agent.id)).map(({ id, is_main }) => ({ id, is_main }))).toEqual([
        { id: expect.any(String), is_main: true },
        { id: chat, is_main: false },
      ]);
    }
    expect(await create(there, { agentShortId: createAiShortId() })).toBe("no_agent");
    // Ben gets no agent by asking for one of somebody else, and his request can still create a chat afterward.
    expect(await agentsOf(ben)).toHaveLength(0);
    const again = requestId();
    expect(await create(there, { agentShortId: team.shortId, requestId: again })).toBe("no_agent");
    expect(await sql`SELECT 1 FROM ai.conversation_creations WHERE request_id = ${again}::uuid`).toHaveLength(0);
  });

  test("a service account has no chat of its own, also not with an agent that it may use", async () => {
    const team = await agents.addTeam();
    const account = await agents.addTeam({ grants: [] });
    const asker = await asAccount(account.accountId);
    for (const request of [{}, { agentShortId: team.shortId }, { agentShortId: account.shortId }])
      expect(await create(asker, { ...request, requestId: requestId() })).toBe("no_person");
    expect([await chatsOf(team.id), await chatsOf(account.id)].map((chats) => chats.length)).toEqual([1, 1]);
  });

  test("two windows that begin the private chat of their person at the same moment get one chat, and each person gets their own", async () => {
    const desk = await agents.addPrivateChats({ grants: [...use(anna), { principal: { type: "user", userId: ben }, level: "admin" }] });
    expect(await chatsOf(desk.id)).toHaveLength(0);
    const [annas, bens] = [await inBrowser(anna), await inBrowser(ben)];
    // Each window has a request of its own. The lock of the agent holds both until each has seen that there is no chat yet.
    const windows = await inLockOrder(
      (holder) => holder`SELECT 1 FROM ai.agents WHERE id = ${desk.id}::uuid FOR UPDATE`,
      [requestId(), requestId()].map((id) => () => create(annas, { agentShortId: desk.shortId, requestId: id })),
    );
    expect(new Set(windows).size).toBe(1);
    // Ben manages the agent. He gets a chat of his own and never the one of Anna.
    const his = await create(bens, { agentShortId: desk.shortId });
    expect(his).not.toBe(windows[0]!);
    expect(await create(annas, { agentShortId: desk.shortId })).toBe(windows[0]!);
    const chats = await chatsOf(desk.id);
    expect(chats.map(({ id, private_to, is_main }) => ({ id, private_to, is_main }))).toEqual(
      expect.arrayContaining([
        { id: windows[0]!, private_to: anna, is_main: true },
        { id: his, private_to: ben, is_main: true },
      ]),
    );
    expect(chats).toHaveLength(2);
  });

  test("nothing but the person themselves begins or finds their private chat", async () => {
    const desk = await agents.addPrivateChats({ grants: use(anna) });
    const ways = await inEveryWay(anna, (await agents.addPersonal(anna)).accountId);
    for (const begun of [false, true]) {
      for (const [way, { inPerson }] of Object.entries(WAYS)) {
        if (inPerson) continue;
        const answer = await create(ways[way as keyof typeof WAYS], { agentShortId: desk.shortId, requestId: requestId() });
        expect({ way, answer }).toEqual({ way, answer: "only_in_person" });
      }
      expect(await chatsOf(desk.id)).toHaveLength(begun ? 1 : 0);
      await create(ways.browser, { agentShortId: desk.shortId });
    }
    expect(await create(ways.phone, { agentShortId: desk.shortId })).toBe((await chatsOf(desk.id))[0]!.id);
    expect(await create(await inBrowser(ben), { agentShortId: desk.shortId })).toBe("no_agent");
  });

  test("a private chat begins with the first draft, and a text that stands there already stays", async () => {
    const desk = await agents.addPrivateChats({ grants: use(anna) });
    const authority = await inBrowser(anna);
    const begin = (text: string) =>
      create(authority, { agentShortId: desk.shortId, draft: { authority, content: [{ type: "text", text }] } });
    const chat = await begin("First thought");
    expect(await draftOf(chat, anna)).toMatchObject({ content: [{ type: "text", text: "First thought" }], revision: 1 });
    await expect(begin("Second thought")).rejects.toThrow();
    expect(await draftOf(chat, anna)).toMatchObject({ content: [{ type: "text", text: "First thought" }], revision: 1 });
    expect(await chatsOf(desk.id)).toHaveLength(1);
  });

  test("the same request gets one chat, also four times at once and after its person chose another default agent", async () => {
    const [first, second] = [await agents.addPersonal(anna, { name: "First" }), await agents.addPersonal(anna, { name: "Second" })];
    const asker = await inBrowser(anna);
    const request = { requestId: requestId(), title: "One chat" };
    const chats = await Promise.all(Array.from({ length: 4 }, () => create(asker, request)));
    expect(new Set(chats).size).toBe(1);
    expect(await makeDefaultAgent({ userId: anna, shortId: second.shortId })).toMatchObject({ ok: true });
    expect(await create(asker, request)).toBe(chats[0]!);
    expect(await create(asker, { ...request, title: "Another chat" })).toBe("conflict");
    expect([await chatsOf(first.id), await chatsOf(second.id)].map((found) => found.length)).toEqual([2, 1]);
    // The key belongs to its person.
    expect(await create(await inBrowser(ben), request)).not.toBe(chats[0]!);
  });

  test("the same request twice at the same moment gets one chat, also when its person chooses another default agent in between", async () => {
    const [first, second] = [await agents.addPersonal(anna, { name: "First" }), await agents.addPersonal(anna, { name: "Second" })];
    const asker = await inBrowser(anna);
    const request = { requestId: requestId() };
    let changed: unknown;
    // The lock lets both look for the request and stops both where they write it down: one with each agent.
    const [one, two] = await inLockOrder(
      (holder) => holder`LOCK TABLE ai.conversation_creations IN SHARE MODE`.simple(),
      [
        () => create(asker, request),
        async () => {
          changed = await makeDefaultAgent({ userId: anna, shortId: second.shortId });
          return create(asker, request);
        },
      ],
    );
    expect(changed).toMatchObject({ ok: true });
    expect(two).toBe(one!);
    // Both go on at the same moment, so either agent may have the chat. Every agent has its main chat as well.
    expect([await chatsOf(first.id), await chatsOf(second.id)].map((found) => found.length).sort()).toEqual([1, 2]);
  });

  test("a request that arrives again after its agent was deleted creates nothing and says so, whether it names the agent or not", async () => {
    for (const named of [false, true]) {
      const [former, next] = [await agents.addPersonal(anna, { name: "Former" }), await agents.addPersonal(anna, { name: "Next" })];
      const asker = await inBrowser(anna);
      await makeDefaultAgent({ userId: anna, shortId: former.shortId });
      const request = { requestId: requestId(), ...(named && { agentShortId: former.shortId }) };
      expect(await agentOf(await create(asker, request))).toBe(former.id);
      await makeDefaultAgent({ userId: anna, shortId: next.shortId });
      expect(await deletePersonalAgent({ userId: anna, shortId: former.shortId })).toMatchObject({ ok: true });
      expect(await create(asker, request)).toBe("unavailable");
      expect(await chatsOf(next.id)).toHaveLength(1);
    }
  });

  test("the same request for another agent is refused, also when it names an agent only once", async () => {
    const own = await agents.addPersonal(anna);
    const team = await agents.addTeam({ grants: use(anna) });
    const asker = await inBrowser(anna);
    const choices = [undefined, own.shortId, team.shortId];
    for (const before of choices) {
      const request = { requestId: requestId(), title: "One chat" };
      const chat = await create(asker, { ...request, agentShortId: before });
      for (const again of choices)
        expect({ before, again, answer: await create(asker, { ...request, agentShortId: again }) }).toEqual({
          before,
          again,
          answer: again === before ? chat : "conflict",
        });
    }
    expect([await chatsOf(own.id), await chatsOf(team.id)].map((found) => found.length)).toEqual([3, 2]);
  });

  test("a request that arrives again after its chat was deleted creates nothing and says so", async () => {
    const own = await agents.addPersonal(anna);
    const team = await agents.addTeam({ grants: use(anna) });
    const desk = await agents.addPrivateChats({ grants: use(anna) });
    const asker = await inBrowser(anna);
    for (const agent of [own, team, desk]) {
      const before = (await chatsOf(agent.id)).length;
      for (const agentShortId of agent === own ? [undefined, own.shortId] : [agent.shortId]) {
        const request = { requestId: requestId(), agentShortId };
        const chat = await create(asker, request);
        await sql`DELETE FROM ai.conversations WHERE id = ${chat}::uuid`;
        expect(await create(asker, request)).toBe("unavailable");
        expect(await chatsOf(agent.id)).toHaveLength(before);
      }
    }
    // A new request begins a new private chat.
    expect(await chatsOf(desk.id)).toHaveLength(0);
    expect(await create(asker, { agentShortId: desk.shortId, requestId: requestId() })).toBe((await chatsOf(desk.id))[0]!.id);
  });

  test("the agent goes while a chat begins at it: one of the two comes first, and no chat is left without an agent", async () => {
    const kept = await agents.addPersonal(anna);
    const asker = await inBrowser(anna);
    for (const first of ["the chat", "the end of the agent"] as const) {
      const leaving = await agents.addPersonal(anna, { name: "Leaving" });
      const steps = {
        "the chat": () => create(asker, { agentShortId: leaving.shortId, requestId: requestId() }),
        "the end of the agent": async () =>
          (await deletePersonalAgent({ userId: anna, shortId: leaving.shortId })).ok ? "deleted" : "kept",
      };
      const second = first === "the chat" ? "the end of the agent" : "the chat";
      const answers = await inLockOrder(
        (holder) => holder`SELECT 1 FROM ai.agents WHERE id = ${leaving.id}::uuid FOR UPDATE`,
        [steps[first], steps[second]],
      );
      const [chat, end] = first === "the chat" ? answers : answers.toReversed();
      // A chat that is there first goes with the agent. Who ends the agent may also hear that something changed, and asks again.
      if (end === "deleted") expect(await sql`SELECT 1 FROM ai.agents WHERE id = ${leaving.id}::uuid`).toHaveLength(0);
      if (first === "the end of the agent") expect({ chat, end }).toEqual({ chat: "no_agent", end: "deleted" });
      expect(
        await sql`SELECT 1 FROM ai.conversations chat LEFT JOIN ai.agents agent ON agent.id = chat.agent_id
        WHERE agent.id IS NULL`,
      ).toHaveLength(0);
    }
    expect(await chatsOf(kept.id)).toHaveLength(1);
  });

  test("the person goes while their first chat begins: nothing of them is left", async () => {
    for (const first of ["the chat", "the removal"] as const) {
      const person = await agents.addPerson("David Example");
      const asker = await inBrowser(person);
      const steps = {
        "the chat": () => create(asker).catch((error: Error) => error.message),
        "the removal": () =>
          sql.begin(async (tx) => {
            await tx`SELECT 1 FROM auth.users WHERE id = ${person}::uuid FOR NO KEY UPDATE`;
            await deletePerson(tx, person);
            return "removed";
          }),
      };
      const second = first === "the chat" ? "the removal" : "the chat";
      await inLockOrder((holder) => holder`SELECT 1 FROM auth.users WHERE id = ${person}::uuid FOR UPDATE`, [steps[first], steps[second]]);
      const [left] = await sql<{ people: number; agents: number; requests: number }[]>`SELECT
        (SELECT count(*)::int FROM auth.users WHERE id = ${person}::uuid) AS people,
        (SELECT count(*)::int FROM ai.agents WHERE owner_user_id = ${person}::uuid) AS agents,
        (SELECT count(*)::int FROM ai.conversation_creations WHERE owner_user_id = ${person}::uuid) AS requests`;
      expect({ first, ...left }).toEqual({ first, people: 0, agents: 0, requests: 0 });
    }
  });

  test("the person goes while they open a place again: the two never wait for each other", async () => {
    const place = { ref: { type: "example.place", id: "one" }, title: "One place" };
    for (const first of ["the place", "the removal"] as const) {
      const person = await agents.addPerson("David Example");
      await agents.addPersonal(person);
      const asker = await inBrowser(person);
      const { id: chat } = await aiConversations.createPlaceConversation({ asker, place });
      const steps = {
        // A new request holds the person for its row, and the removal holds the chat before it has the person.
        "the place": () =>
          aiConversations.createPlaceConversation({ asker, place, requestId: requestId() }).then(
            ({ id }) => id,
            (error: Error) => (error instanceof AiConversationCreationError ? error.reason : error.message),
          ),
        "the removal": () =>
          sql.begin(async (tx) => {
            await deletePerson(tx, person);
            return "removed";
          }),
      };
      const second = first === "the place" ? "the removal" : "the place";
      const answers = await inLockOrder(
        (holder) => holder`SELECT 1 FROM auth.users WHERE id = ${person}::uuid FOR UPDATE`,
        [steps[first], steps[second]],
      );
      const [opened, removed] = first === "the place" ? answers : answers.toReversed();
      expect(removed).toBe("removed");
      // Who opened the place in time may find that the chat has gone by the time they look at it.
      expect(first === "the place" ? [chat, "unavailable"] : ["no_agent"]).toContain(opened!);
      expect(await sql`SELECT 1 FROM ai.conversations WHERE id = ${chat}::uuid`).toHaveLength(0);
    }
  });

  test("with a person go the chats of their agents and their private ones, with files; the chats of a team stay", async () => {
    const own = await agents.addPersonal(anna);
    const team = await agents.addTeam({ grants: use(anna, ben) });
    const desk = await agents.addPrivateChats({ grants: use(anna, ben) });
    const [annas, bens] = [await inBrowser(anna), await inBrowser(ben)];
    const going = [await create(annas), await create(annas, { agentShortId: desk.shortId })];
    const staying = [await create(annas, { agentShortId: team.shortId }), await create(bens, { agentShortId: desk.shortId })];
    for (const conversationId of [...going, ...staying])
      await aiFileStore.write({
        conversationId,
        path: "/invoice.pdf",
        bytes: new Uint8Array([1, 2, 3]),
        mediaType: "application/pdf",
        origin: "user",
      });
    await sql.begin((tx) => deletePerson(tx, anna));
    const left = async (chats: string[]) =>
      (await sql<{ id: string }[]>`SELECT conversation_id AS id FROM ai.files WHERE conversation_id IN ${sql(chats)}`).map(({ id }) => id);
    expect(await left(going)).toEqual([]);
    expect((await left(staying)).sort()).toEqual([...staying].sort());
    expect(await sql`SELECT 1 FROM ai.agents WHERE id = ${own.id}::uuid`).toHaveLength(0);
    expect((await chatsOf(desk.id)).map((chat) => chat.private_to)).toEqual([ben]);
  });

  test("a copy is a thread of the same agent, for everybody who may use it and nobody else", async () => {
    const team = await agents.addTeam({ grants: use(anna, ben) });
    const clara = await agents.addPerson("Clara Example");
    const source = await create(await inBrowser(anna), { agentShortId: team.shortId, title: "Plans" });
    const copy = async (person: string) =>
      aiConversations.forkConversation({ asker: await inBrowser(person), sourceConversationId: source, throughSeq: 0 });
    for (const person of [anna, ben]) {
      const made = await copy(person);
      const [row] = await sql`SELECT agent_id, private_to, is_main FROM ai.conversations WHERE id = ${made.id}::uuid`;
      expect(row).toEqual({ agent_id: team.id, private_to: null, is_main: false });
    }
    await expect(copy(clara)).rejects.toMatchObject({ reason: "unavailable" });
    // A copy of the main chat is a thread too.
    const main = (await chatsOf(team.id))[0]!;
    const made = await aiConversations.forkConversation({ asker: await inBrowser(ben), sourceConversationId: main.id, throughSeq: 0 });
    expect((await chatsOf(team.id)).filter((chat) => chat.is_main).map((chat) => chat.id)).toEqual([main.id]);
    expect(await agentOf(made.id)).toBe(team.id);
  });

  test("the chat of a place belongs to the default agent, and is one for its person also from two windows", async () => {
    const own = await agents.addPersonal(anna);
    const asker = await inBrowser(anna);
    const place = { ref: { type: "example.place", id: "one" }, title: "One place" };
    const open = (person: RequestAuthority) => aiConversations.createPlaceConversation({ asker: person, place });
    const [one, two] = await Promise.all([open(asker), open(asker)]);
    expect(one.id).toBe(two.id);
    expect(await agentOf(one.id)).toBe(own.id);
    // Ben opens the same place and gets a chat of his own, with his first agent.
    const his = await open(await inBrowser(ben));
    expect(his.id).not.toBe(one.id);
    expect(await agentOf(his.id)).toBe((await agentsOf(ben))[0]!.id);
    expect((await aiConversations.findPlaceConversation({ asker, ref: place.ref }))?.id).toBe(one.id);
  });
});
