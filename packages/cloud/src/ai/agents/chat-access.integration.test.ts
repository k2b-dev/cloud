import { afterAll, beforeAll, expect, test } from "bun:test";
import { measureSingleConnectionSql } from "../../../../../scripts/fixtures/single-connection-sql";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import type { Principal } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { requestCaller } from "../../server/caller";
import { SIGN_IN_OF_A_PERSON } from "../../server/in-person";
import type { RequestAuthority } from "../../server/middleware/auth";
import { createAccess } from "../../server/services/access";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import { delegateSessionToAccount } from "../../services/identity";
import { serviceAccounts } from "../../services/service-accounts";
import { createAiShortId } from "../short-id";
import { prepareAgents } from "./agents.test-fixture";
import { CHAT_LEVELS, type ChatAccess, type ChatLevel, chatAccess, chatAccessSql, chatLevelReaches } from "./chat-access";
import { addChat, asAccount, inBrowser, passedOn } from "./chat-access.test-fixture";
import { AGENT_ACCESS_LEVELS, type AgentAccessLevel } from "./contracts";
import { AGENT_KINDS, type AgentKind } from "./kinds";

const PEOPLE = ["owner", "use", "use by group", "manage", "manage by group", "stranger"] as const;
const ACCOUNTS = ["account with use", "account with use by group", "account with manage", "strange account"] as const;
type Person = (typeof PEOPLE)[number];
type Asker = Person | (typeof ACCOUNTS)[number];

/**
 * Every way in which something acts with the rights of a person: whether it is the person themselves, and which sign-in of
 * Cloud it shows. Without `signIn` something stands between the sign-in and the chat.
 */
const WAYS = {
  browser: { inPerson: true, signIn: "session" },
  phone: { inPerson: true, signIn: "mobile" },
  "OAuth program": { inPerson: false, signIn: "oauth" },
  "API key": { inPerson: false, signIn: "api_key" },
  "own agent": { inPerson: false },
  "own account beside a session": { inPerson: false },
  "passed on by an app": { inPerson: false },
  "work that Cloud calls a session": { inPerson: false },
} as const satisfies Record<string, { inPerson: boolean; signIn?: string }>;
type Way = keyof typeof WAYS;

/** A single level counts for every way, and a pair is `[they themselves, a program or an agent for them]`. */
type Cell = ChatLevel | readonly [ChatLevel, ChatLevel];
type Row = Partial<Record<Asker, Cell>>;

/** Who gets what in the chats of each kind of agent, as #7320 decided it. Whoever is not named gets nothing. */
const TABLE = {
  personal: { "the chat of the owner's agent": { owner: "manage" } },
  team: {
    "a chat that the group shares": {
      use: "use",
      "use by group": "use",
      manage: "manage",
      "manage by group": "manage",
      "account with use": "use",
      "account with use by group": "use",
      "account with manage": "manage",
    },
  },
  private_chats: {
    "private: use": { use: ["manage", "read"] },
    "private: use by group": { "use by group": ["manage", "read"] },
    "private: manage": { manage: ["manage", "read"] },
    "private: manage by group": { "manage by group": ["manage", "read"] },
    "private: stranger": {},
  },
  "no agent": {
    "started by the owner": { owner: "manage" },
    "started by the account with use": { "account with use": "manage" },
    "started by nobody": {},
  },
  "must not exist": {
    "a private chat without its person": {},
    "a private chat without its agent": {},
    "a team chat with a person": {},
    "a personal chat with a person": {},
  },
} as const satisfies Record<AgentKind | "no agent" | "must not exist", Record<string, Row>>;
type ChatName = { [Kind in keyof typeof TABLE]: keyof (typeof TABLE)[Kind] }[keyof typeof TABLE];

const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The prepared row is missing");
  return id;
};
const addAccount = async () =>
  idOf(
    await sql`INSERT INTO auth.service_accounts (name, kind) VALUES (${`Example account ${crypto.randomUUID()}`}, 'agent') RETURNING id`,
  );
