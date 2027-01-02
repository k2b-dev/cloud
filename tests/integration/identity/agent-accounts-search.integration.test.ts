// Who finds the account of a shared agent where people choose who gets access: only a person who manages this agent at this
// moment and is there themselves. Every kind of caller meets every way that the search has, with the sign-in that they really
// use where a test can have one. The audit log has a search of its own, in which an administrator finds all of them.

import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import auditRoutes from "../../../apps/cloud/services/accounts/src/api/audit";
import { serviceAccountLookup } from "../../../apps/cloud/services/accounts/src/frontend/audit/entities";
import { asAccount, inBrowser, inEveryWay } from "../../../packages/cloud/src/ai/agents/chat-access.test-fixture";
import { deleteSharedAgent } from "../../../packages/cloud/src/ai/agents/shared-agents";
import { createAccountsEntitiesRoutes } from "../../../packages/cloud/src/api/accounts-entities";
import type { Principal } from "../../../packages/cloud/src/contracts";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import * as connectionState from "../../../packages/cloud/src/runtime/connections";
import type { AuthContext, RequestAuthority } from "../../../packages/cloud/src/server";
import { accountsAppService } from "../../../packages/cloud/src/services";
import { directoryShares } from "../../../packages/cloud/src/services/accounts/directory-shares";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { createTestAppSession, createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { prepareAgents } from "../../../scripts/fixtures/agents";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { personalApiKeys } from "../../../scripts/fixtures/personal-api-keys";
import { meterSql } from "../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("agent_account_search");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

const SAME_ORIGIN = { "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin" };
const PAGE = z.object({
  items: z.array(z.object({ kind: z.string() }).loose()),
  pagination: z.object({ total: z.number() }).loose(),
});

/** Whoever asks: with a real sign-in, or as the request that Cloud makes of a sign-in that a test cannot have. */
type Caller = { headers: Record<string, string> } | { authority: RequestAuthority };
/** Everybody who manages both agents and is there themselves. */
const FIND = ["a manager in the browser", "a manager on the phone", "a manager through a nested group", "a guest who manages"] as const;
const FIND_NOTHING = [
  "a person with Use",
  "a stranger",
  "an administrator",
  "a personal key of a manager",
  "an OAuth program of a manager",
  "the personal agent of a manager",
  "a service account with Use",
  "a service account in a group with Manage",
  "the account of a Code",
] as const;
type Name = (typeof FIND)[number] | (typeof FIND_NOTHING)[number];
/** No list of the directory answers them at all. */
const REFUSED: readonly Name[] = ["the account of a Code"];

const AGENTS = { team: "Lost and found", private_chats: "Front desk" } as const;
type Shown = keyof typeof AGENTS;
/** The questions that name no id, so that the same question can be asked before the agents exist. `for`: who manages finds these. */
const QUESTIONS: Record<string, { query: string; for: Shown[] }> = {
  "the name of the team agent": { query: "search=lost%20and%20found", for: ["team"] },
  "a part of the name": { query: "search=desk&per_page=100", for: ["private_chats"] },
  "everything that somebody finds": { query: "per_page=100", for: ["team", "private_chats"] },
  "all service accounts": { query: "kinds=service_account&per_page=100", for: ["team", "private_chats"] },
  "what the access dialogs ask for": {
    query:
      "kinds=user,group,service_account&service_account_owner=organization&shared_agents=true&service_account_status=active&per_page=100",
    for: ["team", "private_chats"],
  },
  "also the accounts with which apps sign in": { query: "sign_in_accounts_of_apps=true&per_page=100", for: ["team", "private_chats"] },
  "also the accounts with all rights of their person": {
    query: "personal_account_access=owner&per_page=100",
    for: ["team", "private_chats"],
  },
  "only accounts of the organization": { query: "service_account_owner=organization&per_page=100", for: [] },
  "accounts of the organization and shared agents": {
    query: "service_account_owner=organization&shared_agents=true&per_page=100",
    for: ["team", "private_chats"],
  },
  "own accounts and shared agents": { query: "service_account_owner=me&shared_agents=true&per_page=100", for: [] },
  "everything but shared agents": { query: "shared_agents=false&per_page=100", for: [] },
  "disabled accounts": { query: "kinds=service_account&service_account_status=disabled&per_page=100", for: [] },
  "the app and the type of an agent": { query: "search=core.agent&per_page=100", for: [] },
  "a page after the last one": { query: "kinds=service_account&per_page=10&page=40", for: [] },
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("the account of a shared agent in the search of the access dialogs", () => {
  const agents = prepareAgents();
  const callers = {} as Record<Name, Caller>;
  const people: Record<string, string> = {};
  /** The service account with "Use", for which an administrator keeps the directory shares. */
  let program: string;
  let before: Record<string, Record<string, unknown>>;
  let shown: Record<Shown, { id: string; shortId: string; accountId: string }>;

  const asked =
    (authority: RequestAuthority): MiddlewareHandler<AuthContext> =>
    async (c, next) => {
      c.set("actor", authority.actor);
      c.set("accessSubject", authority.accessSubject);
      c.set("credentialKind", authority.credentialKind);
      c.set("credentialScopes", authority.scopes);
      if (authority.credentialProof) c.set("credentialProof", authority.credentialProof);
      await next();
    };
  const ask = async (caller: Caller, query: string, locale = "en") => {
    const routes = createAccountsEntitiesRoutes("authority" in caller ? { authenticate: asked(caller.authority) } : {});
    const answer = await routes.request(`/entities?${query}`, {
      headers: { "x-forwarded-for": uniqueCallerAddress(), "x-cloud-locale": locale, ...("headers" in caller ? caller.headers : {}) },
    });
    return { status: answer.status, body: await answer.json() };
  };
  const everyQuestion = async (caller: Caller) => {
    const answers: Record<string, unknown> = {};
    for (const [name, { query }] of Object.entries(QUESTIONS)) answers[name] = await ask(caller, query);
    return answers;
  };
  const found = (body: unknown) => {
    const { items, pagination } = PAGE.parse(body);
    const ids = items.flatMap(
      (item) => z.object({ serviceAccount: z.object({ id: z.string() }) }).safeParse(item).data?.serviceAccount.id ?? [],
    );
    return {
      total: pagination.total,
      count: items.length,
      agents: Object.values(shown).filter(({ accountId }) => ids.includes(accountId)),
    };
  };
  const cookie = async (userId: string): Promise<Caller> => ({
    headers: { ...SAME_ORIGIN, cookie: `session_token=${await createTestSession(userId)}` },
  });
  const userOf = async (id: string) => {
    const user = await loadCurrentUser({ userId: id });
    if (!user) throw new Error("Missing person");
    return user;
  };
  const endAgent = async ({ shortId }: { shortId: string }) => {
    // Only Core ends an agent.
    const core = spyOn(connectionState, "connections").mockReturnValue({ ...connectionState.connections(), appId: "core" });
    try {
      expect((await deleteSharedAgent({ shortId }, { authority: await inBrowser(people.manager!) })).ok).toBe(true);
    } finally {
      core.mockRestore();
    }
  };
  const addGroup = async (name: string) => {
    const [group] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`;
    return group!.id;
  };
  const addProgram = async (name: string) => {
    const account = await serviceAccounts.createStandalone({ name });
    if (!account.ok) throw new Error(account.error.message);
    // An administrator shared a person with it, so its list is not empty.
    const shared = await directoryShares.grant({
      actor: await userOf(people.administrator!),
      recipientId: account.data.id,
      principal: { type: "user", userId: people.stranger! },
    });
    if (!shared.ok) throw new Error(shared.error.message);
    const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: account.data.id, name: "Example", scopes: ["read"] });
    if (!key.ok) throw new Error(key.error.message);
    return { id: account.data.id, caller: { headers: { authorization: `Bearer ${key.data.token}` } } };
  };

  beforeAll(async () => {
    for (const [key, name] of Object.entries({
      manager: "Anna Berger",
      byGroup: "Ben Muster",
      guest: "Clara Muster",
      user: "David Muster",
      stranger: "Emil Muster",
      administrator: "Frida Muster",
    }))
      people[key] = await agents.addPerson(name);
    await sql`UPDATE auth.users SET admin = true WHERE id = ${people.administrator!}::uuid`;
    await sql`UPDATE auth.users SET profile = 'guest' WHERE id = ${people.guest!}::uuid`;
    const [outer, inner] = [await addGroup("example-outer"), await addGroup("example-inner")];
    await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${outer}::uuid, ${inner}::uuid)`;
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${people.byGroup!}::uuid, ${inner}::uuid)`;
    const [using, managing] = [await addProgram("Example program"), await addProgram("Example program of the group")];
    program = using.id;
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${managing.id}::uuid, ${inner}::uuid)`;

    const own = await agents.addPersonal(people.manager!, { name: "Gustav" });
    const session = await createTestSession(people.manager!);
    const ways = await inEveryWay(people.manager!, own.accountId);
    const asProgram = await asAccount(using.id);
    if (asProgram.actor.kind !== "service_account") throw new Error("The program is missing");
    const [code] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, handle, title)
      VALUES ('code:app:example', 'code', 'code-7k2q9m4xwt', 'Example') RETURNING id`;
    const codeAccount = await serviceAccounts.get({ id: code!.id });
    if (!codeAccount) throw new Error("The account of the Code is missing");
    Object.assign(callers, {
      "a manager in the browser": { headers: { ...SAME_ORIGIN, cookie: `session_token=${session}` } },
      "a manager on the phone": {
        headers: { ...SAME_ORIGIN, cookie: `pwa_session=${(await createTestAppSession(people.manager!)).token}` },
      },
      "a manager through a nested group": await cookie(people.byGroup!),
      "a guest who manages": await cookie(people.guest!),
      "a person with Use": await cookie(people.user!),
      "a stranger": await cookie(people.stranger!),
      "an administrator": await cookie(people.administrator!),
      "a personal key of a manager": { headers: (await personalApiKeys(people.manager!, session)).full },
      "an OAuth program of a manager": { authority: ways["OAuth program"] },
      "the personal agent of a manager": { authority: ways["own agent"] },
      "a service account with Use": using.caller,
      "a service account in a group with Manage": managing.caller,
      "the account of a Code": {
        authority: {
          ...asProgram,
          actor: { ...asProgram.actor, serviceAccount: codeAccount },
          accessSubject: { type: "service_account", serviceAccountId: codeAccount.id },
        },
      },
    } satisfies Record<Name, Caller>);

    before = {};
    for (const [name, caller] of Object.entries(callers)) before[name] = await everyQuestion(caller);

    const person = (key: string): Principal => ({ type: "user", userId: people[key]! });
    const grants = [
      { principal: person("manager"), level: "admin" as const },
      { principal: person("guest"), level: "admin" as const },
      { principal: { type: "group" as const, groupId: outer }, level: "admin" as const },
      { principal: person("user"), level: "read" as const },
    ];
    shown = {
      team: await agents.addTeam({
        name: AGENTS.team,
        grants: [...grants, { principal: { type: "service_account", serviceAccountId: using.id }, level: "read" }],
      }),
      private_chats: await agents.addPrivateChats({ name: AGENTS.private_chats, grants }),
    };
  }, 120_000);
  afterAll(async () => {
    await agents.cleanUp();
  });

  test.each([...FIND])("%s finds both agents, and everything else as before", async (name) => {
    for (const [question, { query, for: expected }] of Object.entries(QUESTIONS)) {
      const answer = await ask(callers[name], query);
      expect(answer.status, question).toBe(200);
      const was = PAGE.parse((before[name]![question] as { body: unknown }).body);
      const now = found(answer.body);
      expect(now.agents.map(({ id }) => id).sort(), question).toEqual(expected.map((key) => shown[key].id).sort());
      const more = question === "a page after the last one" ? 2 : expected.length;
      expect(now.total, question).toBe(was.pagination.total + more);
      const others = PAGE.parse(answer.body).items.filter((item) => !JSON.stringify(item).includes('"managedByApp":true'));
      expect(others, question).toEqual(was.items);
    }
  });

  test.each([...FIND])("%s finds each one by its exact account, and sees only its name and that it is an agent", async (name) => {
    for (const [key, { accountId, shortId }] of Object.entries(shown) as [Shown, (typeof shown)[Shown]][])
      for (const locale of ["en", "de"]) {
        const { body } = await ask(callers[name], `service_account_ids=${accountId}`, locale);
        expect(body).toMatchObject({
          items: [
            {
              kind: "service_account",
              serviceAccount: {
                id: accountId,
                name: AGENTS[key],
                serviceAccountOwner: "organization",
                serviceAccountAccess: "own",
                description: "Agent",
                managedByApp: true,
                appId: null,
                resourceType: null,
                resourceId: null,
                createdBy: null,
              },
            },
          ],
          pagination: { total: 1 },
        });
        expect(JSON.stringify(body)).not.toContain(shortId);
      }
  });

  test.each([...FIND_NOTHING])("%s gets exactly the answers from before the agents existed", async (name) => {
    const now = await everyQuestion(callers[name]);
    expect(now).toEqual(before[name]!);
    for (const [question, answer] of Object.entries(now))
      expect((answer as { status: number }).status, question).toBe(REFUSED.includes(name) ? 403 : 200);
  });

  test.each([...FIND_NOTHING])("%s does not find one by an id either", async (name) => {
    for (const { accountId, shortId } of Object.values(shown))
      for (const query of [
        `service_account_ids=${accountId}`,
        `service_account_ids=${accountId}&shared_agents=true`,
        `service_account_ids=${accountId}&kinds=service_account&per_page=1`,
        `search=${accountId}&kinds=service_account`,
        `search=${shortId}&kinds=service_account`,
        `search=${shortId.slice(0, 4)}&kinds=service_account`,
      ]) {
        const { status, body } = await ask(callers[name], query);
        if (REFUSED.includes(name)) expect(status, query).toBe(403);
        else expect(body, query).toMatchObject({ items: [], pagination: { total: 0 } });
        const text = JSON.stringify(body);
        for (const secret of [accountId, shortId, ...Object.values(AGENTS)]) expect(text, query).not.toContain(secret);
      }
  });

  test("the pages and the number fit together, with the agents and without them", async () => {
    const walk = async (name: Name) => {
      const ids: string[] = [];
      let total = 0;
      for (let page = 1; page === 1 || page <= total; page++) {
        const { body } = await ask(callers[name], `kinds=service_account&per_page=1&page=${page}`);
        const answer = PAGE.parse(body);
        total = answer.pagination.total;
        expect(answer.items).toHaveLength(1);
        ids.push(JSON.stringify(answer.items[0]));
      }
      expect(new Set(ids).size).toBe(total);
      return total;
    };
    const stranger = await walk("a stranger");
    expect(await walk("a person with Use")).toBe(stranger);
    // The manager sees both agents more.
    expect(await walk("a manager through a nested group")).toBe(stranger + 2);
  });

  test("somebody who loses Manage finds nothing from the next search on, with the same sign-in", async () => {
    const all = QUESTIONS["all service accounts"]!.query;
    const searches = async (name: Name) => found((await ask(callers[name], all)).body).agents.length;
    const change = (permission: string) =>
      sql`UPDATE auth.access SET permission = ${permission}::auth.permission_level WHERE user_id = ${people.manager!}::uuid
        AND id IN (SELECT access_id FROM ai.agent_access)`;
    expect(await searches("a manager in the browser")).toBe(2);
    try {
      await change("read");
      expect(await searches("a manager in the browser")).toBe(0);
      expect(await searches("a manager on the phone")).toBe(0);
    } finally {
      await change("admin");
    }
    expect(await searches("a manager in the browser")).toBe(2);

    try {
      await sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${people.byGroup!}::uuid`;
      expect(await searches("a manager through a nested group")).toBe(0);
    } finally {
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id)
        SELECT ${people.byGroup!}::uuid, id FROM auth.groups WHERE name = 'example-inner'`;
    }
    expect(await searches("a manager through a nested group")).toBe(2);
  });

  test("two agents with one name are two results, and a deleted one is gone", async () => {
    const second = await agents.addTeam({
      name: AGENTS.team,
      grants: [{ principal: { type: "user", userId: people.manager! }, level: "admin" }],
    });
    const byName = async (name: Name) => {
      const { body } = await ask(callers[name], QUESTIONS["the name of the team agent"]!.query);
      return PAGE.parse(body).items.map((item) => z.object({ serviceAccount: z.object({ id: z.string() }) }).parse(item).serviceAccount.id);
    };
    expect((await byName("a manager in the browser")).sort()).toEqual([shown.team.accountId, second.accountId].sort());
    // Whoever manages one of them finds only this one.
    expect(await byName("a guest who manages")).toEqual([shown.team.accountId]);
    await endAgent(second);
    expect(await byName("a manager in the browser")).toEqual([shown.team.accountId]);
  });

  test("an administrator finds every one in the audit log and none where people share, and the log keeps the name", async () => {
    const administrator = callers["an administrator"];
    if (!("headers" in administrator)) throw new Error("The administrator has no sign-in");
    const agent = await agents.addTeam({
      name: "Night watch",
      grants: [{ principal: { type: "user", userId: people.manager! }, level: "admin" }],
    });
    const routes = new Hono().route("/api/accounts/audit", auditRoutes).route("/api/accounts", createAccountsEntitiesRoutes());
    const request = (path: string, caller: Caller) =>
      routes.request(path, { headers: { "x-forwarded-for": uniqueCallerAddress(), ...("headers" in caller ? caller.headers : {}) } });
    const AUDIT = "/api/accounts/audit";
    /** What the filter of the page offers, as it asks from the browser of the administrator. */
    const offered = async (text: string, id: string) => {
      const browser = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(async (path: string | URL | Request) => request(String(path), administrator), { preconnect: fetch.preconnect }),
      );
      const context = { signal: AbortSignal.timeout(10_000), limit: 50 };
      try {
        const lookup = serviceAccountLookup();
        return { searched: (await lookup.load(text, context)).items, named: await lookup.resolve([id], context) };
      } finally {
        browser.mockRestore();
      }
    };
    const item = { value: agent.accountId, label: "Night watch" };
    expect(await offered("night wat", agent.accountId)).toEqual({ searched: [item], named: [item] });
    for (const query of ["search=night%20watch", `service_account_ids=${agent.accountId}`])
      expect((await ask(administrator, query)).body, query).toMatchObject({ items: [], pagination: { total: 0 } });
    // Whoever manages the agent finds it where people share, but the log is only for administrators.
    expect((await ask(callers["a manager in the browser"], "search=night%20watch")).body).toMatchObject({ pagination: { total: 1 } });
    expect((await request(`${AUDIT}/service-accounts?search=night`, callers["a manager in the browser"])).status).toBe(403);
    // As before: the account of a personal agent and of a Code stay out.
    expect((await offered("Gustav", agent.accountId)).searched).toEqual([]);
    expect((await offered("code:app:example", agent.accountId)).searched).toEqual([]);

    const action = `test.agent.${crypto.randomUUID().slice(0, 8)}`;
    await sql`INSERT INTO audit.events (action, outcome, actor_account_kind, actor_account_id)
      VALUES (${action}, 'allowed', 'service_account', ${agent.accountId}::uuid)`;
    /** The entry as the log shows it, found by its action, by the name of the agent and by its account. */
    const entries = async () =>
      Promise.all(
        [`action=${action}`, "search=night%20watch", `serviceAccountId=${agent.accountId}&action=${action}`].map(async (query) => {
          const answer = await request(`${AUDIT}?${query}`, administrator);
          expect(answer.status).toBe(200);
          const { events } = z
            .object({ events: z.array(z.object({ action: z.string(), actor: z.object({ label: z.string().optional() }) })) })
            .parse(await answer.json());
          return events.find((event) => event.action === action)?.actor.label;
        }),
      );
    expect(await entries()).toEqual(["Night watch", "Night watch", "Night watch"]);
    await endAgent(agent);
    expect(await serviceAccounts.get({ id: agent.accountId })).toBeNull();
    expect(await entries()).toEqual(["Night watch", "Night watch", "Night watch"]);
  });

  /** Runs while the person who manages both agents is an administrator, too. */
  const whileAdministrator = async (run: (user: Awaited<ReturnType<typeof userOf>>) => Promise<void>) => {
    await sql`UPDATE auth.users SET admin = true WHERE id = ${people.manager!}::uuid`;
    try {
      await run(await userOf(people.manager!));
    } finally {
      await sql`UPDATE auth.users SET admin = false WHERE id = ${people.manager!}::uuid`;
    }
  };

  test("no directory share can name one, also from an administrator who manages it", () =>
    whileAdministrator(async (actor) => {
      const caller = callers["a manager in the browser"];
      const share = (serviceAccountId: string) =>
        directoryShares.grant({ actor, recipientId: program, principal: { type: "service_account", serviceAccountId } });
      const shares = () => directoryShares.list({ actor, recipientId: program, page: 1, perPage: 100 });
      const was = await shares();
      const missing = await share(crypto.randomUUID());
      expect(missing).toMatchObject({ ok: false, error: { status: 404 } });
      for (const { accountId } of Object.values(shown)) {
        // They do find it where they give access, but not where the directory is shared.
        expect(found((await ask(caller, `service_account_ids=${accountId}`)).body).total).toBe(1);
        expect(found((await ask(caller, `service_account_ids=${accountId}&shared_agents=false`)).body).total).toBe(0);
        expect(await share(accountId)).toEqual(missing);
      }
      expect(await shares()).toEqual(was);
    }));

  test("no list of accounts other than this search has one, also for an administrator who manages", () =>
    whileAdministrator(async (user) => {
      const list = (config: object) =>
        accountsAppService.entity.list({
          actor: { userId: user.id, uid: user.uid, roles: user.roles, provider: user.provider },
          pagination: { page: 1, perPage: 100 },
          ...config,
        });
      const ids = Object.values(shown).map(({ accountId }) => accountId);
      for (const config of [
        { kinds: ["service_account"] },
        { search: AGENTS.team },
        { serviceAccountIds: ids },
        { personalAccountAccess: "owner" },
        { serviceAccountOwner: "organization" },
      ]) {
        const text = JSON.stringify(await list(config));
        for (const secret of [...ids, ...Object.values(AGENTS)]) expect(text, JSON.stringify(config)).not.toContain(secret);
      }
    }));

  test("a thousand agents cost a search as many statements as none", async () => {
    const query = "search=many&kinds=service_account&per_page=100";
    /** The statements of one search. The first one also loads what Cloud keeps in memory. */
    const statements = async (name: Name) => {
      const meter = await meterSql();
      try {
        await ask(callers[name], query);
        return (await meter.during(() => ask(callers[name], query))).length;
      } finally {
        await meter.close();
      }
    };
    const without = await statements("a manager in the browser");
    await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id,
        account_access, managed_by_app, managed_for_type, managed_for_id)
      SELECT 'Many ' || number, 'resource_bound', 'core', 'agent', 'M' || lpad(number::text, 5, '0'), 'core.agent',
        'M' || lpad(number::text, 5, '0'), 'own', 'core', 'core.agent', 'M' || lpad(number::text, 5, '0')
      FROM generate_series(1, 1000) number`;
    await sql.begin(async (tx) => {
      await tx`INSERT INTO ai.agents (short_id, private_chats, account_id, name)
        SELECT managed_for_id, false, id, name FROM auth.service_accounts WHERE name LIKE 'Many %'`;
      await tx`WITH wanted AS (
          SELECT gen_random_uuid() AS access_id, id, short_id FROM ai.agents WHERE name LIKE 'Many %'
        ), held AS (
          INSERT INTO auth.access (id, user_id, permission) SELECT access_id, ${people.manager!}::uuid, 'admin' FROM wanted RETURNING id
        )
        INSERT INTO ai.agent_access (agent_id, access_id, short_id) SELECT id, access_id, short_id FROM wanted`;
    });
    expect(await statements("a manager in the browser")).toBe(without);
    const seen = new Set<string>();
    for (let page = 1; page <= 10; page++) {
      const answer = PAGE.parse((await ask(callers["a manager in the browser"], `${query}&page=${page}`)).body);
      expect(answer.pagination.total).toBe(1000);
      for (const item of answer.items) seen.add(JSON.stringify(item));
    }
    expect(seen.size).toBe(1000);
    for (const name of ["a stranger", "an administrator", "a guest who manages"] as const)
      expect((await ask(callers[name], query)).body).toMatchObject({ items: [], pagination: { total: 0 } });
    await sql.begin(async (tx) => {
      await tx`DELETE FROM auth.access WHERE id IN (
        SELECT entry.access_id FROM ai.agent_access entry JOIN ai.agents agent ON agent.id = entry.agent_id WHERE agent.name LIKE 'Many %')`;
      await tx`DELETE FROM ai.agents WHERE name LIKE 'Many %'`;
    });
  }, 60_000);
});
