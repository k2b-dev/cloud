// What was learned before agents stays with the Gustav of its person (#7540).

import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import {
  type AiResolvedModel,
  createPersonalAgent,
  learnAiMemoriesFromPrivateChats,
  makeDefaultAgent,
  migrateCloudAgents,
} from "@k2b/cloud/ai";
import { prepareAgents } from "../../../../../../../scripts/fixtures/agents";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { toOldChats } from "../../../test/old-chats.test-fixture";
import { AGENT_CHANGEOVER_STEPS, migrate } from "./agent-changeover";
import { defaultAgentsStep } from "./agent-changeover-default-agents";
import { memoriesStep } from "./agent-changeover-memories";

const model: AiResolvedModel = {
  model: { id: "test-model" },
  profile: {
    id: "test-model",
    modelId: "test-model",
    providerId: "provider",
    label: "Test",
    variantLabel: "Standard",
    description: "For tests",
    icon: { kind: "provider" },
    showInPicker: true,
    provider: "ollama",
    model: "test-model",
    enabled: true,
    capabilities: ["tools"],
    dataBoundary: "private",
  },
  provider: {
    name: "test",
    family: "openai-compatible",
    model: "test",
    capabilities: { streaming: false, tools: false, images: false, thinking: false, usage: false },
    async *stream() {
      throw new Error("Must use the prepared answer");
    },
  },
};

const LEARNED = ["ai.memories", "ai.memory_learning_runs", "ai.memory_workflow_evidence"];

