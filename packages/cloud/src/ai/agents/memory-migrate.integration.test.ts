// What was learned gets its agent (#7540): the tables of an installation with and without old data, and an older Core beside them.

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { violatedConstraint } from "../../services/postgres";
import { aiMemories } from "../memories";
import { createAiShortId } from "../short-id";
import { defaultAgentId, prepareAgents } from "./agents.test-fixture";
import { migrateAgentMemory } from "./memory-migrate";

const LEARNED = ["ai.memories", "ai.memory_learning_runs", "ai.memory_workflow_evidence"] as const;

databaseSuite()("the agent of what was learned", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_memory_migrate");
  });
  beforeEach(() => agents.cleanUp());
  afterAll(() => database?.drop());

  /** The tables as the release before leaves them. */
  const older = () =>
    sql`DROP TABLE ai.memory_learning_bookings;
      ALTER TABLE ai.memories DROP COLUMN agent_id;
      ALTER TABLE ai.memory_learning_runs DROP COLUMN agent_id;
      ALTER TABLE ai.memory_workflow_evidence DROP COLUMN agent_id;
      CREATE UNIQUE INDEX idx_ai_memories_user_content_active ON ai.memories(user_id, lower(content))
        WHERE deleted_at IS NULL AND superseded_by_id IS NULL`.simple();
  /** As an older Core writes them: they name no agent. */
  const oldWrites = (person: string, content = "Example") => ({
    entry: () =>
      sql`INSERT INTO ai.memories (short_id, user_id, kind, content) VALUES (${createAiShortId()}, ${person}::uuid, 'fact', ${content})`,
    run: () => sql`INSERT INTO ai.memory_learning_runs (short_id, user_id, conversation_title, accounted_tokens)
      VALUES (${createAiShortId()}, ${person}::uuid, 'Example', 700)`,
  });
  const indexes = async () =>
    (await sql<{ name: string }[]>`SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'ai' AND tablename = 'memories'`).map(
      ({ name }) => name,
    );
  const bookings = async () =>
    (await sql<{ user_id: string; tokens: number }[]>`SELECT user_id, tokens FROM ai.memory_learning_bookings ORDER BY tokens`).map(
      (row) => [row.user_id, row.tokens],
    );

  test("an installation without old data refuses a row without an agent from its first start on", async () => {
    const person = await agents.addPerson();
    for (const write of Object.values(oldWrites(person))) await expect(write()).rejects.toThrow("agent_check");
    for (const table of LEARNED) {
      const [column] = await sql<{ constraints: number }[]>`SELECT count(*)::int AS constraints FROM pg_constraint
        WHERE conrelid = ${table}::regclass AND conname LIKE '%_agent_check'`;
      expect(column?.constraints, table).toBe(1);
    }
    expect(await indexes()).not.toContain("idx_ai_memories_user_content_active");
  });

  test("old rows stay until the conversion, new ones need an agent, and the bookings of this month come along once", async () => {
    await older();
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    for (const write of Object.values(oldWrites(anna))) await write();
    await oldWrites(ben).run();
    await sql`INSERT INTO ai.memory_learning_runs (short_id, user_id, conversation_title, accounted_tokens, created_at)
      VALUES (${createAiShortId()}, ${anna}::uuid, 'Example', 9, date_trunc('month', now()) - interval '1 day')`;
    await migrateAgentMemory(sql);
    expect(await sql`SELECT agent_id, content FROM ai.memories`.values()).toEqual([[null, "Example"]]);
    expect((await bookings()).sort()).toEqual(
      [
        [anna, 700],
        [ben, 700],
      ].sort(),
    );
    // Another start changes nothing, and a run that is gone since does not give its budget back.
    await sql`DELETE FROM ai.memory_learning_runs`;
    await oldWrites(anna)
      .entry()
      .then(
        () => expect.unreachable("an entry without an agent was stored"),
        (error: unknown) => expect(violatedConstraint(error)).toBe("ai_memories_agent_check"),
      );
    await migrateAgentMemory(sql);
    expect(await bookings()).toHaveLength(2);
    // The booking says nothing about the chat.
    const columns = await sql<{ name: string }[]>`SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema = 'ai' AND table_name = 'memory_learning_bookings'`;
    expect(columns.map(({ name }) => name).sort()).toEqual(["booked_at", "run_id", "tokens", "user_id"]);
  });

  test("an older Core that is started by mistake stores nothing new, can still mark observations as reviewed, and the next start puts its index away again", async () => {
    const person = await agents.addPerson();
    const [first, second] = [await agents.addPersonal(person), await agents.addPersonal(person)];
    await aiMemories.create({ agentId: first.id, userId: person, kind: "fact", content: "Example" });
    const rows = () => sql`SELECT * FROM ai.memories ORDER BY id`.values();
    const before = await rows();
    const formerIndex = () =>
      sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_memories_user_content_active ON ai.memories(user_id, lower(content))
        WHERE deleted_at IS NULL AND superseded_by_id IS NULL`.simple();
    await formerIndex();
    // Its tool and its learning write like this.
    await expect(
      sql`INSERT INTO ai.memories (short_id, user_id, kind, content) VALUES (${createAiShortId()}, ${person}::uuid, 'fact', 'example')
        ON CONFLICT (user_id, lower(content)) WHERE deleted_at IS NULL AND superseded_by_id IS NULL
        DO UPDATE SET content = EXCLUDED.content`.execute(),
    ).rejects.toThrow("agent_check");
    await expect(oldWrites(person).run()).rejects.toThrow("agent_check");
    expect(await rows()).toEqual(before);
    // Its learning looks at the person alone, so it still marks the open observations of every agent as reviewed.
    const [chat] = await sql<{ id: string }[]>`INSERT INTO ai.conversations (short_id, title, agent_id)
      VALUES (${createAiShortId()}, 'Example', ${await defaultAgentId(person)}::uuid) RETURNING id`;
    const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status)
      VALUES (${createAiShortId()}, ${chat!.id}::uuid, 'completed') RETURNING id`;
    await sql`INSERT INTO ai.memory_workflow_evidence (agent_id, user_id, turn_id, conversation_id, capability_id, resource_type, resource_id)
      VALUES (${first.id}::uuid, ${person}::uuid, ${turn!.id}::uuid, ${chat!.id}::uuid, 'mail.conversation.search', 'mail.mailbox', 'Box1')`;
    const reviewed = await sql`UPDATE ai.memory_workflow_evidence SET reviewed_at = now() WHERE user_id = ${person}::uuid
      AND capability_id = 'mail.conversation.search' AND resource_type = 'mail.mailbox' AND resource_id = 'Box1' AND reviewed_at IS NULL`;
    expect(reviewed.count).toBe(1);
    await migrateAgentMemory(sql);
    expect(await indexes()).not.toContain("idx_ai_memories_user_content_active");
    await aiMemories.create({ agentId: second.id, userId: person, kind: "fact", content: "Example" });
    // With the same text at two agents it does not start at all.
    await expect(formerIndex()).rejects.toThrow("could not create unique index");
    await migrateAgentMemory(sql);
    expect(await rows()).toHaveLength(2);
  });
});
