import { afterAll, beforeAll, expect, test } from "bun:test";
import { meterSql, type SqlMeter } from "../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { prepareAgents } from "./agents/agents.test-fixture";
import { addChat } from "./agents/chat-access.test-fixture";
import { type AiMemoryOwner, chatMemoryOwner, memoryOwnerForStoring } from "./agents/chat-memory-owner";
import { createPersonalAgent, makeDefaultAgent } from "./agents/personal-agents";
import { aiMemoryLearningRuns } from "./memory-learning-runs";
import { createAiShortId } from "./short-id";

// The learning activity's pages, newest first: by cursor (`before`), new runs never shift the pages behind, and a page
// costs two statements at any depth; by number (`page`, the older contract), they shift by one entry per new run.

/** A person with their default agent. */
const insertOwner = async (): Promise<AiMemoryOwner> => {
  const suffix = crypto.randomUUID();
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
    VALUES (${`ai-runs-${suffix}`}, 'local', 'user', 'Learning Runs', ${`ai-runs-${suffix}@example.test`}, 'Learning', 'Runs')
    RETURNING id
  `;
  return memoryOwnerForStoring({ agentId: null, userId: user!.id });
};

/** A finished run at `at`, by its title; returns its public id. */
const insertRun = async ({ agentId, userId }: AiMemoryOwner, title: string, at: string): Promise<string> => {
  const shortId = createAiShortId();
  await sql`
    INSERT INTO ai.memory_learning_runs (short_id, agent_id, user_id, conversation_title, status, created_at, completed_at)
    VALUES (${shortId}, ${agentId}::uuid, ${userId}::uuid, ${title}, 'ok', ${at}::timestamptz, ${at}::timestamptz)
  `;
  return shortId;
};

databaseSuite()("AI memory learning runs, paged (integration)", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  let meter: SqlMeter | undefined;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("ai_learning_runs");
    meter = await meterSql();
  });
  afterAll(async () => {
    await meter?.close();
    await database?.drop();
  });

  /** One finished turn in this chat, and everything that a run of it needs. */
  const prepareRun = async (chat: string, userId: string, runKind: "turn" | "workflow") => {
    const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status)
      VALUES (${createAiShortId()}, ${chat}::uuid, 'completed') RETURNING id`;
    return {
      start: (owner: AiMemoryOwner, accountedTokens: number) =>
        aiMemoryLearningRuns.start({
          ...owner,
          conversationId: chat,
          turnId: turn!.id,
          runKind,
          ...(runKind === "workflow" ? { evidenceKey: `key-${turn!.id}` } : {}),
          modelId: "test-model",
          accountedTokens,
        }),
      fail: (runId: string) => aiMemoryLearningRuns.fail({ runId, durationMs: 1, error: "Example", changes: [] }),
      /** The process that worked on it ended so long ago. */
      stuckFor: (runId: string, minutes: number) =>
        sql`UPDATE ai.memory_learning_runs SET created_at = now() - ${minutes}::int * interval '1 minute' WHERE id = ${runId}::uuid`,
      /** Every run of the person and of this turn, so that a second one shows wherever it stands. */
      runs: () =>
        sql`SELECT * FROM ai.memory_learning_runs WHERE user_id = ${userId}::uuid OR turn_id = ${turn!.id}::uuid ORDER BY id`.values(),
      bookings: () => sql`SELECT run_id, tokens FROM ai.memory_learning_bookings WHERE user_id = ${userId}::uuid`.values(),
    };
  };
  /** The person chooses a new agent as default. Their chats without an agent stand for it from now on. */
  const chooseAnother = async ({ userId }: AiMemoryOwner): Promise<AiMemoryOwner> => {
    const agent = await createPersonalAgent({ userId, name: "Helper" });
    if (!agent.ok) throw new Error(agent.error.message);
    expect(await makeDefaultAgent({ userId, shortId: agent.data.shortId })).toMatchObject({ ok: true });
    return { agentId: agent.data.id, userId };
  };

  for (const runKind of ["turn", "workflow"] as const) {
    test(`a failed ${runKind} run starts again for its own agent with its one booking, and never for another agent`, async () => {
      const owner = await insertOwner();
      const { start, fail, runs, bookings } = await prepareRun(await addChat({ userId: owner.userId }), owner.userId, runKind);
      const first = await start(owner, 100);
      if (!first) throw new Error("The run did not start");
      expect(await start(owner, 200)).toBeNull();
      await fail(first);
      expect(await start(owner, 300)).toBe(first);
      expect(await bookings()).toEqual([[first, 300]]);
      await fail(first);
      const other = await chooseAnother(owner);
      const before = await runs();
      expect(before).toHaveLength(1);
      expect(await start(other, 400)).toBeNull();
      expect(await runs()).toEqual(before);
      expect(await bookings()).toEqual([[first, 300]]);
    });

    test(`a ${runKind} run that is stuck for more than 30 minutes is taken up again for its own agent, and never for another agent`, async () => {
      const owner = await insertOwner();
      const { start, stuckFor, runs, bookings } = await prepareRun(await addChat({ userId: owner.userId }), owner.userId, runKind);
      const first = await start(owner, 100);
      if (!first) throw new Error("The run did not start");
      await stuckFor(first, 29);
      expect(await start(owner, 200)).toBeNull();
      await stuckFor(first, 31);
      expect(await start(owner, 300)).toBe(first);
      expect(await bookings()).toEqual([[first, 300]]);
      await stuckFor(first, 31);
      const other = await chooseAnother(owner);
      const before = await runs();
      expect(before).toHaveLength(1);
      expect(await start(other, 400)).toBeNull();
      expect(await runs()).toEqual(before);
      expect(await bookings()).toEqual([[first, 300]]);
    });

    test(`a failed ${runKind} run of one person is never taken over by another person at the same shared agent`, async () => {
      const [anna, ben] = [await agents.addPerson("Anna"), await agents.addPerson("Ben")];
      const everybody = { principal: { type: "authenticated" as const }, level: "read" as const };
      const shared = await agents.addPrivateChats({ grants: [everybody] });
      const [annas, bens] = [
        { agentId: shared.id, userId: anna },
        { agentId: shared.id, userId: ben },
      ];
      const chat = await addChat({ agentId: shared.id, privateTo: anna, userId: anna });
      const { start, fail, runs, bookings } = await prepareRun(chat, anna, runKind);
      const first = await start(annas, 100);
      if (!first) throw new Error("The run did not start");
      await fail(first);
      // Cloud never does this. It is the only way that the same run could be meant for somebody else.
      await sql`UPDATE ai.conversations SET private_to = ${ben}::uuid WHERE id = ${chat}::uuid`;
      expect(await chatMemoryOwner(chat)).toEqual(bens);
      const before = await runs();
      expect(before).toHaveLength(1);
      expect(await start(bens, 200)).toBeNull();
      expect(await runs()).toEqual(before);
      expect(await bookings()).toEqual([[first, 100]]);
      expect(await sql`SELECT 1 FROM ai.memory_learning_bookings WHERE user_id = ${ben}::uuid`).toHaveLength(0);
    });
  }

  test("by cursor, a new run shifts no page behind: every run comes once, newest first, also two at the same time", async () => {
    const owner = await insertOwner();
    // two runs at the same moment: their order comes from the id, the same in every page
    for (const [title, at] of [
      ["Run 1", "2026-12-01T08:00:00Z"],
      ["Run 2", "2026-12-01T09:00:00Z"],
      ["Run 3", "2026-12-01T10:00:00Z"],
      ["Run 4", "2026-12-01T10:00:00Z"],
      ["Run 5", "2026-12-01T11:00:00Z"],
    ] as const)
      await insertRun(owner, title, at);
    const first = await aiMemoryLearningRuns.list({ ...owner, perPage: 2 });
    expect(first.page).toBe(1);
    expect(first.total).toBe(5);
    expect(first.runs.map((run) => run.conversationTitle)).toEqual(["Run 5", expect.stringMatching(/^Run [34]$/)]);
    expect(first.nextCursor).toBe(first.runs[1]!.id);
    // a run arrives while the person reads the first page
    await insertRun(owner, "Run 6", "2026-12-01T12:00:00Z");
    const second = await aiMemoryLearningRuns.list({ ...owner, before: first.nextCursor!, perPage: 2 });
    expect(second.page).toBeUndefined();
    const third = await aiMemoryLearningRuns.list({ ...owner, before: second.nextCursor!, perPage: 2 });
    expect(third.nextCursor).toBeNull();
    const seen = [...first.runs, ...second.runs, ...third.runs].map((run) => run.conversationTitle);
    expect(seen).toHaveLength(5);
    expect(new Set(seen)).toEqual(new Set(["Run 1", "Run 2", "Run 3", "Run 4", "Run 5"]));
    expect(seen.at(-1)).toBe("Run 1");
  });

  test("a cursor that is not one of the person's runs gives an empty page", async () => {
    const owner = await insertOwner();
    const other = await insertOwner();
    await insertRun(owner, "Mine", "2026-12-02T08:00:00Z");
    const theirs = await insertRun(other, "Theirs", "2026-12-02T09:00:00Z");
    expect(await aiMemoryLearningRuns.list({ ...owner, before: theirs })).toMatchObject({ runs: [], nextCursor: null });
    expect(await aiMemoryLearningRuns.list({ ...owner, before: "NoSuchRun" })).toMatchObject({ runs: [], nextCursor: null });
  });

  test("by number, the older contract stays: a new run moves the next page by one entry", async () => {
    const owner = await insertOwner();
    for (const [title, at] of [
      ["Run 1", "2026-12-03T08:00:00Z"],
      ["Run 2", "2026-12-03T09:00:00Z"],
      ["Run 3", "2026-12-03T10:00:00Z"],
    ] as const)
      await insertRun(owner, title, at);
    expect((await aiMemoryLearningRuns.list({ ...owner, page: 2, perPage: 2 })).runs.map((run) => run.conversationTitle)).toEqual([
      "Run 1",
    ]);
    await insertRun(owner, "Run 4", "2026-12-03T11:00:00Z");
    const second = await aiMemoryLearningRuns.list({ ...owner, page: 2, perPage: 2 });
    expect(second).toMatchObject({ page: 2, perPage: 2, total: 4, nextCursor: null });
    expect(second.runs.map((run) => run.conversationTitle)).toEqual(["Run 2", "Run 1"]);
  });

  test("a page by cursor costs two statements, the runs and their count, at any depth", async () => {
    const owner = await insertOwner();
    for (let index = 1; index <= 30; index++) await insertRun(owner, `Run ${index}`, `2026-12-04T08:${String(index).padStart(2, "0")}:00Z`);
    let before: string | undefined;
    for (let page = 0; page < 3; page++) {
      let next: string | null = null;
      const statements = await meter!.during(async () => {
        next = (await aiMemoryLearningRuns.list({ ...owner, before, perPage: 10 })).nextCursor;
      });
      expect(statements).toHaveLength(2);
      before = next ?? undefined;
    }
    expect(before).toBeUndefined();
  });
});
