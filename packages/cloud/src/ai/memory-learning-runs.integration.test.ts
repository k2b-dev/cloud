import { afterAll, beforeAll, expect, test } from "bun:test";
import { meterSql, type SqlMeter } from "../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { migrate as migrateAuth } from "../../../core/src/migrate/core/auth";
import { migrate as migrateEvents } from "../../../core/src/migrate/core/events";
import { migrate as migrateSettings } from "../../../core/src/migrate/core/settings";
import { sql } from "../runtime/clients";
import { settleBackgroundIndexBuilds } from "../services/concurrent-index";
import { aiMemoryLearningRuns } from "./memory-learning-runs";
import { migrateCloudAi } from "./migrate";
import { createAiShortId } from "./short-id";

// The learning activity's pages, newest first: by cursor (`before`), new runs never shift the pages behind, and a page
// costs two statements at any depth; by number (`page`, the older contract), they shift by one entry per new run.

const insertUser = async (): Promise<string> => {
  const suffix = crypto.randomUUID();
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
    VALUES (${`ai-runs-${suffix}`}, 'local', 'user', 'Learning Runs', ${`ai-runs-${suffix}@example.test`}, 'Learning', 'Runs')
    RETURNING id
  `;
  return user!.id;
};

/** A finished run of `userId` at `at`, by its title; returns its public id. */
const insertRun = async (userId: string, title: string, at: string): Promise<string> => {
  const shortId = createAiShortId();
  await sql`
    INSERT INTO ai.memory_learning_runs (short_id, user_id, conversation_title, status, created_at, completed_at)
    VALUES (${shortId}, ${userId}::uuid, ${title}, 'ok', ${at}::timestamptz, ${at}::timestamptz)
  `;
  return shortId;
};

/** A chat with one turn of `userId`, as a learning run starts from. */
const insertTurn = async (userId: string) => {
  const [conversation] = await sql<{ id: string }[]>`
    INSERT INTO ai.conversations (short_id, created_by_user_id, title)
    VALUES (${createAiShortId()}, ${userId}::uuid, 'Retried run') RETURNING id
  `;
  const [turn] = await sql<{ id: string }[]>`
    INSERT INTO ai.turns (short_id, conversation_id, status, run_config)
    VALUES (${createAiShortId()}, ${conversation!.id}::uuid, 'completed', ${JSON.stringify({ kind: "chat", input: [] })}::text::jsonb)
    RETURNING id
  `;
  return { conversationId: conversation!.id, turnId: turn!.id };
};

databaseSuite()("AI memory learning runs, paged (integration)", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>> | undefined;
  let meter: SqlMeter | undefined;
  beforeAll(async () => {
    database = await useFreshDatabase("ai_learning_runs");
    for (const migrate of [migrateAuth, migrateEvents, migrateSettings]) await migrate();
    await migrateCloudAi();
    // the AI indexes build in the background: the keyset reads with its index, and the meter opens after them
    expect(await settleBackgroundIndexBuilds()).toBe(true);
    meter = await meterSql();
  });
  afterAll(async () => {
    await meter?.close();
    await database?.drop();
  });

  test("by cursor, a new run shifts no page behind: every run comes once, newest first, also two at the same time", async () => {
    const userId = await insertUser();
    // two runs at the same moment: their order comes from the id, the same in every page
    for (const [title, at] of [
      ["Run 1", "2026-12-01T08:00:00Z"],
      ["Run 2", "2026-12-01T09:00:00Z"],
      ["Run 3", "2026-12-01T10:00:00Z"],
      ["Run 4", "2026-12-01T10:00:00Z"],
      ["Run 5", "2026-12-01T11:00:00Z"],
    ] as const)
      await insertRun(userId, title, at);
    const first = await aiMemoryLearningRuns.list({ userId, perPage: 2 });
    expect(first.page).toBe(1);
    expect(first.total).toBe(5);
    expect(first.runs.map((run) => run.conversationTitle)).toEqual(["Run 5", expect.stringMatching(/^Run [34]$/)]);
    expect(first.nextCursor).toBe(first.runs[1]!.id);
    // a run arrives while the person reads the first page
    await insertRun(userId, "Run 6", "2026-12-01T12:00:00Z");
    const second = await aiMemoryLearningRuns.list({ userId, before: first.nextCursor!, perPage: 2 });
    expect(second.page).toBeUndefined();
    const third = await aiMemoryLearningRuns.list({ userId, before: second.nextCursor!, perPage: 2 });
    expect(third.nextCursor).toBeNull();
    const seen = [...first.runs, ...second.runs, ...third.runs].map((run) => run.conversationTitle);
    expect(seen).toHaveLength(5);
    expect(new Set(seen)).toEqual(new Set(["Run 1", "Run 2", "Run 3", "Run 4", "Run 5"]));
    expect(seen.at(-1)).toBe("Run 1");
  });

  test("a run started again keeps its place: the page after it brings no run twice", async () => {
    const userId = await insertUser();
    const { conversationId, turnId } = await insertTurn(userId);
    const start = () =>
      aiMemoryLearningRuns.start({ userId, conversationId, turnId, runKind: "turn", modelId: "test", accountedTokens: 0 });
    const anchor = await start();
    expect(anchor).not.toBeNull();
    await sql`UPDATE ai.memory_learning_runs SET created_at = '2026-12-05T09:00:00Z', started_at = '2026-12-05T09:00:00Z' WHERE id = ${anchor}::uuid`;
    await insertRun(userId, "Newer", "2026-12-05T10:00:00Z");
    await insertRun(userId, "Older 1", "2026-12-05T08:00:00Z");
    await insertRun(userId, "Older 2", "2026-12-05T07:00:00Z");
    const first = await aiMemoryLearningRuns.list({ userId, perPage: 2 });
    expect(first.runs.map((run) => run.conversationTitle)).toEqual(["Newer", "Retried run"]);
    // the run fails and starts again, now
    await aiMemoryLearningRuns.fail({ runId: anchor!, durationMs: 1, error: "timeout", changes: [] });
    expect(await start()).toBe(anchor);
    const second = await aiMemoryLearningRuns.list({ userId, before: first.nextCursor!, perPage: 2 });
    expect(second.runs.map((run) => run.conversationTitle)).toEqual(["Older 1", "Older 2"]);
    // the run keeps its place among the others
    expect((await aiMemoryLearningRuns.list({ userId, perPage: 2 })).runs.map((run) => run.conversationTitle)).toEqual([
      "Newer",
      "Retried run",
    ]);
  });

  test("a cursor that is not one of the person's runs gives an empty page", async () => {
    const userId = await insertUser();
    const otherId = await insertUser();
    await insertRun(userId, "Mine", "2026-12-02T08:00:00Z");
    const theirs = await insertRun(otherId, "Theirs", "2026-12-02T09:00:00Z");
    expect(await aiMemoryLearningRuns.list({ userId, before: theirs })).toMatchObject({ runs: [], nextCursor: null });
    expect(await aiMemoryLearningRuns.list({ userId, before: "NoSuchRun" })).toMatchObject({ runs: [], nextCursor: null });
  });

  test("by number, the older contract stays: a new run moves the next page by one entry", async () => {
    const userId = await insertUser();
    for (const [title, at] of [
      ["Run 1", "2026-12-03T08:00:00Z"],
      ["Run 2", "2026-12-03T09:00:00Z"],
      ["Run 3", "2026-12-03T10:00:00Z"],
    ] as const)
      await insertRun(userId, title, at);
    expect((await aiMemoryLearningRuns.list({ userId, page: 2, perPage: 2 })).runs.map((run) => run.conversationTitle)).toEqual(["Run 1"]);
    await insertRun(userId, "Run 4", "2026-12-03T11:00:00Z");
    const second = await aiMemoryLearningRuns.list({ userId, page: 2, perPage: 2 });
    expect(second).toMatchObject({ page: 2, perPage: 2, total: 4, nextCursor: null });
    expect(second.runs.map((run) => run.conversationTitle)).toEqual(["Run 2", "Run 1"]);
  });

  test("a page by cursor costs two statements, the runs and their count, at any depth", async () => {
    const userId = await insertUser();
    for (let index = 1; index <= 30; index++)
      await insertRun(userId, `Run ${index}`, `2026-12-04T08:${String(index).padStart(2, "0")}:00Z`);
    let before: string | undefined;
    for (let page = 0; page < 3; page++) {
      let next: string | null = null;
      const statements = await meter!.during(async () => {
        next = (await aiMemoryLearningRuns.list({ userId, before, perPage: 10 })).nextCursor;
      });
      expect(statements).toHaveLength(2);
      before = next ?? undefined;
    }
    expect(before).toBeUndefined();
  });
});
