import { afterAll, beforeAll, expect, test } from "bun:test";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import { drainQueuedMessages, enqueueChatMessage, listQueuedMessages } from "../message-queue";
import { migrateCloudAi } from "../migrate";
import { aiConversations } from "../store";
import { prepareAgents } from "./agents.test-fixture";
import { migrateCloudAgents } from "./agents-migrate";
import { addChat } from "./chat-access.test-fixture";

const COLUMNS = ["agent_id", "private_to"];
/** Every object that belongs to the two columns, with the ids that change when it is made again. */
const objects = () => sql<{ name: string; definition: string; oid: string }[]>`
  SELECT attname AS name, format_type(atttypid, atttypmod) || CASE WHEN attnotnull THEN ' not null' ELSE '' END AS definition, attnum::text AS oid
    FROM pg_attribute WHERE attrelid = 'ai.conversations'::regclass AND attname IN ${sql(COLUMNS)} AND NOT attisdropped
  UNION ALL SELECT conname, pg_get_constraintdef(oid) || CASE WHEN convalidated THEN '' ELSE ' not valid' END, oid::text FROM pg_constraint
    WHERE conrelid = 'ai.conversations'::regclass AND conkey && ARRAY(SELECT attnum FROM pg_attribute
      WHERE attrelid = 'ai.conversations'::regclass AND attname IN ${sql(COLUMNS)})
  UNION ALL SELECT relname, pg_get_indexdef(indexrelid) || CASE WHEN indisvalid THEN '' ELSE ' invalid' END, indexrelid::text || ' ' || relfilenode
    FROM pg_index JOIN pg_class ON pg_class.oid = indexrelid
    WHERE indrelid = 'ai.conversations'::regclass AND relname IN ('idx_ai_conversations_agent', 'idx_ai_conversations_private_to')
  ORDER BY 1`;
const settled = async () => expect(await settleBackgroundIndexBuilds(20_000)).toBe(true);
const addPlainChat = async (shortId: string) => {
  const [chat] = await sql<{ id: string }[]>`INSERT INTO ai.conversations (short_id, title) VALUES (${shortId}, 'Example') RETURNING id`;
  return chat!.id;
};

