// Learning keeps to the agent and the person of a chat, and its budget to the person (#7540).

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { z } from "zod";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { prepareAgents } from "./agents/agents.test-fixture";
import { addChat } from "./agents/chat-access.test-fixture";
import type { AiMemoryOwner } from "./agents/chat-memory-owner";
import { deletePersonalAgent, makeDefaultAgent } from "./agents/personal-agents";
import { aiMemories } from "./memories";
import { learnAiMemoriesFromPrivateChats, listAiMemoryLearningCandidates } from "./memory-learning";
import { aiMemoryLearningRuns } from "./memory-learning-runs";
import { aiModelFixture } from "./model-fixture";
import { aiUserPrefs } from "./prefs";
import { createAiShortId } from "./short-id";
import { aiConversations } from "./store";
import type { RunAiStructuredInput, RunAiStructuredResult } from "./structured";
import type { AiResolvedModel } from "./types";

const BUDGET = 1_000_000;
const model: AiResolvedModel = {
  model: { id: "test-model" },
  profile: aiModelFixture({ id: "test-model" }),
  provider: {
    name: "test",
    family: "openai-compatible",
    model: "test",
    capabilities: { streaming: false, tools: false, images: false, thinking: false, usage: false },
    async *stream() {
      throw new Error("Must use the structured fixture");
    },
  },
};

