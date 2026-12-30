import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { SQL } from "bun";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { createAccess, getEffectivePermission } from "../../server/services/access";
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
const FOREIGN_ACCOUNT = "23514 The account of an agent must be made for exactly this agent";
const ACCOUNT_KEPT = "23514 The account of an agent keeps its owner, its access and its agent";
const ACCOUNT_ID_KEPT = "23514 The ID of a service account never changes. Create a new account instead.";
const ONLY_SHARED = "23514 Only a shared agent can have grants and places";
const LEVELS = "23514 An agent has only the levels Use (read) and Manage (admin)";
const ONE_DEFAULT = "23505 uniq_ai_agents_default";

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

  test("a person has one default agent at most, and only a personal agent can be one", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const first = await agents.addPersonal(anna, { isDefault: true });
    const second = await agents.addPersonal(anna);
    const makeDefault = (agent: Agent) => answer(sql`UPDATE ai.agents SET is_default = true WHERE id = ${agent.id}::uuid`);

    expect(await makeDefault(second)).toBe(ONE_DEFAULT);
    await expect(agents.addPersonal(anna, { isDefault: true })).rejects.toMatchObject({ constraint: "uniq_ai_agents_default" });
    // Somebody else has a default of their own, and Anna can change hers.
    await agents.addPersonal(ben, { isDefault: true });
    await sql`UPDATE ai.agents SET is_default = false WHERE id = ${first.id}::uuid`;
    expect(await makeDefault(second)).toBe("accepted");

    for (const shared of [await agents.addTeam(), await agents.addPrivateChats()])
      expect(await makeDefault(shared)).toBe("23514 ai_agents_default_check");
  });

  test("two transactions that choose another default at the same moment leave exactly one", async () => {
    const anna = await agents.addPerson();
    const [first, second] = [await agents.addPersonal(anna), await agents.addPersonal(anna)];
    const one = await sql.reserve();
    const other = await sql.reserve();
    try {
      const makeDefault = (db: SQL, agent: Agent) => db`UPDATE ai.agents SET is_default = true WHERE id = ${agent.id}::uuid`;
      const [waiting] = await other<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await one`BEGIN`;
      await other`BEGIN`;
      await makeDefault(one, first);
      const late = answer(makeDefault(other, second));
      // The second one stands at the lock of the first before that one ends.
      while (!(await sql`SELECT 1 FROM pg_locks WHERE pid = ${waiting!.pid} AND NOT granted`).length);
      await one`COMMIT`;
      expect(await late).toBe(ONE_DEFAULT);
      await other`ROLLBACK`;
    } finally {
      one.release();
      other.release();
    }
    expect(await sql`SELECT id FROM ai.agents WHERE owner_user_id = ${anna}::uuid AND is_default`.values()).toEqual([[first.id]]);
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
    expect(await change(personal, "managed_for_type = 'core.code'")).toBe(ACCOUNT_KEPT);
    expect(await change(team, "resource_id = 'other', owned_by_id = 'other'")).toBe(ACCOUNT_KEPT);
    for (const agent of [personal, team]) expect(await change(agent, "name = 'New name', status = 'disabled'")).toBe("accepted");

    await sql`DELETE FROM auth.service_accounts WHERE managed_for_type = 'core.agent' AND id NOT IN (SELECT account_id FROM ai.agents)`;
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
    for (const { accountId } of [await agents.addPersonal(anna), await agents.addTeam()]) {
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
        ).toBe(how === "moved" ? ACCOUNT_ID_KEPT : ACCOUNT_KEPT);
      }
      expect(await answer(sql`UPDATE auth.service_accounts SET id = gen_random_uuid() WHERE id = ${accountId}::uuid`)).toBe(
        ACCOUNT_ID_KEPT,
      );
    }
  });

  test("creating an agent and changing its account at the same moment never ends with a foreign account", async () => {
    for (const isolation of ["READ COMMITTED", "REPEATABLE READ"]) {
      for (const agentFirst of [true, false]) {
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
      personal: () => agents.addPersonal(anna),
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
      expect(await accepts(sql`UPDATE ai.agents SET is_default = true WHERE id = ${agent.id}::uuid`), `${kind} default`).toBe(
        facts.canBeDefault,
      );
      const [account] = await sql<
        { access: string }[]
      >`SELECT account_access AS access FROM auth.service_accounts WHERE id = ${agent.accountId}::uuid`;
      expect(account!.access).toBe(facts.accountAccess);
    }
  });

  test("an account ends with its agent, and cannot be deleted before", async () => {
    const personal = await agents.addPersonal(await agents.addPerson());
    const team = await agents.addTeam();
    const both = [personal.accountId, team.accountId].sort();
    for (const { accountId } of [personal, team])
      expect(await answer(sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`)).toBe("23503 agents_account_id_fkey");
    expect(await accountsLeft(both)).toEqual(both);
    for (const { id } of [personal, team]) await sql`DELETE FROM ai.agents WHERE id = ${id}::uuid`;
    expect(await accountsLeft(both)).toEqual([]);
  });

  test("a deleted person takes the personal agents and their accounts along, and a shared agent stays", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const principal = { type: "user", userId: anna } as const;
    const gustav = await agents.addPersonal(anna, { isDefault: true, rules: { "mail.send": "ask" } });
    const second = await agents.addPersonal(anna);
    const ofBen = await agents.addPersonal(ben);
    const place = { type: "mail.mailbox", id: "invoices", title: "Invoices", level: "read" } as const;
    const team = await agents.addTeam({ grants: [{ principal, level: "admin" }], rules: { "mail.send": "never" }, places: [place] });
    await sql`UPDATE ai.agent_rules SET set_by = ${anna}::uuid`;
    await sql`UPDATE ai.agent_places SET added_by = ${anna}::uuid`;

    expect(await sql`DELETE FROM auth.users WHERE id = ${anna}::uuid RETURNING id`).toHaveLength(1);
    const left = await sql<{ id: string }[]>`SELECT id FROM ai.agents`;
    expect(left.map((agent) => agent.id).sort()).toEqual([ofBen.id, team.id].sort());
    expect(await accountsLeft([gustav, second, ofBen, team].map((agent) => agent.accountId))).toEqual(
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
    const team = await agents.addTeam();
    const personal = await agents.addPersonal(await agents.addPerson());
    for (const { accountId } of [team, personal]) {
      expect(
        await answer(sql`INSERT INTO auth.service_account_credentials (service_account_id, name, kind, token_prefix, secret_hash)
          VALUES (${accountId}::uuid, 'Example', 'api_token', ${accountId.slice(0, 24)}, 'hash')`),
      ).toBe("23514 An app manages this account, so it cannot hold credentials");
      expect(await answer(sql`INSERT INTO auth.access (service_account_id, permission) VALUES (${accountId}::uuid, 'admin')`)).toStartWith(
        "23514 ",
      );
    }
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
    await mine.addPersonal(anna, { isDefault: true });
    await mine.addTeam({ grants: [...grants] });
    await mine.addPrivateChats({ grants: [...grants] });
    expect(await count()).toMatchObject({ agents: Number(empty.agents) + 3, accounts: Number(empty.accounts) + 3 });
    await mine.cleanUp();
    expect(await count()).toEqual(empty);
  });
});
