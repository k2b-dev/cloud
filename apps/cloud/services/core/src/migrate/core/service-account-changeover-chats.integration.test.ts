import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import * as publicAi from "@k2b/cloud/ai";
import { aiConversations } from "@k2b/cloud/ai";
import type { ServiceAccount, User } from "@k2b/cloud/contracts";
import type { RequestActor } from "@k2b/cloud/server";
import { useTestAppRegistry } from "../../../../../../../scripts/fixtures/app-registry";
import {
  aiModelFixture,
  aiModelSettings,
  aiSettingsFixture,
  drainQueuedMessages,
  enqueueChatMessage,
  listQueuedMessages,
  migrateAiMessageQueue,
  requestQueuedMessageSendNow,
  updateQueuedMessage,
} from "../../../../../../../scripts/fixtures/code-platform";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { toReleaseSchema } from "../../../test/service-account-release.test-fixture";
import { validateQueuedChatStart } from "../../ai-chat-queue";
import { migrate as migrateAuth } from "./auth";
import { migrate } from "./service-account-changeover";

const uuid = (group: string, n: number) => `${group.repeat(8)}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const people = { anna: 1, ben: 2, cleo: 3, dora: 4, eli: 5, fay: 6, gus: 7 } as const;
type Person = keyof typeof people;
const ACCOUNT = "a";
const LAPTOP = "b";
const SERVER = "c";
const LIMITED = "d";

/** The person as the release stored them in a message. */
const person = (name: Person, roles: User["roles"] = ["user"]): User => ({
  id: uuid("1", people[name]),
  uid: name,
  roles,
  provider: "local",
  profile: "user",
  givenname: name,
  sn: "Example",
  displayName: `${name} Example`,
  mail: `${name}@example.test`,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
});
/** The account of a program. `asTheReleaseStoredIt` takes the facts away, which the release did not know. */
const accountBefore = (name: Person): ServiceAccount => ({
  id: uuid(ACCOUNT, people[name]),
  name: "Personal API keys",
  owner: { kind: "person", userId: uuid("1", people[name]) },
  access: "owner",
  managedBy: null,
  status: "active",
  appId: null,
  resourceType: null,
  resourceId: null,
  createdBy: null,
  createdAt: "2020-01-01T00:00:00.000Z",
});
/** A program with a key of this person. The release stored an empty list for every right. */
const program = (name: Person, key = LAPTOP, scopes: string[] = []): RequestActor => ({
  kind: "service_account",
  serviceAccount: accountBefore(name),
  delegatedUser: person(name),
  scopes,
  credentialId: uuid(key, people[name]),
  credentialExpiresAt: null,
});

/** The release stored a kind and the person with the account, and nothing about its owner or whose rights it uses. */
const asTheReleaseStoredIt = async (chat: { id: string }, owner: Person) => {
  const columns = JSON.stringify({ kind: "user_delegated", delegatedUserId: person(owner).id });
  await sql`UPDATE ai.queued_messages SET submission = jsonb_set(submission, '{runConfig,actor,serviceAccount}',
      ((submission #> '{runConfig,actor,serviceAccount}') - ARRAY['owner', 'access', 'managedBy']) || ${columns}::text::jsonb)
    WHERE conversation_id = ${chat.id}::uuid AND submission #> '{runConfig,actor,serviceAccount}' IS NOT NULL`;
  await sql`UPDATE ai.turns SET run_config = jsonb_set(run_config, '{actor,serviceAccount}',
      ((run_config #> '{actor,serviceAccount}') - ARRAY['owner', 'access', 'managedBy']) || ${columns}::text::jsonb)
    WHERE conversation_id = ${chat.id}::uuid AND run_config #> '{actor,serviceAccount}' IS NOT NULL`;
};

type Submission = Parameters<typeof enqueueChatMessage>[1];
const queue = async (
  owner: Person,
  actor: RequestActor,
  texts: readonly string[],
  sent: Pick<Submission["runConfig"], "writerOrigin" | "turnTrigger" | "send"> = {},
  into?: { id: string; shortId: string },
) => {
  const chat = into ?? (await aiConversations.createConversation({ ownerUserId: person(owner).id }));
  const ids: string[] = [];
  for (const [index, text] of texts.entries()) {
    const path = `/files/${index}.txt`;
    if (index === 0)
      await sql`INSERT INTO ai.files(conversation_id, path, bytes, media_type, size, origin)
        VALUES (${chat.id}::uuid, ${path}, ${new TextEncoder().encode("before")}, 'text/plain', 6, 'user')`;
    const id = crypto.randomUUID();
    await enqueueChatMessage(
      id,
      {
        conversationId: chat.id,
        modelId: "fixture",
        expectedProjectId: null,
        userMessage: { role: "user", content: [{ type: "text", text }] },
        runConfig: {
          kind: "chat",
          input: text,
          assistantChat: true,
          actor,
          toolSource: { kind: "none" },
          ...(actor.kind === "user" ? { writerOrigin: { kind: "person", id: actor.user.id } } : {}),
          ...sent,
          ...(sent.send ? { send: { ...sent.send, id, keyHash: `${sent.send.keyHash}-${index}` } } : {}),
          files: {
            attached:
              index === 0
                ? [{ path, mediaType: "text/plain", size: 6, version: 1, origin: "user", updatedAt: "2026-01-01T00:00:00.000Z" }]
                : [],
            available: [],
            total: 0,
          },
        },
      },
      [{ type: "text", text }],
    );
    ids.push(id);
  }
  // The release counted every message that no browser sent as automation.
  await sql`UPDATE ai.queued_messages SET automation_source = (origin->>'kind') || ':' || (origin->>'id')
    WHERE conversation_id = ${chat.id}::uuid AND origin->>'kind' <> 'person'`;
  await asTheReleaseStoredIt(chat, owner);
  return { id: chat.id, shortId: chat.shortId, ids };
};
const rows = async (chat: { id: string }) =>
  (
    await sql`SELECT xmin::text AS written, to_jsonb(q) AS row FROM ai.queued_messages q WHERE conversation_id = ${chat.id}::uuid ORDER BY position`
  ).map((row: object) => ({ ...row }));

/** One sweep of the queue for this chat, as Core runs it. Returns what the new answers run as. */
const sweep = async (chat: { id: string }) => {
  const started: string[] = [];
  await drainQueuedMessages(async (job) => void started.push(job.turnId), chat.id, validateQueuedChatStart);
  return Promise.all(
    started.map(async (turnId) => ({ turnId, config: await aiConversations.getTurnRunConfig({ conversationId: chat.id, turnId }) })),
  );
};
const answered = (turnId: string) => sql`UPDATE ai.turns SET status = 'completed', completed_at = now() WHERE id = ${turnId}::uuid`;
const viewer = (name: Person) => ({
  userId: person(name).id,
  locale: "en",
  authority: {
    actor: { kind: "user" as const, user: person(name) },
    accessSubject: { type: "user" as const, userId: person(name).id },
    credentialKind: "session" as const,
    scopes: [],
  },
});

/** What the container of the older version does with an answer that it still works on. */
const claim = (chat: { id: string }, turnId: string, leaseOwner: string) =>
  aiConversations.claimTurn({
    conversationId: chat.id,
    turnId,
    leaseOwner,
    leaseMs: 60_000,
    from: "queue",
    maxAttempts: 5,
    runBudgetMs: 60_000,
  });

databaseSuite()("messages and answers across the changeover to one account for each API key", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  useTestAppRegistry(["core", "assistant"]);
  type Chat = Awaited<ReturnType<typeof queue>>;
  const chats = {} as Record<
    "browser" | "app" | "program" | "moved" | "oauth" | "readOnly" | "client" | "chat" | "limited" | "locked" | "ended" | "disabled",
    Chat
  >;
  const before: Record<string, unknown> = {};
  let running: Chat & { turnId: string };
  let approval: Chat & { turnId: string };
  let stopped: Chat & { turnId: string };
  /** Somebody had just pressed "Send now" at the second message, and the answer still worked on a step. */
  let sentNow: Chat & { turnId: string };
  let sentNowRefused: Chat & { turnId: string };
  /** One answer for each state before the update. */
  const states = {} as Record<"new" | "requeued" | "running" | "waiting" | "sentNow" | "stopped", { id: string; turnId: string }>;
  const TEXTS = ["First", "Second", "Third"];

  const submit = async (chat: Chat) => {
    const { turn } = await aiConversations.submitChatTurn({
      conversationId: chat.id,
      modelId: "fixture",
      runConfig: { kind: "chat", input: "Go", actor: program("anna"), toolSource: { kind: "none" } },
      userMessage: { role: "user", content: [{ type: "text", text: "Go" }] },
    });
    await asTheReleaseStoredIt(chat, "anna");
    return { ...chat, turnId: turn.id };
  };
  const start = async (chat: Chat) => {
    const work = await submit(chat);
    expect(await claim(chat, work.turnId, "old-container")).not.toBeNull();
    return work;
  };
  /** The answer as the container of the older version holds it, and the steps that the model has asked for. */
  const oldContainer = (work: { id: string; turnId: string }) =>
    aiConversations.createSessionStore({ conversationId: work.id, turnId: work.turnId, leaseOwner: "old-container" });
  const askForSteps = (work: { id: string; turnId: string }) =>
    oldContainer(work).append({
      role: "assistant",
      stopReason: "tool_use",
      usage: { input: 1, output: 1, total: 2 },
      content: ["before", "after"].map((id) => ({
        type: "tool_call",
        id,
        name: "write_file",
        args: {},
        started: false,
        replay: "unsafe",
      })),
    });

  beforeAll(async () => {
    database = await useMigratedDatabase("service_account_changeover_chats");
    for (const name of Object.keys(people) as Person[])
      await sql`INSERT INTO auth.users(id, uid, provider, profile, display_name, mail)
        VALUES (${person(name).id}::uuid, ${name}, 'local', 'user', ${`${name} Example`}, ${`${name}@example.test`})`;
    const anna = person("anna");
    chats.browser = await queue("anna", { kind: "user", user: person("anna", ["user", "admin"]) }, TEXTS);
    chats.app = await queue("anna", { kind: "user", user: anna, sessionKind: "app" }, TEXTS);
    chats.program = await queue("anna", program("anna"), TEXTS);
    chats.moved = await queue("anna", program("anna", SERVER), TEXTS);
    chats.oauth = await queue("anna", { kind: "user", user: anna, oauthScopes: ["read", "write"] }, TEXTS);
    chats.readOnly = await queue("anna", { kind: "user", user: anna, oauthScopes: ["read"] }, TEXTS);
    chats.client = await queue(
      "fay",
      {
        kind: "service_account",
        serviceAccount: accountBefore("fay"),
        delegatedUser: person("fay"),
        scopes: ["read", "write"],
        credentialId: null,
        oauthClientId: "client-fay",
      },
      TEXTS,
    );
    const source = await start(await queue("anna", { kind: "user", user: anna }, []));
    await sql`UPDATE ai.turns SET status = 'completed', completed_at = now(), run_config = run_config
      || jsonb_build_object('turnTrigger', jsonb_build_object('kind', 'person', 'id', ${anna.id}::text)) WHERE id = ${source.turnId}::uuid`;
    const [turn] = await sql<{ short_id: string }[]>`SELECT short_id FROM ai.turns WHERE id = ${source.turnId}::uuid`;
    const origin = { kind: "chat" as const, id: source.shortId, turnId: turn!.short_id };
    // One message at most waits from each other chat.
    chats.chat = await queue("anna", { kind: "user", user: anna }, ["Go on"], {
      writerOrigin: origin,
      turnTrigger: origin,
      send: { id: "", accountId: anna.id, keyHash: "chat", requestHash: "chat" },
    });
    chats.limited = await queue("ben", program("ben", LIMITED, ["read", "write"]), TEXTS);
    chats.locked = await queue("cleo", program("cleo", SERVER), TEXTS);
    chats.ended = await queue("dora", program("dora"), TEXTS);
    chats.disabled = await queue("eli", program("eli"), TEXTS);

    running = await start(await queue("anna", program("anna"), []));
    approval = await start(await queue("anna", program("anna"), []));
    await aiConversations.suspendTurn({
      conversationId: approval.id,
      turnId: approval.turnId,
      leaseOwner: "old-container",
      blocks: [],
      seq: 1,
      waitingBudgetMs: 3_600_000,
    });
    stopped = await start(await queue("anna", program("anna"), []));
    await aiConversations.requestTurnAbort({ conversationId: stopped.id, turnId: stopped.turnId, reason: "user" });
    const sendNow = async (owner: Person, actor: RequestActor) => {
      const work = await start(await queue(owner, actor, []));
      await sql`INSERT INTO ai.tool_calls(turn_id, conversation_id, call_id, tool_name, status, started_at)
        VALUES (${work.turnId}::uuid, ${work.id}::uuid, 'step', 'write_file', 'running', now())`;
      const { ids } = await queue(owner, actor, TEXTS, {}, work);
      expect(await requestQueuedMessageSendNow(work.id, ids[1]!)).toMatchObject({ interrupt: { turnId: work.turnId } });
      return { ...work, ids };
    };
    sentNow = await sendNow("anna", { kind: "user", user: anna });
    sentNowRefused = await sendNow("ben", program("ben", LIMITED, ["read", "write"]));

    const empty = () => queue("anna", program("anna"), []);
    states.new = await submit(await empty());
    states.requeued = await start(await empty());
    // The worker was gone, and the older version put its answer back into the queue.
    await sql`UPDATE ai.turns SET lease_expires_at = now() - interval '1 second' WHERE id = ${states.requeued.turnId}::uuid`;
    expect((await aiConversations.sweepTurns({ maxAttempts: 5 })).requeued.map((turn) => turn.turnId)).toEqual([states.requeued.turnId]);
    states.running = await start(await empty());
    states.waiting = await start(await empty());
    await aiConversations.suspendTurn({
      conversationId: states.waiting.id,
      turnId: states.waiting.turnId,
      leaseOwner: "old-container",
      blocks: [],
      seq: 1,
      waitingBudgetMs: 3_600_000,
    });
    states.stopped = await start(await empty());
    await aiConversations.requestTurnAbort({ conversationId: states.stopped.id, turnId: states.stopped.turnId, reason: "user" });
    const interrupted = await start(await empty());
    for (const work of [states.running, interrupted]) {
      await askForSteps(work);
      // While the container has the answer, it starts a step.
      await oldContainer(work).markToolStarted!("before");
    }
    const { ids } = await queue("anna", program("anna"), ["Now"], {}, interrupted);
    expect(await requestQueuedMessageSendNow(interrupted.id, ids[0]!)).toMatchObject({ interrupt: { turnId: interrupted.turnId } });
    states.sentNow = interrupted;
    // 1,000 more, twenty in each of fifty chats.
    for (let n = 0; n < 50; n++) {
      const chat = await queue("gus", program("gus"), ["Many"]);
      await sql`INSERT INTO ai.queued_messages(id, conversation_id, submission, content, origin, author_user_id, automation_source)
        SELECT gen_random_uuid(), conversation_id, submission, content, origin, author_user_id, automation_source
        FROM ai.queued_messages, generate_series(1, 19) WHERE id = ${chat.ids[0]!}::uuid`;
    }

    await toReleaseSchema();
    for (const [name, n] of Object.entries(people) as [Person, number][]) {
      await sql`INSERT INTO auth.service_accounts(id, name, kind, status, delegated_user_id)
        VALUES (${uuid(ACCOUNT, n)}::uuid, 'Personal API keys', 'user_delegated', 'active', ${person(name).id}::uuid)`;
      if (name === "fay") continue;
      for (const [key, used, scopes] of [
        [LAPTOP, "2026-05-03", "{}"],
        [SERVER, "2026-05-02", "{}"],
        [LIMITED, "2026-05-01", "{read,write}"],
      ] as const)
        await sql`INSERT INTO auth.service_account_credentials(id, service_account_id, name, kind, status, scopes, last_used_at, token_prefix, secret_hash)
          VALUES (${uuid(key, n)}::uuid, ${uuid(ACCOUNT, n)}::uuid, ${`Key ${key}`}, 'api_token', 'active', ${scopes}::text[], ${used}::timestamptz,
            ${`${key}${n}`.padEnd(12, "0")}, ${`${key}${n}`.padEnd(64, "0")})`;
    }
    await sql`INSERT INTO oauth.clients(name, client_id, redirect_uris, service_account_id)
      VALUES ('Program', 'client-fay', '{}', ${uuid(ACCOUNT, people.fay)}::uuid)`;
    for (const [name, chat] of Object.entries(chats)) before[name] = await rows(chat);

    // The update, with two containers of the new version at once, and a second start.
    await migrateAuth();
    await migrateAiMessageQueue();
    await Promise.all([migrate(), migrate()]);
    await migrateAiMessageQueue();
    await migrate();
  }, 120_000);
  afterAll(async () => {
    await database?.drop();
  });
  afterEach(() => {
    mock.restore();
  });
  const useModels = () => {
    spyOn(aiModelSettings, "readAiSettingsState").mockResolvedValue(aiSettingsFixture({ profiles: [aiModelFixture({ id: "fixture" })] }));
    spyOn(publicAi, "selectAssistantAiModel").mockResolvedValue({ id: "fixture" });
  };

  test("the update rewrites no message that waits, however many there are", async () => {
    for (const [name, chat] of Object.entries(chats)) expect(await rows(chat)).toEqual(before[name] as object[]);
    const [many] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM ai.queued_messages q
      JOIN ai.conversations c ON c.id = q.conversation_id WHERE c.created_by_user_id = ${person("gus").id}::uuid AND q.status = 'pending'
        AND NOT q.submission#>'{runConfig,actor,serviceAccount}' ? 'access'`;
    expect(many!.count).toBe(1_000);
  });

  describe("an answer starts as the sender with the limit of their sign-in", () => {
    const anna = person("anna").id;
    const account = {
      kind: "service_account",
      serviceAccount: { id: uuid(ACCOUNT, people.anna), access: "owner" },
      delegatedUser: { id: anna },
    };
    const senders: [string, keyof typeof chats, object][] = [
      ["a browser", "browser", { kind: "user", user: { id: anna } }],
      ["the Cloud app", "app", { kind: "user", sessionKind: "app", user: { id: anna } }],
      ["a program with every right of its person", "program", { ...account, scopes: [], unscoped: true, credentialId: uuid(LAPTOP, 1) }],
      [
        "a program whose key got an account of its own",
        "moved",
        {
          ...account,
          serviceAccount: { id: expect.not.stringMatching(uuid(ACCOUNT, people.anna)), name: `Key ${SERVER}`, access: "owner" },
          scopes: [],
          unscoped: true,
          credentialId: uuid(SERVER, 1),
        },
      ],
      ["an OAuth sign-in with two scopes", "oauth", { kind: "user", oauthScopes: ["read", "write"], user: { id: anna } }],
      ["an OAuth sign-in with read only", "readOnly", { kind: "user", oauthScopes: ["read"], user: { id: anna } }],
      ["an OAuth client with an account", "client", { kind: "service_account", scopes: ["read", "write"], oauthClientId: "client-fay" }],
    ];
    test.each(senders)("%s", async (_, name, sender) => {
      useModels();
      const chat = chats[name];
      for (const [index, text] of TEXTS.entries()) {
        const listed = await listQueuedMessages(chat.id, viewer(name === "client" ? "fay" : "anna"));
        expect(listed.map((message) => message.id)).toEqual(chat.ids.slice(index));
        const [answer, ...more] = await sweep(chat);
        expect(more).toEqual([]);
        expect(answer!.config).toMatchObject({ input: text, actor: sender });
        const actor = answer!.config!.actor!;
        // The one who queued it was no administrator or came through the app, except in the browser.
        if (actor.kind === "service_account") {
          expect(actor.unscoped).toBe(name === "client" ? undefined : true);
          // The message names the account that the answer runs as, before and after it starts.
          const { id, name: shown } = actor.serviceAccount;
          expect(listed.map((message) => message.origin)).toMatchObject(listed.map(() => ({ kind: "automation", id, name: shown })));
          expect(answer!.config).toMatchObject({ writerOrigin: { kind: "automation", id } });
        }
        const files = await sql<{ bytes: Uint8Array }[]>`SELECT bytes FROM ai.turn_files WHERE turn_id = ${answer!.turnId}::uuid`;
        expect(files.map((file) => new TextDecoder().decode(file.bytes))).toEqual(index === 0 ? ["before"] : []);
        await answered(answer!.turnId);
      }
      expect(await sweep(chat)).toEqual([]);
    });

    test("a chat that continues another one", async () => {
      useModels();
      const [answer] = await sweep(chats.chat);
      expect(answer!.config).toMatchObject({ input: "Go on", actor: { kind: "user", user: { id: anna } }, writerOrigin: { kind: "chat" } });
      await answered(answer!.turnId);
    });
  });

  describe("a sender who may not go on", () => {
    test("the Code of an app cannot put a message into the chat of a person", async () => {
      const before = {
        ...accountBefore("anna"),
        id: uuid("e", 1),
        name: "code:app:inventory",
        owner: { kind: "organization" as const },
        access: "own" as const,
        // Only the stored kind says that it is the account of a Code.
        kind: "code",
      };
      const { kind: _kind, ...facts } = before;
      const now = {
        ...facts,
        owner: { kind: "resource" as const, ref: { type: "cloud.app", id: "inventory" } },
        managedBy: { appId: "core", for: { type: "core.code", id: "c_inventory" } },
      };
      const origin = { kind: "automation" as const, id: "c_inventory" };
      for (const serviceAccount of [before, now]) {
        const code: RequestActor = { kind: "service_account", serviceAccount, delegatedUser: null, scopes: [] };
        await expect(queue("anna", code, ["From an app"], { writerOrigin: origin, turnTrigger: origin })).rejects.toThrow(
          "Only the owning person's access subject may write this chat.",
        );
      }
    });

    test("a key with a limit ended with the update: the message says so and can only be removed or written again", async () => {
      useModels();
      const chat = chats.limited;
      expect(await sweep(chat)).toEqual([]);
      const [first] = await listQueuedMessages(chat.id, viewer("ben"));
      expect(first).toMatchObject({ id: chat.ids[0]!, state: "failed", error: "sender_key_ended" });
      expect(await sql`SELECT 1 FROM ai.queued_message_files WHERE message_id = ${chat.ids[0]!}::uuid`).toHaveLength(1);
      // Neither a sweep nor "Send now" starts it as somebody else, and the next one keeps its place behind it.
      expect(await sweep(chat)).toEqual([]);
      await requestQueuedMessageSendNow(chat.id, chat.ids[0]!);
      expect(await sweep(chat)).toEqual([]);
      expect(await sql`SELECT 1 FROM ai.turns WHERE conversation_id = ${chat.id}::uuid`).toHaveLength(0);
      expect(await updateQueuedMessage(chat.id, chat.ids[0]!, "cancel")).toBe(true);
      expect((await listQueuedMessages(chat.id, viewer("ben"))).map((message) => message.id)).toEqual(chat.ids.slice(1));
    });

    test("a locked person whose key got an account of its own", async () => {
      useModels();
      const chat = chats.locked;
      await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${person("cleo").id}::uuid`;
      expect(await sweep(chat)).toEqual([]);
      expect((await listQueuedMessages(chat.id, viewer("cleo")))[0]).toMatchObject({ state: "failed", error: "sender_blocked" });
      await sql`UPDATE auth.users SET status = 'active' WHERE id = ${person("cleo").id}::uuid`;
      expect(await updateQueuedMessage(chat.id, chat.ids[0]!, "retry")).toBe(true);
      expect(await sweep(chat)).toMatchObject([{ config: { input: "First", actor: { credentialId: uuid(SERVER, people.cleo) } } }]);
    });

    test("a key that ended, and an account that was disabled, while the message waited", async () => {
      useModels();
      await sql`UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now() WHERE id = ${uuid(LAPTOP, people.dora)}::uuid`;
      expect(await sweep(chats.ended)).toEqual([]);
      expect((await listQueuedMessages(chats.ended.id, viewer("dora")))[0]).toMatchObject({ error: "sender_key_ended" });
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${uuid(ACCOUNT, people.eli)}::uuid`;
      expect(await sweep(chats.disabled)).toEqual([]);
      expect((await listQueuedMessages(chats.disabled.id, viewer("eli")))[0]).toMatchObject({ error: "sender_account_ended" });
    });
  });

  describe("an answer that was running", () => {
    test.each(["running", "sentNow"] as const)("the older container can no longer mark a step as started: %s", async (name) => {
      await expect(oldContainer(states[name]).markToolStarted!("after")).rejects.toThrow("lost its lease");
    });

    test("ends as interrupted, and nothing that the older container still writes brings it back", async () => {
      const work = { conversationId: running.id, turnId: running.turnId, leaseOwner: "old-container" };
      const readTurn = async () => (await sql`SELECT status, error FROM ai.turns WHERE id = ${running.turnId}::uuid`)[0];
      const writes = async () => ({
        heartbeat: await aiConversations.heartbeatTurn({ ...work, leaseMs: 60_000 }),
        blocks: await aiConversations.saveTurnLiveState({ ...work, blocks: [], seq: 9 }),
        waits: await aiConversations.suspendTurn({ ...work, blocks: [], seq: 9, waitingBudgetMs: 60_000 }),
        ends: await aiConversations.completeTurn({ ...work, status: "completed" }),
      });
      const refused = { heartbeat: false, blocks: false, waits: false, ends: "lost" as const };
      expect(await writes()).toEqual(refused);
      // No worker takes it again, so none of its steps runs a second time.
      expect(await claim(running, running.turnId, "new-container")).toBeNull();
      const swept = await aiConversations.sweepTurns({ maxAttempts: 5 });
      expect(swept.failed.map((turn) => turn.turnId)).toContain(running.turnId);
      expect(swept.requeued).toEqual([]);
      expect(await writes()).toEqual(refused);
      expect(await readTurn()).toMatchObject({ status: "failed" });
      const messages = await aiConversations.listMessages({ conversationId: running.id });
      expect(messages).toMatchObject([{ message: { role: "user" }, meta: { turnError: { code: "interrupted" } } }]);
    });

    const ended = async (chat: { id: string; turnId: string }) => {
      expect(await claim(chat, chat.turnId, "new-container")).toBeNull();
      await aiConversations.sweepTurns({ maxAttempts: 5 });
      const [turn] = await sql<{ status: string }[]>`SELECT status FROM ai.turns WHERE id = ${chat.turnId}::uuid`;
      const [question] = await aiConversations.listMessages({ conversationId: chat.id });
      return { status: turn!.status, error: question!.meta?.turnError?.code };
    };

    test('one that "Send now" was about to interrupt ends in the same way, and the message is answered once after it', async () => {
      useModels();
      expect(await ended(sentNow)).toEqual({ status: "failed", error: "interrupted" });
      const inputs: unknown[] = [];
      for (;;) {
        const started = await sweep(sentNow);
        if (!started.length) break;
        expect(started).toHaveLength(1);
        inputs.push(started[0]!.config?.kind === "chat" ? started[0]!.config.input : null);
        // While its answer runs, nothing starts the message again.
        expect(await sweep(sentNow)).toEqual([]);
        await answered(started[0]!.turnId);
      }
      expect(inputs).toEqual(["Second", "First", "Third"]);
      expect(await listQueuedMessages(sentNow.id, viewer("anna"))).toEqual([]);
      const [turns] = await sql<
        { count: number }[]
      >`SELECT count(*)::int AS count FROM ai.turns WHERE conversation_id = ${sentNow.id}::uuid`;
      expect(turns!.count).toBe(4);
    });

    test("if the sender of that message may not go on, it stays as not sent, with the reason", async () => {
      useModels();
      expect(await ended(sentNowRefused)).toEqual({ status: "failed", error: "interrupted" });
      expect(await sweep(sentNowRefused)).toEqual([]);
      const listed = await listQueuedMessages(sentNowRefused.id, viewer("ben"));
      expect(listed.map(({ text }) => text)).toEqual(TEXTS);
      expect(listed[1]).toMatchObject({ id: sentNowRefused.ids[1]!, state: "failed", error: "sender_key_ended" });
    });

    test("one that the person had stopped stays stopped", async () => {
      await sql`UPDATE ai.turns SET lease_expires_at = now() - interval '1 second' WHERE id = ${stopped.turnId}::uuid`;
      expect(await ended(stopped)).toEqual({ status: "aborted", error: undefined });
      const [turn] = await sql`SELECT attempt, cancellation_reason FROM ai.turns WHERE id = ${stopped.turnId}::uuid`;
      expect(turn).toMatchObject({ attempt: 1, cancellation_reason: "user" });
    });

    test("one that waits for the person stays", async () => {
      const [turn] = await sql`SELECT status, attempt FROM ai.turns WHERE id = ${approval.turnId}::uuid`;
      expect(turn).toMatchObject({ status: "waiting_for_action", attempt: 1 });
    });

    test.each([
      ["waits and never ran", "new", { status: "queued", attempt: 0, error: undefined, starts: true }],
      ["waits and ran already", "requeued", { status: "failed", attempt: 1001, error: "interrupted", starts: false }],
      ["runs", "running", { status: "failed", attempt: 1001, error: "interrupted", starts: false }],
      ["waits for the person", "waiting", { status: "waiting_for_action", attempt: 1, error: undefined, starts: false }],
      ['runs while "Send now" stops it', "sentNow", { status: "failed", attempt: 1001, error: "interrupted", starts: false }],
      ["runs while the person stops it", "stopped", { status: "aborted", attempt: 1, error: undefined, starts: false }],
    ] as const)("the end of an answer that %s", async (_, name, { starts, error, ...end }) => {
      const { id, turnId } = states[name];
      await sql`UPDATE ai.turns SET lease_expires_at = now() - interval '1 second' WHERE id = ${states.stopped.turnId}::uuid`;
      if (!starts) expect(await claim({ id }, turnId, "new-container")).toBeNull();
      // Only an end has a reason; what goes on is not among the answers that the recovery gives to a worker again.
      const swept = await aiConversations.sweepTurns({ maxAttempts: 5 });
      expect(swept.requeued.map((turn) => turn.turnId)).not.toContain(turnId);
      const [turn] = await sql`SELECT status, attempt FROM ai.turns WHERE id = ${turnId}::uuid`;
      expect(turn).toMatchObject(end);
      const messages = await aiConversations.listMessages({ conversationId: id });
      expect(messages.findLast((message) => message.meta?.turnError)?.meta?.turnError?.code).toBe(error!);
      if (starts) expect(await claim({ id }, turnId, "new-container")).not.toBeNull();
    });

    test("a later start leaves the answers of that time alone", async () => {
      const later = await start(await queue("anna", program("anna"), []));
      await migrate();
      const [turn] = await sql`SELECT status, attempt, lease_owner FROM ai.turns WHERE id = ${later.turnId}::uuid`;
      expect(turn).toMatchObject({ status: "running", attempt: 1, lease_owner: "old-container" });
    });
  });
});
