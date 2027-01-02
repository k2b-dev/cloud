import { afterAll, beforeAll, expect, test } from "bun:test";
import { measureSingleConnectionSql } from "../../../../../scripts/fixtures/single-connection-sql";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { type RobotAvatar, robotAvatarFromSeed } from "../../contracts/avatar";
import type { Principal } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import { agentAccess } from "./agent-access";
import { listAgents, listedAgentsSql } from "./agent-list";
import { addChat, asAccount, inBrowser, inEveryWay, WAYS, type Way } from "./chat-access.test-fixture";
import type { Agent } from "./contracts";
import { prepareJobs } from "./jobs.test-fixture";
import { AGENT_KINDS, type AgentKind } from "./kinds";

const factsOf = (kind: AgentKind) => {
  const { owned, privateChats, threads } = AGENT_KINDS[kind];
  return { owned, privateChats, threads };
};
const ROBOT: RobotAvatar = {
  v: 1,
  kind: "robot",
  head: "tv",
  antenna: "dish",
  eyes: "happy",
  mouth: "smile",
  body: "buttons",
  color: "coral",
  bg: "mint",
};

databaseSuite()("the list of agents", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const jobs = prepareJobs();
  const { agents } = jobs;
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_list");
  }, 60_000);
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database?.drop();
  }, 60_000);

  const addGroup = async (members: string[] = []): Promise<string> => {
    const name = `example-${crypto.randomUUID()}`;
    const [group] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`;
    for (const member of members)
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${member}::uuid, ${group!.id}::uuid)`;
    return group!.id;
  };
  const putInto = (parent: string, child: string) =>
    sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parent}::uuid, ${child}::uuid)`;
  const to = (principal: Principal) => ({ grants: [{ principal, level: "read" as const }] });
  const names = async (authority: RequestAuthority | null, locale = "en") =>
    (await listAgents(authority, { locale })).map(({ name }) => name);

  test("the own agents come first, the default one on top, then the shared ones, each part by name", async () => {
    const [anna, ben] = [await agents.addPerson("Anna"), await agents.addPerson("Ben")];
    const own = [
      await agents.addPersonal(anna, { name: "Yellow" }),
      await agents.addPersonal(anna, { name: "Notes 10" }),
      await agents.addPersonal(anna, { name: "Notes 2" }),
    ];
    await agents.addPersonal(ben, { name: "Agent of Ben" });
    const shared = [
      await agents.addTeam({ name: "Zoo", ...to({ type: "user", userId: anna }) }),
      await agents.addPrivateChats({ name: "Ärger", ...to({ type: "user", userId: anna }) }),
      await agents.addTeam({ name: "Invoices", ...to({ type: "user", userId: anna }) }),
    ];
    await agents.addTeam({ name: "Not for Anna", ...to({ type: "user", userId: ben }) });

    const list = await listAgents(await inBrowser(anna), { locale: "de" });
    expect(list.map(({ name, kind, isDefault }) => ({ name, kind, isDefault }))).toEqual([
      { name: "Yellow", kind: "personal", isDefault: true },
      { name: "Notes 2", kind: "personal", isDefault: false },
      { name: "Notes 10", kind: "personal", isDefault: false },
      { name: "Ärger", kind: "private_chats", isDefault: false },
      { name: "Invoices", kind: "team", isDefault: false },
      { name: "Zoo", kind: "team", isDefault: false },
    ]);
    for (const { kind, owned, privateChats, threads } of list) expect({ owned, privateChats, threads }).toMatchObject(factsOf(kind));
    expect(list.map(({ id }) => id).sort()).toEqual([...own, ...shared].map(({ shortId }) => shortId).sort());
    // The language of the person decides about the order.
    expect(await names(await inBrowser(anna), "sv")).toEqual(["Yellow", "Notes 2", "Notes 10", "Invoices", "Zoo", "Ärger"]);
    // The answer has the public id only.
    for (const { id, accountId, ownerUserId } of [...own, ...shared])
      for (const secret of [id, accountId, ownerUserId]) if (secret) expect(JSON.stringify(list)).not.toContain(secret);
  });

  test("a person, a group, a nested group and everybody who is signed in find an agent, and nobody else", async () => {
    const clara = await agents.addPerson("Clara");
    const [outer, inner] = [await addGroup(), await addGroup([clara])];
    await putInto(outer, inner);
    const reached: [string, Principal][] = [
      ["as a person", { type: "user", userId: clara }],
      ["through a group", { type: "group", groupId: inner }],
      ["through a nested group", { type: "group", groupId: outer }],
      ["signed in", { type: "authenticated" }],
    ];
    const made: Agent[] = [];
    for (const [name, principal] of reached) {
      made.push(await agents.addTeam({ name: `Team ${name}`, ...to(principal) }));
      made.push(await agents.addPrivateChats({ name: `Private ${name}`, ...to(principal) }));
    }
    const expected = reached.flatMap(([name]) => [`Team ${name}`, `Private ${name}`]).sort();
    expect((await names(await inBrowser(clara))).sort()).toEqual(expected);

    const david = await agents.addPerson("David");
    expect((await names(await inBrowser(david))).sort()).toEqual(["Private signed in", "Team signed in"]);
    expect(await names(null)).toEqual([]);

    // A lost access: the group leaves the outer one, and the person leaves the group.
    await sql`DELETE FROM auth.group_groups_v2 WHERE child_group_id = ${inner}::uuid`;
    expect((await names(await inBrowser(clara))).sort()).toEqual(expected.filter((name) => !name.includes("nested")));
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${clara}::uuid`;
    expect((await names(await inBrowser(clara))).sort()).toEqual(expected.filter((name) => !name.includes("group")));
    await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM ai.agent_access WHERE agent_id IN ${sql(made.map(({ id }) => id))})`;
    expect(await names(await inBrowser(clara))).toEqual([]);
  });

  test("the list has exactly the agents that the rule for one agent lets through, for everybody and in every way", async () => {
    const people = [await agents.addPerson("Anna"), await agents.addPerson("Ben"), await agents.addPerson("Clara")];
    const [machine] = await sql<
      { id: string }[]
    >`INSERT INTO auth.service_accounts (name, kind) VALUES ('Example account', 'standalone') RETURNING id`;
    const group = await addGroup([people[1]!]);
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${machine!.id}::uuid, ${group}::uuid)`;
    const principals: Principal[] = [
      { type: "user", userId: people[0]! },
      { type: "group", groupId: group },
      { type: "service_account", serviceAccountId: machine!.id },
      { type: "authenticated" },
    ];
    const made: Agent[] = [];
    for (const person of people) made.push(await agents.addPersonal(person), await agents.addPersonal(person));
    for (const [index, principal] of principals.entries()) {
      const level = index % 2 ? "admin" : "read";
      // A service account can never be at an agent with private chats.
      made.push(await agents.addTeam({ grants: [{ principal, level }] }));
      if (principal.type !== "service_account") made.push(await agents.addPrivateChats({ grants: [{ principal, level }] }));
    }
    const requests: [string, RequestAuthority][] = [["a service account", await asAccount(machine!.id)]];
    for (const [index, person] of people.entries())
      for (const [way, request] of Object.entries(await inEveryWay(person, made[index * 2]!.accountId)))
        requests.push([`person ${index}, ${way}`, request]);

    const found: Record<string, string[]> = {};
    for (const [asker, request] of requests) {
      const allowed: string[] = [];
      for (const agent of made) if ((await agentAccess(request, agent.id)).level !== "none") allowed.push(agent.shortId);
      const listed = (await listAgents(request, { locale: "en" })).map(({ id }) => id);
      found[asker] = listed.filter((id) => made.some(({ shortId }) => shortId === id)).sort();
      expect({ asker, listed: found[asker] }).toEqual({ asker, listed: allowed.sort() });
    }
    // The situation is real: everybody has some of them, and no one has all.
    for (const listed of Object.values(found)) {
      expect(listed.length).toBeGreaterThan(0);
      expect(listed.length).toBeLessThan(made.length);
    }
    // A program sees what its person sees, and no more.
    for (const [index] of people.entries())
      for (const way of Object.keys(WAYS) as Way[]) expect(found[`person ${index}, ${way}`]).toEqual(found[`person ${index}, browser`]!);
    // A service account is no person: nothing of everybody who is signed in, and no private chats.
    expect(found["a service account"]).toHaveLength(2);
  });

  test("a person who is locked or expired gets nothing, also through a request from before", async () => {
    const anna = await agents.addPerson("Anna");
    await agents.addPersonal(anna, { name: "Gustav" });
    await agents.addTeam({ name: "Invoices", ...to({ type: "user", userId: anna }) });
    const request = await inBrowser(anna);
    const all = (await names(request)).filter((name) => ["Gustav", "Invoices"].includes(name));
    expect(all).toEqual(["Gustav", "Invoices"]);
    for (const change of ["status = 'locked'", "account_expires = now() - interval '1 day'"]) {
      await sql.unsafe(`UPDATE auth.users SET ${change} WHERE id = '${anna}'`);
      expect(await names(request)).toEqual([]);
      await sql`UPDATE auth.users SET status = 'active', account_expires = NULL WHERE id = ${anna}::uuid`;
    }
    expect((await names(request)).length).toBeGreaterThanOrEqual(2);
  });

  test("a picture is the stored one, otherwise the robot of the account, and only the default agent has none", async () => {
    const anna = await agents.addPerson("Anna");
    const standard = await agents.addPersonal(anna, { name: "Gustav" });
    const other = await agents.addPersonal(anna, { name: "Recipes" });
    const team = await agents.addTeam({ name: "Invoices", ...to({ type: "user", userId: anna }) });
    const pictures = async () => {
      const list = await listAgents(await inBrowser(anna), { locale: "en" });
      return [standard, other, team].map(({ shortId }) => list.find(({ id }) => id === shortId)?.picture);
    };
    const drawn = [other, team].map(({ accountId }) => robotAvatarFromSeed(accountId));
    expect(await pictures()).toEqual([null, ...drawn]);
    const store = (avatar: unknown) => sql`UPDATE ai.agents SET avatar = ${avatar === null ? null : JSON.stringify(avatar)}::text::jsonb
      WHERE id IN ${sql([standard.id, other.id, team.id])}`;
    await store(ROBOT);
    expect(await pictures()).toEqual([ROBOT, ROBOT, ROBOT]);
    // A picture that nobody can draw counts as none.
    await store({ v: 1, kind: "robot", head: "unknown" });
    expect(await pictures()).toEqual([null, ...drawn]);
  });

  test("an agent works while a job of it runs, and a private chat says so only to its own person", async () => {
    const [anna, ben] = [await agents.addPerson("Anna"), await agents.addPerson("Ben")];
    const everybody = { grants: [anna, ben].map((userId) => ({ principal: { type: "user", userId } as const, level: "read" as const })) };
    const [team, support] = [await agents.addTeam(everybody), await agents.addPrivateChats(everybody)];
    const working = async (person: string) => {
      const list = await listAgents(await inBrowser(person), { locale: "en" });
      return [team, support].map(({ shortId }) => list.find(({ id }) => id === shortId)?.working);
    };
    for (const state of ["queued", "waiting", "done", "failed", "stopped"] as const) await jobs.add({ agentId: team.id, state });
    expect([await working(anna), await working(ben)]).toEqual([
      [false, false],
      [false, false],
    ]);
    await jobs.add({ agentId: support.id, conversationId: await addChat({ agentId: support.id, privateTo: anna }), state: "running" });
    expect([await working(anna), await working(ben)]).toEqual([
      [false, true],
      [false, false],
    ]);
    await jobs.add({ agentId: team.id, state: "running" });
    expect([await working(anna), await working(ben)]).toEqual([
      [true, true],
      [true, false],
    ]);
  });

  test("the list is one query, also with 300 agents and 20 groups of which one is in another one", async () => {
    const anna = await agents.addPerson("Anna");
    const own = await agents.addPersonal(anna, { name: "Gustav" });
    const groups = [await addGroup()];
    for (let index = 1; index < 20; index++) groups.push(await addGroup([anna]));
    await putInto(groups[0]!, groups[1]!);
    const crowd = await addGroup();
    const ids: string[] = [];
    for (let index = 0; index < 300; index++) {
      const add = index % 3 ? agents.addTeam : agents.addPrivateChats;
      // Anna reaches every second one through one of the groups.
      const groupId = index % 2 ? crowd : groups[(index / 2) % groups.length]!;
      ids.push((await add({ name: `Agent ${index}`, ...to({ type: "group", groupId }) })).id);
    }
    // Each agent has chats and a past.
    await sql`INSERT INTO ai.conversations (short_id, title, agent_id)
      SELECT 'l' || row_number() OVER (), 'Chat', agent.id FROM ai.agents agent, generate_series(1, 20) n
      WHERE agent.id IN ${sql(ids)} AND NOT agent.private_chats`;
    await sql.unsafe("ANALYZE ai.agents, ai.agent_access, ai.conversations, auth.access").simple();
    const request = await inBrowser(anna);
    let list: Awaited<ReturnType<typeof listAgents>> = [];
    const queries = await measureSingleConnectionSql(async () => {
      list = await listAgents(request, { locale: "en" });
    });
    expect(queries).toHaveLength(1);
    expect(list.filter(({ name }) => /^Agent \d+$/.test(name))).toHaveLength(150);
    expect(list[0]?.id).toBe(own.shortId);
    const plan = async () =>
      (await sql<{ "QUERY PLAN": string }[]>`EXPLAIN (ANALYZE, COSTS OFF, BUFFERS) ${listedAgentsSql(request)}`)
        .map((line) => line["QUERY PLAN"])
        .join("\n");
    const text = await plan();
    if (process.env.SHOW_AGENT_PLAN) console.log(text);
    expect(text).not.toContain("Seq Scan on conversations");
  }, 60_000);
});
