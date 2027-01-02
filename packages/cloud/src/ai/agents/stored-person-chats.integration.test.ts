import { afterAll, beforeAll, expect, test } from "bun:test";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import type { Principal } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import { toPgTextArray, toPgUuidArray } from "../../services/postgres";
import { prepareAgents } from "./agents.test-fixture";
import { CHAT_LEVELS, type ChatLevel, chatCountsForPersonSql, chatLevelReaches, storedPersonChatAccessSql } from "./chat-access";
import { addChat, addRefusedChat } from "./chat-access.test-fixture";
import type { AgentAccessLevel } from "./contracts";
import { AGENT_KINDS, type AgentKind } from "./kinds";

const PEOPLE = ["owner", "use", "use by group", "manage", "manage by group", "stranger"] as const;
type Person = (typeof PEOPLE)[number];
/** What each stored person may do, whoever is not named gets nothing, and the person for whom the chat counts. */
type Row = { may: Partial<Record<Person, ChatLevel>>; counts: Person | null };

/** The table of #7320 for somebody who does not act in person, and next to it for whom the chat counts (#7525). */
const TABLE = {
  personal: { "the chat of the owner's agent": { may: { owner: "manage" }, counts: "owner" } },
  team: {
    "a chat that the group shares": {
      may: { use: "use", "use by group": "use", manage: "manage", "manage by group": "manage" },
      counts: null,
    },
  },
  private_chats: {
    "private: use": { may: { use: "read" }, counts: "use" },
    "private: use by group": { may: { "use by group": "read" }, counts: "use by group" },
    "private: manage": { may: { manage: "read" }, counts: "manage" },
    "private: manage by group": { may: { "manage by group": "read" }, counts: "manage by group" },
    // Without "Use" they cannot open it any more, but what it cost still counts for them.
    "private: stranger": { may: {}, counts: "stranger" },
  },
  "must not exist": {
    "a private chat without its person": { may: {}, counts: null },
    "a team chat with a person": { may: {}, counts: null },
    "a personal chat with a person": { may: {}, counts: null },
  },
} as const satisfies Record<AgentKind | "must not exist", Record<string, Row>>;
type ChatName = { [Kind in keyof typeof TABLE]: keyof (typeof TABLE)[Kind] }[keyof typeof TABLE];
const ROWS: Record<string, Row> = Object.assign({}, ...Object.values(TABLE));

const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The prepared row is missing");
  return id;
};
/** A group that gets the grant, and one inside it that has the member. */
const addNestedGroup = async (userId: string) => {
  const add = async () => {
    const name = `example-${crypto.randomUUID()}`;
    return idOf(await sql`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`);
  };
  const [outer, inner] = [await add(), await add()];
  await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${outer}::uuid, ${inner}::uuid)`;
  await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${userId}::uuid, ${inner}::uuid)`;
  return outer;
};