databaseSuite()("the conversion gives what was learned to an agent", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_changeover_memories");
  });
  beforeEach(async () => {
    await sql`DELETE FROM ai.conversations`;
    await agents.cleanUp();
    await sql`DELETE FROM ai.agent_changeover`;
    await toOldChats();
  });
  afterAll(() => database?.drop());

  let count = 0;
  const id = () => `old-${++count}`;
  /** Writes rows as the release before did, without an agent. Afterwards the rule that every row has one is there again. */
  const asBefore = async (write: () => Promise<unknown>) => {
    for (const table of LEARNED)
      await sql.unsafe(`ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${table.replace("ai.", "ai_")}_agent_check`).simple();
    await write();
    await migrateCloudAgents();
  };
  const addChat = async (person: string | null) =>
    (
      await sql<
        { id: string }[]
      >`INSERT INTO ai.conversations (short_id, title, created_by_user_id) VALUES (${id()}, 'Example', ${person}::uuid)
      RETURNING id`
    )[0]!.id;
  const addTurn = async (chat: string) =>
    (
      await sql<
        { id: string }[]
      >`INSERT INTO ai.turns (short_id, conversation_id, status) VALUES (${id()}, ${chat}::uuid, 'completed') RETURNING id`
    )[0]!.id;
  const addEntry = async (person: string, content = "Example", more: { deleted?: boolean; supersededBy?: string } = {}) =>
    (
      await sql<{ id: string }[]>`INSERT INTO ai.memories (short_id, user_id, kind, content, deleted_at, superseded_by_id)
      VALUES (${id()}, ${person}::uuid, 'fact', ${content}, ${more.deleted ? "2026-01-01T00:00:00Z" : null}::timestamptz,
        ${more.supersededBy ?? null}::uuid) RETURNING id`
    )[0]!.id;
  const addRun = (person: string) =>
    sql`INSERT INTO ai.memory_learning_runs (short_id, user_id, conversation_title) VALUES (${id()}, ${person}::uuid, 'Secret title')`;
  const addObservation = async (person: string, chat: string, reviewed = false) =>
    sql`INSERT INTO ai.memory_workflow_evidence (user_id, turn_id, conversation_id, capability_id, resource_type, resource_id, reviewed_at)
      VALUES (${person}::uuid, ${await addTurn(chat)}::uuid, ${chat}::uuid, 'mail.conversation.search', 'mail.mailbox', 'Box1',
        ${reviewed ? "2026-01-01T00:00:00Z" : null}::timestamptz)`;
  const convert = async (steps = [defaultAgentsStep, memoriesStep]) => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await migrate(sql, steps);
      return log.mock.calls.map(([line]) => String(line));
    } finally {
      log.mockRestore();
    }
  };
  const again = () => sql.begin((tx) => memoriesStep.run(tx));
  const rowsOf = (table: string) =>
    sql.unsafe(`SELECT learned.*, learned.xmin::text FROM ${table} learned ORDER BY learned::text`).values();
  const everything = () => Promise.all(LEARNED.map(rowsOf));
  /** How many rows of each table the agent with this name has for the person. */
  const ownedBy = async (person: string, name = "Gustav") =>
    Promise.all(
      LEARNED.map(
        async (table) =>
          (
            await sql.unsafe<{ count: number }[]>(
              `SELECT count(*)::int AS count FROM ${table} learned JOIN ai.agents agent ON agent.id = learned.agent_id
                AND agent.owner_user_id = learned.user_id WHERE learned.user_id = $1::uuid AND agent.name = $2`,
              [person, name],
            )
          )[0]!.count,
      ),
    );

  test("entries with their earlier versions, runs and observations go to the Gustav of their person, also without a chat", async () => {
    const people = {
      entry: await agents.addPerson(),
      run: await agents.addPerson(),
      observation: await agents.addPerson(),
      all: await agents.addPerson(),
    };
    await asBefore(async () => {
      await addEntry(people.entry);
      await addRun(people.run);
      // An observation always has a chat, but not always one that its person started.
      await addObservation(people.observation, await addChat(null));
      const current = await addEntry(people.all, "Now");
      await addEntry(people.all, "Before", { supersededBy: current });
      await addEntry(people.all, "Gone", { deleted: true });
      await addRun(people.all);
      const chat = await addChat(people.all);
      await addObservation(people.all, chat);
      await addObservation(people.all, chat, true);
    });
    expect(await convert()).toEqual(["  ✓ agents: default agents, created 4", "  ✓ agents: memories, entries 4, runs 2, observations 3"]);
    expect(await ownedBy(people.entry)).toEqual([1, 0, 0]);
    expect(await ownedBy(people.run)).toEqual([0, 1, 0]);
    expect(await ownedBy(people.observation)).toEqual([0, 0, 1]);
    expect(await ownedBy(people.all)).toEqual([3, 1, 2]);
  });

  test("a second run changes nothing, also when the person has chosen another default since", async () => {
    const anna = await agents.addPerson();
    await asBefore(async () => {
      await addEntry(anna);
      await addRun(anna);
      await addObservation(anna, await addChat(anna));
    });
    await convert();
    const second = await createPersonalAgent({ userId: anna, name: "Helper" });
    if (!second.ok) throw new Error(second.error.message);
    expect(await makeDefaultAgent({ userId: anna, shortId: second.data.shortId })).toMatchObject({ ok: true });
    const before = await everything();
    expect(await again()).toEqual({ entries: 0, runs: 0, observations: 0 });
    expect(await everything()).toEqual(before);
    expect(await ownedBy(anna)).toEqual([1, 1, 1]);
    // What came without an agent later still finds one, and nothing else moves.
    await asBefore(() => addEntry(anna, "Late"));
    expect(await again()).toEqual({ entries: 1, runs: 0, observations: 0 });
    expect(await ownedBy(anna, "Helper")).toEqual([1, 0, 0]);
    expect(await ownedBy(anna)).toEqual([1, 1, 1]);
  });

  test("a workflow run that failed before the update starts again as the same run, with its one booking", async () => {
    const anna = await agents.addPerson();
    let run = "";
    await asBefore(async () => {
      const chat = await addChat(anna);
      for (let index = 0; index < 3; index++) await addObservation(anna, chat);
      await sql`UPDATE ai.turns SET run_config = '{"kind":"chat","input":[]}'::jsonb, completed_at = now() WHERE conversation_id = ${chat}::uuid`;
      const turns = (await sql<{ id: string }[]>`SELECT id FROM ai.turns WHERE conversation_id = ${chat}::uuid`)
        .map((turn) => turn.id)
        .sort();
      // The key of the release before. It knew no agent.
      const key = createHash("sha256")
        .update(JSON.stringify([anna, "mail.conversation.search", "mail.mailbox", "Box1", ...turns]))
        .digest("hex");
      run = (
        await sql<{ id: string }[]>`INSERT INTO ai.memory_learning_runs
            (short_id, user_id, conversation_id, turn_id, conversation_title, run_kind, evidence_key, status, accounted_tokens)
          VALUES (${id()}, ${anna}::uuid, ${chat}::uuid, ${turns[0]!}::uuid, 'Example', 'workflow', ${key}, 'failed', 700) RETURNING id`
      )[0]!.id;
      // The release before had no bookings. The start takes them over from the runs.
      await sql`DROP TABLE ai.memory_learning_bookings`.simple();
    });
    const bookings = () => sql`SELECT run_id, tokens FROM ai.memory_learning_bookings WHERE user_id = ${anna}::uuid`.values();
    expect(await bookings()).toEqual([[run, 700]]);
    // All steps, because Cloud learns only from a chat that has its agent.
    await convert([...AGENT_CHANGEOVER_STEPS]);
    let asked = 0;
    await learnAiMemoriesFromPrivateChats({
      deps: {
        resolveModel: async () => model,
        decide: async () => true,
        monthlyTokenBudget: 1_000_000,
        readAdditionalInstructions: async () => "",
        readDefaultLocale: async () => "en",
        listCandidates: async () => [],
        structured: async (request) => {
          asked += 1;
          return {
            output: request.output.parse({ workflow: null }),
            usage: { input: 79, output: 1, total: 80 },
            model: { id: "test-model" },
            structuredMeta: { mode: "native", repaired: false, attempts: 1, usedResponseFormat: true },
          };
        },
      },
    });
    expect(asked).toBe(1);
    expect(await sql`SELECT id, status FROM ai.memory_learning_runs WHERE user_id = ${anna}::uuid`.values()).toEqual([[run, "skipped"]]);
    expect(await ownedBy(anna)).toEqual([0, 1, 3]);
    expect(await bookings()).toEqual([[run, 80]]);
  });

  test("no strange row stops it, and its log has numbers and no text", async () => {
    const good = await agents.addPerson();
    const strange: string[] = [];
    for (let index = 0; index < 40; index++) strange.push(await agents.addPerson(`Strange ${index}`));
    await asBefore(async () => {
      await addEntry(good);
      for (const [index, person] of strange.entries()) {
        // Texts that are blank, as long as the table allows, or the same in other letters, at people who are locked or expired.
        const texts = [" ", "\n", "x".repeat(500), "'; DROP TABLE ai.memories; --", "\u202e\u0301 😀", "EXAMPLE"];
        const entry = await addEntry(person, texts[index % texts.length]);
        // It replaces itself.
        if (index % 4 === 0) await sql`UPDATE ai.memories SET superseded_by_id = id WHERE id = ${entry}::uuid`;
        if (index % 4 === 1) await addEntry(person, `${index}`, { deleted: true, supersededBy: entry });
        await addRun(person);
        // An observation in the chat of somebody else.
        await addObservation(person, await addChat(strange[(index + 1) % strange.length]!));
        if (index % 3 === 0) await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${person}::uuid`;
        if (index % 3 === 1) await sql`UPDATE auth.users SET account_expires = '2000-01-01T00:00:00Z' WHERE id = ${person}::uuid`;
      }
    });
    const lines = await convert();
    expect(lines).toEqual(["  ✓ agents: default agents, created 41", "  ✓ agents: memories, entries 51, runs 40, observations 40"]);
    for (const table of LEARNED) expect((await sql.unsafe(`SELECT 1 FROM ${table} WHERE agent_id IS NULL`)).length, table).toBe(0);
    expect(await ownedBy(good)).toEqual([1, 0, 0]);
  });

  test("twenty thousand rows take a few statements, and nobody else waits for the tables", async () => {
    const people = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      SELECT 'many-' || n, 'local', 'user', 'Example ' || n FROM generate_series(1, 400) n RETURNING id`;
    await asBefore(async () => {
      await sql`INSERT INTO ai.conversations (short_id, title, created_by_user_id) SELECT 'many-' || uid, 'Example', id FROM auth.users WHERE uid LIKE 'many-%'`;
      await sql`INSERT INTO ai.turns (short_id, conversation_id, status) SELECT 'many-' || n || '-' || chat.short_id, chat.id, 'completed'
        FROM ai.conversations chat, generate_series(1, 10) n`;
      await sql`INSERT INTO ai.memories (short_id, user_id, kind, content, deleted_at)
        SELECT 'many-' || uid || '-' || n, id, 'fact', 'Example ' || n, CASE WHEN n % 5 = 0 THEN now() END FROM auth.users, generate_series(1, 30) n WHERE uid LIKE 'many-%'`;
      await sql`INSERT INTO ai.memory_learning_runs (short_id, user_id, conversation_title)
        SELECT 'many-' || uid || '-' || n, id, 'Example' FROM auth.users, generate_series(1, 10) n WHERE uid LIKE 'many-%'`;
      await sql`INSERT INTO ai.memory_workflow_evidence (user_id, turn_id, conversation_id, capability_id, resource_type, resource_id)
        SELECT chat.created_by_user_id, turn.id, chat.id, 'mail.conversation.search', 'mail.mailbox', 'Box1'
        FROM ai.turns turn JOIN ai.conversations chat ON chat.id = turn.conversation_id`;
    });
    await sql.begin((tx) => defaultAgentsStep.run(tx));
    const started = performance.now();
    await sql.begin(async (tx) => {
      expect(await memoriesStep.run(tx)).toEqual({ entries: 12_000, runs: 4_000, observations: 4_000 });
      const ms = Math.round(performance.now() - started);
      const locks = await tx<{ name: string; mode: string }[]>`SELECT DISTINCT relation::regclass::text AS name, mode FROM pg_locks
        WHERE pid = pg_backend_pid() AND locktype = 'relation' AND mode NOT IN ('AccessShareLock', 'RowShareLock')
          AND relation IN (SELECT oid FROM pg_class WHERE relkind = 'r') ORDER BY 1`;
      console.log(`20,000 rows: ${ms} ms, ${locks.map((lock) => `${lock.name} ${lock.mode}`).join(", ")}`);
      // Everybody else can read the tables and write other rows meanwhile.
      expect(locks.map((lock) => ({ ...lock }))).toEqual(LEARNED.toSorted().map((name) => ({ name, mode: "RowExclusiveLock" })));
    });
    expect(people).toHaveLength(400);
    await sql`DELETE FROM ai.conversations`;
    await sql`DELETE FROM auth.users WHERE uid LIKE 'many-%'`;
  }, 60_000);
});
