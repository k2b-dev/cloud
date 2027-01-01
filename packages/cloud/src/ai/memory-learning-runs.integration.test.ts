import { afterAll, beforeAll, expect, test } from "bun:test";
import { meterSql, type SqlMeter } from "../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { type AiMemoryOwner, memoryOwnerForStoring } from "./agents/chat-memory-owner";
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
  beforeAll(async () => {
    database = await useMigratedDatabase("ai_learning_runs");
    meter = await meterSql();
  });
  afterAll(async () => {
    await meter?.close();
    await database?.drop();
  });

  for (const runKind of ["turn", "workflow"] as const)
    test(`a failed ${runKind} run starts again for its own agent with its one booking, and never for another agent`, async () => {
      const owner = await insertOwner();
      const [chat] = await sql<{ id: string }[]>`INSERT INTO ai.conversations (short_id, created_by_user_id, title)
        VALUES (${createAiShortId()}, ${owner.userId}::uuid, 'Example') RETURNING id`;
      const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status)
        VALUES (${createAiShortId()}, ${chat!.id}::uuid, 'completed') RETURNING id`;
      const start = (agentId: string, accountedTokens: number) =>
        aiMemoryLearningRuns.start({
          agentId,
          userId: owner.userId,
          conversationId: chat!.id,
          turnId: turn!.id,
          runKind,
          ...(runKind === "workflow" ? { evidenceKey: `key-${turn!.id}` } : {}),
          modelId: "test-model",
          accountedTokens,
        });
      const fail = (runId: string) => aiMemoryLearningRuns.fail({ runId, durationMs: 1, error: "Example", changes: [] });
      const runs = () => sql`SELECT * FROM ai.memory_learning_runs WHERE user_id = ${owner.userId}::uuid`.values();
      const bookings = () => sql`SELECT run_id, tokens FROM ai.memory_learning_bookings WHERE user_id = ${owner.userId}::uuid`.values();
      const first = await start(owner.agentId, 100);
      if (!first) throw new Error("The run did not start");
      expect(await start(owner.agentId, 200)).toBeNull();
      await fail(first);
      expect(await start(owner.agentId, 300)).toBe(first);
      expect(await bookings()).toEqual([[first, 300]]);
      await fail(first);
      // The chat has no agent, so it stands for the new default from now on. The run stays with the agent that had it.
      const second = await createPersonalAgent({ userId: owner.userId, name: "Helper" });
      if (!second.ok) throw new Error(second.error.message);
      expect(await makeDefaultAgent({ userId: owner.userId, shortId: second.data.shortId })).toMatchObject({ ok: true });
      const before = await runs();
      expect(before).toHaveLength(1);
      expect(await start(second.data.id, 400)).toBeNull();
      expect(await runs()).toEqual(before);
      expect(await bookings()).toEqual([[first, 300]]);
    });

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
