import { afterAll, beforeAll, expect, test } from "bun:test";
import { databaseSuite, testInfra, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { defaultAgentId } from "./agents/agents.test-fixture";
import { aiFileStore } from "./files-store";
import { AiInvalidationSchema } from "./live-events";
import { migrateCloudAi } from "./migrate";
import { aiConversations } from "./store";

const suite = databaseSuite();
let database: Awaited<ReturnType<typeof useFreshDatabase>> | undefined;

// The file owns a private database: it migrates from an empty one, and its row counts cover every user.
beforeAll(async () => {
  if (!testInfra.database) return;
  database = await useFreshDatabase("ai_live");
});

afterAll(async () => {
  if (!database) return;
  await sql.close();
  await database.drop();
});

/** A person with their agent, whose main chat is the first change of their AI data. */
const insertUser = async (label: string): Promise<string> => {
  const suffix = crypto.randomUUID();
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
    VALUES (${`ai-live-${label}-${suffix}`}, 'local', 'user', ${`AI Live ${label}`}, ${`ai-live-${suffix}@example.test`}, 'AI', 'Live')
    RETURNING id
  `;
  await defaultAgentId(row!.id);
  return row!.id;
};

/** The AI live updates pending for one user, as the Assistant receives their data. */
const updatesFor = async (userId: string) => {
  const rows = await sql<{ ordering_key: string; payload: { v: number; k: string; d: unknown } }[]>`
    SELECT ordering_key, payload FROM events.outbox
    WHERE kind = 'live' AND app_id = 'core' AND ordering_key = ${`u:${userId}`}
    ORDER BY seq
  `;
  return rows.map((row) => {
    expect(row.payload).toMatchObject({ v: 1, k: row.ordering_key });
    return AiInvalidationSchema.parse(row.payload.d);
  });
};

const clearUpdates = () => sql`DELETE FROM events.outbox WHERE kind = 'live' AND app_id = 'core'`;

/** The function body of releases before AI moved to the platform outbox, as an older Core installs it. */
const installPreviousFunction = () => sql`
  CREATE OR REPLACE FUNCTION ai.enqueue_live_for_user(
    p_change_id UUID, p_user_id UUID, p_conversation_short_id TEXT, p_project_short_id TEXT, p_domains TEXT[]
  ) RETURNS void AS $$
  BEGIN
    IF p_user_id IS NULL OR cardinality(p_domains) = 0 THEN RETURN; END IF;
    INSERT INTO ai.live_invalidation_outbox (change_id, audience_user_id, conversation_short_id, project_short_id, domains)
    VALUES (p_change_id, p_user_id, p_conversation_short_id, p_project_short_id,
      ARRAY(SELECT DISTINCT domain FROM unnest(p_domains) domain ORDER BY domain));
  END
  $$ LANGUAGE plpgsql
`;

suite("AI live updates in the platform outbox", () => {
  test("the AI migration refuses to run before Core's events migration, and Core's setup runs them in that order", async () => {
    await expect(migrateCloudAi()).rejects.toThrow(/Run Core's events migration before the AI migration/);
    const [schema] = await sql<{ exists: boolean }[]>`SELECT to_regnamespace('ai') IS NOT NULL AS exists`;
    expect(schema?.exists).toBe(false);

    const { runCoreSetup } = await import("../../../../apps/cloud/services/core/src/runtime-helpers");
    await runCoreSetup();
    const ownerId = await insertUser("first");
    await clearUpdates();
    await aiConversations.createConversation({ asker: { storedPersonId: ownerId } });
    expect(await updatesFor(ownerId)).toHaveLength(1);
  });

  test("keeps only the global live-enqueue function signature", async () => {
    const rows = await sql<{ arguments: string }[]>`
      SELECT pg_get_function_identity_arguments(procedure.oid) AS arguments
      FROM pg_proc procedure
      JOIN pg_namespace namespace ON namespace.oid = procedure.pronamespace
      WHERE namespace.nspname = 'ai' AND procedure.proname = 'enqueue_live_for_user'
    `;
    expect(rows.map((row) => row.arguments)).toEqual([
      "p_change_id uuid, p_user_id uuid, p_conversation_short_id text, p_project_short_id text, p_domains text[]",
    ]);
  });

  test("a conversation change reaches only its owner, in the transaction of the change", async () => {
    const ownerId = await insertUser("owner");
    const otherId = await insertUser("other");
    await clearUpdates();
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: ownerId } });
    const [created] = await updatesFor(ownerId);
    expect(created).toMatchObject({ type: "ai.invalidated", conversationId: conversation.shortId });
    expect(created?.domains).toEqual(["conversation-detail", "conversation-list"]);
    expect(await updatesFor(otherId)).toEqual([]);

    await aiFileStore.write({
      conversationId: conversation.id,
      path: "/photo.png",
      bytes: new Uint8Array([1, 2, 3]),
      mediaType: "image/png",
      origin: "user",
    });
    expect((await updatesFor(ownerId)).flatMap((update) => update.domains)).toContain("conversation-files");

    const before = (await updatesFor(ownerId)).length;
    await expect(
      sql.begin(async (tx) => {
        await tx`UPDATE ai.conversations SET title = 'rolled back' WHERE id = ${conversation.id}::uuid`;
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await updatesFor(ownerId)).toHaveLength(before);
    expect((await aiConversations.getConversationUnchecked({ conversationId: conversation.id }))?.title).toBe("New chat");
  });

  test("an older Core that starts again writes to the previous table until the next current Core migrates", async () => {
    const ownerId = await insertUser("rollback");
    await clearUpdates();
    await installPreviousFunction();

    // Meanwhile updates go to the previous table, which no current Core publishes.
    await aiConversations.createConversation({ asker: { storedPersonId: ownerId } });
    expect(await updatesFor(ownerId)).toEqual([]);
    const [previous] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM ai.live_invalidation_outbox WHERE audience_user_id = ${ownerId}::uuid
    `;
    expect(previous?.count).toBe(1);

    await migrateCloudAi();
    await aiConversations.createConversation({ asker: { storedPersonId: ownerId } });
    expect(await updatesFor(ownerId)).toHaveLength(1);
  });
});
