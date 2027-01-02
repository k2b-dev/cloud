import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import { migrateCloudAi } from "../migrate";
import { createAiShortId } from "../short-id";
import { prepareAgents } from "./agents.test-fixture";
import { migrateCloudAgents } from "./agents-migrate";
import { hasChatsFromBefore, switchOnChatRules } from "./chats-migrate";
import { toChatsFromBefore } from "./former-chats.test-fixture";
import { addMainChats } from "./main-chats";

/** What an installation of an earlier release has at a chat and a new database does not. */
const FORMER = ["created_by_user_id", "created_by_service_account_id", "draft_content", "draft_revision", "draft_updated_at"];

/** Everything that stands at the two tables, with the ids that change when it is made again. */
const objects = () => sql<{ name: string; definition: string; oid: string }[]>`
  SELECT relation.relname || '.' || attname AS name, format_type(atttypid, atttypmod) || CASE WHEN attnotnull THEN ' not null' ELSE '' END AS definition,
    attnum::text AS oid FROM pg_attribute JOIN pg_class relation ON relation.oid = attrelid
    WHERE attrelid IN ('ai.conversations'::regclass, 'ai.conversation_creations'::regclass) AND attnum > 0 AND NOT attisdropped
  UNION ALL SELECT conname, pg_get_constraintdef(oid) || CASE WHEN convalidated THEN '' ELSE ' not valid' END, oid::text FROM pg_constraint
    WHERE conrelid IN ('ai.conversations'::regclass, 'ai.conversation_creations'::regclass)
  UNION ALL SELECT relname, pg_get_indexdef(indexrelid) || CASE WHEN indisvalid THEN '' ELSE ' invalid' END, indexrelid::text || ' ' || relfilenode
    FROM pg_index JOIN pg_class ON pg_class.oid = indexrelid
    WHERE indrelid IN ('ai.conversations'::regclass, 'ai.conversation_creations'::regclass)
  UNION ALL SELECT tgname, pg_get_triggerdef(oid), oid::text FROM pg_trigger WHERE tgrelid = 'ai.conversations'::regclass AND NOT tgisinternal
  ORDER BY 1, 2`;
const definitions = async () => Object.fromEntries((await objects()).map(({ name, definition }) => [name, definition]));

const migrate = async () => {
  await migrateCloudAi();
  await migrateCloudAgents();
  expect(await settleBackgroundIndexBuilds(20_000)).toBe(true);
};

type Chat = {
  agent_id?: string;
  private_to?: string;
  is_main?: boolean;
  archived_at?: Date;
  place_type?: string;
  place_id?: string;
  created_by_user_id?: string;
};
const insert = async (chat: Chat, db: typeof sql = sql) => {
  const [row] = await db<{ id: string }[]>`INSERT INTO ai.conversations ${db({ short_id: createAiShortId(), ...chat })} RETURNING id`;
  return row!.id;
};
const mainChatOf = async (agentId: string) => {
  const rows = await sql<{ id: string }[]>`SELECT id FROM ai.conversations WHERE agent_id = ${agentId}::uuid AND is_main`;
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
};