databaseSuite()("learning with several agents", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("ai_memory_learning_agents");
  });
  afterEach(async () => {
    await sql`DELETE FROM ai.conversations`;
    await agents.cleanUp();
  });
  afterAll(() => database?.drop());

  /** A finished turn in which somebody wrote one sentence. */
  const addTurn = async (chat: string) => {
    const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status, run_config, completed_at)
      VALUES (${createAiShortId()}, ${chat}::uuid, 'completed', '{"kind":"chat","input":[]}'::jsonb, clock_timestamp()) RETURNING id`;
    await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, role, message, loop_id)
      SELECT ${createAiShortId()}, ${chat}::uuid, COALESCE(max(seq), 0) + 1, 'user',
        '{"role":"user","content":[{"type":"text","text":"I prefer short answers."}]}'::jsonb, ${turn!.id}::uuid
      FROM ai.messages WHERE conversation_id = ${chat}::uuid`;
    return turn!.id;
  };
  /** One run over everything that waits. Each model call costs `tokens`. */
  const learn = ({
    review = async () => true,
    duringModel = async () => {},
    tokens = 100,
    monthlyTokenBudget = BUDGET,
  }: {
    review?: () => Promise<boolean>;
    duringModel?: () => Promise<unknown>;
    tokens?: number;
    monthlyTokenBudget?: number;
  } = {}) =>
    learnAiMemoriesFromPrivateChats({
      deps: {
        resolveModel: async () => model,
        decide: review,
        monthlyTokenBudget,
        readAdditionalInstructions: async () => "",
        readDefaultLocale: async () => "en",
        structured: async <TOutput extends z.ZodType>(request: RunAiStructuredInput<TOutput>): Promise<RunAiStructuredResult<TOutput>> => {
          await duringModel();
          return {
            output: request.output.parse({
              changes: [{ action: "add", kind: "preference", content: "Prefers short answers.", memoryIds: [], resourceRef: null }],
            }),
            usage: { input: tokens - 1, output: 1, total: tokens },
            model: { id: "test-model" },
            structuredMeta: { mode: "native", repaired: false, attempts: 1, usedResponseFormat: true },
          };
        },
      },
    });
  const waiting = async (budget = BUDGET) =>
    (await listAiMemoryLearningCandidates(100, budget)).map(({ agentId, userId }) => ({ agentId, userId }));
  const knows = async (owner: AiMemoryOwner) => (await aiMemories.list(owner)).map((memory) => memory.content);
  const bookings = async (person: string) =>
    (
      await sql<{ tokens: number }[]>`SELECT tokens FROM ai.memory_learning_bookings WHERE user_id = ${person}::uuid ORDER BY booked_at`
    ).map((booking) => booking.tokens);

  test("each agent learns for its own person, two agents learn the same, and nothing is learned in the chat of a team", async () => {
    const [anna, ben] = [await agents.addPerson("Anna"), await agents.addPerson("Ben")];
    const [first, second] = [await agents.addPersonal(anna), await agents.addPersonal(anna)];
    const everybody = { principal: { type: "authenticated" as const }, level: "read" as const };
    const manager = { principal: { type: "user" as const, userId: anna }, level: "admin" as const };
    const support = await agents.addPrivateChats({ grants: [manager, everybody] });
    const team = await agents.addTeam({ grants: [manager, everybody] });
    await addTurn(await addChat({ agentId: first.id }));
    await addTurn(await addChat({ agentId: second.id }));
    for (const person of [anna, ben]) await addTurn(await addChat({ agentId: support.id, privateTo: person }));
    const inTeam = await addTurn(await addChat({ agentId: team.id }));
    const pairs: AiMemoryOwner[] = [
      { agentId: first.id, userId: anna },
      { agentId: second.id, userId: anna },
      { agentId: support.id, userId: anna },
      { agentId: support.id, userId: ben },
    ];
    const listed = await waiting();
    expect(listed).toHaveLength(4);
    expect(listed).toEqual(expect.arrayContaining(pairs));
    expect(await learn()).toMatchObject({ learned: 4, failed: 0 });
    for (const pair of pairs) {
      expect(await knows(pair)).toEqual(["Prefers short answers."]);
      expect((await aiMemoryLearningRuns.list(pair)).total).toBe(1);
    }
    expect(await knows({ agentId: team.id, userId: anna })).toEqual([]);
    expect(await sql`SELECT memory_learned_at FROM ai.turns WHERE id = ${inTeam}::uuid`.values()).toEqual([[null]]);
  });

  test("at the end of a turn the choice of the person of the chat counts", async () => {
    const [anna, ben] = [await agents.addPerson("Anna"), await agents.addPerson("Ben")];
    const everybody = { principal: { type: "authenticated" as const }, level: "read" as const };
    const manager = { principal: { type: "user" as const, userId: anna }, level: "admin" as const };
    const support = await agents.addPrivateChats({ grants: [manager, everybody] });
    const team = await agents.addTeam({ grants: [manager, everybody] });
    await aiUserPrefs.update(anna, { memoryLearningEnabled: false });
    /** Whether learning is done with a turn as soon as it ends. */
    const skipsAtOnce = async (chat: string) => {
      const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status, run_config)
        VALUES (${createAiShortId()}, ${chat}::uuid, 'running', '{"kind":"chat","input":[]}'::jsonb) RETURNING id`;
      expect(await aiConversations.completeTurn({ conversationId: chat, turnId: turn!.id, status: "completed" })).toBe("completed");
      const [ended] = await sql<
        { done: boolean }[]
      >`SELECT memory_learned_at IS NOT NULL AS done FROM ai.turns WHERE id = ${turn!.id}::uuid`;
      return ended!.done;
    };
    expect(await skipsAtOnce(await addChat({ userId: anna }))).toBe(true);
    expect(await skipsAtOnce(await addChat({ agentId: support.id, privateTo: anna }))).toBe(true);
    expect(await skipsAtOnce(await addChat({ agentId: support.id, privateTo: ben }))).toBe(false);
    // The chat of a team has no person. Nothing is learned there.
    expect(await skipsAtOnce(await addChat({ agentId: team.id }))).toBe(false);
    expect(await waiting()).toEqual([{ agentId: support.id, userId: ben }]);
  });

  test("another default agent during the run changes nothing: what is learned belongs to the agent of the chat", async () => {
    const anna = await agents.addPerson();
    const [first, second] = [await agents.addPersonal(anna), await agents.addPersonal(anna)];
    await addTurn(await addChat({ userId: anna }));
    const choose = () => makeDefaultAgent({ userId: anna, shortId: second.shortId });
    expect(await learn({ duringModel: choose })).toMatchObject({ learned: 1, failed: 0 });
    expect(await knows({ agentId: first.id, userId: anna })).toEqual(["Prefers short answers."]);
    expect(await knows({ agentId: second.id, userId: anna })).toEqual([]);
  });

  test("a turn whose run is over or belongs to another agent is done, and costs no decision on every pass", async () => {
    const anna = await agents.addPerson();
    const [first, second] = [await agents.addPersonal(anna), await agents.addPersonal(anna)];
    const chat = await addChat({ agentId: first.id });
    const turns = { over: await addTurn(chat), "of another agent": await addTurn(chat), stuck: await addTurn(chat) };
    const addRun = (turnId: string, agentId: string, status: string) => sql`INSERT INTO ai.memory_learning_runs
      (short_id, agent_id, user_id, conversation_id, turn_id, conversation_title, run_kind, status, accounted_tokens, created_at)
      VALUES (${createAiShortId()}, ${agentId}::uuid, ${anna}::uuid, ${chat}::uuid, ${turnId}::uuid, 'Example chat', 'turn', ${status}, 1,
        now() - interval '1 hour')`;
    await addRun(turns.over, first.id, "ok");
    await addRun(turns["of another agent"], second.id, "failed");
    await addRun(turns.stuck, first.id, "running");
    expect(await waiting()).toHaveLength(3);
    let decisions = 0;
    const review = async () => {
      decisions++;
      return true;
    };
    // Only the run that got stuck may start again.
    expect(await learn({ review })).toMatchObject({ learned: 1, skipped: 2, failed: 0 });
    expect(decisions).toBe(1);
    expect(await waiting()).toEqual([]);
    expect(await learn({ review })).toMatchObject({ scanned: 0 });
    expect(decisions).toBe(1);
  });

  test("one budget counts for all agents of a person, and only for this person", async () => {
    const [anna, ben] = [await agents.addPerson("Anna"), await agents.addPerson("Ben")];
    const [first, second, bens] = [await agents.addPersonal(anna), await agents.addPersonal(anna), await agents.addPersonal(ben)];
    await addTurn(await addChat({ agentId: first.id }));
    await learn({ tokens: 60_000, monthlyTokenBudget: 100_000 });
    await addTurn(await addChat({ agentId: second.id }));
    await learn({ tokens: 39_000, monthlyTokenBudget: 100_000 });
    expect(await bookings(anna)).toEqual([60_000, 39_000]);
    for (const agent of [first, second]) await addTurn(await addChat({ agentId: agent.id }));
    await addTurn(await addChat({ agentId: bens.id }));
    const ofBen = { agentId: bens.id, userId: ben };
    expect(await waiting(99_000)).toEqual([ofBen]);
    // The turns are listed while some budget is left. The reservation of a run then does not fit any more.
    expect(await waiting(99_001)).toHaveLength(3);
    expect(await learn({ monthlyTokenBudget: 99_001 })).toMatchObject({ learned: 1 });
    expect(await bookings(anna)).toEqual([60_000, 39_000]);
    // Neither a deleted chat nor a deleted agent gives anything back.
    await sql`DELETE FROM ai.conversations WHERE agent_id IN (SELECT id FROM ai.agents WHERE owner_user_id = ${anna}::uuid)`;
    expect(await deletePersonalAgent({ userId: anna, shortId: second.shortId })).toMatchObject({ ok: true });
    expect(await bookings(anna)).toEqual([60_000, 39_000]);
    // A booking of the month before no longer counts.
    await sql`UPDATE ai.memory_learning_bookings SET booked_at = date_trunc('month', now()) - interval '1 second' WHERE user_id = ${anna}::uuid`;
    await addTurn(await addChat({ agentId: first.id }));
    expect(await waiting(1)).toEqual([{ agentId: first.id, userId: anna }]);
  });

  test("a run corrects its booking also when its chat or its agent is deleted meanwhile", async () => {
    const anna = await agents.addPerson();
    const [first, second] = [await agents.addPersonal(anna), await agents.addPersonal(anna)];
    let estimate: number[] = [];
    const chat = await addChat({ agentId: first.id });
    await addTurn(chat);
    await learn({
      tokens: 77,
      duringModel: async () => {
        estimate = await bookings(anna);
        await sql`DELETE FROM ai.conversations WHERE id = ${chat}::uuid`;
      },
    });
    expect(estimate).toHaveLength(1);
    expect(estimate[0]).toBeGreaterThan(700);
    expect(await bookings(anna)).toEqual([77]);
    await addTurn(await addChat({ agentId: second.id }));
    const ofSecond = { agentId: second.id, userId: anna };
    let runs = 0;
    let removed: unknown;
    await learn({
      tokens: 88,
      duringModel: async () => {
        runs = (await aiMemoryLearningRuns.list(ofSecond)).total;
        removed = await deletePersonalAgent({ userId: anna, shortId: second.shortId });
      },
    });
    expect(runs).toBe(1);
    expect(removed).toMatchObject({ ok: true });
    expect(await sql`SELECT 1 FROM ai.agents WHERE id = ${second.id}::uuid`).toHaveLength(0);
    expect((await aiMemoryLearningRuns.list(ofSecond)).total).toBe(0);
    expect(await bookings(anna)).toEqual([77, 88]);
    expect(await knows({ agentId: first.id, userId: anna })).toEqual([]);
  });
});
