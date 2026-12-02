import { afterAll, beforeAll, expect, test } from "bun:test";
import { databaseSuite, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { migrateAiConversationOwners } from "./conversation-owners-migrate";

databaseSuite()("upgrade person-only conversation ownership", () => {
  let fresh: Awaited<ReturnType<typeof useFreshDatabase>>;
  beforeAll(async () => {
    fresh = await useFreshDatabase("ai_chat_owners");
    await sql`CREATE SCHEMA auth`;
    await sql`CREATE TABLE auth.users(id UUID PRIMARY KEY)`;
    await sql`CREATE TABLE auth.service_accounts(id UUID PRIMARY KEY)`;
    await sql`CREATE SCHEMA ai`;
    await sql`CREATE TABLE ai.conversations (
      id UUID PRIMARY KEY, created_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      archived_at TIMESTAMPTZ, place_type TEXT, place_id TEXT
    )`;
    await sql`CREATE TABLE ai.conversation_creations (
      owner_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      request_id UUID NOT NULL, input_hash TEXT NOT NULL,
      conversation_id UUID REFERENCES ai.conversations(id) ON DELETE SET NULL,
      CONSTRAINT legacy_person_creation_identity PRIMARY KEY(owner_user_id,request_id)
    )`;
  });
  afterAll(async () => {
    await sql.close();
    await fresh?.drop();
  });

  test("existing owners, orphaned history and deletion receipts survive the upgrade and its repeat", async () => {
    const user = crypto.randomUUID();
    const chat = crypto.randomUUID();
    const orphan = crypto.randomUUID();
    const request = crypto.randomUUID();
    const deleted = crypto.randomUUID();
    await sql`INSERT INTO auth.users(id) VALUES (${user}::uuid)`;
    await sql`INSERT INTO ai.conversations(id,created_by_user_id) VALUES (${chat}::uuid,${user}::uuid),(${orphan}::uuid,NULL)`;
    await sql`INSERT INTO ai.conversation_creations(owner_user_id,request_id,input_hash,conversation_id)
      VALUES (${user}::uuid,${request}::uuid,'live',${chat}::uuid),(${user}::uuid,${deleted}::uuid,'deleted',NULL)`;
    await migrateAiConversationOwners(sql);
    await migrateAiConversationOwners(sql);
    expect(
      await sql<{ id: string; created_by_user_id: string | null }[]>`SELECT id,created_by_user_id FROM ai.conversations ORDER BY id`,
    ).toEqual(
      [
        { id: chat, created_by_user_id: user },
        { id: orphan, created_by_user_id: null },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    );
    const replay = await sql`INSERT INTO ai.conversation_creations(owner_user_id,request_id,input_hash)
      VALUES (${user}::uuid,${request}::uuid,'changed') ON CONFLICT(owner_user_id,request_id) DO NOTHING RETURNING request_id`;
    expect(replay).toHaveLength(0);
    expect(
      await sql<
        { input_hash: string; conversation_id: string | null }[]
      >`SELECT input_hash,conversation_id FROM ai.conversation_creations WHERE request_id=${deleted}::uuid`,
    ).toEqual([{ input_hash: "deleted", conversation_id: null }]);
    await sql`INSERT INTO auth.service_accounts(id) VALUES (${user}::uuid)`;
    await sql`INSERT INTO ai.conversation_creations(owner_service_account_id,request_id,input_hash)
      VALUES (${user}::uuid,${request}::uuid,'agent') ON CONFLICT(owner_service_account_id,request_id) DO NOTHING`;
    expect(await sql`SELECT 1 FROM ai.conversation_creations WHERE request_id=${request}::uuid`).toHaveLength(2);
  });

  test("an interrupted validation resumes without waiting on ordinary writers", async () => {
    await sql`ALTER TABLE ai.conversations DROP CONSTRAINT ai_conversations_typed_owner`;
    await sql`ALTER TABLE ai.conversations ADD CONSTRAINT ai_conversations_typed_owner
      CHECK (num_nonnulls(created_by_user_id,created_by_service_account_id)<=1) NOT VALID`;
    const writer = await sql.reserve();
    try {
      await writer`BEGIN`;
      await writer`LOCK TABLE ai.conversations IN ROW EXCLUSIVE MODE`;
      await migrateAiConversationOwners(sql);
      const [constraint] = await sql<{ convalidated: boolean }[]>`SELECT convalidated FROM pg_constraint
        WHERE conrelid='ai.conversations'::regclass AND conname='ai_conversations_typed_owner'`;
      expect(constraint?.convalidated).toBe(true);
    } finally {
      await writer`ROLLBACK`;
      writer.release();
    }
  });
});