databaseSuite()("the tables of the chats", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("chats");
  });
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database?.drop();
  }, 60_000);

  test("a new database has the rules from its first start and nothing from before agents", async () => {
    expect(await hasChatsFromBefore(sql)).toBe(false);
    const stored = await definitions();
    for (const name of FORMER) expect(stored[`conversations.${name}`]).toBeUndefined();
    expect(stored).toMatchObject({
      "conversations.agent_id": "uuid not null",
      "conversations.private_to": "uuid",
      "conversations.is_main": "boolean not null",
      conversations_agent_id_fkey: "FOREIGN KEY (agent_id) REFERENCES ai.agents(id) ON DELETE CASCADE",
      conversations_private_to_fkey: "FOREIGN KEY (private_to) REFERENCES auth.users(id) ON DELETE CASCADE",
      ai_conversations_main_check: "CHECK (((NOT is_main) OR (archived_at IS NULL)))",
      uniq_ai_conversations_main:
        "CREATE UNIQUE INDEX uniq_ai_conversations_main ON ai.conversations USING btree (agent_id, private_to) NULLS NOT DISTINCT WHERE is_main",
      uniq_ai_conversations_place:
        "CREATE UNIQUE INDEX uniq_ai_conversations_place ON ai.conversations USING btree (agent_id, private_to, place_type, place_id) NULLS NOT DISTINCT WHERE ((archived_at IS NULL) AND (place_type IS NOT NULL))",
      "conversation_creations.agent_id": "uuid not null",
      "conversation_creations.owner_user_id": "uuid not null",
      conversation_creations_agent_id_fkey: "FOREIGN KEY (agent_id) REFERENCES ai.agents(id) ON DELETE CASCADE",
    });
    expect(stored["conversation_creations.owner_service_account_id"]).toBeUndefined();
    expect((await objects()).filter(({ definition }) => definition.startsWith("PRIMARY KEY")).map(({ definition }) => definition)).toEqual([
      "PRIMARY KEY (owner_user_id, request_id, agent_id)",
      "PRIMARY KEY (id)",
    ]);
    expect((await objects()).filter(({ definition }) => /invalid|not valid/.test(definition))).toEqual([]);
  });

  test("a start that has nothing to add changes nothing and waits for nobody who reads the chats", async () => {
    const before = await objects();
    const reader = await sql.reserve();
    try {
      // A dump holds this lock for as long as it reads; every change of the table would wait behind it.
      await reader`BEGIN ISOLATION LEVEL REPEATABLE READ`.simple();
      await reader`LOCK TABLE ai.conversations, ai.conversation_creations IN ACCESS SHARE MODE`.simple();
      await migrateCloudAgents();
      await switchOnChatRules(sql);
      await reader`COMMIT`.simple();
    } finally {
      await reader`ROLLBACK`.simple();
      reader.release();
    }
    await migrate();
    expect(await objects()).toEqual(before);
  }, 60_000);

  describe("the database refuses", () => {
    const own = prepareAgents();
    let [anna, ben, personal, team, support] = ["", "", "", "", ""];
    beforeAll(async () => {
      [anna, ben] = [await own.addPerson("Anna"), await own.addPerson("Ben")];
      personal = (await own.addPersonal(anna)).id;
      team = (await own.addTeam()).id;
      support = (await own.addPrivateChats()).id;
      await insert({ agent_id: support, private_to: anna, is_main: true });
    });
    afterAll(() => own.cleanUp());

    const archived_at = new Date("2026-12-01T12:00:00Z");
    const refused: [string, string, () => Promise<unknown>][] = [
      ["a chat without an agent", "23502", () => insert({})],
      ["a second main chat of a personal agent", "23505", () => insert({ agent_id: personal, is_main: true })],
      ["a second main chat of a team agent", "23505", () => insert({ agent_id: team, is_main: true })],
      ["a second private chat for the same person", "23505", () => insert({ agent_id: support, private_to: anna, is_main: true })],
      ["a private chat without its person", "23514", () => insert({ agent_id: support, is_main: true })],
      ["a thread at an agent with private chats", "23514", () => insert({ agent_id: support, private_to: ben })],
      ["a person in a chat of a team", "23514", () => insert({ agent_id: team, private_to: ben })],
      ["a person in a chat of a personal agent", "23514", () => insert({ agent_id: personal, private_to: anna })],
      [
        "an archived main chat",
        "23514",
        async () => sql`UPDATE ai.conversations SET archived_at = now() WHERE id = ${await mainChatOf(team)}::uuid`,
      ],
      ["a new main chat that is archived", "23514", () => insert({ agent_id: support, private_to: ben, is_main: true, archived_at })],
      [
        "another agent for a chat",
        "23514",
        async () => sql`UPDATE ai.conversations SET agent_id = ${personal}::uuid WHERE id = ${await insert({ agent_id: team })}::uuid`,
      ],
      [
        "another person for a private chat",
        "23514",
        () => sql`UPDATE ai.conversations SET private_to = ${ben}::uuid WHERE agent_id = ${support}::uuid AND private_to = ${anna}::uuid`,
      ],
      [
        "a main chat that becomes a thread",
        "23514",
        async () => sql`UPDATE ai.conversations SET is_main = false WHERE id = ${await mainChatOf(team)}::uuid`,
      ],
      [
        "a thread that becomes a main chat",
        "23514",
        async () => {
          const thread = await insert({ agent_id: personal });
          return sql.begin(async (tx) => {
            await tx`DELETE FROM ai.conversations WHERE agent_id = ${personal}::uuid AND is_main`;
            await tx`UPDATE ai.conversations SET is_main = true WHERE id = ${thread}::uuid`;
          });
        },
      ],
      [
        "a request without its agent",
        "23502",
        () => sql`INSERT INTO ai.conversation_creations (owner_user_id, request_id, input_hash)
          VALUES (${anna}::uuid, ${crypto.randomUUID()}::uuid, 'example')`,
      ],
    ];
    test.each(refused)("%s", async (_, errno, attempt) => {
      await expect((async () => void (await attempt()))()).rejects.toMatchObject({ errno });
    });

    test("only these: another person, another thread and an archived thread are fine", async () => {
      await insert({ agent_id: support, private_to: ben, is_main: true });
      await insert({ agent_id: team });
      await insert({ agent_id: team, archived_at });
      await insert({ agent_id: personal });
    });

    test("the same place twice for an agent and a person, but not beside an archived one or at another agent", async () => {
      const place = { place_type: "fixture.resource", place_id: "One", place_title: "One" };
      await insert({ agent_id: team, ...place, archived_at });
      await insert({ agent_id: team, ...place });
      await insert({ agent_id: personal, ...place });
      await expect(insert({ agent_id: team, ...place })).rejects.toMatchObject({ errno: "23505" });
    });

    test("a request counts once for its person and its agent", async () => {
      const requestId = crypto.randomUUID();
      const add = (agentId: string) => sql`INSERT INTO ai.conversation_creations (owner_user_id, request_id, agent_id, input_hash)
        VALUES (${anna}::uuid, ${requestId}::uuid, ${agentId}::uuid, 'example') ON CONFLICT DO NOTHING RETURNING request_id`;
      await Promise.all([add(team), add(team), add(personal)]);
      expect(await sql`SELECT 1 FROM ai.conversation_creations WHERE request_id = ${requestId}::uuid`).toHaveLength(2);
    });
  });

  test("a chat and the requests for it end with their agent, and a private chat with its person", async () => {
    const own = prepareAgents();
    const [anna, ben] = [await own.addPerson("Anna"), await own.addPerson("Ben")];
    const [team, support] = [await own.addTeam(), await own.addPrivateChats()];
    const thread = await insert({ agent_id: team.id });
    await sql`INSERT INTO ai.conversation_creations (owner_user_id, request_id, agent_id, input_hash, conversation_id)
      VALUES (${anna}::uuid, ${crypto.randomUUID()}::uuid, ${team.id}::uuid, 'example', ${thread}::uuid)`;
    await insert({ agent_id: support.id, private_to: anna, is_main: true });
    const bens = await insert({ agent_id: support.id, private_to: ben, is_main: true });
    await sql`DELETE FROM ai.agents WHERE id = ${team.id}::uuid`;
    expect(await sql`SELECT 1 FROM ai.conversations WHERE agent_id = ${team.id}::uuid`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM ai.conversation_creations WHERE owner_user_id = ${anna}::uuid`).toHaveLength(0);
    await sql`DELETE FROM auth.users WHERE id = ${anna}::uuid`;
    expect((await sql<{ id: string }[]>`SELECT id FROM ai.conversations WHERE agent_id = ${support.id}::uuid`).map(({ id }) => id)).toEqual(
      [bens],
    );
    await own.cleanUp();
  });

  test("main chats: each agent gets one and keeps it, also from two callers at once, and one with private chats gets none", async () => {
    const own = prepareAgents();
    const anna = await own.addPerson("Anna");
    const [personal, team, support] = [await own.addPersonal(anna), await own.addTeam(), await own.addPrivateChats()];
    const ids = [personal.id, team.id, support.id];
    const kept = [await mainChatOf(personal.id), await mainChatOf(team.id)];
    expect(await sql.begin((tx) => addMainChats(tx, ids))).toBe(0);
    expect([await mainChatOf(personal.id), await mainChatOf(team.id)]).toEqual(kept);

    await sql`DELETE FROM ai.conversations WHERE agent_id IN ${sql(ids)}`;
    const first = await sql.reserve();
    try {
      await first`BEGIN`;
      expect(await addMainChats(first, ids)).toBe(2);
      const second = sql.begin((tx) => addMainChats(tx, ids));
      // The second one sees no main chat yet and waits for the first one at the index.
      for (;;) {
        const waiting = await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
          AND query LIKE 'INSERT INTO ai.conversations%'`;
        if (waiting.length) break;
        await Bun.sleep(10);
      }
      await first`COMMIT`;
      expect(await second).toBe(0);
    } finally {
      await first`ROLLBACK`.simple();
      first.release();
    }
    await mainChatOf(personal.id);
    await mainChatOf(team.id);
    expect(await sql`SELECT 1 FROM ai.conversations WHERE agent_id = ${support.id}::uuid`).toHaveLength(0);
    await own.cleanUp();
  }, 30_000);

  test("an installation from before agents starts with both forms, and gets the rules all at once or not at all", async () => {
    const fresh = await definitions();
    const [anna, ben] = [await agents.addPerson("Anna"), await agents.addPerson("Ben")];
    await toChatsFromBefore();
    // cloud-v0.102.0 has nothing of agents at a chat. Dropping a column takes its index and its reference along.
    await sql`DROP TRIGGER chat_agent_kept ON ai.conversations; DROP TRIGGER chat_fits_agent ON ai.conversations;
      DROP TRIGGER ai_live_conversations_changed ON ai.conversations;
      ALTER TABLE ai.conversation_creations DROP COLUMN agent_id;
      ALTER TABLE ai.conversations DROP COLUMN agent_id, DROP COLUMN private_to, DROP COLUMN is_main`.simple();
    const chats = [await insert({ created_by_user_id: anna }), await insert({ created_by_user_id: ben })];
    const requestId = crypto.randomUUID();
    await sql`INSERT INTO ai.conversation_creations (owner_user_id, request_id, input_hash, conversation_id)
      VALUES (${anna}::uuid, ${requestId}::uuid, 'example', ${chats[0]!}::uuid)`;
    expect(await hasChatsFromBefore(sql)).toBe(true);

    // Twice, because the changeover can fail, and the next start begins again.
    await migrate();
    const waiting = await objects();
    await migrate();
    expect(await objects()).toEqual(waiting);
    expect(waiting.find(({ name }) => name === "conversations.agent_id")?.definition).toBe("uuid");
    expect(waiting.some(({ name }) => name === "ai_conversations_main_check" || name === "uniq_ai_conversations_main")).toBe(false);
    expect([...(await sql`SELECT id FROM ai.conversations WHERE agent_id IS NULL AND NOT is_main`)]).toHaveLength(2);

    const personal = { [anna]: (await agents.addPersonal(anna)).id, [ben]: (await agents.addPersonal(ben)).id };
    const convert = (people: string[]) =>
      sql.begin(async (tx) => {
        for (const person of people) {
          await tx`UPDATE ai.conversations SET agent_id = ${personal[person]!}::uuid WHERE created_by_user_id = ${person}::uuid`;
          await tx`UPDATE ai.conversation_creations SET agent_id = ${personal[person]!}::uuid WHERE owner_user_id = ${person}::uuid`;
        }
        await tx`SET CONSTRAINTS ALL IMMEDIATE`.simple();
        await switchOnChatRules(tx);
        await tx`ALTER TABLE ai.conversations DROP COLUMN created_by_user_id, DROP COLUMN created_by_service_account_id,
          DROP COLUMN draft_content, DROP COLUMN draft_revision, DROP COLUMN draft_updated_at`.simple();
      });
    // Ben's chat has no agent yet, so everything stays as it was.
    await expect(convert([anna])).rejects.toMatchObject({ errno: "23502" });
    expect(await objects()).toEqual(waiting);

    await convert([anna, ben]);
    const converted = await definitions();
    expect(converted).toEqual(fresh);
    await migrate();
    expect(await definitions()).toEqual(fresh);
    expect([...(await sql`SELECT request_id FROM ai.conversation_creations WHERE agent_id = ${personal[anna]!}::uuid`)]).toEqual([
      { request_id: requestId },
    ]);
    for (const id of chats) expect(await sql`SELECT 1 FROM ai.conversations WHERE id = ${id}::uuid AND NOT is_main`).toHaveLength(1);
    await agents.cleanUp();
  }, 60_000);
});
