// What an agent learns belongs to the agent and the person (#7540): which chat stands for which pair, and that everything that
// is stored or read keeps to it.

import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import type { RequestActor } from "../../server";
import { aiMemories } from "../memories";
import { type CloudAiMemoryInput, createCloudAiMemoryTool } from "../memory-tool";
import { listAiPendingWorkflowPatterns, listAiTurnWorkflowEvidence, recordAiMemoryWorkflowEvidence } from "../memory-workflow-evidence";
import { createAiShortId } from "../short-id";
import { prepareAgents } from "./agents.test-fixture";
import { addChat, inBrowser } from "./chat-access.test-fixture";
import { type AiMemoryOwner, chatMemoryOwner, giveAgentForMemory } from "./chat-memory-owner";
import { makeDefaultAgent } from "./personal-agents";

databaseSuite()("for whom a chat stands in everything that is learned", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("chat_memory_owner");
  });
  afterEach(async () => {
    await sql`DELETE FROM ai.conversations`;
    await agents.cleanUp();
  });
  afterAll(() => database?.drop());

  /** Anna with two agents, Ben with one, a private agent for both, and a team. */
  const prepare = async () => {
    const [anna, ben] = [await agents.addPerson("Anna"), await agents.addPerson("Ben")];
    const [first, second] = [await agents.addPersonal(anna, { name: "First" }), await agents.addPersonal(anna, { name: "Second" })];
    const bens = await agents.addPersonal(ben);
    const everybody = { principal: { type: "authenticated" as const }, level: "read" as const };
    const manager = { principal: { type: "user" as const, userId: anna }, level: "admin" as const };
    const support = await agents.addPrivateChats({ grants: [manager, everybody] });
    const team = await agents.addTeam({ grants: [manager, everybody] });
    return { anna, ben, first, second, bens, support, team };
  };
  /** A finished turn in the chat, with the use of one mailbox. */
  const addTurn = async (chat: string, mailbox = "Box1") => {
    const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status, run_config, completed_at)
      VALUES (${createAiShortId()}, ${chat}::uuid, 'completed', '{"kind":"chat","input":[]}'::jsonb, now()) RETURNING id`;
    await recordAiMemoryWorkflowEvidence({
      conversationId: chat,
      turnId: turn!.id,
      capabilityId: "mail.conversation.search",
      resources: [{ ref: { type: "mail.mailbox", id: mailbox } }],
    });
    return turn!.id;
  };
  const textsOf = async (owner: AiMemoryOwner) => (await aiMemories.list(owner)).map((memory) => memory.content).sort();

  test("a personal agent and its owner, a private chat and its person, no team, and the default agent without an agent", async () => {
    const { anna, ben, first, second, bens, support, team } = await prepare();
    const newcomer = await agents.addPerson();
    const pairOf = async (chat: Parameters<typeof addChat>[0]) => chatMemoryOwner(await addChat(chat));
    expect(await pairOf({ agentId: second.id, userId: anna })).toEqual({ userId: anna, agentId: second.id });
    // The chat decides, not who started it: somebody else or a program can have written the first message.
    expect(await pairOf({ agentId: bens.id, userId: anna })).toEqual({ userId: ben, agentId: bens.id });
    expect(await pairOf({ agentId: first.id, accountId: second.accountId })).toEqual({ userId: anna, agentId: first.id });
    expect(await pairOf({ agentId: support.id, privateTo: ben, userId: ben })).toEqual({ userId: ben, agentId: support.id });
    expect(await pairOf({ agentId: support.id, privateTo: anna, userId: anna })).toEqual({ userId: anna, agentId: support.id });
    expect(await pairOf({ agentId: team.id, userId: anna })).toBeNull();
    expect(await pairOf({ userId: anna })).toEqual({ userId: anna, agentId: first.id });
    expect(await pairOf({ userId: newcomer })).toEqual({ userId: newcomer, agentId: null });
    expect(await pairOf({ accountId: support.accountId })).toBeNull();
    expect(await pairOf({})).toBeNull();
    expect(await chatMemoryOwner(crypto.randomUUID())).toBeNull();
    // The old chats go with the default.
    const old = await addChat({ userId: anna });
    await makeDefaultAgent({ userId: anna, shortId: second.shortId });
    expect(await chatMemoryOwner(old)).toEqual({ userId: anna, agentId: second.id });
    // Asking gave nobody an agent.
    expect(await sql`SELECT 1 FROM ai.agents WHERE owner_user_id = ${newcomer}::uuid`).toHaveLength(0);
  });

  test("two agents of a person and two people with the same agent keep their entries apart", async () => {
    const { anna, ben, first, second, support } = await prepare();
    const pairs: AiMemoryOwner[] = [
      { agentId: first.id, userId: anna },
      { agentId: second.id, userId: anna },
      { agentId: support.id, userId: anna },
      { agentId: support.id, userId: ben },
    ];
    const same = [];
    for (const [index, pair] of pairs.entries()) {
      same.push(await aiMemories.create({ ...pair, kind: "fact", content: "Likes short answers." }));
      await aiMemories.create({ ...pair, kind: "fact", content: `Only for pair ${index}.` });
    }
    expect(new Set(same.map((memory) => memory.id)).size).toBe(4);
    for (const [index, pair] of pairs.entries()) {
      expect(await textsOf(pair)).toEqual(["Likes short answers.", `Only for pair ${index}.`]);
      expect((await aiMemories.selectHot(pair, "answers")).text).not.toContain(`pair ${(index + 1) % 4}.`);
      expect(await aiMemories.list({ ...pair, query: `pair ${(index + 1) % 4}` })).toEqual([]);
      expect(await aiMemories.list({ ...pair, limit: 1, offset: 2 })).toEqual([]);
      for (const other of pairs.filter((candidate) => candidate !== pair)) {
        const foreign = same[index]!;
        expect(await aiMemories.get(other, foreign.id)).toBeNull();
        expect(await aiMemories.getByShortId(other, foreign.shortId)).toBeNull();
        expect(await aiMemories.update(other, foreign.id, { content: "Changed." })).toBeNull();
        expect(await aiMemories.updateByShortId(other, foreign.shortId, { priority: "pinned" })).toBeNull();
        expect(await aiMemories.delete(other, foreign.id)).toBe(false);
        expect(await aiMemories.deleteByShortId(other, foreign.shortId)).toBe(false);
        expect(await aiMemories.supersede(other, foreign.id, same[pairs.indexOf(other)]!.id)).toBe(false);
      }
    }
    // Deleted at one agent alone, also for what this agent learns later.
    expect(await aiMemories.delete(pairs[0]!, same[0]!.id)).toBe(true);
    expect(await Promise.all(pairs.map((pair) => aiMemories.wasDeleted(pair, "likes short answers.")))).toEqual([
      true,
      false,
      false,
      false,
    ]);
    for (const pair of pairs.slice(1)) expect(await textsOf(pair)).toContain("Likes short answers.");
  });

  test("background learning does not bring a deleted entry back at the same agent, but another agent may learn it", async () => {
    const { anna, first, second } = await prepare();
    const learn = async (
      agentId: string,
      {
        memoryIds = [],
        chatAgent = agentId,
        content = "Prefers short answers.",
      }: { memoryIds?: string[]; chatAgent?: string; content?: string } = {},
    ) => {
      const sourceConversationId = await addChat({ agentId: chatAgent, userId: anna });
      return aiMemories.applyBackgroundProposal({
        agentId,
        userId: anna,
        sourceConversationId,
        proposal: {
          action: memoryIds.length ? "replace" : "add",
          kind: "preference",
          content,
          memoryIds,
          resourceRef: null,
        },
      });
    };
    const [one, two] = [
      { agentId: first.id, userId: anna },
      { agentId: second.id, userId: anna },
    ];
    expect(await learn(first.id)).toMatchObject([{ action: "added" }]);
    const [learned] = await aiMemories.list(one);
    expect(await aiMemories.delete(one, learned!.id)).toBe(true);
    expect(await learn(first.id)).toEqual([]);
    expect(await learn(second.id)).toMatchObject([{ action: "added" }]);
    expect(await textsOf(one)).toEqual([]);
    expect(await textsOf(two)).toEqual(["Prefers short answers."]);
    // Neither the entry of another agent nor a chat of another agent is a way in.
    const [theirs] = await aiMemories.list(two);
    expect(await learn(first.id, { memoryIds: [theirs!.shortId], content: "Prefers long answers." })).toEqual([]);
    // A text that neither agent ever had, so only the chat can be the reason.
    expect(await learn(first.id, { chatAgent: second.id, content: "Prefers tables." })).toEqual([]);
    expect(await textsOf(one)).toEqual([]);
    expect(await textsOf(two)).toEqual(["Prefers short answers."]);
    expect(await learn(first.id, { content: "Prefers tables." })).toMatchObject([{ action: "added" }]);
  });

  test("an observation of one agent and two of another never make a pattern", async () => {
    const { anna, ben, first, second, support, team } = await prepare();
    const patterns = async () =>
      (await listAiPendingWorkflowPatterns(50)).map(({ agentId, userId, observationCount }) => [agentId, userId, observationCount]);
    const turn = await addTurn(await addChat({ agentId: first.id, userId: anna }));
    for (let index = 0; index < 2; index++) await addTurn(await addChat({ agentId: second.id, userId: anna }));
    await addTurn(await addChat({ agentId: support.id, privateTo: anna, userId: anna }));
    await addTurn(await addChat({ agentId: support.id, privateTo: ben, userId: ben }));
    for (let index = 0; index < 3; index++) await addTurn(await addChat({ agentId: team.id, userId: anna }));
    expect(await patterns()).toEqual([]);
    expect(await sql`SELECT 1 FROM ai.memory_workflow_evidence`).toHaveLength(5);
    expect(await listAiTurnWorkflowEvidence({ agentId: first.id, userId: anna }, turn)).toHaveLength(1);
    expect(await listAiTurnWorkflowEvidence({ agentId: second.id, userId: anna }, turn)).toEqual([]);
    // A chat without an agent counts for the default one.
    for (let index = 0; index < 2; index++) await addTurn(await addChat({ userId: anna }));
    expect(await patterns()).toEqual([[first.id, anna, 3]]);
    // With another default these two chats stand for the other agent, so the pattern of the first one is gone.
    await makeDefaultAgent({ userId: anna, shortId: second.shortId });
    expect(await patterns()).toEqual([]);
  });

  test("what was saved from a chat is what its agent knows about its person, and nothing in the chat of a team", async () => {
    const { anna, ben, first, second, support, team } = await prepare();
    const chats = {
      own: await addChat({ agentId: second.id, userId: anna }),
      private: await addChat({ agentId: support.id, privateTo: ben, userId: ben }),
      old: await addChat({ userId: anna }),
      team: await addChat({ agentId: team.id, userId: anna }),
    };
    const from = async (chat: string, agentId: string, userId: string) => {
      const memory = { agentId, userId, kind: "fact" as const, content: `From ${chat}.`, sourceConversationId: chat };
      return (await aiMemories.create(memory).catch(() => null))?.sourceConversationId ?? null;
    };
    expect(await from(chats.own, second.id, anna)).toBe(chats.own);
    expect(await from(chats.private, support.id, ben)).toBe(chats.private);
    expect(await from(chats.old, first.id, anna)).toBe(chats.old);
    // Another agent names no chat that is not its own, and then nothing is stored.
    expect(await from(chats.own, first.id, anna)).toBeNull();
    expect(await from(chats.team, first.id, anna)).toBeNull();
    const listed = async (chat: string) => (await aiMemories.listFromConversation(chat)).map((memory) => memory.content);
    expect(await listed(chats.own)).toEqual([`From ${chats.own}.`]);
    expect(await listed(chats.private)).toEqual([`From ${chats.private}.`]);
    expect(await listed(chats.old)).toEqual([`From ${chats.old}.`]);
    expect(await listed(chats.team)).toEqual([]);
  });

  test("the tool remembers for the chat, whoever acts in it, and knows nothing in the chat of a team", async () => {
    const { anna, ben, first, second, bens, support, team } = await prepare();
    const newcomer = await agents.addPerson();
    const text = "I prefer tea.";
    const use = async (conversationId: string, input: CloudAiMemoryInput, actor?: RequestActor) => {
      const tool = createCloudAiMemoryTool(text);
      if (tool.location !== "server") throw new Error("The memory tool runs on the server");
      return tool.run(input, { conversationId, actor } as never);
    };
    const add: CloudAiMemoryInput = { action: "add", kind: "preference", content: text };
    const own = await addChat({ agentId: second.id, accountId: first.accountId });
    // Ben acts in the chat of Anna's agent. What it remembers is about Anna.
    const added = await use(own, add, (await inBrowser(ben)).actor);
    expect(added).toMatchObject({ ok: true, memories: [{ content: text }] });
    expect(await textsOf({ agentId: second.id, userId: anna })).toEqual([text]);
    expect(await textsOf({ agentId: first.id, userId: anna })).toEqual([]);
    for (const agentId of [bens.id, second.id]) expect(await textsOf({ agentId, userId: ben })).toEqual([]);
    expect(await use(own, { action: "list" })).toMatchObject({ memories: [{ content: text }] });
    for (const elsewhere of [
      await addChat({ userId: anna }),
      await addChat({ agentId: support.id, privateTo: anna, userId: anna }),
      await addChat({ agentId: support.id, privateTo: ben, userId: ben }),
      await addChat({ userId: newcomer }),
    ]) {
      expect(await use(elsewhere, { action: "list" })).toEqual({ ok: true, message: "No memories found.", memories: [] });
      expect(await use(elsewhere, { action: "delete", id: added.memories![0]!.id })).toMatchObject({ ok: false });
      expect(await use(elsewhere, { action: "update", id: added.memories![0]!.id, priority: "pinned" })).toMatchObject({ ok: false });
    }
    const inTeam = await addChat({ agentId: team.id, userId: anna });
    for (const input of [add, { action: "list" }] satisfies CloudAiMemoryInput[])
      expect(await use(inTeam, input)).toEqual({ ok: false, message: "This chat has no personal memories." });
    // Without an agent it says in words that it cannot remember, and stores nothing.
    expect(await use(await addChat({ userId: newcomer }), add)).toMatchObject({
      ok: false,
      message: expect.stringContaining("Nothing can be remembered yet"),
    });
    expect(await sql`SELECT 1 FROM ai.memories`).toHaveLength(1);
  });

  test("the first message gives the person of the chat one agent, also two messages at once, and never the sender", async () => {
    const [anna, sender] = [await agents.addPerson(), await agents.addPerson()];
    const personal = await agents.addPersonal(sender);
    const agentsOf = async (person: string) =>
      (await sql<{ name: string }[]>`SELECT name FROM ai.agents WHERE owner_user_id = ${person}::uuid`).map(({ name }) => name);
    const chat = await addChat({ userId: anna });
    await Promise.all([giveAgentForMemory(chat), giveAgentForMemory(chat), giveAgentForMemory(chat)]);
    expect(await agentsOf(anna)).toEqual(["Gustav"]);
    await giveAgentForMemory(chat);
    expect(await agentsOf(anna)).toEqual(["Gustav"]);
    const newcomer = await agents.addPerson();
    for (const other of [
      await addChat({ agentId: personal.id, userId: newcomer }),
      await addChat({ agentId: (await agents.addTeam()).id, userId: newcomer }),
      await addChat({}),
      crypto.randomUUID(),
    ])
      await giveAgentForMemory(other);
    expect(await agentsOf(newcomer)).toEqual([]);
  });

  test("a message goes out when its person is changed at this moment, and the log gets one line without content", async () => {
    const anna = await agents.addPerson("Anna Secret");
    const chat = await addChat({ userId: anna });
    const warnings = spyOn(console, "warn").mockImplementation(() => undefined);
    const holder = await sql.reserve();
    try {
      await holder`BEGIN`;
      await holder`SELECT 1 FROM auth.users WHERE id = ${anna}::uuid FOR UPDATE`;
      await giveAgentForMemory(chat);
      const lines = warnings.mock.calls.map((line) => Bun.inspect(line)).filter((line) => line.includes("got no agent"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).not.toContain("Anna");
    } finally {
      await holder`ROLLBACK`;
      holder.release();
      warnings.mockRestore();
    }
    expect(await chatMemoryOwner(chat)).toEqual({ userId: anna, agentId: null });
    await giveAgentForMemory(chat);
    expect(await chatMemoryOwner(chat)).toMatchObject({ agentId: expect.any(String) });
  });

  test("what an agent knows ends with the agent, and everything about a person with the person", async () => {
    const { anna, ben, first, second, support } = await prepare();
    for (const [agentId, userId] of [
      [first.id, anna],
      [second.id, anna],
      [support.id, anna],
      [support.id, ben],
    ] as const)
      await aiMemories.create({ agentId, userId, kind: "fact", content: "Example." });
    await addTurn(await addChat({ agentId: second.id, userId: anna }));
    const left = async () =>
      (await sql<{ agent_id: string; user_id: string }[]>`SELECT agent_id, user_id FROM ai.memories ORDER BY created_at`).map((row) => [
        row.agent_id,
        row.user_id,
      ]);
    await sql`DELETE FROM ai.conversations WHERE agent_id = ${second.id}::uuid`;
    await sql`DELETE FROM ai.agents WHERE id = ${second.id}::uuid`;
    expect(await left()).toEqual([
      [first.id, anna],
      [support.id, anna],
      [support.id, ben],
    ]);
    expect(await sql`SELECT 1 FROM ai.memory_workflow_evidence`).toHaveLength(0);
    await sql`DELETE FROM auth.users WHERE id = ${anna}::uuid`;
    expect(await left()).toEqual([[support.id, ben]]);
  });
});
