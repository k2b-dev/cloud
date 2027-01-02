import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import type { ServiceAccount } from "../contracts/shared";
import { sql } from "../runtime/clients";
import type { RequestActor } from "../server";
import { serviceAccounts } from "../services/service-accounts";
import { inBrowser } from "./agents/chat-access.test-fixture";
import { projectAiMessageOrigins } from "./message-origin";
import {
  AI_MESSAGE_QUEUE_LIMIT,
  AUTOMATION_QUEUE_LIMIT,
  assertQueuedMessageQuota,
  drainQueuedMessages,
  editQueuedMessage,
  enqueueAutomationChatMessage,
  enqueueChatMessage,
  listQueuedMessages,
  migrateAiMessageQueue,
  queuedMessageReceipt,
  reconcileQueuedInterruptions,
  requestQueuedMessageSendNow,
  takeBackQueuedMessage,
  updateQueuedMessage,
} from "./message-queue";
import { queuedMessageRefusal, queuedMessageRights } from "./queued-message-rights";
import { AiQuotaError, aiQuotas } from "./quotas";
import { userResourceContext } from "./resource-context.test-fixture";
import { aiConversations } from "./store";

const owner = "52000000-0000-4000-8000-000000000001";
const { actor: anna } = userResourceContext({ type: "user", userId: owner });
if (anna.kind !== "user") throw new Error("fixture actor must be a user");

/** `before`: as the release before each key had an account of its own stored a sender. `now`: as Cloud stores one today. */
type Form = "before" | "now";
const FORMS: Form[] = ["before", "now"];

