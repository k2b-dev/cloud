import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { createPersonalAgent, ensureDefaultAgent, makeDefaultAgent } from "@k2b/cloud/ai";
import { serviceAccounts } from "@k2b/cloud/services";
import { prepareAgents } from "../../../../../../../scripts/fixtures/agents";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { toOldChats } from "../../../test/old-chats.test-fixture";
import { migrate } from "./agent-changeover";
import { defaultAgentsStep } from "./agent-changeover-default-agents";

databaseSuite()("the conversion gives people their agent", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_changeover_default");
    await toOldChats();
    // What was learned before had no agent.
    for (const table of ["memories", "memory_learning_runs", "memory_workflow_evidence"])
      await sql.unsafe(`ALTER TABLE ai.${table} DROP CONSTRAINT ai_${table}_agent_check`).simple();
  });
  beforeEach(async () => {
    await agents.cleanUp();
    await sql`DELETE FROM ai.agent_changeover`;
  });
  afterAll(async () => {
    await database?.drop();
  });

  let count = 0;
  const addChat = async (owner: { user?: string; account?: string }, archived = false) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO ai.conversations
        (short_id, title, created_by_user_id, created_by_service_account_id, archived_at)
      VALUES (${`old-${++count}`}, 'Example', ${owner.user ?? null}::uuid, ${owner.account ?? null}::uuid,
        ${archived ? "2026-01-01T00:00:00Z" : null}::timestamptz) RETURNING id`;
    return row!.id;
  };
  /** One person for each sort of old data, and nothing else of theirs. */
  const oldData: Record<string, (person: string) => Promise<unknown>> = {
    "a chat": (person) => addChat({ user: person }),
    "an archived chat": (person) => addChat({ user: person }, true),
    "a wake-up in a chat without a person": async (person) => sql`INSERT INTO ai.wakeups
      (id, conversation_id, created_by, timezone, note_source, note)
      VALUES (gen_random_uuid(), ${await addChat({})}::uuid, ${person}::uuid, 'Europe/Berlin', '{}', 'Example')`,
    "a memory": (person) => sql`INSERT INTO ai.memories (short_id, user_id, kind, content)
      VALUES (${`old-${++count}`}, ${person}::uuid, 'fact', 'Example')`,
    "a deleted memory": (person) => sql`INSERT INTO ai.memories (short_id, user_id, kind, content, deleted_at)
      VALUES (${`old-${++count}`}, ${person}::uuid, 'fact', 'Example', '2026-01-01T00:00:00Z')`,
    "a learning run": (person) => sql`INSERT INTO ai.memory_learning_runs (short_id, user_id, conversation_title)
      VALUES (${`old-${++count}`}, ${person}::uuid, 'Example')`,
    "an observation in the chat of nobody": async (person) => {
      const chat = await addChat({});
      const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status)
        VALUES (${`old-${++count}`}, ${chat}::uuid, 'completed') RETURNING id`;
      await sql`INSERT INTO ai.memory_workflow_evidence (user_id, turn_id, conversation_id, capability_id, resource_type, resource_id)
        VALUES (${person}::uuid, ${turn!.id}::uuid, ${chat}::uuid, 'mail.conversation.search', 'mail.mailbox', 'Box1')`;
    },
    "Code of their own": (person) => sql`INSERT INTO code.codes (id, owner_kind, owner_user_id, title)
      VALUES (${`c_example${++count}`}, 'person', ${person}::uuid, 'Example')`,
  };
  const agentsOf = async (person: string) =>
    (
      await sql`SELECT agent.name, agent.is_default, agent.avatar, account.name, account.status, account.account_access, account.kind,
        account.managed_by_app, account.managed_for_type, account.managed_for_id = agent.short_id
      FROM ai.agents agent JOIN auth.service_accounts account ON account.id = agent.account_id AND account.owned_by_user_id = agent.owner_user_id
      WHERE agent.owner_user_id = ${person}::uuid ORDER BY agent.name`.values()
    ).map((row: unknown[]) => [...row]);
  const GUSTAV = ["Gustav", true, null, "Gustav", "active", "owner", null, "core", "core.agent", true];
  const convert = async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await migrate(sql, [defaultAgentsStep]);
      return log.mock.calls.map(([line]) => String(line));
    } finally {
      log.mockRestore();
    }
  };
  const again = () => sql.begin((tx) => defaultAgentsStep.run(tx));

  test("everybody with old data gets Gustav, and nobody else", async () => {
    const people: Record<string, string> = {};
    for (const [what, add] of Object.entries(oldData)) {
      people[what] = await agents.addPerson(what);
      await add(people[what]);
    }
    const nothing = await agents.addPerson();
    expect(await convert()).toEqual([`  ✓ agents: default agents, created ${Object.keys(oldData).length}`]);
    for (const [what, person] of Object.entries(people)) expect(await agentsOf(person), what).toEqual([GUSTAV]);
    expect(await agentsOf(nothing)).toEqual([]);
  });

  test("a locked and an expired person get one, and a chat of an account or of nobody stops nothing", async () => {
    const [locked, expired] = [await agents.addPerson(), await agents.addPerson()];
    for (const person of [locked, expired]) await addChat({ user: person });
    await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${locked}::uuid`;
    await sql`UPDATE auth.users SET account_expires = '2000-01-01T00:00:00Z' WHERE id = ${expired}::uuid`;
    const organization = await serviceAccounts.createStandalone({ name: "Example program" });
    if (!organization.ok) throw new Error(organization.error.message);
    await addChat({ account: organization.data.id });
    await addChat({});
    expect(await again()).toEqual({ created: 2 });
    for (const person of [locked, expired]) expect(await agentsOf(person)).toEqual([GUSTAV]);
    await serviceAccounts.delete({ id: organization.data.id });
  });

  test("the step alone changes nothing the second time, also when the person has chosen another default since", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    for (const person of [anna, ben]) await addChat({ user: person });
    // Ben has opened the new version already and calls his agent something else.
    const own = await createPersonalAgent({ userId: ben, name: "Example" });
    if (!own.ok) throw new Error(own.error.message);
    expect(await again()).toEqual({ created: 1 });
    expect(await agentsOf(ben)).toEqual([["Example", true, null, "Example", ...GUSTAV.slice(4)]]);

    const second = await createPersonalAgent({ userId: anna, name: "Helper" });
    if (!second.ok) throw new Error(second.error.message);
    expect(await makeDefaultAgent({ userId: anna, shortId: second.data.shortId })).toMatchObject({ ok: true });
    const rows = () => sql`SELECT agent.*, agent.xmin::text FROM ai.agents agent ORDER BY id`.values();
    const before = await rows();
    expect(await again()).toEqual({ created: 0 });
    expect(await rows()).toEqual(before);
    expect((await agentsOf(anna)).map((row: unknown[]) => row.slice(0, 2))).toEqual([
      ["Gustav", false],
      ["Helper", true],
    ]);
  });

  test("a step that fails later leaves nobody with half an agent", async () => {
    const anna = await agents.addPerson();
    await addChat({ user: anna });
    const fails = { name: "fails", run: () => Promise.reject(new Error("stopped")) };
    await expect(migrate(sql, [defaultAgentsStep, fails])).rejects.toThrow('failed in the step "fails"');
    expect(await agentsOf(anna)).toEqual([]);
    expect(await sql`SELECT 1 FROM auth.service_accounts WHERE owned_by_user_id = ${anna}::uuid`).toHaveLength(0);
  });

  test("a person who opens Cloud while the step waits for them gets one agent", async () => {
    const anna = await agents.addPerson();
    await addChat({ user: anna });
    const [created, commit] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const opening = sql.begin(async (tx) => {
      await ensureDefaultAgent({ userId: anna }, { db: tx });
      created.resolve();
      await commit.promise;
    });
    try {
      await created.promise;
      const step = again();
      while (!(await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).length)
        await Bun.sleep(5);
      commit.resolve();
      expect(await step).toEqual({ created: 0 });
    } finally {
      commit.resolve();
      await opening;
    }
    expect(await agentsOf(anna)).toEqual([GUSTAV]);
  });

  test("a thousand people take a few statements, not one for each", async () => {
    const people = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      SELECT 'many-' || n, 'local', 'user', 'Example ' || n FROM generate_series(1, 1000) n RETURNING id`;
    await sql`INSERT INTO ai.conversations (short_id, title, created_by_user_id)
      SELECT 'many-' || uid || '-' || n, 'Example', id FROM auth.users, generate_series(1, 5) n WHERE uid LIKE 'many-%'`;
    let statements = 0;
    const started = performance.now();
    await sql.begin(async (tx) => {
      const counted = (target: typeof tx): typeof tx =>
        new Proxy(target, {
          apply: (statement, self, args) => {
            statements += 1;
            return Reflect.apply(statement, self, args);
          },
          get: (statement, property) => {
            const value = Reflect.get(statement, property);
            if (property === "savepoint")
              return (run: (inner: typeof tx) => unknown) => value.call(statement, (inner: typeof tx) => run(counted(inner)));
            return typeof value === "function" ? value.bind(statement) : value;
          },
        });
      expect(await defaultAgentsStep.run(counted(tx))).toEqual({ created: 1000 });
    });
    console.log(`1,000 people: ${Math.round(performance.now() - started)} ms, ${statements} statements`);
    expect(statements).toBeLessThan(30);
    const [row] = await sql<{ defaults: number }[]>`SELECT count(*)::int AS defaults FROM ai.agents WHERE is_default AND name = 'Gustav'`;
    expect(row?.defaults).toBe(1000);
    await sql`DELETE FROM auth.users WHERE id IN (SELECT id FROM auth.users WHERE uid LIKE 'many-%')`;
    expect(people).toHaveLength(1000);
  }, 60_000);
});