databaseSuite()("the columns of a chat for its agent and its person", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("chat_columns");
  });
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database?.drop();
  }, 60_000);

  test("a database of the newest release gets them, and Core of that release starts again beside them", async () => {
    // cloud-v0.102.0 has this table without the two columns; dropping a column takes its index and its reference along.
    await sql`DROP TRIGGER chat_agent_kept ON ai.conversations;
      ALTER TABLE ai.conversations DROP COLUMN agent_id, DROP COLUMN private_to`.simple();
    expect(await objects()).toHaveLength(0);
    const before = await addPlainChat("release-1");

    await migrateCloudAgents();
    await settled();
    const made = await objects();
    expect(made.map(({ name, definition }) => [name, definition])).toEqual([
      ["agent_id", "uuid"],
      ["conversations_agent_id_fkey", "FOREIGN KEY (agent_id) REFERENCES ai.agents(id) ON DELETE CASCADE"],
      ["conversations_private_to_fkey", "FOREIGN KEY (private_to) REFERENCES auth.users(id) ON DELETE CASCADE"],
      [
        "idx_ai_conversations_agent",
        "CREATE INDEX idx_ai_conversations_agent ON ai.conversations USING btree (agent_id, last_used_at DESC, id) WHERE (agent_id IS NOT NULL)",
      ],
      [
        "idx_ai_conversations_private_to",
        "CREATE INDEX idx_ai_conversations_private_to ON ai.conversations USING btree (private_to, last_used_at DESC, id) WHERE (private_to IS NOT NULL)",
      ],
      ["private_to", "uuid"],
    ]);
    const [kept] = await sql`SELECT agent_id, private_to FROM ai.conversations WHERE id = ${before}::uuid`;
    expect({ ...kept }).toEqual({ agent_id: null, private_to: null });

    const mia = await agents.addPerson();
    const support = await agents.addPrivateChats({ grants: [{ principal: { type: "user", userId: mia }, level: "read" }] });
    const chat = await addChat({ agentId: support.id, privateTo: mia });
    // The migration of these tables is the same as in cloud-v0.102.0, so this is what its Core does when it starts again.
    await migrateCloudAi();
    await settled();
    expect(await objects()).toEqual(made);
    // It knows neither column, and writes, changes and deletes chats as before.
    const after = await addPlainChat("release-2");
    await sql`UPDATE ai.conversations SET title = 'Renamed', archived_at = now() WHERE id IN ${sql([before, after, chat])}`;
    await sql`DELETE FROM ai.conversations WHERE id IN ${sql([before, after])}`;
    const [stays] = await sql`SELECT title, agent_id, private_to FROM ai.conversations WHERE id = ${chat}::uuid`;
    expect({ ...stays }).toEqual({ title: "Renamed", agent_id: support.id, private_to: mia });

    await migrateCloudAgents();
    await settled();
    expect(await objects()).toEqual(made);
    await agents.cleanUp();
  }, 60_000);

  test("a start that has nothing to add takes no lock on the chats, and a first one does not wait for its indexes", async () => {
    const reader = await sql.reserve();
    try {
      // A dump holds this lock for as long as it reads; every change of the table would wait behind it.
      await reader`BEGIN ISOLATION LEVEL REPEATABLE READ`.simple();
      await reader`LOCK TABLE ai.conversations IN ACCESS SHARE MODE`.simple();
      await migrateCloudAgents();
      await reader`COMMIT`.simple();
      // Its look at the indexes has ended, so the next start looks again.
      await settled();
      await sql`DROP INDEX ai.idx_ai_conversations_agent, ai.idx_ai_conversations_private_to`.simple();
      await reader`BEGIN ISOLATION LEVEL REPEATABLE READ`.simple();
      await reader`SELECT 1`.simple();
      await migrateCloudAgents();
      // The builds wait for the old snapshot, and chats are written meanwhile.
      await addPlainChat("during-1");
      expect((await objects()).some(({ definition }) => definition.startsWith("CREATE INDEX") && !definition.endsWith("invalid"))).toBe(
        false,
      );
      await reader`COMMIT`.simple();
    } finally {
      await reader`ROLLBACK`.simple();
      reader.release();
    }
    await settled();
    expect(
      (await objects()).filter(({ definition }) => definition.startsWith("CREATE INDEX") && !definition.endsWith("invalid")),
    ).toHaveLength(2);
  }, 60_000);

  test("while the indexes are being built, another Core starts and people go on in their chats", async () => {
    const ownerUserId = await agents.addPerson();
    const send = async (conversationId: string, text: string) => {
      await enqueueChatMessage(
        crypto.randomUUID(),
        {
          conversationId,
          modelId: "fixture",
          runConfig: { kind: "chat", input: text, toolSource: { kind: "none" } },
          userMessage: { role: "user", content: [{ type: "text", text }] },
        },
        [{ type: "text", text }],
      );
      await drainQueuedMessages(async () => {}, conversationId);
      expect(await listQueuedMessages(conversationId)).toHaveLength(0);
      return sql<{ status: string }[]>`SELECT status FROM ai.turns WHERE conversation_id = ${conversationId}::uuid`;
    };
    const inChats = async () => {
      const chat = await aiConversations.createConversation({ asker: { storedPersonId: ownerUserId } });
      expect(await send(chat.id, "Example")).toHaveLength(1);
      expect((await aiConversations.listSidebarConversations({ asker: { storedPersonId: ownerUserId } })).map(({ id }) => id)).toContain(
        chat.id,
      );
      expect(
        (await aiConversations.listConversationsPage({ asker: { storedPersonId: ownerUserId }, page: 1, perPage: 20 })).items.map(
          ({ id }) => id,
        ),
      ).toContain(chat.id);
    };
    const waiting = async () =>
      (
        await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
        AND query LIKE 'CREATE INDEX CONCURRENTLY%idx_ai_conversations_agent%'`
      ).length > 0;

    await settled();
    await sql`DROP INDEX ai.idx_ai_conversations_agent, ai.idx_ai_conversations_private_to`.simple();
    const reader = await sql.reserve();
    const tooLong = Promise.withResolvers<never>();
    const timer = setTimeout(() => tooLong.reject(new Error("Something waits for the build")), 30_000);
    try {
      // It reads nothing of the chats and only stays open, and the build waits for it.
      await reader`BEGIN ISOLATION LEVEL REPEATABLE READ`.simple();
      await reader`SELECT 1`.simple();
      await migrateCloudAgents();
      while (!(await waiting())) await Bun.sleep(10);
      // Another Core starts, of this release or of cloud-v0.102.0, whose migration of the chats is the same.
      const core = async () => {
        await migrateCloudAi();
        await migrateCloudAgents();
      };
      await Promise.race([Promise.all([core(), inChats(), inChats()]), tooLong.promise]);
      await Promise.race([inChats(), tooLong.promise]);
      expect(await waiting()).toBe(true);
    } finally {
      clearTimeout(timer);
      await reader`ROLLBACK`.simple();
      reader.release();
    }
    await settled();
    expect((await objects()).filter(({ definition }) => definition.startsWith("CREATE INDEX"))).toHaveLength(2);
  }, 60_000);
});