suiteFor(
  "database",
  "valkey",
  "nats",
)("every place that reads the sender of a waiting message", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let account: ServiceAccount;
  let key: string;
  beforeAll(async () => {
    database = await useMigratedDatabase("message_queue_sender");
    await sql`INSERT INTO auth.users(id, uid, provider, profile, display_name) VALUES (${owner}::uuid, 'queue-sender', 'local', 'user', 'Anna')`;
    const created = await serviceAccounts.createUserDelegated({ name: "Laptop", delegatedUserId: owner });
    if (!created.ok) throw new Error(created.error.message);
    account = created.data;
    key = crypto.randomUUID();
    await sql`INSERT INTO auth.service_account_credentials(id, service_account_id, name, kind, status, scopes, token_prefix, secret_hash)
      VALUES (${key}::uuid, ${account.id}::uuid, 'Laptop', 'api_token', 'active', NULL, 'queuesender0', ${"0".repeat(64)})`;
  }, 30_000);
  afterEach(() => {
    mock.restore();
  });
  afterAll(async () => {
    await database?.drop();
  });

  const program = (form: Form): RequestActor => ({
    kind: "service_account",
    serviceAccount:
      form === "now"
        ? account
        : {
            id: account.id,
            name: account.name,
            kind: "user_delegated",
            status: "active",
            delegatedUserId: owner,
            appId: null,
            resourceType: null,
            resourceId: null,
            createdBy: null,
            createdAt: account.createdAt,
          },
    delegatedUser: anna.user,
    scopes: [],
    credentialId: key,
    credentialExpiresAt: null,
    ...(form === "now" ? { unscoped: true as const } : {}),
  });
  const newChat = () => aiConversations.createConversation({ asker: { storedPersonId: owner } });
  const submission = (conversationId: string, text: string, actor: RequestActor) => ({
    conversationId,
    modelId: "fixture",
    userMessage: { role: "user" as const, content: [{ type: "text" as const, text }] },
    runConfig: { kind: "chat" as const, input: text, actor, toolSource: { kind: "none" as const } },
  });
  const add = async (chat: { id: string }, form: Form, actor: RequestActor = program(form), text = "Go") => {
    const id = crypto.randomUUID();
    await enqueueChatMessage(id, submission(chat.id, text, actor), [{ type: "text", text }]);
    // The release counted what a program wrote for its person as automation.
    if (form === "before")
      await sql`UPDATE ai.queued_messages SET automation_source = (origin->>'kind') || ':' || (origin->>'id')
        WHERE id = ${id}::uuid AND origin->>'kind' <> 'person'`;
    return id;
  };
  const start = async (chat: { id: string }) => {
    const turns: string[] = [];
    await drainQueuedMessages(async (job) => void turns.push(job.turnId), chat.id);
    return Promise.all(turns.map((turnId) => aiConversations.getTurnRunConfig({ conversationId: chat.id, turnId })));
  };
  const answersAsAnna = {
    actor: {
      kind: "service_account",
      serviceAccount: { access: "owner" },
      delegatedUser: { id: owner },
      credentialId: "",
      scopes: [],
      unscoped: true,
    },
  };

  /** What the release before writes to every message of a program, on each of its starts. */
  const startOlderCore = () => sql`UPDATE ai.queued_messages SET automation_source = (origin->>'kind') || ':' || (origin->>'id')
    WHERE automation_source IS NULL AND origin->>'kind' IN ('automation', 'chat')`;
  const ids = async (chat: { id: string }) => (await listQueuedMessages(chat.id, { userId: owner })).map((message) => message.id);

  describe.each(FORMS)("in the form of %s", (form) => {
    test("a start of an older Core hides no refused message, and no place counts it as automation", async () => {
      const refusedChat = async () => {
        const chat = await newChat();
        const first = await add(chat, form);
        await sql`UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now() WHERE id = ${key}::uuid`;
        try {
          expect(await start(chat)).toEqual([]);
        } finally {
          await sql`UPDATE auth.service_account_credentials SET status = 'active', revoked_at = NULL WHERE id = ${key}::uuid`;
        }
        return { ...chat, first, second: await add(chat, form, anna, "Second") };
      };
      const [removed, again, now, archived] = [await refusedChat(), await refusedChat(), await refusedChat(), await refusedChat()];
      await startOlderCore();
      await migrateAiMessageQueue();
      for (const chat of [removed, again, now, archived]) {
        expect(await listQueuedMessages(chat.id, { userId: owner })).toMatchObject([
          { id: chat.first, state: "failed", error: "sender_key_ended", text: "Go" },
          { id: chat.second, state: "pending" },
        ]);
        expect(await queuedMessageReceipt(chat.id, chat.first)).toMatchObject({ state: "failed", error: "sender_key_ended" });
        // It keeps its place: the next message does not overtake it, and neither does a direct one.
        expect(await start(chat)).toEqual([]);
        await expect(aiConversations.submitChatTurn(submission(chat.id, "Direct", anna))).rejects.toMatchObject({ code: "queue_waiting" });
      }
      // It counts for the person, and not as the one waiting message of an automation.
      for (let n = 2; n < AI_MESSAGE_QUEUE_LIMIT; n++) await add(archived, form, anna);
      await expect(add(archived, form, anna)).rejects.toThrow("full");

      expect(
        await takeBackQueuedMessage({ authority: await inBrowser(owner), conversationId: removed.id, id: removed.first }),
      ).toMatchObject({ draft: { content: [{ type: "text", text: "Go" }] }, missingFiles: [] });
      expect(await start(removed)).toMatchObject([{ input: "Second" }]);
      expect(await updateQueuedMessage(again.id, again.first, "retry")).toBe(true);
      expect(await start(again)).toMatchObject([{ input: "Go" }]);
      expect(await requestQueuedMessageSendNow(now.id, now.first)).toEqual({ interrupt: null });
      expect(await start(now)).toMatchObject([{ input: "Go" }]);
      expect(await aiConversations.archiveConversation({ conversationId: archived.id, asker: { storedPersonId: owner } })).not.toBe(false);
      expect(await ids(archived)).toEqual([]);
    });

    test("a person takes back only what a program wrote for them, never what one wrote for somebody else or an automation", async () => {
      const chat = await newChat();
      const authority = await inBrowser(owner);
      const takeBack = (id: string) => takeBackQueuedMessage({ authority, conversationId: chat.id, id });
      const forOthers = await add(chat, form);
      await sql`UPDATE ai.queued_messages SET submission = jsonb_set(submission, '{runConfig,actor,delegatedUser,id}', to_jsonb(gen_random_uuid()::text))
        WHERE id = ${forOthers}::uuid`;
      expect(await takeBack(forOthers)).toBeNull();
      const automated = await add(chat, "now");
      await sql`UPDATE ai.queued_messages SET origin = '{"kind":"automation","id":"c_example"}', automation_source = 'automation:c_example'
        WHERE id = ${automated}::uuid`;
      expect(await takeBack(automated)).toBeNull();
      expect(await ids(chat)).toEqual([forOthers, automated]);
      const mine = await add(chat, form);
      expect(await takeBack(mine)).toMatchObject({ draft: { content: [{ type: "text", text: "Go" }] } });
      expect(await ids(chat)).toEqual([forOthers, automated]);
    });

    test("the start keeps every right of the person", async () => {
      const chat = await newChat();
      await add(chat, form);
      expect(await start(chat)).toMatchObject([{ actor: { ...answersAsAnna.actor, credentialId: key } }]);
    });

    test.each([[["write"]], [["read", "write"]], [["core:*"]], [["core:write"]]])(
      "a message keeps the limit that it was sent with, whatever stands at its key: %j",
      async (scopes) => {
        const sender = program(form);
        if (sender.kind !== "service_account") throw new Error("fixture sender must be a program");
        const { unscoped: _, ...limited } = { unscoped: undefined, ...sender };
        try {
          // Without a list, as the changeover leaves a key, and with other words.
          for (const atKey of [null, "{read}", "{core:admin}"]) {
            await sql`UPDATE auth.service_account_credentials SET scopes = ${atKey}::text[] WHERE id = ${key}::uuid`;
            const chat = await newChat();
            await add(chat, form, { ...limited, scopes });
            const [answer] = await start(chat);
            expect(answer).toMatchObject({ actor: { credentialId: key, scopes } });
            expect(answer!.actor).not.toHaveProperty("unscoped");
          }
        } finally {
          await sql`UPDATE auth.service_account_credentials SET scopes = NULL WHERE id = ${key}::uuid`;
        }
      },
    );

    test("the origin names the program and survives a start of Cloud", async () => {
      const chat = await newChat();
      const id = await add(chat, form);
      await migrateAiMessageQueue();
      expect(await listQueuedMessages(chat.id, { userId: owner })).toMatchObject([{ id, state: "pending", origin: { id: account.id } }]);
      expect(await start(chat)).toHaveLength(1);
    });

    test("a program without a key goes on while its OAuth client exists, also after its token has ended", async () => {
      const { unscoped: _, ...stored } = { unscoped: undefined, ...program(form) };
      const oauthClientId = `queue-sender-${form}`;
      const ended = { scopes: ["read", "write"], credentialId: null, credentialExpiresAt: "2020-01-01T00:00:00.000Z" };
      const client = { ...stored, ...ended, oauthClientId } as RequestActor;
      await sql`INSERT INTO oauth.clients(name, client_id, redirect_uris, service_account_id)
        VALUES ('Program', ${oauthClientId}, '{}', ${account.id}::uuid)`;
      const [chat, later, unknown] = [await newChat(), await newChat(), await newChat()];
      await add(chat, form, client);
      expect(await start(chat)).toMatchObject([{ actor: { oauthClientId, scopes: ["read", "write"], delegatedUser: { id: owner } } }]);
      await add(later, form, client);
      await sql`DELETE FROM oauth.clients WHERE client_id = ${oauthClientId}`;
      // Neither a key nor a client says how this program signed in.
      await add(unknown, form, { ...stored, ...ended } as RequestActor);
      for (const refused of [later, unknown]) {
        expect(await start(refused)).toEqual([]);
        expect(await listQueuedMessages(refused.id)).toMatchObject([{ state: "failed", error: "sender_account_ended", text: "Go" }]);
      }
    });

    test("a key that has another account now names this account, while its message waits and afterwards", async () => {
      const created = await serviceAccounts.createUserDelegated({ name: "Server", delegatedUserId: owner });
      if (!created.ok) throw new Error(created.error.message);
      const moved = created.data;
      const chat = await newChat();
      await add(chat, form);
      const move = (id: string) =>
        sql`UPDATE auth.service_account_credentials SET service_account_id = ${id}::uuid WHERE id = ${key}::uuid`;
      await move(moved.id);
      try {
        expect(await listQueuedMessages(chat.id, { userId: owner })).toMatchObject([{ origin: { id: moved.id, name: "Server" } }]);
        expect(await start(chat)).toMatchObject([
          {
            actor: { serviceAccount: { id: moved.id, name: "Server" }, credentialId: key },
            writerOrigin: { kind: "automation", id: moved.id },
          },
        ]);
      } finally {
        await move(account.id);
      }
    });

    test("when the key and its account are gone, the answered message keeps its author, and the waiting one names no other program", async () => {
      const [moved, own] = [crypto.randomUUID(), crypto.randomUUID()];
      const created = await serviceAccounts.createUserDelegated({ name: "Server", delegatedUserId: owner });
      if (!created.ok) throw new Error(created.error.message);
      const sender = (credentialId: string, serviceAccount?: ServiceAccount) =>
        ({ ...program(form), credentialId, ...(serviceAccount ? { serviceAccount } : {}) }) as RequestActor;
      for (const [id, prefix] of [
        [moved, "queuemoved00"],
        [own, "queueown0000"],
      ] as const)
        await sql`INSERT INTO auth.service_account_credentials(id, service_account_id, name, kind, status, token_prefix, secret_hash)
          VALUES (${id}::uuid, ${created.data.id}::uuid, 'Server', 'api_token', 'active', ${prefix}, ${id.replaceAll("-", "").repeat(2)})`;
      const chat = await newChat();
      // The first two were stored with the account that the key had before, the third with the one of its own.
      await add(chat, "before", sender(moved, (program("before") as Extract<RequestActor, { kind: "service_account" }>).serviceAccount));
      await add(chat, "before", sender(moved, (program("before") as Extract<RequestActor, { kind: "service_account" }>).serviceAccount));
      await add(chat, "now", sender(own, created.data));
      const [answer] = await start(chat);
      expect(answer).toMatchObject({ writerOrigin: { kind: "automation", id: created.data.id } });
      await sql`DELETE FROM auth.service_accounts WHERE id = ${created.data.id}::uuid`;
      const writer = answer!.kind === "chat" ? answer!.writerOrigin! : null;
      expect(await projectAiMessageOrigins([writer!], { userId: owner })).toEqual([
        { kind: "automation", id: created.data.id, name: "Server" },
      ]);
      const waiting = (await listQueuedMessages(chat.id, { userId: owner })).map(({ origin }) => origin);
      expect(waiting).toMatchObject([{ named: false }, { id: created.data.id, name: "Server" }]);
    });

    test("the usage limit of the person counts", async () => {
      const chat = await newChat();
      const id = await add(chat, form);
      await sql`UPDATE ai.queued_messages SET submission = jsonb_set(submission, '{runConfig,assistantChat}', 'true') WHERE id = ${id}::uuid`;
      const limit = spyOn(aiQuotas, "assertAllowed").mockRejectedValue(new AiQuotaError("quota_exhausted", "Limit reached."));
      await expect(assertQueuedMessageQuota(chat.id, id)).rejects.toBeInstanceOf(AiQuotaError);
      expect(limit.mock.calls[0]![0]).toMatchObject({ type: "user", userId: owner });
      expect(await listQueuedMessages(chat.id)).toMatchObject([{ id, state: "failed", error: "quota_exhausted" }]);
      // Cloud refused it itself, so it starts by itself once the limit allows it.
      await sql`UPDATE ai.queued_messages SET submission = submission #- '{runConfig,assistantChat}' WHERE id = ${id}::uuid`;
      expect(await start(chat)).toHaveLength(1);
    });

    test("the messages of a program and of the person share one limit, apart from automation", async () => {
      const chat = await newChat();
      for (let n = 0; n < AI_MESSAGE_QUEUE_LIMIT; n++) await add(chat, form);
      await expect(add(chat, form)).rejects.toThrow(`full (${AI_MESSAGE_QUEUE_LIMIT} messages)`);
      await expect(add(chat, form, anna)).rejects.toThrow("full");
      expect(AUTOMATION_QUEUE_LIMIT).toBeGreaterThan(1);
      const origin = { kind: "automation" as const, id: "c_other" };
      const automated = submission(chat.id, "From Code", anna);
      await sql.begin((db) =>
        enqueueAutomationChatMessage(
          crypto.randomUUID(),
          { ...automated, runConfig: { ...automated.runConfig, writerOrigin: origin, turnTrigger: origin } },
          [],
          db,
        ),
      );
    });

    test("the Cloud app may change only what came from the app", async () => {
      const chat = await newChat();
      const inApp: RequestActor = { ...anna, sessionKind: "app" };
      const browser = await inBrowser(owner);
      const app = { ...browser, actor: inApp };
      const fromProgram = await add(chat, form);
      const fromApp = await add(chat, form, inApp);
      const toSend = (id: string, asker: typeof browser) => queuedMessageRefusal({ asker, conversationId: chat.id, id }, "maySend");
      expect(await toSend(fromProgram, app)).toBe("started_elsewhere");
      expect(await toSend(fromApp, app)).toBeNull();
      expect(await toSend(fromProgram, browser)).toBeNull();
      // What a program wrote for its person is theirs, so they also take it back or remove it, on each device.
      for (const asker of [browser, app])
        expect(await queuedMessageRights({ asker, conversationId: chat.id, id: fromProgram })).toMatchObject({
          isTheirs: true,
          mayEdit: true,
          mayRemove: true,
        });
    });

    test("only the person's own message changes its text in the queue", async () => {
      const chat = await newChat();
      const app = { ...anna, sessionKind: "app" as const };
      const fromProgram = await add(chat, form);
      const own = await add(chat, form, anna);
      const fromApp = await add(chat, form, app);
      expect(await editQueuedMessage(chat.id, fromProgram, "Changed", { signedInSession: true, author: anna })).toBe("not_found");
      expect(await editQueuedMessage(chat.id, own, "Changed", { signedInSession: true, author: app })).toBe("forbidden");
      expect(await editQueuedMessage(chat.id, own, "Changed", { signedInSession: true, author: anna })).toBe("edited");
      expect(await editQueuedMessage(chat.id, fromApp, "Changed", { signedInSession: true, author: app })).toBe("edited");
    });

    test("a program's message that could not go before the running answer waits for the person", async () => {
      const chat = await newChat();
      const { turn } = await aiConversations.submitChatTurn(submission(chat.id, "Running", anna));
      await sql`UPDATE ai.turns SET status = 'running' WHERE id = ${turn.id}::uuid`;
      await sql`INSERT INTO ai.tool_calls(turn_id, conversation_id, call_id, tool_name, status, started_at)
        VALUES (${turn.id}::uuid, ${chat.id}::uuid, 'effect', 'write_file', 'running', now())`;
      const id = await add(chat, form);
      await requestQueuedMessageSendNow(chat.id, id);
      await reconcileQueuedInterruptions(chat.id);
      expect(await listQueuedMessages(chat.id)).toMatchObject([{ id, state: "failed", error: "interruption_unconfirmed", text: "Go" }]);
      expect(await updateQueuedMessage(chat.id, id, "retry")).toBe(true);
    });

    test("a program's message is sent again, sent now, and removed like the person's own", async () => {
      const chat = await newChat();
      const [first, second, third] = [await add(chat, form), await add(chat, form), await add(chat, form, undefined, "Third")];
      expect(await updateQueuedMessage(chat.id, first, "retry")).toBe(true);
      expect(await updateQueuedMessage(chat.id, second, "cancel")).toBe(true);
      expect(await requestQueuedMessageSendNow(chat.id, third)).toEqual({ interrupt: null });
      expect(await start(chat)).toMatchObject([{ input: "Third" }]);
      expect((await listQueuedMessages(chat.id)).map((message) => message.id)).toEqual([first]);
    });
  });

  test.each(["quota_exhausted", "interruption_unconfirmed"])(
    "a message that the release before refused and hid shows its reason, and the person decides: %s",
    async (error) => {
      const refused = async () => {
        const chat = await newChat();
        const first = await add(chat, "before");
        // That release left the text, and the source that hid the message.
        await sql`UPDATE ai.queued_messages SET status = 'failed', error = ${error},
          quota_checked_at = ${error === "quota_exhausted" ? "2026-01-01T00:00:00Z" : null}::timestamptz WHERE id = ${first}::uuid`;
        return { ...chat, first, second: await add(chat, "now", anna, "Second") };
      };
      const [again, removed] = [await refused(), await refused()];
      await migrateAiMessageQueue();
      for (const chat of [again, removed]) {
        expect(await listQueuedMessages(chat.id, { userId: owner })).toMatchObject([
          { id: chat.first, state: "failed", error, text: "Go", origin: { id: account.id } },
          { id: chat.second, state: "pending" },
        ]);
        expect(await start(chat)).toEqual([]);
      }
      expect(await updateQueuedMessage(again.id, again.first, "retry")).toBe(true);
      expect(await start(again)).toMatchObject([{ input: "Go" }]);
      await sql`UPDATE ai.turns SET status = 'completed', completed_at = now() WHERE conversation_id = ${again.id}::uuid`;
      expect(await start(again)).toMatchObject([{ input: "Second" }]);
      expect(await updateQueuedMessage(removed.id, removed.first, "cancel")).toBe(true);
      expect(await start(removed)).toMatchObject([{ input: "Second" }]);
    },
  );
});
