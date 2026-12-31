import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { aiConversations } from "@k2b/cloud/ai";
import type { RequestActor } from "@k2b/cloud/server";
import { accounts, serviceAccounts } from "@k2b/cloud/services";
import { drainQueuedMessages, enqueueChatMessage, listQueuedMessages } from "../../../../../../scripts/fixtures/code-platform";
import { databaseSuite, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { oauth } from "./oauth";

databaseSuite()("messages to Gustav that an OAuth client left waiting", () => {
  const userId = crypto.randomUUID();
  const admin = { id: userId, uid: "anna", provider: "local" as const, roles: ["admin"] };
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let person: RequestActor;
  let program: (oauthClientId: string) => RequestActor;
  beforeAll(async () => {
    database = await useMigratedDatabase("oauth_waiting_messages");
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name) VALUES (${userId}::uuid, 'anna', 'local', 'user', 'Anna')`;
    const user = await accounts.users.get({ id: userId });
    const account = await serviceAccounts.createUserDelegated({ name: "Program", delegatedUserId: userId });
    if (!user || !account.ok) throw new Error("fixture person and account must exist");
    person = { kind: "user", user, oauthScopes: ["read", "write"] };
    program = (oauthClientId) => ({
      kind: "service_account",
      serviceAccount: account.data,
      delegatedUser: user,
      scopes: ["read", "write"],
      credentialId: null,
      oauthClientId,
    });
  }, 30_000);
  afterAll(async () => {
    await database?.drop();
  });

  const connectedClient = async () => {
    const [client] = await sql<{ id: string; client_id: string }[]>`INSERT INTO oauth.clients (name, redirect_uris, scopes)
      VALUES (${crypto.randomUUID()}, ARRAY['https://program.example/cb'], ARRAY['read', 'write']) RETURNING id, client_id`;
    await sql`INSERT INTO oauth.refresh_token_families (client_id, user_id, scopes, status, expires_at)
      VALUES (${client!.client_id}, ${userId}::uuid, ARRAY['read', 'write'], 'active', now() + interval '30 days')`;
    return client!;
  };
  const wait = async (actor: RequestActor) => {
    const chat = await aiConversations.createConversation({ ownerUserId: userId });
    await enqueueChatMessage(
      crypto.randomUUID(),
      {
        conversationId: chat.id,
        modelId: "fixture",
        expectedProjectId: null,
        userMessage: { role: "user", content: [{ type: "text", text: "Go" }] },
        runConfig: { kind: "chat", input: "Go", actor, toolSource: { kind: "none" } },
      },
      [{ type: "text", text: "Go" }],
    );
    return chat;
  };
  const answers = async (chat: { id: string }) => {
    const turns: string[] = [];
    await drainQueuedMessages(async (job) => void turns.push(job.turnId), chat.id);
    return turns.length;
  };

  test("disconnecting the client takes none of them back", async () => {
    const client = await connectedClient();
    const waiting = [await wait(person), await wait(program(client.client_id))];
    expect(await oauth.disconnect.revokeConnections({ id: client.id, userId, actor: admin })).toEqual({ ok: true, data: { revoked: 1 } });
    for (const chat of waiting) expect(await answers(chat)).toBe(1);
  });

  test("deleting the client stops those of its account, not those that it sent as the person", async () => {
    const client = await connectedClient();
    const [asPerson, asAccount] = [await wait(person), await wait(program(client.client_id))];
    expect(await oauth.clients.delete_({ id: client.id, actor: admin })).toMatchObject({ ok: true });
    expect(await answers(asPerson)).toBe(1);
    expect(await answers(asAccount)).toBe(0);
    expect(await listQueuedMessages(asAccount.id)).toMatchObject([{ state: "failed", error: "sender_account_ended" }]);
  });
});