/** A group that gets the grant, and one inside it that has the members. */
const addNestedGroup = async () => {
  const add = async () => {
    const name = `example-${crypto.randomUUID()}`;
    return idOf(await sql`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`);
  };
  const [outer, inner] = [await add(), await add()];
  await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${outer}::uuid, ${inner}::uuid)`;
  return { outer, inner };
};
const grantAt = async (agentId: string, principal: Principal, level: AgentAccessLevel) => {
  const access = await createAccess({ principal, permission: level });
  if (!access.ok) throw new Error(access.error.message);
  await sql`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${agentId}::uuid, ${access.data.id}::uuid, ${createAiShortId()})`;
  return access.data.id;
};
/** The chats that a list shows from `atLeast` on, each with its level. */
const listed = async (authority: RequestAuthority | null, atLeast: Exclude<ChatLevel, "none">) => {
  const chats = chatAccessSql(authority, { atLeast, alias: "chat" });
  const rows = await sql<{ id: string; level: ChatLevel }[]>`
    SELECT chat.id, ${chats.level} AS level FROM ai.conversations chat WHERE ${chats.condition}`;
  return new Map(rows.map((row) => [row.id, row.level]));
};
const LISTED = CHAT_LEVELS.filter((level) => level !== "none");
/** The answer for every chat, asked one by one, and proof that the lists say the same. */
const levels = async (authority: RequestAuthority | null, chatIds: readonly string[]) => {
  const single = new Map<string, Awaited<ReturnType<typeof chatAccess>>>();
  for (const id of chatIds) single.set(id, await chatAccess(authority, id));
  for (const atLeast of LISTED) {
    const list = await listed(authority, atLeast);
    const expected = chatIds.filter((id) => chatLevelReaches(single.get(id)!.level, atLeast));
    expect(new Map(chatIds.flatMap((id) => (list.has(id) ? [[id, list.get(id)!]] : [])))).toEqual(
      new Map(expected.map((id) => [id, single.get(id)!.level])),
    );
  }
  return single;
};

databaseSuite()("who may use a chat", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  const people = {} as Record<Person, string>;
  const accounts = {} as Record<(typeof ACCOUNTS)[number], string>;
  const chats = {} as Record<ChatName, string>;
  const shared = {} as { team: string; private: string };
  const authorities = new Map<string, RequestAuthority>();

  const addPersonWithWays = async (person: Person) => {
    const userId = await agents.addPerson(`Example ${person}`);
    people[person] = userId;
    const browser = await inBrowser(userId);
    if (browser.actor.kind !== "user") throw new Error("A person signs in as a person");
    const agent = await agents.addPersonal(userId);
    const byAgent = await asAccount(agent.accountId, userId);
    const key = await serviceAccounts.createUserDelegated({ name: "Example key", delegatedUserId: userId });
    if (!key.ok || byAgent.actor.kind !== "service_account" || !byAgent.actor.delegatedUser) throw new Error("The account is missing");
    const ways: Record<Way, RequestAuthority> = {
      browser,
      phone: { ...browser, actor: { ...browser.actor, sessionKind: "app" } },
      "OAuth program": {
        ...browser,
        actor: { ...browser.actor, oauthScopes: ["read", "write"] },
        credentialKind: "oauth",
        credentialProof: { kind: "oauth", payload: { client_id: "cloud-cli" } },
        scopes: ["read", "write"],
      },
      "API key": {
        actor: {
          kind: "service_account",
          serviceAccount: key.data,
          delegatedUser: byAgent.actor.delegatedUser,
          scopes: [],
          unscoped: true,
        },
        accessSubject: { type: "user", userId },
        credentialKind: "api_key",
        credentialProof: { kind: "api_key", credentialId: crypto.randomUUID() },
        scopes: [],
      },
      "own agent": byAgent,
      // A session and an account at once: the kind of sign-in alone would say that the person sits there.
      "own account beside a session": delegateSessionToAccount(browser, key.data),
      "passed on by an app": await passedOn(browser),
      "work that Cloud calls a session": {
        actor: browser.actor,
        accessSubject: browser.accessSubject,
        credentialKind: "session",
        scopes: [],
      },
    };
    for (const [way, authority] of Object.entries(ways)) authorities.set(`${person} / ${way}`, authority);
    return agent.id;
  };

  beforeAll(async () => {
    database = await useMigratedDatabase("chat_access");
    const personal = {} as Record<Person, string>;
    for (const person of PEOPLE) personal[person] = await addPersonWithWays(person);
    for (const account of ACCOUNTS) {
      accounts[account] = await addAccount();
      authorities.set(account, await asAccount(accounts[account]));
    }
    const [using, managing] = [await addNestedGroup(), await addNestedGroup()];
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${people["use by group"]}::uuid, ${using.inner}::uuid),
      (${people["manage by group"]}::uuid, ${managing.inner}::uuid)`;
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id)
      VALUES (${accounts["account with use by group"]}::uuid, ${using.inner}::uuid)`;
    const grants: { principal: Principal; level: AgentAccessLevel }[] = [
      { principal: { type: "user", userId: people.use }, level: "read" },
      { principal: { type: "group", groupId: using.outer }, level: "read" },
      { principal: { type: "user", userId: people.manage }, level: "admin" },
      { principal: { type: "group", groupId: managing.outer }, level: "admin" },
      { principal: { type: "service_account", serviceAccountId: accounts["account with use"] }, level: "read" },
      { principal: { type: "service_account", serviceAccountId: accounts["account with manage"] }, level: "admin" },
      // Opens nothing: a chat is never public.
      { principal: { type: "public" }, level: "admin" },
    ];
    expect([...new Set(grants.map(({ level }) => level))].sort()).toEqual([...AGENT_ACCESS_LEVELS].sort());
    shared.team = (await agents.addTeam({ grants })).id;
    shared.private = (await agents.addPrivateChats({ grants })).id;
    // Without any grant for the people here, so that nobody gets something from a chat beside them.
    await addChat({ agentId: (await agents.addTeam()).id });

    chats["the chat of the owner's agent"] = await addChat({ agentId: personal.owner });
    // The person who started a chat has nothing from that alone.
    chats["a chat that the group shares"] = await addChat({ agentId: shared.team, userId: people.stranger });
    for (const person of ["use", "use by group", "manage", "manage by group", "stranger"] as const)
      chats[`private: ${person}`] = await addChat({ agentId: shared.private, privateTo: people[person], userId: people.owner });
    chats["started by the owner"] = await addChat({ userId: people.owner });
    chats["started by the account with use"] = await addChat({ accountId: accounts["account with use"] });
    chats["started by nobody"] = await addChat({});
    chats["a private chat without its person"] = await addChat({ agentId: shared.private, userId: people.use });
    chats["a private chat without its agent"] = await addChat({ privateTo: people.owner, userId: people.owner });
    chats["a team chat with a person"] = await addChat({ agentId: shared.team, privateTo: people.use });
    chats["a personal chat with a person"] = await addChat({ agentId: personal.owner, privateTo: people.owner });
  }, 60_000);
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database?.drop();
  }, 60_000);

  test("the table has a row for every kind of agent", () => {
    expect(Object.keys(TABLE).sort()).toEqual([...Object.keys(AGENT_KINDS), "must not exist", "no agent"].sort());
    expect(
      Object.values(TABLE)
        .flatMap((rows) => Object.keys(rows))
        .sort(),
    ).toEqual(Object.keys(chats).sort());
  });

  test("the table has a row for every sign-in of Cloud", () => {
    const shown = Object.entries(WAYS).flatMap<{ way: string; signIn: string }>(([way, facts]) =>
      "signIn" in facts ? [{ way, signIn: facts.signIn }] : [],
    );
    expect(shown.map(({ signIn }) => signIn).sort()).toEqual(Object.keys(SIGN_IN_OF_A_PERSON).sort());
    for (const person of PEOPLE)
      for (const { way, signIn } of shown) {
        const { credential, relayedBy, mandate } = requestCaller(authorities.get(`${person} / ${way}`)!);
        expect<unknown>({ way, signIn: credential?.kind, relayedBy, mandate }).toEqual({ way, signIn, relayedBy: null, mandate: null });
      }
  });

  const rows: Record<string, Row> = Object.assign({}, ...Object.values(TABLE));
  const cell = (chat: string, asker: Asker, inPerson: boolean) => {
    const level: Cell = rows[chat]?.[asker] ?? "none";
    return typeof level === "string" ? level : level[inPerson ? 0 : 1];
  };
  const check = async (authority: RequestAuthority | null, asker: Asker | null, inPerson: boolean) => {
    const answers = await levels(authority, Object.values(chats));
    const actual = Object.fromEntries(Object.entries(chats).map(([name, id]) => [name, answers.get(id)]));
    const expected = Object.fromEntries(
      Object.keys(chats).map((name) => {
        const level = asker ? cell(name, asker, inPerson) : "none";
        // The way of acting is named exactly where the person themselves would have more.
        const held = asker !== null && !inPerson && level !== cell(name, asker, true);
        const access: ChatAccess = { level, reason: held ? "only_in_person" : null };
        return [name, access];
      }),
    );
    expect(actual).toEqual(expected);
  };
  for (const person of PEOPLE)
    for (const [way, { inPerson }] of Object.entries(WAYS))
      test(`${person}, ${way}`, () => check(authorities.get(`${person} / ${way}`)!, person, inPerson));
  // An account with rights of its own is nobody's "themselves", so its cells have only one level.
  for (const account of ACCOUNTS) test(account, () => check(authorities.get(account)!, account, false));
  test("nobody signed in", () => check(null, null, false));

  test("a chat that does not exist answers like the chat of somebody else", async () => {
    const stranger = authorities.get("stranger / browser")!;
    expect(await chatAccess(stranger, crypto.randomUUID())).toEqual(await chatAccess(stranger, chats["private: use"]));
  });

  test("a request whose account and rights contradict each other gets nothing", async () => {
    const [owner, use] = [authorities.get("owner / browser")!, authorities.get("use / browser")!];
    const byAgent = authorities.get("owner / own agent")!;
    for (const mixed of [
      { ...owner, actor: use.actor },
      { ...owner, accessSubject: authorities.get("account with use")!.accessSubject },
      { ...byAgent, accessSubject: use.accessSubject },
      { ...authorities.get("account with use")!, accessSubject: owner.accessSubject },
      // A person's rights through an account that is not theirs.
      {
        ...owner,
        accessSubject: { type: "user" as const, userId: people.owner, delegatedByServiceAccountId: accounts["strange account"] },
      },
    ])
      expect(new Set([...(await levels(mixed, Object.values(chats))).values()].map(({ level }) => level))).toEqual(new Set(["none"]));
  });

  test("everyone who is signed in gets the level of a grant for them, and an account does not", async () => {
    const team = await agents.addTeam({ grants: [{ principal: { type: "authenticated" }, level: "read" }] });
    const support = await agents.addPrivateChats({ grants: [{ principal: { type: "authenticated" }, level: "admin" }] });
    const ids = [
      await addChat({ agentId: team.id }),
      await addChat({ agentId: support.id, privateTo: people.stranger }),
      await addChat({ agentId: support.id, privateTo: people.use }),
    ];
    const of = async (authority: RequestAuthority) => [...(await levels(authority, ids)).values()].map(({ level }) => level);
    expect(await of(authorities.get("stranger / browser")!)).toEqual(["use", "manage", "none"]);
    expect(await of(authorities.get("strange account")!)).toEqual(["none", "none", "none"]);
  });

  test("whoever loses Use loses the chats at once and gets them back with it, directly and through a group", async () => {
    const [mia, tom] = [await agents.addPerson(), await agents.addPerson()];
    const group = await addNestedGroup();
    const join = () => sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${tom}::uuid, ${group.inner}::uuid)`;
    await join();
    const [team, support] = [await agents.addTeam(), await agents.addPrivateChats()];
    const [common, ofMia, ofTom] = [
      await addChat({ agentId: team.id }),
      await addChat({ agentId: support.id, privateTo: mia }),
      await addChat({ agentId: support.id, privateTo: tom }),
    ];
    const [asMia, asTom] = [await inBrowser(mia), await inBrowser(tom)];
    const of = async (authority: RequestAuthority) =>
      [...(await levels(authority, [common, ofMia, ofTom])).values()].map(({ level }) => level);
    const direct = () => Promise.all([team, support].map(({ id }) => grantAt(id, { type: "user", userId: mia }, "read")));
    const take = (ids: string[]) => sql`DELETE FROM auth.access WHERE id IN ${sql(ids)}`;
    const nothing: ChatLevel[] = ["none", "none", "none"];

    expect(await of(asMia)).toEqual(nothing);
    const grants = await direct();
    expect(await of(asMia)).toEqual(["use", "manage", "none"]);
    await take(grants);
    expect(await of(asMia)).toEqual(nothing);
    await direct();
    expect(await of(asMia)).toEqual(["use", "manage", "none"]);

    for (const { id } of [team, support]) await grantAt(id, { type: "group", groupId: group.outer }, "read");
    expect(await of(asTom)).toEqual(["use", "none", "manage"]);
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${tom}::uuid AND group_id = ${group.inner}::uuid`;
    expect(await of(asTom)).toEqual(nothing);
    await join();
    expect(await of(asTom)).toEqual(["use", "none", "manage"]);
    // Nested groups: the inner one leaves the outer one.
    await sql`DELETE FROM auth.group_groups_v2 WHERE child_group_id = ${group.inner}::uuid`;
    expect(await of(asTom)).toEqual(nothing);
  });

  test("an account of a person with rights of its own has its own grant only while the person manages the agent", async () => {
    const mia = await agents.addPerson();
    const account = await serviceAccounts.createOwnOfPerson({ name: "Example program", userId: mia, createdBy: mia });
    if (!account.ok) throw new Error(account.error.message);
    const [team, support] = [await agents.addTeam(), await agents.addPrivateChats()];
    const own = await addChat({ accountId: account.data.id });
    const ids = [
      await addChat({ agentId: team.id }),
      await addChat({ agentId: support.id, privateTo: mia }),
      await addChat({ userId: mia }),
      own,
    ];
    const bases = await Promise.all([team, support].map(({ id }) => grantAt(id, { type: "user", userId: mia }, "admin")));
    for (const [index, { id }] of [team, support].entries()) {
      const access = await createAccess({
        principal: { type: "service_account", serviceAccountId: account.data.id },
        permission: "read",
        resourceAccess: { own: [bases[index]!], inherited: null },
      });
      if (!access.ok) throw new Error(access.error.message);
      await sql`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${id}::uuid, ${access.data.id}::uuid, ${createAiShortId()})`;
    }
    const authority = await asAccount(account.data.id);
    const of = async () => [...(await levels(authority, ids)).values()].map(({ level }) => level);
    // It belongs to the person and still sees nothing of what is theirs alone.
    expect(await of()).toEqual(["use", "none", "none", "manage"]);
    await sql`UPDATE auth.access SET permission = 'read' WHERE id = ${bases[0]!}::uuid`;
    expect(await of()).toEqual(["none", "none", "none", "manage"]);
    await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${mia}::uuid`;
    expect(await of()).toEqual(["none", "none", "none", "none"]);
  });

  test("a locked, expired or disabled account has no chat any more, also behind an open request", async () => {
    const mia = await agents.addPerson();
    const agent = await agents.addPersonal(mia);
    const account = await addAccount();
    const ids = [await addChat({ userId: mia }), await addChat({ agentId: agent.id }), await addChat({ accountId: account })];
    const [browser, byAgent, own] = [await inBrowser(mia), await asAccount(agent.accountId, mia), await asAccount(account)];
    const of = async (authority: RequestAuthority) => [...(await levels(authority, ids)).values()].map(({ level }) => level);
    const theirs: ChatLevel[] = ["manage", "manage", "none"];
    const nothing: ChatLevel[] = ["none", "none", "none"];
    const both = async () => [await of(browser), await of(byAgent)];
    expect(await both()).toEqual([theirs, theirs]);
    await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${mia}::uuid`;
    expect(await both()).toEqual([nothing, nothing]);
    await sql`UPDATE auth.users SET status = 'active', account_expires = now() - interval '1 minute' WHERE id = ${mia}::uuid`;
    expect(await both()).toEqual([nothing, nothing]);
    await sql`UPDATE auth.users SET account_expires = now() + interval '1 day' WHERE id = ${mia}::uuid`;
    expect(await both()).toEqual([theirs, theirs]);
    await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${agent.accountId}::uuid`;
    expect(await both()).toEqual([theirs, nothing]);
    expect(await of(own)).toEqual(["none", "none", "manage"]);
    await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${account}::uuid`;
    expect(await of(own)).toEqual(nothing);
  });

  test("a level that an agent cannot have gives nothing, and a transaction is asked about what it sees", async () => {
    const mia = await agents.addPerson();
    const [team, support] = [await agents.addTeam(), await agents.addPrivateChats()];
    const grants = await Promise.all([team, support].map(({ id }) => grantAt(id, { type: "user", userId: mia }, "read")));
    const ids = [await addChat({ agentId: team.id }), await addChat({ agentId: support.id, privateTo: mia })];
    const browser = await inBrowser(mia);
    const undo = new Error("undo");
    await sql
      .begin(async (tx) => {
        // Past the rule of the database that refuses this level.
        await tx`SET LOCAL session_replication_role = replica`.simple();
        await tx`UPDATE auth.access SET permission = 'write' WHERE id IN ${tx(grants)}`;
        for (const id of ids) expect(await chatAccess(browser, id, { db: tx })).toEqual({ level: "none", reason: null });
        throw undo;
      })
      .catch((error: unknown) => {
        if (error !== undo) throw error;
      });
    expect([...(await levels(browser, ids)).values()].map(({ level }) => level)).toEqual(["use", "manage"]);
  });

  test("the lists never take a level, an alias or an account that is not one", async () => {
    const browser = authorities.get("owner / browser")!;
    for (const atLeast of ["none", "admin", ""])
      expect(() => chatAccessSql(browser, { atLeast: atLeast as "read", alias: "chat" })).toThrow("known level");
    expect(() => chatAccessSql(browser, { atLeast: "read", alias: "chat; DROP" })).toThrow("alias");
    expect(
      CHAT_LEVELS.every((level) => !chatLevelReaches("write" as ChatLevel, level) && !chatLevelReaches(level, "write" as ChatLevel)),
    ).toBe(true);
  });

  test("random chats, agents and grants: the single answer and the lists always agree", async () => {
    // A fixed seed, so a difference can be repeated.
    let seed = 7320;
    const below = (limit: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
      return Math.floor((seed / 0x80000000) * limit);
    };
    const pick = <T>(values: readonly T[]) => values[below(values.length)]!;
    const crowd = [await agents.addPerson(), await agents.addPerson(), await agents.addPerson()];
    const machines = [await addAccount(), await addAccount()];
    const groups = [await addNestedGroup(), await addNestedGroup()];
    for (const { inner } of groups) {
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${pick(crowd)}::uuid, ${inner}::uuid)`;
      await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${pick(machines)}::uuid, ${inner}::uuid)`;
    }
    const principals = (): Principal[] => [
      { type: "user", userId: pick(crowd) },
      { type: "group", groupId: pick(groups).outer },
      { type: "service_account", serviceAccountId: pick(machines) },
      ...(below(6) === 0 ? [{ type: "authenticated" as const }] : []),
      { type: "public" },
    ];
    const agentIds: string[] = [];
    const personalAgents = await Promise.all(crowd.map((person) => agents.addPersonal(person)));
    for (let index = 0; index < 8; index++) {
      const grants = principals()
        .filter(() => below(2) === 0)
        .map((principal) => ({ principal, level: pick(AGENT_ACCESS_LEVELS) }));
      agentIds.push((await (below(2) ? agents.addTeam({ grants }) : agents.addPrivateChats({ grants }))).id);
    }
    const ids: string[] = [];
    for (let index = 0; index < 60; index++)
      ids.push(
        await addChat({
          ...(below(4) ? { agentId: pick([...agentIds, ...personalAgents.map(({ id }) => id)]) } : {}),
          ...(below(2) ? { privateTo: pick(crowd) } : {}),
          ...(below(3) ? { userId: pick(crowd) } : { accountId: pick(machines) }),
        }),
      );
    const seen = new Set<ChatLevel>();
    for (const [index, person] of crowd.entries())
      for (const authority of [await inBrowser(person), await asAccount(personalAgents[index]!.accountId, person)])
        for (const { level } of (await levels(authority, ids)).values()) seen.add(level);
    for (const machine of machines) for (const { level } of (await levels(await asAccount(machine), ids)).values()) seen.add(level);
    expect([...seen].sort()).toEqual([...CHAT_LEVELS].sort());
  });

  test("one question is one query, also for an agent shared with nested groups", async () => {
    const asks = [
      ["use by group / browser", chats["a chat that the group shares"], "use"],
      ["manage by group / own agent", chats["private: manage by group"], "read"],
      ["account with use by group", chats["a chat that the group shares"], "use"],
    ] as const;
    for (const [asker, chat, level] of asks) {
      let answer: ChatLevel | undefined;
      const queries = await measureSingleConnectionSql(async () => {
        answer = (await chatAccess(authorities.get(asker)!, chat)).level;
      });
      expect(answer).toBe(level);
      expect(queries).toHaveLength(1);
    }
  });

  test("a list reads a person's chats from the indexes, among thousands of others", async () => {
    // Other people with chats without an agent, and other agents with chats of their own.
    await sql`INSERT INTO auth.users (uid, provider, profile) SELECT 'crowd-' || n, 'local', 'user' FROM generate_series(1, 40) n`;
    for (let index = 0; index < 20; index++) {
      const agent = await agents.addTeam();
      await sql`INSERT INTO ai.conversations (short_id, title, agent_id) SELECT 'a' || ${index}::int || '-' || n, 'Chat', ${agent.id}::uuid
        FROM generate_series(1, 100) n`;
    }
    await sql`INSERT INTO ai.conversations (short_id, title, agent_id, private_to)
      SELECT 'p-' || uid, 'Chat', ${shared.private}::uuid, id FROM auth.users WHERE uid LIKE 'crowd-%'`;
    await sql`INSERT INTO ai.conversations (short_id, title, created_by_user_id)
      SELECT 'c-' || uid || '-' || n, 'Chat', id FROM auth.users, generate_series(1, 75) n WHERE uid LIKE 'crowd-%'`;
    await sql`ANALYZE ai.conversations`.simple();
    const plan = async (authority: RequestAuthority) => {
      const list = chatAccessSql(authority, { atLeast: "read", alias: "chat" });
      const lines = await sql<
        { "QUERY PLAN": string }[]
      >`EXPLAIN (COSTS OFF) SELECT chat.id, ${list.level} AS level FROM ai.conversations chat
        WHERE chat.archived_at IS NULL AND ${list.condition} ORDER BY chat.last_used_at DESC, chat.id LIMIT 40`;
      return lines.map((line) => line["QUERY PLAN"]).join("\n");
    };
    for (const [asker, indexes] of [
      ["use by group / browser", ["idx_ai_conversations_owner_", "idx_ai_conversations_agent", "idx_ai_conversations_private_to"]],
      ["account with use", ["idx_ai_conversations_account_sidebar", "idx_ai_conversations_agent"]],
    ] as const) {
      const text = await plan(authorities.get(asker)!);
      if (process.env.SHOW_CHAT_PLAN) console.log(`${asker}\n${text}`);
      expect(text).not.toContain("Seq Scan on conversations");
      for (const index of indexes) expect(text).toContain(index);
    }
  }, 60_000);

  test("the chats end with their agent and with their person", async () => {
    const [mia, tom] = [await agents.addPerson(), await agents.addPerson()];
    const own = await agents.addPersonal(mia);
    const [team, support] = [await agents.addTeam(), await agents.addPrivateChats()];
    const [personal, common, ofMia, ofTom, plain] = [
      await addChat({ agentId: own.id, userId: mia }),
      await addChat({ agentId: team.id, userId: mia }),
      await addChat({ agentId: support.id, privateTo: mia, userId: mia }),
      await addChat({ agentId: support.id, privateTo: tom, userId: tom }),
      await addChat({ userId: mia }),
    ];
    const left = async () => {
      const found = await sql<
        { id: string }[]
      >`SELECT id FROM ai.conversations WHERE id IN ${sql([personal, common, ofMia, ofTom, plain])}`;
      return new Set(found.map(({ id }) => id));
    };
    // The agent of the person goes with them, and so do its chats. A shared chat stays, and so does one without an agent.
    await sql`DELETE FROM auth.users WHERE id = ${mia}::uuid`;
    expect(await left()).toEqual(new Set([common, ofTom, plain]));
    expect((await chatAccess(await inBrowser(tom), plain)).level).toBe("none");
    await sql`DELETE FROM ai.agents WHERE id IN ${sql([team.id, support.id])}`;
    expect(await left()).toEqual(new Set([plain]));
  });
});
