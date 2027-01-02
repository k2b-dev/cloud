import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { SQL } from "bun";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { createAccess, getEffectivePermission } from "../../server/services/access";
import { serviceAccounts } from "../../services/service-accounts";
import { prepareAgents } from "./agents.test-fixture";
import { migrateCloudAgents } from "./agents-migrate";
import type { Agent } from "./contracts";
import { AGENT_KINDS, type AgentKind } from "./kinds";

type Statement = { execute(): Promise<unknown> };
/** What the database says to a statement: `accepted`, or the code with the constraint or the words of the rule. */
const answer = (statement: Statement) =>
  statement.execute().then(
    () => "accepted",
    (error: { errno?: string; constraint?: string; message: string }) => `${error.errno} ${error.constraint ?? error.message}`,
  );
const IDENTITY = "23514 An agent keeps its id, its kind, its person and its account";
const FOREIGN_ACCOUNT = "23514 The account of an agent must be a new one, made for exactly this agent";
const ACCOUNT_KEPT = "23514 The account of an agent keeps its owner, its access and its agent";
const ACCOUNT_ID_KEPT = "23514 The ID of a service account never changes. Create a new account instead.";
const ONLY_SHARED = "23514 Only a shared agent can have grants and places";
const LEVELS = "23514 An agent has only the levels Use (read) and Manage (admin)";
const ONE_DEFAULT = "23505 uniq_ai_agents_default";
const NO_DEFAULT = "23514 ai_agents_keeps_default";
const ACCOUNT_STAYS = "23514 The account of a personal agent stays until its person is removed";
const PERSONAL_ACCOUNT_KEPT = "23514 The account of a personal agent keeps its person, its access and its agent";
const ACCOUNT_ENDED = "23514 service_account_agent_ended";
const NOTHING_SHARED =
  "23514 The account of a personal agent acts with the rights of its person, so nothing is shared with it and no group has it";