const LISTED = CHAT_LEVELS.filter((level) => level !== "none");
/** The highest level at which the lists show each chat, and proof that they show it at every lower one. */
const highest = (shown: Map<ChatLevel, Set<string>>, key: string): ChatLevel => {
  const level = LISTED.findLast((each) => shown.get(each)?.has(key)) ?? "none";
  for (const each of LISTED) expect(shown.get(each)?.has(key) === true).toBe(chatLevelReaches(level, each));
  return level;
};
/** Asked with the ID, one person after the other. */
const byId = async (person: string | null, chatIds: readonly string[]): Promise<ChatLevel[]> => {
  const shown = new Map<ChatLevel, Set<string>>();
  for (const atLeast of LISTED) {
    const rows = await sql<{ id: string }[]>`SELECT chat.id FROM ai.conversations chat
      WHERE ${storedPersonChatAccessSql(person, { atLeast, alias: "chat" })}`;
    shown.set(atLeast, new Set(rows.map(({ id }) => id)));
  }
  return chatIds.map((id) => highest(shown, id));
};
/** Asked with a column, for all persons in one statement. The rule itself uses `a` and `agent` for tables of its own. */
const byColumn = async (persons: readonly (string | null)[], chatIds: readonly string[]): Promise<ChatLevel[][]> => {
  const shown = new Map<ChatLevel, Set<string>>();
  for (const atLeast of LISTED) {
    const may = storedPersonChatAccessSql(sql`a.user_id`, { atLeast, alias: "c" });
    const rows = await sql<{ key: string }[]>`SELECT a.position || ' ' || c.id AS key
      FROM unnest(${toPgTextArray(persons.map((person) => person ?? ""))}::text[]) WITH ORDINALITY listed(id, position)
      CROSS JOIN LATERAL (SELECT NULLIF(listed.id, '')::uuid AS user_id, listed.position) a
      JOIN ai.conversations c ON c.id = ANY(${toPgUuidArray([...chatIds])}::uuid[]) WHERE ${may}`;
    shown.set(atLeast, new Set(rows.map(({ key }) => key)));
  }
  return persons.map((_, index) => chatIds.map((id) => highest(shown, `${index + 1} ${id}`)));
};

