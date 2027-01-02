import { afterAll, beforeAll, expect, test } from "bun:test";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import type { Principal } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import { type AgentLevel, agentAccess, managesAgentSql } from "./agent-access";
import { prepareAgents } from "./agents.test-fixture";
import { addChat, asAccount, inEveryWay, WAYS } from "./chat-access.test-fixture";
import { AGENT_KINDS, type AgentKind } from "./kinds";

const PEOPLE = ["owner", "use", "use by group", "manage", "manage by group", "stranger"] as const;
const ACCOUNTS = ["account with use", "account with use by group", "account with manage by group", "strange account"] as const;
type Asker = (typeof PEOPLE)[number] | (typeof ACCOUNTS)[number];

/**
 * What everybody gets at an agent of each kind. Where the table says "manage", only a person who does it themselves manages
 * the agent, and everything else has "use". Whoever is not named gets nothing.
 */
const TABLE: Record<AgentKind, Partial<Record<Asker, AgentLevel>>> = {
  personal: { owner: "manage" },
  team: {
    use: "use",
    "use by group": "use",
    manage: "manage",
    "manage by group": "manage",
    "account with use": "use",
    "account with use by group": "use",
    // No person sits there, so the group gives it as much as it gives to a program of its people.
    "account with manage by group": "manage",
  },
  private_chats: { use: "use", "use by group": "use", manage: "manage", "manage by group": "manage" },
};

databaseSuite()("what somebody may do with an agent", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  const people = {} as Record<(typeof PEOPLE)[number], string>;
  const accounts = {} as Record<(typeof ACCOUNTS)[number], string>;
  const shown = {} as Record<AgentKind, string>;
  const requests = new Map<string, RequestAuthority>();

  const addGroups = async () => {
    const add = async () => {
      const name = `example-${crypto.randomUUID()}`;
      const [row] = await sql<
        { id: string }[]
      >`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`;
      return row!.id;
    };
    const [outer, inner] = [await add(), await add()];
    await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${outer}::uuid, ${inner}::uuid)`;
    return { outer, inner };
  };

  beforeAll(async () => {
    database = await useMigratedDatabase("agent_access");
    for (const person of PEOPLE) {
      people[person] = await agents.addPerson(`Example ${person}`);
      const own = await agents.addPersonal(people[person]);
      if (person === "owner") shown.personal = own.id;
      for (const [way, authority] of Object.entries(await inEveryWay(people[person], own.accountId)))
        requests.set(`${person} / ${way}`, authority);
    }
    for (const account of ACCOUNTS) {
      const [row] = await sql<
        { id: string }[]
      >`INSERT INTO auth.service_accounts (name, kind) VALUES (${`Example ${account}`}, 'standalone') RETURNING id`;
      accounts[account] = row!.id;
      requests.set(account, await asAccount(row!.id));
    }
    const [using, managing] = [await addGroups(), await addGroups()];
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${people["use by group"]}::uuid, ${using.inner}::uuid),
      (${people["manage by group"]}::uuid, ${managing.inner}::uuid)`;
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES
      (${accounts["account with use by group"]}::uuid, ${using.inner}::uuid),
      (${accounts["account with manage by group"]}::uuid, ${managing.inner}::uuid)`;
    const grants: { principal: Principal; level: "read" | "admin" }[] = [
      { principal: { type: "user", userId: people.use }, level: "read" },
      { principal: { type: "group", groupId: using.outer }, level: "read" },
      { principal: { type: "user", userId: people.manage }, level: "admin" },
      { principal: { type: "group", groupId: managing.outer }, level: "admin" },
    ];
    const program = { type: "service_account", serviceAccountId: accounts["account with use"] } as const;
    shown.team = (await agents.addTeam({ grants: [...grants, { principal: program, level: "read" }] })).id;
    shown.private_chats = (await agents.addPrivateChats({ grants })).id;
  }, 60_000);
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database?.drop();
  }, 60_000);

  /** What each agent answers. The list of the agents that somebody manages never says anything else than the agents one by one. */
  const answers = async (authority: RequestAuthority | null) => {
    const found: Record<string, { level: AgentLevel; reason: string | null }> = {};
    for (const [kind, id] of Object.entries(shown)) found[kind] = await agentAccess(authority, id);
    const managed = await sql<{ id: string }[]>`SELECT agent.id FROM ai.agents agent WHERE ${managesAgentSql(authority)}`;
    const inList = new Set(managed.map(({ id }) => id));
    for (const [kind, id] of Object.entries(shown)) expect(inList.has(id), kind).toBe(found[kind]!.level === "manage");
    return found;
  };
  const expected = (asker: Asker, inPerson: boolean) =>
    Object.fromEntries(
      Object.entries(TABLE).map(([kind, row]) => {
        const level = row[asker] ?? "none";
        return [kind, level === "manage" && !inPerson ? { level: "use", reason: "only_in_person" } : { level, reason: null }];
      }),
    );

  test("the table has a row for every kind of agent", () => {
    expect(Object.keys(TABLE).sort()).toEqual(Object.keys(AGENT_KINDS).sort());
    expect(Object.keys(shown).sort()).toEqual(Object.keys(AGENT_KINDS).sort());
  });
  for (const person of PEOPLE)
    for (const [way, { inPerson }] of Object.entries(WAYS))
      test(`${person}, ${way}`, async () => {
        expect(await answers(requests.get(`${person} / ${way}`)!)).toEqual(expected(person, inPerson));
      });
  for (const account of ACCOUNTS)
    test(account, async () => {
      expect(await answers(requests.get(account)!)).toEqual(expected(account, false));
    });

  test("nobody, an unknown agent and a person who is locked get nothing", async () => {
    const nothing = { level: "none", reason: null };
    expect(await answers(null)).toEqual({ personal: nothing, team: nothing, private_chats: nothing });
    const manager = requests.get("manage / browser")!;
    expect(await agentAccess(manager, crypto.randomUUID())).toEqual({ level: "none", reason: null });
    // A chat is not an agent.
    expect(await agentAccess(manager, await addChat({ agentId: shown.team }))).toEqual({ level: "none", reason: null });
    for (const change of ["status = 'locked'", "account_expires = now() - interval '1 day'"]) {
      await sql.unsafe(`UPDATE auth.users SET ${change} WHERE id = '${people.manage}'`);
      expect((await answers(manager)).team).toEqual({ level: "none", reason: null });
      await sql`UPDATE auth.users SET status = 'active', account_expires = NULL WHERE id = ${people.manage}::uuid`;
    }
    expect((await answers(manager)).team).toEqual({ level: "manage", reason: null });
  });

  test("all signed-in people use an agent, and no service account does through that entry", async () => {
    const everyone = [{ principal: { type: "authenticated" } as const, level: "read" as const }];
    for (const agent of [await agents.addTeam({ grants: everyone }), await agents.addPrivateChats({ grants: everyone })]) {
      expect(await agentAccess(requests.get("stranger / browser")!, agent.id)).toEqual({ level: "use", reason: null });
      expect(await agentAccess(requests.get("stranger / API key")!, agent.id)).toEqual({ level: "use", reason: null });
      expect(await agentAccess(requests.get("strange account")!, agent.id)).toEqual({ level: "none", reason: null });
    }
  });
});
