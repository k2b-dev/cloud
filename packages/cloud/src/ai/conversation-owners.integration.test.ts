import { beforeAll, expect, test } from "bun:test";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { sql } from "../runtime/clients";
import { asAccount } from "./agents/chat-access.test-fixture";
import { migrateCloudAi } from "./migrate";
import { createAiShortId } from "./short-id";
import { aiConversations } from "./store";

type OwnerConstraintFixture = { id: string; requestId: string; shortId: string };

databaseSuite()("typed conversation ownership", () => {
  beforeAll(migrateCloudAi);

  test("the schema keeps user ownership and adds a distinct service-account owner", async () => {
    const columns = await sql<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='ai' AND table_name='conversations'
        AND column_name IN ('created_by_user_id','created_by_service_account_id')
      ORDER BY column_name`;
    expect(columns.map((row) => row.column_name)).toEqual(["created_by_service_account_id", "created_by_user_id"]);
  });

  test("the store creates and reads a service-account-owned chat without a person", async () => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES (${id}::uuid,${id},'agent')`;
    let chatId: string | undefined;
    try {
      const asker = await asAccount(id);
      const chat = await aiConversations.createConversation({ asker });
      chatId = chat.id;
      expect(chat.createdByUserId).toBeNull();
      expect(chat.createdByServiceAccountId).toBe(id);
      expect((await aiConversations.getConversation({ conversationId: chat.id, asker }))?.id).toBe(chat.id);
      expect(await aiConversations.getConversation({ conversationId: chat.id, asker: { storedPersonId: id } })).toBeNull();
    } finally {
      if (chatId) await sql`DELETE FROM ai.conversations WHERE id=${chatId}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id=${id}::uuid`;
    }
  });

  test("creation identities belong to a typed owner, including equal UUIDs", async () => {
    const id = crypto.randomUUID();
    const requestId = crypto.randomUUID();
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES (${id}::uuid,${id},'local','user')`;
    await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES (${id}::uuid,${id},'agent')`;
    try {
      await sql`INSERT INTO ai.conversation_creations(owner_user_id,request_id,input_hash)
        VALUES (${id}::uuid,${requestId}::uuid,'user') ON CONFLICT(owner_user_id,request_id) DO NOTHING`;
      await Promise.all(
        Array.from(
          { length: 4 },
          () => sql`
        INSERT INTO ai.conversation_creations(owner_service_account_id,request_id,input_hash)
        VALUES (${id}::uuid,${requestId}::uuid,'agent') ON CONFLICT(owner_service_account_id,request_id) DO NOTHING`,
        ),
      );
      const rows = await sql<{ input_hash: string }[]>`SELECT input_hash FROM ai.conversation_creations
        WHERE request_id=${requestId}::uuid ORDER BY input_hash`;
      expect(rows.map((row) => row.input_hash)).toEqual(["agent", "user"]);
      await migrateCloudAi();
      expect(await sql`SELECT 1 FROM ai.conversation_creations WHERE request_id=${requestId}::uuid`).toHaveLength(2);
    } finally {
      await sql`DELETE FROM auth.users WHERE id=${id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id=${id}::uuid`;
    }
  });

  test("concurrent store creation, lost responses and deletion stay scoped to the typed owner", async () => {
    const id = crypto.randomUUID();
    const other = crypto.randomUUID();
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES (${id}::uuid,${id},'local','user')`;
    await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES (${id}::uuid,${id},'agent'),(${other}::uuid,${other},'standalone')`;
    const asker = await asAccount(id);
    const otherAsker = await asAccount(other);
    const input = { asker, requestId: crypto.randomUUID(), title: "One logical chat" };
    try {
      const chats = await Promise.all(Array.from({ length: 4 }, () => aiConversations.createConversation(input)));
      const chat = chats[0]!;
      expect(new Set(chats.map((item) => item.id)).size).toBe(1);
      expect((await aiConversations.createConversation(input)).id).toBe(chat.id);
      const otherChat = await aiConversations.createConversation({ ...input, asker: otherAsker });
      const personChat = await aiConversations.createConversation({ ...input, asker: { storedPersonId: id } });
      expect(new Set([chat.id, otherChat.id, personChat.id]).size).toBe(3);
      await expect(aiConversations.createConversation({ ...input, title: "Changed" })).rejects.toThrow("different input");
      expect(await aiConversations.getConversationByShortId({ shortId: chat.shortId, asker: otherAsker })).toBeNull();
      expect(await aiConversations.getConversation({ conversationId: chat.id, asker: { storedPersonId: id } })).toBeNull();
      expect((await aiConversations.listConversations({ asker })).map((row) => row.id)).toEqual([chat.id]);
      expect((await aiConversations.listSidebarConversations({ asker })).map((row) => row.id)).toEqual([chat.id]);
      expect((await aiConversations.listConversationsPage({ asker, page: 1, perPage: 20 })).items.map((row) => row.id)).toEqual([chat.id]);
      expect(await aiConversations.updateConversationMetadata({ asker: otherAsker, conversationId: chat.id, title: "Foreign" })).toBeNull();
      expect(await aiConversations.setConversationPinned({ asker: otherAsker, conversationId: chat.id, pinned: true })).toBeNull();
      expect(await aiConversations.setConversationDone({ asker: otherAsker, conversationId: chat.id, done: true })).toEqual({
        ok: false,
        reason: "not_found",
      });
      expect(await aiConversations.markConversationViewed({ asker: otherAsker, conversationId: chat.id })).toBe(false);
      expect(await aiConversations.archiveConversation({ asker: otherAsker, conversationId: chat.id })).toBe(false);
      expect(await aiConversations.markConversationViewed({ asker, conversationId: chat.id })).toBe(true);
      expect(await aiConversations.archiveConversation({ asker, conversationId: chat.id })).not.toBe(false);
      expect((await aiConversations.getConversationCounts({ asker })).hasArchived).toBe(true);
      expect((await aiConversations.getConversationCounts({ asker: otherAsker })).hasArchived).toBe(false);
      expect(await aiConversations.restoreConversation({ asker: otherAsker, conversationId: chat.id })).toBeNull();
      expect((await aiConversations.restoreConversation({ asker, conversationId: chat.id }))?.id).toBe(chat.id);
      const fork = await aiConversations.forkConversation({ asker, sourceConversationId: chat.id, throughSeq: 0 });
      expect(fork.createdByUserId).toBeNull();
      expect(fork.createdByServiceAccountId).toBe(id);
      await sql`DELETE FROM ai.conversations WHERE id=${chat.id}::uuid`;
      await expect(aiConversations.createConversation(input)).rejects.toThrow("no longer available");
    } finally {
      await sql`DELETE FROM ai.conversations WHERE created_by_user_id=${id}::uuid OR created_by_service_account_id IN (${id}::uuid,${other}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id=${id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${id}::uuid,${other}::uuid)`;
    }
  });

  test("place uniqueness and archive use the service account, not its creator", async () => {
    const id = crypto.randomUUID();
    const other = crypto.randomUUID();
    await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES (${id}::uuid,${id},'agent'),(${other}::uuid,${other},'standalone')`;
    const asker = await asAccount(id);
    const otherAsker = await asAccount(other);
    const ref = { type: "fixture.resource", id: "OnePlace" };
    const place = { ref, title: "One place" };
    try {
      const chats = await Promise.all(Array.from({ length: 4 }, () => aiConversations.createPlaceConversation({ asker, place })));
      expect(new Set(chats.map((chat) => chat.id)).size).toBe(1);
      const otherChat = await aiConversations.createPlaceConversation({ asker: otherAsker, place });
      expect(otherChat.id).not.toBe(chats[0]!.id);
      expect((await aiConversations.findPlaceConversation({ asker, ref }))?.id).toBe(chats[0]!.id);
      expect(await aiConversations.archivePlaceConversation({ asker: otherAsker, ref, conversationId: chats[0]!.id })).toBe(false);
      expect(await aiConversations.archivePlaceConversation({ asker, ref, conversationId: chats[0]!.id })).toBe(true);
      expect(await aiConversations.findPlaceConversation({ asker, ref })).toBeNull();
      expect((await aiConversations.findPlaceConversation({ asker: otherAsker, ref }))?.id).toBe(otherChat.id);
    } finally {
      await sql`DELETE FROM ai.conversations WHERE created_by_service_account_id IN (${id}::uuid,${other}::uuid)`;
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${id}::uuid,${other}::uuid)`;
    }
  });

  test.each([
    {
      name: "rejects a conversation with two owners",
      errno: "23514",
      query: ({ id, shortId }: OwnerConstraintFixture) =>
        sql`INSERT INTO ai.conversations(short_id,created_by_user_id,created_by_service_account_id)
          VALUES (${shortId},${id}::uuid,${id}::uuid)`.execute(),
    },
    {
      name: "rejects a creation without an owner",
      errno: "23514",
      query: ({ requestId }: OwnerConstraintFixture) =>
        sql`INSERT INTO ai.conversation_creations(request_id,input_hash)
          VALUES (${requestId}::uuid,'none')`.execute(),
    },
    {
      name: "rejects a creation with two owners",
      errno: "23514",
      query: ({ id, requestId }: OwnerConstraintFixture) =>
        sql`INSERT INTO ai.conversation_creations(owner_user_id,owner_service_account_id,request_id,input_hash)
          VALUES (${id}::uuid,${id}::uuid,${requestId}::uuid,'both')`.execute(),
    },
    {
      name: "rejects a conversation with a missing account",
      errno: "23503",
      query: ({ shortId }: OwnerConstraintFixture) =>
        sql`INSERT INTO ai.conversations(short_id,created_by_service_account_id)
          VALUES (${shortId},${crypto.randomUUID()}::uuid)`.execute(),
    },
  ])("$name", async ({ errno, query }) => {
    const id = crypto.randomUUID();
    const requestId = crypto.randomUUID();
    const shortId = createAiShortId();
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES (${id}::uuid,${id},'local','user')`;
    await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES (${id}::uuid,${id},'agent')`;
    try {
      await expect(query({ id, requestId, shortId })).rejects.toMatchObject({ errno });
    } finally {
      // Remove even an invalid insert if a missing constraint made the guard fail.
      await sql`DELETE FROM ai.conversation_creations WHERE request_id=${requestId}::uuid`;
      await sql`DELETE FROM ai.conversations WHERE short_id=${shortId}`;
      await sql`DELETE FROM auth.users WHERE id=${id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id=${id}::uuid`;
    }
  });

  test("deleting an account preserves its chat without assigning it to a person", async () => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES (${id}::uuid,${id},'standalone')`;
    const [chat] = await sql<{ id: string }[]>`INSERT INTO ai.conversations(short_id,created_by_service_account_id)
      VALUES (${createAiShortId()},${id}::uuid) RETURNING id`;
    try {
      await sql`INSERT INTO ai.conversation_creations(owner_service_account_id,request_id,input_hash,conversation_id)
        VALUES (${id}::uuid,${crypto.randomUUID()}::uuid,'agent',${chat!.id}::uuid)`;
      await sql`DELETE FROM auth.service_accounts WHERE id=${id}::uuid`;
      const [row] = await sql`SELECT created_by_user_id,created_by_service_account_id FROM ai.conversations WHERE id=${chat!.id}::uuid`;
      expect(row).toEqual({ created_by_user_id: null, created_by_service_account_id: null });
      expect(
        await sql`SELECT id FROM events.outbox
        WHERE ordering_key=${`ai.conversation:${chat!.id}`} AND payload->>'a'='true'`,
      ).toHaveLength(1);
      expect(await sql`SELECT 1 FROM ai.conversation_creations WHERE conversation_id=${chat!.id}::uuid`).toHaveLength(0);
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id=${chat!.id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id=${id}::uuid`;
    }
  });
});