databaseSuite()("the questions about a chat without a request", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  const people = {} as Record<Person, string>;
  const chats = {} as Record<ChatName, string>;
  const everybody = () => PEOPLE.map((person) => people[person]);

  beforeAll(async () => {
    database = await useMigratedDatabase("stored_person_chats");
    for (const person of PEOPLE) people[person] = await agents.addPerson(`Example ${person}`);
    const personal = await agents.addPersonal(people.owner);
    const [using, managing] = [await addNestedGroup(people["use by group"]), await addNestedGroup(people["manage by group"])];
    const grants: { principal: Principal; level: AgentAccessLevel }[] = [
      { principal: { type: "user", userId: people.use }, level: "read" },
      { principal: { type: "group", groupId: using }, level: "read" },
      { principal: { type: "user", userId: people.manage }, level: "admin" },
      { principal: { type: "group", groupId: managing }, level: "admin" },
    ];
    const [team, support] = [await agents.addTeam({ grants }), await agents.addPrivateChats({ grants })];
    chats["the chat of the owner's agent"] = await addChat({ agentId: personal.id });
    chats["a chat that the group shares"] = await addChat({ agentId: team.id });
    for (const person of ["use", "use by group", "manage", "manage by group", "stranger"] as const)
      chats[`private: ${person}`] = await addChat({ agentId: support.id, privateTo: people[person] });
    chats["a private chat without its person"] = await addRefusedChat({ agentId: support.id });
    chats["a team chat with a person"] = await addRefusedChat({ agentId: team.id, privateTo: people.use });
    chats["a personal chat with a person"] = await addRefusedChat({ agentId: personal.id, privateTo: people.owner });
  }, 60_000);
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database?.drop();
  }, 60_000);

  test("the table has a row for every kind of agent", () => {
    expect(Object.keys(TABLE).sort()).toEqual([...Object.keys(AGENT_KINDS), "must not exist"].sort());
    expect(Object.keys(ROWS).sort()).toEqual(Object.keys(chats).sort());
  });

  const ids = () => Object.values(chats);
  /** `may`: the row's levels for the people, by the ID and by a column. */
  const check = async (may: (row: Row, person: Person) => ChatLevel) => {
    const expected = PEOPLE.map((person) => Object.keys(chats).map((name) => may(ROWS[name]!, person)));
    const single: ChatLevel[][] = [];
    for (const person of everybody()) single.push(await byId(person, ids()));
    expect(single).toEqual(expected);
    expect(await byColumn(everybody(), ids())).toEqual(expected);
    const rows = await sql<{ id: string; person: string | null }[]>`SELECT c.id, ${chatCountsForPersonSql("c")} AS person
      FROM ai.conversations c WHERE c.id = ANY(${toPgUuidArray(ids())}::uuid[])`;
    const counted = new Map(rows.map((row) => [row.id, PEOPLE.find((person) => people[person] === row.person) ?? row.person]));
    // Whom a chat counts for does not change with their account.
    expect(Object.fromEntries(Object.entries(chats).map(([name, id]) => [name, counted.get(id)]))).toEqual(
      Object.fromEntries(Object.entries(ROWS).map(([name, { counts }]) => [name, counts])),
    );
  };
  const setAll = (status: "active" | "locked", expired = false) => sql`UPDATE auth.users
    SET status = ${status}, account_expires = ${expired ? sql`now() - interval '1 minute'` : sql`NULL`}
    WHERE id = ANY(${toPgUuidArray(everybody())}::uuid[])`;

  test("everybody with an account that counts", () => check((row, person) => row.may[person] ?? "none"));
  test("everybody locked or expired, and back again", async () => {
    try {
      await setAll("locked");
      await check(() => "none");
      await setAll("active", true);
      await check(() => "none");
    } finally {
      await setAll("active");
    }
    await check((row, person) => row.may[person] ?? "none");
  });

  test("`ownAgentOnly` leaves only the chats of agents that belong to the person, by the ID and by a column", async () => {
    const own = async (person: string) => {
      const question = { atLeast: "read", alias: "chat", ownAgentOnly: true } as const;
      const [single, column] = await Promise.all(
        [person, sql`${person}::uuid`].map(
          (asked) => sql<{ id: string }[]>`SELECT chat.id FROM ai.conversations chat
            WHERE chat.id = ANY(${toPgUuidArray(ids())}::uuid[]) AND ${storedPersonChatAccessSql(asked, question)}`,
        ),
      );
      expect(column).toEqual(single!);
      return single!.map(({ id }) => Object.keys(chats).find((name) => chats[name as ChatName] === id));
    };
    for (const person of PEOPLE)
      expect([person, await own(people[person])]).toEqual([person, person === "owner" ? ["the chat of the owner's agent"] : []]);
  });

  test("an entry for everybody who is signed in opens nothing to nobody, and to no account that does not count", async () => {
    const grants = [{ principal: { type: "authenticated" as const }, level: "read" as const }];
    const [team, support] = [await agents.addTeam({ grants }), await agents.addPrivateChats({ grants })];
    const [active, locked, expired, deleted] = [
      await agents.addPerson(),
      await agents.addPerson(),
      await agents.addPerson(),
      await agents.addPerson(),
    ];
    const chatIds = [
      await addChat({ agentId: team.id }),
      await addChat({ agentId: support.id, privateTo: active }),
      await addChat({ agentId: support.id, privateTo: locked }),
      await addChat({ agentId: support.id, privateTo: expired }),
    ];
    await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${locked}::uuid`;
    await sql`UPDATE auth.users SET account_expires = now() - interval '1 minute' WHERE id = ${expired}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${deleted}::uuid`;
    const nothing: ChatLevel[] = ["none", "none", "none", "none"];
    const persons = [active, locked, expired, deleted, crypto.randomUUID(), null];
    // "Use" at both agents, and only `read` in the private chat.
    const expected: ChatLevel[][] = [["use", "read", "none", "none"], ...persons.slice(1).map(() => nothing)];
    const single: ChatLevel[][] = [];
    for (const person of persons) single.push(await byId(person, chatIds));
    expect(single).toEqual(expected);
    expect(await byColumn(persons, chatIds)).toEqual(expected);
  });

  test("a level or an alias that is not one is refused, with every kind of person", () => {
    for (const atLeast of ["none", "admin", ""])
      for (const person of [people.owner, sql`c.private_to`])
        expect(() => storedPersonChatAccessSql(person, { atLeast: atLeast as "read", alias: "chat" })).toThrow("known level");
    expect(() => storedPersonChatAccessSql(people.owner, { atLeast: "read", alias: "chat; DROP" })).toThrow("alias");
    expect(() => chatCountsForPersonSql("chat; DROP")).toThrow("alias");
  });
});