databaseSuite()("agents in the database", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("agents");
  });
  afterEach(() => agents.cleanUp());
  afterAll(async () => {
    await database?.drop();
  });

  const addAccess = async (userId: string, permission: string) => {
    const [row] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (user_id, permission) VALUES (${userId}::uuid, ${permission}) RETURNING id`;
    return row!.id;
  };
  const attach = (agent: Agent, accessId: string, db: SQL = sql) =>
    db`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${agent.id}::uuid, ${accessId}::uuid, ${accessId.slice(0, 8)})`;
  const setLevel = (accessId: string, permission: string, db: SQL = sql) =>
    db`UPDATE auth.access SET permission = ${permission} WHERE id = ${accessId}::uuid`;
  const addPlace = (agent: Agent, level = "read", db: SQL = sql) =>
    db`INSERT INTO ai.agent_places (agent_id, type, id, title, level) VALUES (${agent.id}::uuid, 'mail.mailbox', 'invoices', 'Invoices', ${level})`;
  const addRule = (agent: Agent, level: string, capability = "mail.send") =>
    sql`INSERT INTO ai.agent_rules (agent_id, capability, level) VALUES (${agent.id}::uuid, ${capability}, ${level})`;
  /** An account of an agent that does not exist yet, as Core keeps it. */
  const addAccount = async (shortId: string, owner: string | null) => {
    const [row] = owner
      ? await sql<{ id: string }[]>`INSERT INTO auth.service_accounts
          (name, owned_by_user_id, account_access, managed_by_app, managed_for_type, managed_for_id)
          VALUES ('Example agent', ${owner}::uuid, 'owner', 'core', 'core.agent', ${shortId}) RETURNING id`
      : await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id, owned_by_type,
            owned_by_id, account_access, managed_by_app, managed_for_type, managed_for_id)
          VALUES ('Example agent', 'resource_bound', 'core', 'agent', ${shortId}, 'core.agent', ${shortId}, 'own', 'core', 'core.agent',
            ${shortId}) RETURNING id`;
    return row!.id;
  };
  const addAgent = (shortId: string, owner: string | null, accountId: string | null) =>
    sql`INSERT INTO ai.agents (short_id, owner_user_id, account_id, name) VALUES (${shortId}, ${owner}::uuid, ${accountId}::uuid, 'Example agent')`;
  const accountsLeft = async (ids: string[]) =>
    (await sql<{ id: string }[]>`SELECT id FROM auth.service_accounts ORDER BY id`).map((row) => row.id).filter((id) => ids.includes(id));

  test("the kind, the person and the account of an agent never change, everything else can", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    await agents.addPersonal(anna);
    // Not the default one, which would keep its person for another reason, too.
    const personal = await agents.addPersonal(anna);
    const team = await agents.addTeam();
    const support = await agents.addPrivateChats();
    const change = (agent: Agent, values: string) => answer(sql.unsafe(`UPDATE ai.agents SET ${values} WHERE id = '${agent.id}'`));

    for (const values of [`owner_user_id = '${ben}'`, "owner_user_id = NULL", "owner_user_id = NULL, private_chats = true"])
      expect(await change(personal, values), values).toBe(IDENTITY);
    expect(await change(personal, "private_chats = true")).toBe("23514 ai_agents_kind_check");
    expect(await change(team, "private_chats = true")).toBe(IDENTITY);
    expect(await change(team, `owner_user_id = '${anna}'`)).toBe(IDENTITY);
    expect(await change(support, "private_chats = false")).toBe(IDENTITY);
    expect(await change(support, `private_chats = false, owner_user_id = '${anna}'`)).toBe(IDENTITY);
    expect(await change(support, `owner_user_id = '${anna}'`)).toBe("23514 ai_agents_kind_check");
    expect(await change(team, "short_id = 'other'")).toBe(IDENTITY);

    for (const agent of [personal, team, support])
      expect(await change(agent, "name = 'New name', instructions = 'Be brief', revision = revision + 1")).toBe("accepted");
    expect(await sql`SELECT id FROM ai.agents WHERE name = 'New name'`).toHaveLength(3);
  });

  test("an agent of a person cannot have private chats", async () => {
    const anna = await agents.addPerson();
    const accountId = await addAccount("both", anna);
    expect(
      await answer(sql`INSERT INTO ai.agents (short_id, owner_user_id, private_chats, account_id, name)
        VALUES ('both', ${anna}::uuid, true, ${accountId}::uuid, 'Both')`),
    ).toBe("23514 ai_agents_kind_check");
  });

  const makeDefault = (agent: Agent, db: SQL = sql) => db`UPDATE ai.agents SET is_default = true WHERE id = ${agent.id}::uuid`;
  const takeDefault = (agent: Agent, db: SQL = sql) => db`UPDATE ai.agents SET is_default = false WHERE id = ${agent.id}::uuid`;
  const deleteAgent = (agent: Agent, db: SQL = sql) => db`DELETE FROM ai.agents WHERE id = ${agent.id}::uuid`;
  /** What the database says to several statements in one transaction, at the latest at the commit. */
  const together = (...steps: ((db: SQL) => PromiseLike<unknown>)[]) =>
    answer({
      execute: () =>
        sql.begin(async (tx) => {
          for (const step of steps) await step(tx);
        }),
    });
  const defaultsOf = async (person: string) =>
    (await sql<{ id: string }[]>`SELECT id FROM ai.agents WHERE owner_user_id = ${person}::uuid AND is_default`).map((agent) => agent.id);

  test("a person who has agents has exactly one default agent, and only a personal agent can be one", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const [first, second] = [await agents.addPersonal(anna), await agents.addPersonal(anna)];
    const ofBen = await agents.addPersonal(ben);
    expect([first, second, ofBen].map((agent) => agent.isDefault)).toEqual([true, false, true]);

    expect(await answer(makeDefault(second))).toBe(ONE_DEFAULT);
    expect(await answer(takeDefault(first))).toBe(NO_DEFAULT);
    expect(await answer(deleteAgent(first))).toBe(NO_DEFAULT);
    expect(await answer(sql`DELETE FROM ai.agents WHERE owner_user_id = ${anna}::uuid`)).toBe(NO_DEFAULT);
    // The last agent of a person cannot be deleted at all.
    expect(await answer(deleteAgent(ofBen))).toBe(NO_DEFAULT);
    expect(await defaultsOf(anna)).toEqual([first.id]);

    // Another one takes the place, and the order in the transaction does not matter for the rule at its end.
    expect(
      await together(
        (tx) => takeDefault(first, tx),
        (tx) => makeDefault(second, tx),
      ),
    ).toBe("accepted");
    expect(await defaultsOf(anna)).toEqual([second.id]);
    expect(
      await together(
        (tx) => deleteAgent(second, tx),
        (tx) => makeDefault(first, tx),
      ),
    ).toBe("accepted");
    expect(await defaultsOf(anna)).toEqual([first.id]);

    for (const shared of [await agents.addTeam(), await agents.addPrivateChats()])
      expect(await answer(makeDefault(shared))).toBe("23514 ai_agents_default_check");
  });

  test("nobody gets a first agent that is not the default", async () => {
    const anna = await agents.addPerson();
    expect(await answer(addAgent("first", anna, await addAccount("first", anna)))).toBe(NO_DEFAULT);
    expect(await sql`SELECT 1 FROM ai.agents WHERE owner_user_id = ${anna}::uuid`).toHaveLength(0);
  });

  test("two transactions that choose another default at the same moment leave exactly one", async () => {
    const anna = await agents.addPerson();
    const [before, first, second] = [await agents.addPersonal(anna), await agents.addPersonal(anna), await agents.addPersonal(anna)];
    const one = await sql.reserve();
    const other = await sql.reserve();
    try {
      const [waiting] = await other<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await one`BEGIN`;
      await other`BEGIN`;
      await takeDefault(before, one);
      await makeDefault(first, one);
      const late = answer(makeDefault(second, other));
      // The second one stands at the lock of the first before that one ends.
      while (!(await sql`SELECT 1 FROM pg_locks WHERE pid = ${waiting!.pid} AND NOT granted`).length);
      await one`COMMIT`;
      expect(await late).toBe(ONE_DEFAULT);
      await other`ROLLBACK`;
    } finally {
      one.release();
      other.release();
    }
    expect(await defaultsOf(anna)).toEqual([first.id]);
  });

  test("a shared agent has the levels Use and Manage, and no way leads to Edit", async () => {
    const anna = await agents.addPerson();
    for (const agent of [await agents.addTeam(), await agents.addPrivateChats()]) {
      for (const permission of ["read", "admin"]) expect(await answer(attach(agent, await addAccess(anna, permission)))).toBe("accepted");
      for (const permission of ["write", "none"]) expect(await answer(attach(agent, await addAccess(anna, permission)))).toBe(LEVELS);

      const [grant] = await sql<{ id: string }[]>`SELECT access_id AS id FROM ai.agent_access WHERE agent_id = ${agent.id}::uuid`;
      for (const permission of ["write", "none"]) expect(await answer(setLevel(grant!.id, permission))).toBe(LEVELS);
      for (const permission of ["admin", "read"]) expect(await answer(setLevel(grant!.id, permission))).toBe("accepted");

      // A grant that is attached already cannot be exchanged for one from somewhere else either.
      const elsewhere = await addAccess(anna, "write");
      expect(await answer(sql`UPDATE ai.agent_access SET access_id = ${elsewhere}::uuid WHERE access_id = ${grant!.id}::uuid`)).toBe(
        LEVELS,
      );
      // The level of a grant at something else is not the business of agents.
      expect(await answer(setLevel(elsewhere, "none"))).toBe("accepted");
    }
  });

  test("no grant with Edit takes the place of a grant at an agent", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const team = await agents.addTeam({ grants: [{ principal: { type: "user", userId: anna }, level: "read" }] });
    const [grant] = await sql<{ id: string }[]>`SELECT access_id AS id FROM ai.agent_access WHERE agent_id = ${team.id}::uuid`;
    const elsewhere = await addAccess(ben, "write");
    const moved = sql`UPDATE auth.access SET id = gen_random_uuid() WHERE id = ${grant!.id}::uuid RETURNING 1`;
    expect(
      await answer(sql`WITH away AS (${moved}) UPDATE auth.access SET id = ${grant!.id}::uuid
        WHERE id = ${elsewhere}::uuid AND (SELECT count(*) FROM away) = 1`),
    ).toBe(LEVELS);
    expect(
      await answer(sql`WITH away AS (${moved}) INSERT INTO auth.access (id, user_id, permission)
        SELECT ${grant!.id}::uuid, ${ben}::uuid, 'write' FROM away`),
    ).toBe(LEVELS);
    // With a deleted grant its place at the agent goes too, so what stands under the id then belongs to no agent.
    await sql`WITH away AS (DELETE FROM auth.access WHERE id = ${grant!.id}::uuid RETURNING 1)
      INSERT INTO auth.access (id, user_id, permission) SELECT ${grant!.id}::uuid, ${ben}::uuid, 'write' FROM away`;
    expect(await sql`SELECT 1 FROM ai.agent_access WHERE agent_id = ${team.id}::uuid`).toHaveLength(0);
  });

  test("a personal agent that takes the id of a shared one gets none of its grants and places", async () => {
    const anna = await agents.addPerson();
    const place = { type: "mail.mailbox", id: "invoices", title: "Invoices", level: "read" } as const;
    const team = await agents.addTeam({ grants: [{ principal: { type: "user", userId: anna }, level: "read" }], places: [place] });
    const accountId = await addAccount("replaces", anna);
    await agents.addPersonal(anna);
    await sql`WITH away AS (DELETE FROM ai.agents WHERE id = ${team.id}::uuid RETURNING id)
      INSERT INTO ai.agents (id, short_id, owner_user_id, account_id, name)
      SELECT id, 'replaces', ${anna}::uuid, ${accountId}::uuid, 'Example agent' FROM away`;
    expect(await sql`SELECT short_id FROM ai.agents WHERE id = ${team.id}::uuid`.values()).toEqual([["replaces"]]);
    for (const table of ["agent_access", "agent_places"])
      expect(await sql.unsafe(`SELECT 1 FROM ai.${table} WHERE agent_id = '${team.id}'`), table).toHaveLength(0);
  });

  test("attaching a grant and changing its level at the same moment never ends with Edit", async () => {
    const team = await agents.addTeam();
    const anna = await agents.addPerson();
    for (const isolation of ["READ COMMITTED", "REPEATABLE READ"]) {
      for (const attachFirst of [true, false]) {
        const accessId = await addAccess(anna, "read");
        const one = await sql.reserve();
        const other = await sql.reserve();
        try {
          const [waiting] = await other<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          for (const db of [one, other]) {
            await db.unsafe(`BEGIN ISOLATION LEVEL ${isolation}`);
            // Under REPEATABLE READ both now see the data from before the other one.
            await db`SELECT 1 FROM ai.agent_access LIMIT 1`;
          }
          const steps = [(db: SQL) => attach(team, accessId, db), (db: SQL) => setLevel(accessId, "write", db)];
          if (!attachFirst) steps.reverse();
          await steps[0]!(one);
          const late = answer(steps[1]!(other));
          while (!(await sql`SELECT 1 FROM pg_locks WHERE pid = ${waiting!.pid} AND NOT granted`).length);
          await one`COMMIT`;
          expect(await late, `${isolation}, attached ${attachFirst ? "first" : "second"}`).toMatch(
            isolation === "READ COMMITTED" ? /^23514 An agent has only/ : /^40001 /,
          );
          await other`ROLLBACK`;
        } finally {
          one.release();
          other.release();
        }
      }
    }
    expect(
      await sql`SELECT 1 FROM ai.agent_access grants JOIN auth.access access ON access.id = grants.access_id WHERE access.permission = 'write'`,
    ).toHaveLength(0);
  });

  test("a personal agent has no grant and no place", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const personal = await agents.addPersonal(anna);
    const team = await agents.addTeam();
    for (const permission of ["read", "admin"]) expect(await answer(attach(personal, await addAccess(ben, permission)))).toBe(ONLY_SHARED);
    expect(await answer(addPlace(personal))).toBe(ONLY_SHARED);

    expect(await answer(attach(team, await addAccess(ben, "read")))).toBe("accepted");
    expect(await answer(addPlace(team))).toBe("accepted");
    // Nor does one move there from a shared agent.
    for (const table of ["agent_access", "agent_places"])
      expect(await answer(sql.unsafe(`UPDATE ai.${table} SET agent_id = '${personal.id}' WHERE agent_id = '${team.id}'`))).toBe(
        ONLY_SHARED,
      );
    for (const level of ["admin", "none", "use"]) {
      await sql`DELETE FROM ai.agent_places`;
      expect(await answer(addPlace(team, level))).toBe("23514 ai_agent_places_level_check");
    }
  });

  test("a rule has one of three levels, and nothing stands where nobody has set one", async () => {
    const personal = await agents.addPersonal(await agents.addPerson(), { rules: { "spaces.create-task": "auto" } });
    const team = await agents.addTeam();
    for (const agent of [personal, team]) {
      for (const [index, level] of ["auto", "ask", "never"].entries())
        expect(await answer(addRule(agent, level, `mail.action-${index}`))).toBe("accepted");
      for (const level of ["always", "read", ""]) expect(await answer(addRule(agent, level))).toBe("23514 ai_agent_rules_level_check");
      expect(await answer(sql`UPDATE ai.agent_rules SET level = 'always' WHERE agent_id = ${agent.id}::uuid`)).toBe(
        "23514 ai_agent_rules_level_check",
      );
      expect(await answer(addRule(agent, "ask", "mail.action-0"))).toBe("23505 agent_rules_pkey");
    }
    expect(await sql`SELECT 1 FROM ai.agent_rules WHERE agent_id = ${(await agents.addTeam()).id}::uuid`).toHaveLength(0);
  });

  test("an agent has one account that was made for exactly this agent", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const personal = await agents.addPersonal(anna);
    const team = await agents.addTeam();

    expect(await answer(addAgent("none", null, null))).toStartWith("23502 ");
    expect(await answer(addAgent("missing", null, crypto.randomUUID()))).toBe("23503 agents_account_id_fkey");
    for (const [agent, owner] of [
      [personal, anna],
      [team, null],
    ] as const)
      expect(await answer(addAgent("second", owner, agent.accountId))).toBe("23505 ai_agents_account_key");
    expect(await answer(addAgent(team.shortId, null, await addAccount("spare", null)))).toBe("23505 ai_agents_short_id_key");

    // Made for another agent, for another person, or for the other sort of agent.
    expect(await answer(addAgent("other", null, await addAccount("one", null)))).toBe(FOREIGN_ACCOUNT);
    expect(await answer(addAgent("two", anna, await addAccount("two", ben)))).toBe(FOREIGN_ACCOUNT);
    expect(await answer(addAgent("three", anna, await addAccount("three", null)))).toBe(FOREIGN_ACCOUNT);
    expect(await answer(addAgent("four", null, await addAccount("four", anna)))).toBe(FOREIGN_ACCOUNT);
    // By hand, or managed for something else.
    for (const [columns, values] of [
      ["kind", "'standalone'"],
      ["owned_by_user_id, account_access", `'${anna}', 'own'`],
      [
        "owned_by_user_id, account_access, managed_by_app, managed_for_type, managed_for_id",
        `'${anna}', 'owner', 'core', 'core.code', 'five'`,
      ],
    ]) {
      const [account] = await sql.unsafe<{ id: string }[]>(
        `INSERT INTO auth.service_accounts (name, ${columns}) VALUES ('Example', ${values}) RETURNING id`,
      );
      expect(await answer(addAgent("five", columns === "kind" ? null : anna, account!.id)), columns).toBe(FOREIGN_ACCOUNT);
    }

    // Nor does the agent get another one later, or the account another agent, owner or access.
    expect(await answer(sql`UPDATE ai.agents SET account_id = ${await addAccount("later", null)}::uuid WHERE id = ${team.id}::uuid`)).toBe(
      IDENTITY,
    );
    const change = (agent: Agent, values: string) =>
      answer(sql.unsafe(`UPDATE auth.service_accounts SET ${values} WHERE id = '${agent.accountId}'`));
    for (const agent of [personal, team]) expect(await change(agent, "managed_for_id = 'other'")).toBe(ACCOUNT_KEPT);
    expect(await change(personal, `owned_by_user_id = '${ben}'`)).toBe(ACCOUNT_KEPT);
    expect(await change(personal, "account_access = 'own', managed_by_app = NULL, managed_for_type = NULL, managed_for_id = NULL")).toBe(
      ACCOUNT_KEPT,
    );
    // Nor does another account become the one of a personal agent.
    const [byHand] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, owned_by_user_id, account_access)
      VALUES ('Example', ${anna}::uuid, 'own') RETURNING id`;
    expect(
      await answer(sql`UPDATE auth.service_accounts SET account_access = 'owner', managed_by_app = 'core', managed_for_type = 'core.agent',
        managed_for_id = 'byhand' WHERE id = ${byHand!.id}::uuid`),
    ).toBe(PERSONAL_ACCOUNT_KEPT);
    expect(await change(personal, "managed_for_type = 'core.code'")).toBe(ACCOUNT_KEPT);
    expect(await change(team, "resource_id = 'other', owned_by_id = 'other'")).toBe(ACCOUNT_KEPT);
    for (const agent of [personal, team]) expect(await change(agent, "name = 'New name', status = 'disabled'")).toBe("accepted");

    await sql`DELETE FROM auth.service_accounts WHERE managed_for_type = 'core.agent' AND account_access = 'own'
      AND id NOT IN (SELECT account_id FROM ai.agents)`;
    await sql`DELETE FROM auth.service_accounts WHERE kind = 'standalone'`;
  });

  test("no other row takes the place of the account of an agent, whatever moves away first", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const foreign = async (thing: string) => {
      const [row] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts
        (name, owned_by_user_id, account_access, managed_by_app, managed_for_type, managed_for_id)
        VALUES ('Example', ${ben}::uuid, 'owner', 'core', 'example.thing', ${thing}) RETURNING id`;
      return row!.id;
    };
    const taken = await foreign("1");
    const [personal, team] = [await agents.addPersonal(anna), await agents.addTeam()];
    for (const { accountId } of [personal, team]) {
      const away = {
        moved: sql`UPDATE auth.service_accounts SET id = gen_random_uuid() WHERE id = ${accountId}::uuid RETURNING 1`,
        deleted: sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid RETURNING 1`,
      };
      for (const [how, first] of Object.entries(away)) {
        expect(
          await answer(sql`WITH away AS (${first}) UPDATE auth.service_accounts SET id = ${accountId}::uuid
            WHERE id = ${taken}::uuid AND (SELECT count(*) FROM away) = 1`),
          `${how}, then another account`,
        ).toBe(ACCOUNT_ID_KEPT);
        // No account can be moved away, but one can be deleted and followed by another in the same statement.
        expect(
          await answer(sql`WITH away AS (${first}) INSERT INTO auth.service_accounts
              (id, name, owned_by_user_id, account_access, managed_by_app, managed_for_type, managed_for_id)
            SELECT ${accountId}::uuid, 'Example', ${ben}::uuid, 'owner', 'core', 'example.thing', '2' FROM away`),
          `${how}, then a new account`,
        ).toBe(how === "moved" ? ACCOUNT_ID_KEPT : accountId === personal.accountId ? ACCOUNT_STAYS : ACCOUNT_KEPT);
      }
      expect(await answer(sql`UPDATE auth.service_accounts SET id = gen_random_uuid() WHERE id = ${accountId}::uuid`)).toBe(
        ACCOUNT_ID_KEPT,
      );
    }
  });

  test("creating an agent and changing its account at the same moment never ends with a foreign account", async () => {
    for (const isolation of ["READ COMMITTED", "REPEATABLE READ"]) {
      // An older view adds no agent, so there the change of the account is the first one.
      for (const agentFirst of isolation === "READ COMMITTED" ? [true, false] : [false]) {
        const shortId = `race-${isolation === "READ COMMITTED" ? 1 : 2}-${agentFirst}`;
        const accountId = await addAccount(shortId, null);
        const one = await sql.reserve();
        const other = await sql.reserve();
        try {
          const [waiting] = await other<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          for (const db of [one, other]) {
            await db.unsafe(`BEGIN ISOLATION LEVEL ${isolation}`);
            await db`SELECT 1 FROM ai.agents LIMIT 1`;
          }
          const steps = [
            (db: SQL) => db`INSERT INTO ai.agents (short_id, account_id, name) VALUES (${shortId}, ${accountId}::uuid, 'Example agent')`,
            (db: SQL) => db`UPDATE auth.service_accounts SET managed_for_id = 'other' WHERE id = ${accountId}::uuid`,
          ];
          if (!agentFirst) steps.reverse();
          await steps[0]!(one);
          const late = answer(steps[1]!(other));
          while (!(await sql`SELECT 1 FROM pg_locks WHERE pid = ${waiting!.pid} AND NOT granted`).length);
          await one`COMMIT`;
          expect(await late, `${isolation}, agent ${agentFirst ? "first" : "second"}`).toMatch(
            isolation === "REPEATABLE READ"
              ? /^40001 /
              : agentFirst
                ? /^23514 The account of an agent keeps/
                : /^23514 The account of an agent must/,
          );
          await other`ROLLBACK`;
        } finally {
          one.release();
          other.release();
        }
        await sql`DELETE FROM ai.agents WHERE short_id = ${shortId}`;
        await sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
      }
    }
  });

  test("the table of kinds in the code says what the database accepts", async () => {
    const anna = await agents.addPerson();
    const added: Record<AgentKind, () => Promise<Agent>> = {
      // A later one, which is not the default yet.
      personal: async () => {
        await agents.addPersonal(anna);
        return agents.addPersonal(anna);
      },
      team: () => agents.addTeam(),
      private_chats: () => agents.addPrivateChats(),
    };
    for (const kind of Object.keys(AGENT_KINDS) as AgentKind[]) {
      const agent = await added[kind]();
      const facts = AGENT_KINDS[kind];
      const accepts = async (statement: Statement) => (await answer(statement)) === "accepted";
      expect({ owned: agent.ownerUserId !== null, privateChats: agent.privateChats }).toEqual({
        owned: facts.owned,
        privateChats: facts.privateChats,
      });
      expect(await accepts(attach(agent, await addAccess(anna, "read"))), `${kind} grant`).toBe(facts.shareable);
      expect(await accepts(addPlace(agent)), `${kind} place`).toBe(facts.shareable);
      const chosen = await together(
        (tx) => tx`UPDATE ai.agents SET is_default = false WHERE owner_user_id = ${agent.ownerUserId}::uuid`,
        (tx) => makeDefault(agent, tx),
      );
      expect(chosen === "accepted", `${kind} default`).toBe(facts.canBeDefault);
      const [account] = await sql<
        { access: string }[]
      >`SELECT account_access AS access FROM auth.service_accounts WHERE id = ${agent.accountId}::uuid`;
      expect(account!.access).toBe(facts.accountAccess);
    }
  });

  const statusOf = async ({ accountId }: Agent) => {
    const [account] = await sql<{ status: string }[]>`SELECT status FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
    return account?.status ?? "gone";
  };
  const deleteAccount = ({ accountId }: Agent) => sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
  const enable = ({ accountId }: Agent, db: SQL = sql) =>
    db`UPDATE auth.service_accounts SET status = 'active' WHERE id = ${accountId}::uuid`;

  test("the account of a shared agent ends with it, that of a personal one is disabled and stays, and neither goes before", async () => {
    const anna = await agents.addPerson();
    await agents.addPersonal(anna);
    const [personal, team] = [await agents.addPersonal(anna), await agents.addTeam()];
    for (const agent of [personal, team]) expect(await answer(deleteAccount(agent))).toBe("23503 agents_account_id_fkey");
    // An administrator can stop the account of an agent and start it again as long as the agent exists.
    await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${personal.accountId}::uuid`;
    expect(await answer(enable(personal))).toBe("accepted");

    for (const agent of [personal, team]) await deleteAgent(agent);
    expect([await statusOf(personal), await statusOf(team)]).toEqual(["disabled", "gone"]);
    expect(await answer(deleteAccount(personal))).toBe(ACCOUNT_STAYS);
    expect(await answer(enable(personal))).toBe(ACCOUNT_ENDED);
    // It still says for whom and for what it was made, and changes neither.
    for (const change of ["managed_for_id = 'other'", "managed_for_type = 'core.code'", `owned_by_user_id = '${await agents.addPerson()}'`])
      expect(await answer(sql.unsafe(`UPDATE auth.service_accounts SET ${change} WHERE id = '${personal.accountId}'`)), change).toBe(
        PERSONAL_ACCOUNT_KEPT,
      );
    expect(await answer(sql`UPDATE auth.service_accounts SET name = 'New name' WHERE id = ${personal.accountId}::uuid`)).toBe("accepted");
    expect(await statusOf(personal)).toBe("disabled");
  });

  test("the id of a personal agent is never given twice, also not after the agent is gone", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    for (const person of [anna, ben]) await agents.addPersonal(person);
    const gone = await agents.addPersonal(anna);
    const { shortId, accountId } = gone;
    expect(await answer({ execute: () => addAccount(shortId, ben) })).toBe("23505 uniq_service_accounts_agent");
    await deleteAgent(gone);
    // For the same person, for somebody else, for a shared agent, or with the account that was left behind.
    expect(await answer({ execute: () => addAccount(shortId, anna) })).toStartWith("23505 uniq_service_accounts_");
    for (const owner of [ben, null])
      expect(await answer({ execute: () => addAccount(shortId, owner) })).toBe("23505 uniq_service_accounts_agent");
    expect(await answer(addAgent(shortId, anna, accountId))).toBe(FOREIGN_ACCOUNT);

    const again = await agents.addPersonal(anna);
    expect(
      await answer(sql`WITH away AS (DELETE FROM ai.agents WHERE id = ${again.id}::uuid RETURNING *)
        INSERT INTO ai.agents (short_id, owner_user_id, account_id, name) SELECT short_id, owner_user_id, account_id, name FROM away`),
    ).toBe(FOREIGN_ACCOUNT);
  });

  test("the account of a personal agent gets no grant and no key, and no group has it, also after the agent is gone", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    await agents.addPersonal(anna);
    const [kept, gone, team] = [await agents.addPersonal(anna), await agents.addPersonal(anna), await agents.addTeam()];
    await deleteAgent(gone);
    const [group] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups (cn, name, provider) VALUES ('example', 'example', 'local') RETURNING id`;
    const places = {
      member: (accountId: string) =>
        sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${accountId}::uuid, ${group!.id}::uuid)`,
      manager: (accountId: string) =>
        sql`INSERT INTO auth.group_manager_service_accounts (service_account_id, group_id) VALUES (${accountId}::uuid, ${group!.id}::uuid)`,
      grant: (accountId: string) => sql`INSERT INTO auth.access (service_account_id, permission) VALUES (${accountId}::uuid, 'read')`,
    };
    try {
      const { data: free } = (await serviceAccounts.createStandalone({ name: "Example" })) as { data: { id: string } };
      for (const [place, add] of Object.entries(places)) expect(await answer(add(free.id)), place).toBe("accepted");
      for (const { accountId } of [kept, gone]) {
        for (const [place, add] of Object.entries(places)) expect(await answer(add(accountId)), place).toBe(NOTHING_SHARED);
        for (const permission of ["none", "write"])
          expect(
            await answer(sql`INSERT INTO auth.access (service_account_id, permission) VALUES (${accountId}::uuid, ${permission})`),
          ).toBe(NOTHING_SHARED);
        expect(
          await answer(sql`INSERT INTO auth.access (service_account_id, permission) VALUES (${accountId}::uuid, 'admin')`),
        ).toStartWith("23514 ");
        // Nor does it take the place of an account that has one.
        for (const table of ["access", "service_account_groups", "group_manager_service_accounts"])
          expect(
            await answer(
              sql.unsafe(`UPDATE auth.${table} SET service_account_id = '${accountId}' WHERE service_account_id = '${free.id}'`),
            ),
            table,
          ).toBe(NOTHING_SHARED);
        expect(
          await answer(sql`INSERT INTO auth.service_account_credentials (service_account_id, name, kind, token_prefix, secret_hash)
            VALUES (${accountId}::uuid, 'Example', 'api_token', ${accountId.slice(0, 24)}, 'hash')`),
        ).toBe("23514 An app manages this account, so it cannot hold credentials");
        // The function refuses it at every level. Only the person of the agent hears why, and only as long as the account is active.
        const principal = { type: "service_account", serviceAccountId: accountId } as const;
        const askedBy = (userId: string) =>
          ({ requestedBy: { type: "user", userId }, resourceAccess: { own: [], inherited: null } }) as const;
        const notAvailable = { ok: false, error: { code: "ACCOUNT_NOT_AVAILABLE", status: 403 } };
        for (const permission of ["read", "write", "admin"] as const) {
          expect(await createAccess({ principal, permission })).toMatchObject(notAvailable);
          expect(await createAccess({ principal, permission, ...askedBy(ben) })).toMatchObject(notAvailable);
          expect(await createAccess({ principal, permission, ...askedBy(anna) })).toMatchObject(
            accountId === gone.accountId ? notAvailable : { ok: false, error: { code: "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON", status: 403 } },
          );
        }
      }
      // Nor does a shared agent take it.
      await expect(
        agents.addTeam({ grants: [{ principal: { type: "service_account", serviceAccountId: kept.accountId }, level: "read" }] }),
      ).rejects.toThrow("This service account cannot be added here.");
      // A shared agent has rights of its own, so all three are open to it.
      for (const [place, add] of Object.entries(places)) expect(await answer(add(team.accountId)), place).toBe("accepted");
      await serviceAccounts.delete({ id: free.id });
    } finally {
      await sql`DELETE FROM auth.groups WHERE id = ${group!.id}::uuid`;
    }
  });

  test("an account that is enabled while its agent is deleted ends disabled, whoever comes first", async () => {
    const anna = await agents.addPerson();
    await agents.addPersonal(anna);
    const stopped = async () => {
      const agent = await agents.addPersonal(anna);
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${agent.accountId}::uuid`;
      return agent;
    };
    for (const isolation of ["READ COMMITTED", "REPEATABLE READ"]) {
      // With an older view of the data nobody enables such an account, so there only the deletion can come first.
      for (const deleteFirst of isolation === "READ COMMITTED" ? [true, false] : [true]) {
        const agent = await stopped();
        const one = await sql.reserve();
        const other = await sql.reserve();
        const label = `${isolation}, ${deleteFirst ? "deleted" : "enabled"} first`;
        try {
          const [waiting] = await other<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          for (const db of [one, other]) {
            await db.unsafe(`BEGIN ISOLATION LEVEL ${isolation}`);
            await db`SELECT 1 FROM ai.agents LIMIT 1`;
          }
          const steps = [(db: SQL) => deleteAgent(agent, db), (db: SQL) => enable(agent, db)];
          if (!deleteFirst) steps.reverse();
          await steps[0]!(one);
          const late = answer(steps[1]!(other));
          while (!(await sql`SELECT 1 FROM pg_locks WHERE pid = ${waiting!.pid} AND NOT granted`).length);
          await one`COMMIT`;
          const said = await late;
          if (isolation === "REPEATABLE READ") expect(said, label).toStartWith("40001 ");
          else expect(said, label).toBe(deleteFirst ? ACCOUNT_ENDED : "accepted");
          await other.unsafe(said === "accepted" ? "COMMIT" : "ROLLBACK");
        } finally {
          one.release();
          other.release();
        }
        expect(await sql`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid`, label).toHaveLength(0);
        expect(await statusOf(agent), label).toBe("disabled");
      }
    }
    const agent = await stopped();
    const enabling = sql.begin("ISOLATION LEVEL REPEATABLE READ", async (db) => {
      await enable(agent, db);
    });
    await expect(enabling).rejects.toMatchObject({ errno: "25000" });
    expect(await statusOf(agent)).toBe("disabled");
  });

  test("a deleted person takes the personal agents and their accounts along, and a shared agent stays", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const principal = { type: "user", userId: anna } as const;
    const gustav = await agents.addPersonal(anna, { rules: { "mail.send": "ask" } });
    const second = await agents.addPersonal(anna);
    const deleted = await agents.addPersonal(anna);
    await deleteAgent(deleted);
    expect(await statusOf(deleted)).toBe("disabled");
    const ofBen = await agents.addPersonal(ben);
    const place = { type: "mail.mailbox", id: "invoices", title: "Invoices", level: "read" } as const;
    const team = await agents.addTeam({ grants: [{ principal, level: "admin" }], rules: { "mail.send": "never" }, places: [place] });
    await sql`UPDATE ai.agent_rules SET set_by = ${anna}::uuid`;
    await sql`UPDATE ai.agent_places SET added_by = ${anna}::uuid`;

    expect(await sql`DELETE FROM auth.users WHERE id = ${anna}::uuid RETURNING id`).toHaveLength(1);
    const left = await sql<{ id: string }[]>`SELECT id FROM ai.agents`;
    expect(left.map((agent) => agent.id).sort()).toEqual([ofBen.id, team.id].sort());
    expect(await accountsLeft([gustav, second, deleted, ofBen, team].map((agent) => agent.accountId))).toEqual(
      [ofBen.accountId, team.accountId].sort(),
    );
    // Only the grant of the person is gone. What the person set for the team stays without the name.
    expect(await sql`SELECT 1 FROM ai.agent_access`).toHaveLength(0);
    expect(await sql`SELECT agent_id, level, set_by FROM ai.agent_rules`.values()).toEqual([[team.id, "never", null]]);
    expect(await sql`SELECT agent_id, title, added_by FROM ai.agent_places`.values()).toEqual([[team.id, "Invoices", null]]);
  });

  test("a stored place gives the account of a team agent no access, and a grant at the object does", async () => {
    const team = await agents.addTeam();
    // A skill is an object with grants that stand in the database of the platform.
    const [skill] = await sql<{ id: string; short_id: string }[]>`INSERT INTO ai.skills (short_id, name, description, instructions)
      VALUES ('Agent1', 'example-skill', 'Example', 'Example') RETURNING id, short_id`;
    const share = async (principal: Parameters<typeof createAccess>[0]["principal"]) => {
      const access = await createAccess({ principal, permission: "write" });
      if (!access.ok) throw new Error(access.error.message);
      await sql`INSERT INTO ai.skill_access (skill_id, access_id, short_id) VALUES (${skill!.id}::uuid, ${access.data.id}::uuid, ${access.data.id.slice(0, 8)})`;
    };
    const level = async () => {
      const grants = await sql<{ id: string }[]>`SELECT access_id AS id FROM ai.skill_access WHERE skill_id = ${skill!.id}::uuid`;
      return getEffectivePermission({
        accessIds: grants.map((grant) => grant.id),
        subject: { type: "service_account", serviceAccountId: team.accountId },
      });
    };
    await share({ type: "user", userId: await agents.addPerson() });
    expect(await level()).toBe("none");
    await sql`INSERT INTO ai.agent_places (agent_id, type, id, title, level)
      VALUES (${team.id}::uuid, 'core.ai.skill', ${skill!.short_id}, 'Example', 'write')`;
    expect(await level()).toBe("none");
    await share({ type: "service_account", serviceAccountId: team.accountId });
    expect(await level()).toBe("write");
    // The place is a reminder in the other direction as well.
    await sql`DELETE FROM ai.agent_places WHERE agent_id = ${team.id}::uuid`;
    expect(await level()).toBe("write");
    await sql`DELETE FROM ai.skills WHERE id = ${skill!.id}::uuid`;
  });

  test("the account of a team agent is stopped as every managed account is: no key and no Manage", async () => {
    const { accountId } = await agents.addTeam();
    expect(
      await answer(sql`INSERT INTO auth.service_account_credentials (service_account_id, name, kind, token_prefix, secret_hash)
        VALUES (${accountId}::uuid, 'Example', 'api_token', ${accountId.slice(0, 24)}, 'hash')`),
    ).toBe("23514 An app manages this account, so it cannot hold credentials");
    expect(await answer(sql`INSERT INTO auth.access (service_account_id, permission) VALUES (${accountId}::uuid, 'admin')`)).toStartWith(
      "23514 ",
    );
  });

  test("a second start changes nothing, and the prepared agents leave nothing behind", async () => {
    const objects = () =>
      sql`
      SELECT 'trigger' AS sort, oid::text, xmin::text FROM pg_trigger WHERE tgfoid IN (
        SELECT oid FROM pg_proc WHERE pronamespace = 'ai'::regnamespace AND proname LIKE '%agent%')
      UNION ALL SELECT 'relation', oid::text, relfilenode::text FROM pg_class WHERE relnamespace = 'ai'::regnamespace AND relname LIKE '%agent%'
      UNION ALL SELECT 'constraint', oid::text, xmin::text FROM pg_constraint WHERE conrelid IN (
        SELECT oid FROM pg_class WHERE relnamespace = 'ai'::regnamespace AND relname LIKE 'agent%') ORDER BY 1, 2`.values();
    const before = await objects();
    expect(before.length).toBeGreaterThan(20);
    await migrateCloudAgents();
    expect(await objects()).toEqual(before);

    const count = async () => {
      const [row] = await sql`SELECT (SELECT count(*)::int FROM auth.users) AS people, (SELECT count(*)::int FROM auth.access) AS grants,
        (SELECT count(*)::int FROM auth.service_accounts) AS accounts, (SELECT count(*)::int FROM ai.agents) AS agents`;
      return { ...row };
    };
    const empty = await count();
    const mine = prepareAgents();
    const anna = await mine.addPerson();
    const grants = [{ principal: { type: "user", userId: anna }, level: "read" }] as const;
    await mine.addPersonal(anna);
    await mine.addTeam({ grants: [...grants] });
    await mine.addPrivateChats({ grants: [...grants] });
    expect(await count()).toMatchObject({ agents: Number(empty.agents) + 3, accounts: Number(empty.accounts) + 3 });
    await mine.cleanUp();
    expect(await count()).toEqual(empty);
  });
});
