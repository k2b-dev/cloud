import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { createAccess, type PermissionLevel, type RequestActor, resolveDisplayNames, updateAccess } from "@k2b/cloud/server";
import { type ServiceAccount, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { chatCapabilities } from "../capabilities";
import type { ChatRequestContext } from "../request-context";
import { conversationPermissions } from "../service/access";
import { attachments } from "../service/attachments";
import { badgeCount } from "../service/badge";
import { readConversation, readMessage } from "../service/capability-reads";
import { ConversationSchema, MemberPageSchema, MessagePageSchema, MessageViewSchema } from "../service/contracts";
import { conversations } from "../service/conversations";
import { forYou } from "../service/for-you";
import { chatLiveChannels } from "../service/live-channels";
import { reconcile } from "../service/maintenance";
import { mentions } from "../service/mentions";
import { messages } from "../service/messages";
import { readState } from "../service/read-state";
import { requestClientIds } from "../service/request-keys";
import { search, searchConversations } from "../service/search";
import { shared as sharedItems } from "../service/shared";
import { messageFixtures, type Person } from "./messages.test-fixture";

setDefaultTimeout(60_000);
const suite = suiteFor("database", "nats", "valkey");
type Account = { id: string; name: string };
type Level = Exclude<PermissionLevel, "none">;

suite("service accounts in Chat", () => {
  const f = messageFixtures();
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  const created: string[] = [];
  afterAll(async () => {
    for (const id of created) {
      await sql`DELETE FROM events.outbox WHERE app_id = 'chat' AND ordering_key = ${`p:service_account:${id}`}`;
      await sql`DELETE FROM audit.events WHERE target_id = ${id} OR actor_uid = ${id} OR metadata->>'serviceAccountId' = ${id}`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
      await sql`DELETE FROM auth.deleted_service_accounts WHERE id = ${id}::uuid`;
    }
  });

  const keep = (row: Account | undefined): Account => {
    if (!row) throw new Error("Missing fixture account");
    created.push(row.id);
    return row;
  };
  let counter = 0;
  const named = (what: string) => `${what} ${++counter} ${crypto.randomUUID().slice(0, 8)}`;
  /** An account to which this person gave rights of its own. */
  const own = async (person: Person, name = named("Own")) =>
    keep(
      (
        await sql<Account[]>`INSERT INTO auth.service_accounts (name, kind, owned_by_user_id, account_access)
          VALUES (${name}, NULL, ${person.id}::uuid, 'own') RETURNING id, name`
      )[0],
    );
  /** A program with all rights of this person. */
  const program = async (person: Person) =>
    keep(
      (
        await sql<Account[]>`INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
          VALUES (${named("Program")}, 'user_delegated', ${person.id}::uuid) RETURNING id, name`
      )[0],
    );
  const organization = async (kind: "standalone" | "agent" = "standalone", name = named("Organization")) =>
    keep((await sql<Account[]>`INSERT INTO auth.service_accounts (name, kind) VALUES (${name}, ${kind}) RETURNING id, name`)[0]);
  const ofObject = async (appId: string, resourceType: string, resourceId: string) =>
    keep(
      (
        await sql<Account[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
          VALUES (${named("Object")}, 'resource_bound', ${appId}, ${resourceType}, ${resourceId}) RETURNING id, name`
      )[0],
    );
  const code = async () => {
    const { id } = await insertCodeAccount("inventory.item:made-up");
    return keep({ id, name: "code:inventory.item:made-up" });
  };

  const token = async (account: Account, scopes: string[] | null = ["openid", "read", "write"]) => {
    const made = await serviceAccountCredentials.createApiToken({ serviceAccountId: account.id, name: "chat test", scopes });
    if (!made.ok) throw new Error(made.error.message);
    return { authorization: `Bearer ${made.data.token}` };
  };
  /** The key of a person's account with rights of its own carries no scopes. */
  const ownToken = (account: Account) => token(account, null);
  /** What a request of this account brings along, also for one that never holds a key, such as Code. */
  const contextOf = async (
    account: Account,
    person: Person | null = null,
    scopes = ["read", "write", "admin"],
  ): Promise<ChatRequestContext> => {
    const [row] = await sql<
      {
        kind: ServiceAccount["kind"];
        app_id: string | null;
        resource_type: string | null;
        resource_id: string | null;
        owned_by_user_id: string | null;
        owned_by_type: string | null;
        owned_by_id: string | null;
        account_access: "own" | "owner";
        managed_by_app: string | null;
        managed_for_type: string | null;
        managed_for_id: string | null;
      }[]
    >`SELECT * FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
    if (!row) throw new Error("Missing fixture account");
    const serviceAccount: ServiceAccount = {
      id: account.id,
      name: account.name,
      kind: row.kind,
      status: "active",
      delegatedUserId: person?.id ?? null,
      appId: row.app_id,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      createdBy: null,
      createdAt: "2030-01-01T00:00:00.000Z",
      owner: row.owned_by_user_id
        ? { kind: "person", userId: row.owned_by_user_id }
        : row.owned_by_type && row.owned_by_id
          ? { kind: "resource", ref: { type: row.owned_by_type, id: row.owned_by_id } }
          : { kind: "organization" },
      access: row.account_access,
      managedBy: row.managed_by_app
        ? {
            appId: row.managed_by_app,
            for: row.managed_for_type && row.managed_for_id ? { type: row.managed_for_type, id: row.managed_for_id } : null,
          }
        : null,
    };
    const user = person?.context.actor.kind === "user" ? person.context.actor.user : null;
    const ownRights = row.account_access === "own" && row.owned_by_user_id !== null;
    const actor = {
      kind: "service_account",
      serviceAccount,
      delegatedUser: user,
      credentialId: crypto.randomUUID(),
      ...(ownRights ? { scopes: [], unscoped: true as const } : { scopes }),
    } satisfies RequestActor;
    const accessSubject = person
      ? ({ type: "user", userId: person.id, delegatedByServiceAccountId: account.id } as const)
      : ({ type: "service_account", serviceAccountId: account.id } as const);
    return {
      actor,
      accessSubject,
      authority: { actor, accessSubject, credentialKind: "api_key", scopes: actor.scopes },
      credentialPrincipal: `service_account:${account.id}`,
      caller: {},
      locale: "en",
    };
  };
  const capability = (context: ChatRequestContext, idempotencyKey?: string): CapabilityExecutionContext => ({
    authority: context.authority!,
    actor: context.actor,
    accessSubject: context.accessSubject,
    user: context.actor.kind === "user" ? context.actor.user : context.actor.delegatedUser,
    locale: "en",
    requestId: "chat-accounts",
    origin: "http",
    via: null,
    ...(idempotencyKey ? { idempotencyKey } : {}),
    signal: new AbortController().signal,
    query: async () => ({ ok: false, error: { code: "NOT_FOUND", status: 404, message: "No provider" } }),
  });

  type Chat = { id: string; shortId: string };
  const add = (by: Pick<Person, "headers">, chat: Chat, ...accounts: Account[]) =>
    f.request(by.headers, `/${chat.shortId}/members`, "POST", {
      members: accounts.map((account) => ({ type: "service_account", serviceAccountId: account.id })),
    });
  /** An entry written past the rules of adding, such as one from before the update. */
  const enter = async (chat: Chat, account: Account, permission: Level, author: Person) => {
    const made = await createAccess({
      principal: { type: "service_account", serviceAccountId: account.id },
      permission,
      resourceAccess: {
        own: sql`SELECT access_id FROM chat.conversation_access WHERE conversation_id = ${chat.id}::uuid AND role = 'member'`,
        inherited: null,
      },
      requestedBy: { type: "user", userId: author.id },
      object: { type: "chat.conversation", id: chat.shortId },
    });
    if (!made.ok) return made.error;
    await sql`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
      VALUES (${chat.id}::uuid, ${made.data.id}::uuid, 'member', 'user', ${author.id}::uuid)`;
    await sql`INSERT INTO chat.participants (conversation_id, principal_type, principal_id, origin, joined_seq)
      VALUES (${chat.id}::uuid, 'service_account', ${account.id}::uuid, 'direct', 0) ON CONFLICT DO NOTHING`;
    return null;
  };
  const members = async (by: Pick<Person, "headers">, chat: Chat) =>
    MemberPageSchema.parse(await (await f.request(by.headers, `/${chat.shortId}/members`)).json());
  const entryOf = async (by: Pick<Person, "headers">, chat: Chat, account: Account) => {
    const found = (await members(by, chat)).items.find(
      (item) => item.principal.type === "service_account" && item.principal.serviceAccountId === account.id,
    );
    if (!found) throw new Error("Missing member");
    return found;
  };
  const say = async (by: Pick<Person, "headers">, chat: Chat, body: string, rest: Record<string, unknown> = {}) => {
    const response = await f.request(by.headers, `/${chat.shortId}/messages`, "POST", { clientId: crypto.randomUUID(), body, ...rest });
    expect(response.status, body).toBe(201);
    return MessageViewSchema.parse(await response.json());
  };
  const memberCount = async (chat: Chat) =>
    (await sql<{ member_count: number }[]>`SELECT member_count FROM chat.conversations WHERE id = ${chat.id}::uuid`)[0]!.member_count;
  const live = async (chat: Chat, context: ChatRequestContext) => {
    const viewer = { id: context.credentialPrincipal, actor: context.actor, accessSubject: context.accessSubject, scopes: [] };
    return {
      delivers: (await chatLiveChannels.conversation.authorize(`c:${chat.shortId}`, [viewer])).size > 0,
      keys: await chatLiveChannels.list.keys({}, viewer),
    };
  };
  /** Puts a file into the chat, so that every reader has one to find. */
  const shareFile = async (by: Person, chat: Chat) => {
    const made = await attachments.upload({
      ...by.context,
      conversationId: chat.shortId,
      permissions: conversationPermissions(by.context),
      filename: "notes.txt",
      mimeType: "text/plain",
      content: new TextEncoder().encode("Closed notes"),
    });
    if (!made.ok) throw new Error("The file was not stored");
    await say(by, chat, "With a file", { attachments: [made.data.id] });
  };
  /** Everything Chat would tell this reader about one chat, wherever it could come up. */
  const seen = async (chat: Chat, context: ChatRequestContext, word: string, message: string) => {
    const withPermissions = { ...context, conversationId: chat.shortId, permissions: conversationPermissions(context) };
    const items = <T>(result: { ok: true; data: { items: T[] } } | { ok: false }) => (result.ok ? result.data.items : []);
    const found = await searchConversations({ ...context, q: word, limit: 10 });
    const unread = await readState.unreadTotal(context);
    const [file] = await sql<
      { short_id: string }[]
    >`SELECT short_id FROM chat.attachments WHERE conversation_id = ${chat.id}::uuid LIMIT 1`;
    if (!file) throw new Error("The chat has no file");
    return {
      list: items(await conversations.list(context)).some((item) => item.id === chat.shortId),
      get: (await conversations.get(withPermissions)).ok,
      members: (await conversations.members.list(withPermissions)).ok,
      messages: (await messages.list(withPermissions)).ok,
      files: items(await sharedItems.list({ ...withPermissions, query: { kind: "documents" } })).length > 0,
      download: (await attachments.download({ ...withPermissions, attachmentId: file.short_id })).ok,
      search: items(await search({ ...context, query: { q: word } })).length > 0,
      universal: found.ok && found.data.length > 0,
      suggestions: (await mentions.candidates(withPermissions)).ok,
      forYou: items(await forYou.list(context)).length > 0,
      unread: unread.ok && unread.data.count > 0,
      badge: (await badgeCount(context)) > 0,
      capabilityChat: (await readConversation({ id: chat.shortId }, capability(context))).ok,
      capabilityMessage: (await readMessage({ id: message }, capability(context))).ok,
      live: (await live(chat, context)).delivers,
      liveList: (await live(chat, context)).keys.length > 0,
    };
  };
  const nothing = {
    list: false,
    get: false,
    members: false,
    messages: false,
    files: false,
    download: false,
    search: false,
    universal: false,
    suggestions: false,
    forYou: false,
    unread: false,
    badge: false,
    capabilityChat: false,
    capabilityMessage: false,
    live: false,
    liveList: false,
  };
  const everything = Object.fromEntries(Object.keys(nothing).map((key) => [key, true]));
  const closedChat = async (owner: Person) => {
    const word = `Closed${crypto.randomUUID().slice(0, 8)}`;
    const chat = await f.fixture(owner);
    await sql`UPDATE chat.conversations SET name = ${word} WHERE id = ${chat.id}::uuid`;
    await shareFile(owner, chat);
    return { ...chat, word };
  };

  describe("the entries of the chat decide", () => {
    test("nobody learns anything about a closed chat, and each sort gets exactly its level", async () => {
      const anna = await f.person("Anna");
      const chat = await closedChat(anna);
      const other = await f.fixture(anna);
      const outsider = await f.person("Outsider");
      const guest = await f.person("Guest");
      await sql`UPDATE auth.users SET profile = 'guest' WHERE id = ${guest.id}::uuid`;
      const inOtherChat = await ofObject("chat", "conversation", other.shortId);
      const sorts: [string, Account, Person | null, Level[]][] = [
        ["own account", await own(anna), null, ["read", "write"]],
        ["account of this chat", await ofObject("chat", "conversation", chat.shortId), null, ["read", "write", "admin"]],
        ["account of another chat", inOtherChat, null, ["read", "write"]],
        ["account of an object of another app", await ofObject("inventory", "item", "made-up"), null, ["read", "write"]],
        ["organization, standalone", await organization("standalone"), null, ["read", "write", "admin"]],
        ["organization, agent", await organization("agent"), null, ["read", "write", "admin"]],
        ["Code", await code(), null, ["read", "write"]],
        ["sign-in account of an app", await ofObject("inventory", "cloud.app", "inventory"), null, []],
      ];
      const first = await say(anna, chat, "Written before anyone else is here");
      const programOf = async (person: Person) => await contextOf(await program(person), person);
      for (const [name, context] of [
        ["person", outsider.context],
        ["guest", guest.context],
        ["program", await programOf(outsider)],
        ["program of a guest", await programOf(guest)],
      ] as const)
        expect(await seen(chat, context, chat.word, first.id), name).toEqual(nothing);
      for (const [name, account] of sorts)
        expect(await seen(chat, await contextOf(account), chat.word, first.id), `${name} without access`).toEqual(nothing);

      for (const [name, account, , levels] of sorts)
        for (const level of ["read", "write", "admin"] as const) {
          const refused = await enter(chat, account, level, anna);
          expect(refused === null, `${name} at ${level}`).toBe(levels.includes(level));
          if (refused) {
            expect(await seen(chat, await contextOf(account), chat.word, first.id), `${name} refused at ${level}`).toEqual(nothing);
            continue;
          }
          await f.resetSendLimits([anna], chat.shortId);
          const target = await say(anna, chat, "Hello there");
          const context = await contextOf(account);
          const { forYou: _forYou, badge: _badge, ...plain } = await seen(chat, context, chat.word, target.id);
          const { forYou: _f, badge: _b, ...all } = everything;
          expect(plain, `${name} at ${level}`).toEqual(all as typeof plain);
          const input = { ...context, conversationId: chat.shortId, permissions: conversationPermissions(context) };
          const sent = await messages.send({ ...input, input: { clientId: crypto.randomUUID(), body: "From an account" } });
          expect(sent.ok, `${name} sends at ${level}`).toBe(level !== "read");
          const renamed = await conversations.members.preview({ ...input, input: { members: [{ type: "user", userId: outsider.id }] } });
          expect(renamed.ok, `${name} manages at ${level}`).toBe(level === "admin");
          // A sign-in that only reads lowers every level. The key of a person's own account has no scopes to lower it.
          const readOnly = await contextOf(account, null, ["read"]);
          const lowered = { ...readOnly, conversationId: chat.shortId, permissions: conversationPermissions(readOnly) };
          expect((await messages.list(lowered)).ok).toBeTrue();
          const refusedSend = await messages.send({ ...lowered, input: { clientId: crypto.randomUUID(), body: "No" } });
          expect(refusedSend.ok, `${name} sends at ${level} with a sign-in that reads`).toBe(name === "own account" && level === "write");
          await sql`DELETE FROM auth.access a USING chat.conversation_access ca
            WHERE ca.access_id = a.id AND ca.conversation_id = ${chat.id}::uuid AND a.service_account_id = ${account.id}::uuid`;
          expect(await seen(chat, context, chat.word, target.id), `${name} after ${level} ended`).toEqual(nothing);
        }
    });

    test("a program with all rights of a person is that person, and its sign-in lowers the level", async () => {
      const anna = await f.person("Anna");
      const ben = await f.person("Ben");
      const chat = await f.fixture(anna, [{ person: ben, permission: "write" }]);
      const account = await program(anna);
      const full = { headers: await token(account, ["openid", "read", "write", "admin"]) };
      const editing = { headers: await token(account) };
      const reading = { headers: await token(account, ["openid", "read"]) };
      const message = await say(anna, chat, "Read me");
      expect((await f.request(reading.headers, `/${chat.shortId}/messages`)).status).toBe(200);
      expect((await f.request(reading.headers, `/${chat.shortId}/messages`, "POST", { clientId: "reading", body: "No" })).status).toBe(403);
      const fromBen = await say(ben, chat, "For Anna");
      // "read write" is not enough to manage, so it removes nobody.
      const benEntry = chat.entries.get(ben.id);
      expect((await f.request(editing.headers, `/${chat.shortId}/members/${benEntry}`, "DELETE")).status).toBe(403);
      expect((await f.request(reading.headers, `/${chat.shortId}/members/${benEntry}`, "DELETE")).status).toBe(403);
      expect((await f.request(full.headers, `/${chat.shortId}/members/${benEntry}`, "DELETE")).status).toBe(200);
      // What one of them reads or writes is Anna's.
      const written = await say(full, chat, "By the program");
      expect(written.author).toEqual({ type: "user", id: anna.id, name: "Anna" });
      await say(anna, chat, "By Anna");
      const unread = async (by: Pick<Person, "headers">) =>
        ConversationSchema.parse(await (await f.request(by.headers, `/${chat.shortId}`)).json()).unread;
      const another = { headers: await token(await program(anna)) };
      for (const by of [anna, full, another]) expect(await unread(by)).toBe(1);
      expect((await f.request(full.headers, `/${chat.shortId}/read`, "POST", { seq: fromBen.seq })).status).toBe(200);
      for (const by of [anna, full, another]) expect(await unread(by)).toBe(0);
      expect(message.author.id).toBe(anna.id);
    });

    test("a closed chat answers 404, and a sign-in that only reads gets 403 for a message before that", async () => {
      const anna = await f.person("Anna");
      const ben = await f.person("Ben");
      const closed = await f.fixture(ben);
      const message = await say(ben, closed, "Closed");
      const post = chatCapabilities.actions["message.post"];
      for (const account of [await organization(), await ofObject("inventory", "item", "made-up")]) {
        const writing = { headers: await token(account) };
        const reading = { headers: await token(account, ["openid", "read"]) };
        const body = { clientId: "closed", body: "No" };
        const edit = { clientId: "closed-edit", revision: 0, body: "No" };
        for (const by of [writing, reading]) expect((await f.request(by.headers, `/${closed.shortId}/messages`)).status).toBe(404);
        expect((await f.request(writing.headers, `/${closed.shortId}/messages`, "POST", body)).status).toBe(404);
        for (const conversation of [closed.shortId, "nochat"])
          expect((await f.request(reading.headers, `/${conversation}/messages`, "POST", body)).status).toBe(403);
        expect((await f.request(writing.headers, `/${closed.shortId}/messages/${message.id}`, "PATCH", edit)).status).toBe(404);
        expect((await f.request(reading.headers, `/${closed.shortId}/messages/${message.id}`, "PATCH", edit)).status).toBe(403);
      }
      const account = await program(anna);
      const statusOf = async (scopes: string[], conversation: string) => {
        const result = await post.run({ conversation, body: "No" }, capability(await contextOf(account, anna, scopes), "closed"));
        return result.ok ? 200 : result.error.status;
      };
      expect(await statusOf(["read", "write"], closed.shortId)).toBe(404);
      expect(await statusOf(["read"], closed.shortId)).toBe(403);
      expect(await statusOf(["read"], "nochat")).toBe(403);
    });

    test("an account with rights of its own starts no chat", async () => {
      const anna = await f.person("Anna");
      const chat = await f.fixture(anna);
      const scopes = ["openid", "read", "write", "admin"];
      for (const headers of [
        await ownToken(await own(anna)),
        await token(await ofObject("chat", "conversation", chat.shortId), scopes),
        await token(await organization(), scopes),
      ]) {
        const response = await f.request(headers, "", "POST", {
          members: [{ type: "user", userId: anna.id }],
        });
        expect({ status: response.status, body: await response.json() }).toMatchObject({
          status: 400,
          body: { code: "BAD_INPUT", message: "Create chats with a personal account." },
        });
      }
    });
  });

  describe("who can become a member", () => {
    test("only its owner makes the own account of a person a member, and others get the answer for an unknown one", async () => {
      const anna = await f.person("Anna");
      const ben = await f.person("Ben");
      const chat = await f.fixture(anna, [{ person: ben, permission: "admin" }]);
      const hers = await own(anna);
      const unknown = await add(ben, chat, { id: crypto.randomUUID(), name: "Unknown" });
      expect(unknown.status).toBe(400);
      const answer = await unknown.json();
      const benProgram = { headers: await token(await program(ben), ["openid", "read", "write", "admin"]) };
      const refused: [string, Pick<Person, "headers">, Account][] = [
        ["Ben adds Anna's account", ben, hers],
        ["a program of Ben adds Anna's account", benProgram, hers],
        ["Anna adds her program with all rights", anna, await program(anna)],
        ["Ben adds a program of Anna", ben, await program(anna)],
        ["Anna adds the sign-in account of an app", anna, await ofObject("inventory", "cloud.app", "inventory")],
      ];
      for (const [name, by, account] of refused) {
        const response = await add(by, chat, account);
        expect(response.status, name).toBe(400);
        expect(await response.json(), name).toEqual(answer);
        const preview = await f.request(by.headers, `/${chat.shortId}/members/preview`, "POST", {
          members: [{ type: "service_account", serviceAccountId: account.id }],
        });
        expect(await preview.json(), name).toEqual(answer);
        const create = await f.request(by.headers, "", "POST", {
          members: [{ type: "service_account", serviceAccountId: account.id }],
        });
        expect(create.status, name).toBe(400);
        expect(await create.json(), name).toEqual(answer);
      }
      expect((await members(anna, chat)).items).toHaveLength(2);

      const annaProgram = { headers: await token(await program(anna), ["openid", "read", "write", "admin"]) };
      expect((await add(annaProgram, chat, hers)).status).toBe(200);
      const entry = await entryOf(ben, chat, hers);
      expect(entry).toMatchObject({ displayName: hers.name, permission: "write" });
      expect(entry.atRest).toBeUndefined();
      // Everyone who manages the chat sees it in the list, so asking for it again changes and says nothing new.
      const again = await add(ben, chat, hers);
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({ added: 0 });
      // At most Edit, whoever asks.
      expect((await f.request(anna.headers, `/${chat.shortId}/members/${entry.accessId}`, "PATCH", { permission: "admin" })).status).toBe(
        400,
      );
      expect((await f.request(ben.headers, `/${chat.shortId}/members/${entry.accessId}`, "PATCH", { permission: "read" })).status).toBe(
        200,
      );
    });

    test("the own account of a person can be there from the start, and an editor adds nobody", async () => {
      const anna = await f.person("Anna");
      const ben = await f.person("Ben");
      const hers = await own(anna);
      const response = await f.request(anna.headers, "", "POST", {
        name: "With my program",
        members: [
          { type: "user", userId: ben.id },
          { type: "service_account", serviceAccountId: hers.id },
        ],
      });
      expect(response.status).toBe(201);
      const { conversation } = (await response.json()) as { conversation: { id: string; memberCount: number } };
      f.trackChat(conversation.id);
      expect(conversation.memberCount).toBe(3);
      expect((await f.request(await ownToken(hers), `/${conversation.id}/messages`)).status).toBe(200);
      const chat = { id: "", shortId: conversation.id };
      expect((await add(ben, chat, await own(ben))).status).toBe(403);
    });

    test("a guest adds no account, not even an own one", async () => {
      const anna = await f.person("Anna");
      const guest = await f.person("Guest");
      await sql`UPDATE auth.users SET profile = 'guest' WHERE id = ${guest.id}::uuid`;
      const chat = await f.fixture(anna, [{ person: guest, permission: "admin" }]);
      for (const account of [await own(guest), await organization()]) expect((await add(guest, chat, account)).status).toBe(400);
      expect((await members(anna, chat)).items).toHaveLength(2);
    });

    test("an account with Manage adds accounts like a person, but not the own account of a person", async () => {
      const anna = await f.person("Anna");
      const chat = await f.fixture(anna);
      for (const manager of [await organization(), await ofObject("chat", "conversation", chat.shortId)]) {
        expect((await add(anna, chat, manager)).status).toBe(200);
        const { accessId } = await entryOf(anna, chat, manager);
        const raised = await f.request(anna.headers, `/${chat.shortId}/members/${accessId}`, "PATCH", { permission: "admin" });
        expect(raised.status).toBe(200);
        const by = { headers: await token(manager, ["openid", "read", "write", "admin"]) };
        for (const account of [await organization(), await ofObject("inventory", "item", crypto.randomUUID())])
          expect((await add(by, chat, account)).status).toBe(200);
        expect((await add(by, chat, await own(anna))).status).toBe(400);
      }
    });

    test("two people who add the same account at once leave one entry", async () => {
      const anna = await f.person("Anna");
      const ben = await f.person("Ben");
      const chat = await f.fixture(anna, [{ person: ben, permission: "admin" }]);
      const shared = await organization();
      const answers = await Promise.all([add(anna, chat, shared), add(ben, chat, shared)]);
      for (const answer of answers) expect([200, 409]).toContain(answer.status);
      expect((await members(anna, chat)).items).toHaveLength(3);
      expect(await memberCount(chat)).toBe(3);
      const { accessId } = await entryOf(anna, chat, shared);
      const removals = await Promise.all([anna, ben].map((by) => f.request(by.headers, `/${chat.shortId}/members/${accessId}`, "DELETE")));
      expect(removals.map((answer) => answer.status).sort()).toEqual([200, 404]);
      expect(await memberCount(chat)).toBe(2);

      // Anna adds her account while Ben takes Manage away from her: it never reads without her.
      const hers = await own(anna);
      const [added, lowered] = await Promise.all([
        add(anna, chat, hers),
        f.request(ben.headers, `/${chat.shortId}/members/${chat.entries.get(anna.id)}`, "PATCH", { permission: "write" }),
      ]);
      expect([200, 403, 409]).toContain(added.status);
      expect([200, 409]).toContain(lowered.status);
      if (lowered.status === 200) expect((await live(chat, await contextOf(hers))).delivers).toBeFalse();
    });
  });

  describe("an account of an app gets at most Edit, with the answer for the account of another object", () => {
    const sorts = async () => [
      await ofObject("inventory", "cloud.app", `inventory-${crypto.randomUUID()}`),
      await ofObject("inventory", "item", crypto.randomUUID()),
    ];
    const raise = async (by: Person, chat: Chat, account: Account) => {
      const { accessId, permission } = await entryOf(by, chat, account);
      expect(permission).toBe("write");
      const response = await f.request(by.headers, `/${chat.shortId}/members/${accessId}`, "PATCH", { permission: "admin" });
      expect((await entryOf(by, chat, account)).permission).toBe("write");
      return { status: response.status, body: await response.json() };
    };
    const sameRefusal = async (by: Person, chat: Chat, accounts: Account[]) => {
      const [app, object] = [await raise(by, chat, accounts[0]!), await raise(by, chat, accounts[1]!)];
      expect(object).toMatchObject({ status: 403, body: { code: "ACCOUNT_MANAGES_ONLY_ITS_OBJECT" } });
      expect(app).toEqual(object);
      expect((await members(by, chat)).managers).toBe(1);
    };

    test("when a chat starts with it", async () => {
      const anna = await f.person("Anna");
      const accounts = await sorts();
      const response = await f.request(anna.headers, "", "POST", {
        name: "With programs",
        members: accounts.map((account) => ({ type: "service_account", serviceAccountId: account.id })),
      });
      expect(response.status).toBe(201);
      const { conversation } = (await response.json()) as { conversation: { id: string } };
      f.trackChat(conversation.id);
      await sameRefusal(anna, { id: "", shortId: conversation.id }, accounts);
    });

    test("when somebody adds it", async () => {
      const anna = await f.person("Anna");
      const chat = await f.fixture(anna);
      const accounts = await sorts();
      expect((await add(anna, chat, ...accounts)).status).toBe(200);
      await sameRefusal(anna, chat, accounts);
    });

    test("when its level changes, or somebody leaves the chat to it", async () => {
      const anna = await f.person("Anna");
      const chat = await f.fixture(anna);
      const accounts = await sorts();
      expect((await add(anna, chat, ...accounts)).status).toBe(200);
      for (const account of accounts) {
        const { accessId } = await entryOf(anna, chat, account);
        for (const permission of ["read", "write"])
          expect((await f.request(anna.headers, `/${chat.shortId}/members/${accessId}`, "PATCH", { permission })).status).toBe(200);
        expect((await f.request(anna.headers, `/${chat.shortId}/leave`, "POST", { successor: accessId })).status).toBe(409);
      }
      await sameRefusal(anna, chat, accounts);
    });
  });

  test("the member list names the person behind an account only to whoever manages the chat", async () => {
    const anna = await f.person("Anna");
    const ben = await f.person("Ben");
    const reader = await f.person("Reader");
    const chat = await f.fixture(anna, [
      { person: ben, permission: "admin" },
      { person: reader, permission: "read" },
    ]);
    const hers = await own(anna);
    const shared = await organization();
    const object = await ofObject("inventory", "item", crypto.randomUUID());
    expect((await add(anna, chat, hers, shared, object)).status).toBe(200);
    const list = await members(anna, chat);
    const name = list.items.find((item) => item.principal.type === "user" && item.principal.userId === anna.id)!.displayName;
    const facts = async (by: Pick<Person, "headers">, account: Account) => {
      const { serviceAccountOwner: owner, serviceAccountOwnerName: person, yours } = await entryOf(by, chat, account);
      return { owner, person, yours };
    };
    const everybody: [string, Pick<Person, "headers">, { person?: string; yours?: true }][] = [
      ["its owner", anna, { person: name, yours: true }],
      [
        "a program of its owner",
        { headers: await token(await program(anna), ["openid", "read", "write", "admin"]) },
        { person: name, yours: true },
      ],
      ["a program of its owner that only reads", { headers: await token(await program(anna), ["openid", "read"]) }, { yours: true }],
      ["another manager", ben, { person: name }],
      ["a reader", reader, {}],
      ["the account itself", { headers: await ownToken(hers) }, {}],
    ];
    for (const [who, by, { person, yours }] of everybody) {
      expect(await facts(by, hers), who).toEqual({ owner: "person", person, yours });
      expect(await facts(by, shared), who).toEqual({ owner: "organization", person: undefined, yours: undefined });
      expect(await facts(by, object), who).toEqual({ owner: "object", person: undefined, yours: undefined });
    }
  });

  test("a chat without a name calls a Code as every other place does, and never by the title of its object", async () => {
    const anna = await f.person("Anna");
    const reader = await f.person("Reader");
    const title = `Secret${crypto.randomUUID().slice(0, 8)}`;
    const item = `made-up-${crypto.randomUUID()}`;
    const { id } = await insertCodeAccount(`inventory.item:${item}`, { title });
    const account = keep({ id, name: `code:inventory.item:${item}` });
    const alone = await f.fixture(anna);
    const group = await f.fixture(anna, [{ person: reader, permission: "read" }]);
    for (const chat of [alone, group]) expect(await enter(chat, account, "read", anna)).toBeNull();
    const principal = { type: "service_account" as const, serviceAccountId: id };
    const named = async (locale: string) => (await resolveDisplayNames([{ principal }], { locale }))[0]!.displayName!;
    expect([await named("en"), await named("de")]).toEqual(["Code of a resource", "Code eines Objekts"]);
    const check = async (by: Person, locale: string, chat: Chat, expected: string) => {
      const context = { ...by.context, locale };
      const input = { ...context, conversationId: chat.shortId, permissions: conversationPermissions(context) };
      const listed = await conversations.list(context);
      const opened = await conversations.get(input);
      if (!listed.ok || !opened.ok) throw new Error("The chat is missing");
      expect(listed.data.items.find((item) => item.id === chat.shortId)?.title).toBe(expected);
      expect(opened.data.title).toBe(expected);
      // Both searches find it by any part of the title that the list shows, and show the same one.
      const found: unknown[] = [];
      for (const q of [expected, expected.split(" ").at(-1)!]) {
        const inChat = await search({ ...context, query: { q } });
        const inCloud = await searchConversations({ ...context, q, limit: 10 });
        if (!inChat.ok || !inCloud.ok) throw new Error("The search failed");
        const hits = inChat.data.items.flatMap((hit) => (hit.kind === "chat" ? [[hit.conversation.id, hit.conversation.title]] : []));
        expect(hits, q).toContainEqual([chat.shortId, expected]);
        expect(
          inCloud.data.map((match) => [match.conversation, match.title, match.name]),
          q,
        ).toContainEqual([chat.shortId, expected, expected]);
        found.push(inChat, inCloud);
      }
      // Neither a search for the title nor the one for the technical name says that they are right.
      for (const q of [title, item]) {
        for (const result of [await search({ ...context, query: { q } }), await searchConversations({ ...context, q, limit: 10 })])
          expect(result.ok && (Array.isArray(result.data) ? result.data : result.data.items)).toEqual([]);
      }
      const answers = JSON.stringify([listed, opened, found]);
      for (const word of [title, item]) expect(answers).not.toContain(word);
    };
    for (const locale of ["en", "de"]) {
      // Anna manages the chat, which says nothing about the object.
      await check(anna, locale, alone, await named(locale));
      await check(anna, locale, group, "Reader, Code");
      await check(reader, locale, group, "Anna, Code");
    }
    // The chat keeps the name when the Code is gone.
    const before = await named("en");
    await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    await check(anna, "en", alone, before);
    await check(anna, "de", alone, "Code eines Objekts");
    await check(reader, "en", group, "Anna, Code");
  });

  describe("a paused member", () => {
    const paused = async () => {
      const anna = await f.person("Anna");
      const ben = await f.person("Ben");
      const chat = { ...(await f.fixture(anna, [{ person: ben, permission: "admin" }])), word: `Paused${crypto.randomUUID().slice(0, 8)}` };
      await sql`UPDATE chat.conversations SET name = ${chat.word} WHERE id = ${chat.id}::uuid`;
      await shareFile(anna, chat);
      const hers = await own(anna);
      expect((await add(anna, chat, hers)).status).toBe(200);
      const headers = await ownToken(hers);
      const change = (permission: Level) =>
        f.request(ben.headers, `/${chat.shortId}/members/${chat.entries.get(anna.id)}`, "PATCH", { permission });
      return { anna, ben, chat, hers, headers, change };
    };
    const unread = async (headers: Record<string, string>, chat: Chat) =>
      ConversationSchema.parse(await (await f.request(headers, `/${chat.shortId}`)).json()).unread;
    const hints = async (account: Account) =>
      (await sql`SELECT 1 FROM events.outbox WHERE app_id = 'chat' AND ordering_key = ${`p:service_account:${account.id}`}`).length;

    test("keeps its place, learns nothing, and finds what it missed when its owner manages again", async () => {
      const { anna, ben, chat, hers, headers, change } = await paused();
      const before = await say(ben, chat, "Before the pause");
      expect((await f.request(headers, `/${chat.shortId}/read`, "POST", { seq: before.seq })).status).toBe(200);
      const named = await say(hersSpeaks(headers), chat, "I am here");
      const told = await hints(hers);
      expect((await change("write")).status).toBe(200);
      // The live connection of the account hears of the change of its owner.
      expect(await hints(hers)).toBe(told + 1);

      const quiet = await hints(hers);
      const missed = await say(ben, chat, "While it pauses", {
        replyTo: named.id,
        mentions: [],
      });
      expect(await hints(hers)).toBe(quiet);
      expect(await seen(chat, await contextOf(hers), chat.word, missed.id)).toEqual(nothing);
      expect((await f.request(headers, `/${chat.shortId}/messages`)).status).toBe(404);
      const entry = await entryOf(ben, chat, hers);
      expect(entry).toMatchObject({ atRest: true, permission: "write", displayName: hers.name });
      expect(await memberCount(chat)).toBe(3);
      await reconcile({ signal: new AbortController().signal, heartbeat: () => {} });
      expect(await memberCount(chat)).toBe(3);

      const mention = { principal: { type: "service_account", id: hers.id }, start: 0, end: 2 };
      expect((await say(ben, chat, "It sleeps", { mentions: [mention] })).mentions).toEqual([]);
      for (const by of [anna, ben]) {
        const offered = await f.request(by.headers, `/${chat.shortId}/mention-candidates?q=Own`);
        expect(((await offered.json()) as { items: unknown[] }).items).toEqual([]);
      }

      expect((await change("admin")).status).toBe(200);
      expect((await entryOf(ben, chat, hers)).atRest).toBeUndefined();
      expect(await unread(headers, chat)).toBe(2);
      expect((await live(chat, await contextOf(hers))).delivers).toBeTrue();
    });

    const hersSpeaks = (headers: Record<string, string>) => ({ headers });

    /** A group that manages the chat. */
    const enterGroup = async (chat: Chat, groupId: string, author: Person) => {
      const made = await createAccess({ principal: { type: "group", groupId }, permission: "admin" });
      if (!made.ok) throw new Error(made.error.message);
      await sql`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
        VALUES (${chat.id}::uuid, ${made.data.id}::uuid, 'member', 'user', ${author.id}::uuid)`;
      return made.data.id;
    };

    test("its connection hears of a change at its owner only when the account pauses or comes back", async () => {
      const { anna, ben, chat, hers, change } = await paused();
      /** How many events the account gets when its owner has these levels one after the other. */
      const told = async (...levels: Level[]) => {
        const counts: number[] = [];
        for (const level of levels) {
          const before = await hints(hers);
          expect((await change(level)).status).toBe(200);
          counts.push((await hints(hers)) - before);
        }
        return counts;
      };
      const delivers = async () => (await live(chat, await contextOf(hers))).delivers;
      expect(await told("write", "read", "admin")).toEqual([1, 0, 1]);
      // Anna now manages through a group as well, but the account still rests on her own entry.
      const groupEntry = await enterGroup(chat, await f.group([anna]), ben);
      expect(await told("write", "read", "admin")).toEqual([1, 0, 1]);
      // Added again while only the group manages, it rests on the entry of the group, and her own entry changes nothing.
      expect(await told("write")).toEqual([1]);
      expect((await add(anna, chat, hers)).status).toBe(200);
      expect(await told("admin", "write", "read", "admin")).toEqual([0, 0, 0, 0]);
      expect(await delivers()).toBeTrue();
      const before = await hints(hers);
      expect((await f.request(ben.headers, `/${chat.shortId}/members/${groupEntry}`, "DELETE")).status).toBe(200);
      expect(await hints(hers)).toBe(before + 1);
      expect(await delivers()).toBeFalse();
    });

    test("its connection hears nothing of its own level while it pauses", async () => {
      const { ben, chat, hers, change } = await paused();
      const { accessId } = await entryOf(ben, chat, hers);
      const level = (permission: Level) => f.request(ben.headers, `/${chat.shortId}/members/${accessId}`, "PATCH", { permission });
      const active = await hints(hers);
      expect((await level("read")).status).toBe(200);
      expect(await hints(hers)).toBe(active + 1);
      expect((await change("write")).status).toBe(200);
      const quiet = await hints(hers);
      expect((await level("write")).status).toBe(200);
      expect(await hints(hers)).toBe(quiet);
    });

    test("comes back when somebody leaves the chat to its owner, or maintenance does", async () => {
      for (const way of ["leaves", "maintenance"]) {
        const { anna, ben, chat, hers, change } = await paused();
        expect((await change("write")).status).toBe(200);
        const quiet = await hints(hers);
        if (way === "leaves") {
          const successor = chat.entries.get(anna.id);
          expect((await f.request(ben.headers, `/${chat.shortId}/leave`, "POST", { successor })).status).toBe(200);
        } else {
          await sql`DELETE FROM auth.access WHERE id = ${chat.entries.get(ben.id)!}::uuid`;
          await reconcile({ signal: new AbortController().signal, heartbeat: () => {} });
        }
        expect((await entryOf(anna, chat, hers)).atRest, way).toBeUndefined();
        expect(await hints(hers), way).toBe(quiet + 1);
      }
    });

    test("its owner wakes it in another way by adding it again; nobody else can", async () => {
      const { anna, ben, chat, hers, headers, change } = await paused();
      const before = await say(ben, chat, "Before");
      expect((await f.request(headers, `/${chat.shortId}/read`, "POST", { seq: before.seq })).status).toBe(200);
      const lowered = await f.request(ben.headers, `/${chat.shortId}/members/${(await entryOf(ben, chat, hers)).accessId}`, "PATCH", {
        permission: "read",
      });
      expect(lowered.status).toBe(200);
      expect((await change("write")).status).toBe(200);
      const place = await entryOf(ben, chat, hers);
      expect(place.atRest).toBeTrue();
      await say(ben, chat, "In between");

      // Now Anna manages through a group. Her account still rests on her own entry.
      await enterGroup(chat, await f.group([anna]), ben);
      expect((await entryOf(ben, chat, hers)).atRest).toBeTrue();
      // Ben gets the answer for an account that does not exist, and so does a preview.
      const unknown = { id: crypto.randomUUID(), name: "Unknown" };
      for (const path of ["members", "members/preview"]) {
        const ask = (account: Account) =>
          f.request(ben.headers, `/${chat.shortId}/${path}`, "POST", {
            members: [{ type: "service_account", serviceAccountId: account.id }],
          });
        const [refused, missing] = [await ask(hers), await ask(unknown)];
        expect(refused.status, path).toBe(400);
        expect(missing.status, path).toBe(400);
        expect(await refused.json(), path).toEqual(await missing.json());
      }
      expect((await entryOf(ben, chat, hers)).atRest).toBeTrue();
      const newcomer = await f.person("Newcomer");
      const preview = await f.request(anna.headers, `/${chat.shortId}/members/preview`, "POST", {
        members: [
          { type: "user", userId: newcomer.id },
          { type: "service_account", serviceAccountId: hers.id },
        ],
      });
      expect(await preview.json()).toMatchObject({ joining: 1, renewed: [hers.id] });
      const woken = await add(anna, chat, hers);
      expect(woken.status).toBe(200);
      expect(await woken.json()).toEqual({ added: 1 });
      const back = await entryOf(ben, chat, hers);
      expect(back.atRest).toBeUndefined();
      expect(back).toMatchObject({ accessId: place.accessId, permission: "read", addedAt: place.addedAt });
      expect(await unread(headers, chat)).toBe(1);
      expect(await memberCount(chat)).toBe(3);
    });

    test("its place ends when its owner leaves or is removed, like the entry it rested on", async () => {
      for (const way of ["leaves", "is removed"]) {
        const { anna, ben, chat, hers, headers } = await paused();
        const told = await hints(hers);
        const ended =
          way === "leaves"
            ? await f.request(anna.headers, `/${chat.shortId}/leave`, "POST", {})
            : await f.request(ben.headers, `/${chat.shortId}/members/${chat.entries.get(anna.id)}`, "DELETE");
        expect(ended.status, way).toBe(200);
        expect((await members(ben, chat)).items.map((item) => item.displayName)).toEqual(["Ben"]);
        expect(await memberCount(chat)).toBe(1);
        expect(await hints(hers)).toBe(told + 1);
        expect((await f.request(headers, `/${chat.shortId}`)).status).toBe(404);
        const missed = await say(ben, chat, "Without them");
        expect(await seen(chat, await contextOf(hers), chat.word, missed.id), way).toEqual(nothing);
        const places =
          await sql`SELECT 1 FROM chat.participants WHERE conversation_id = ${chat.id}::uuid AND principal_id = ${hers.id}::uuid`;
        expect(places).toHaveLength(0);

        // Back as a manager, the person adds the account again. It starts like any new member.
        expect(
          (await f.request(ben.headers, `/${chat.shortId}/members`, "POST", { members: [{ type: "user", userId: anna.id }] })).status,
        ).toBe(200);
        const back = (await members(ben, chat)).items.find((item) => item.displayName === "Anna")!;
        const manage = await f.request(ben.headers, `/${chat.shortId}/members/${back.accessId}`, "PATCH", { permission: "admin" });
        expect(manage.status).toBe(200);
        expect((await f.request(headers, `/${chat.shortId}`)).status).toBe(404);
        expect((await add(anna, chat, hers)).status).toBe(200);
        expect(await unread(headers, chat)).toBe(0);
      }
    });

    test("follows the group through which its owner manages", async () => {
      const { anna, ben, chat, hers, change } = await paused();
      expect((await change("write")).status).toBe(200);
      const groupId = await f.group([anna]);
      const accessId = await enterGroup(chat, groupId, ben);
      expect((await add(anna, chat, hers)).status).toBe(200);
      const delivers = async () => (await live(chat, await contextOf(hers))).delivers;
      expect(await delivers()).toBeTrue();
      await sql`DELETE FROM auth.user_groups_v2 WHERE group_id = ${groupId}::uuid`;
      expect(await delivers()).toBeFalse();
      expect((await entryOf(ben, chat, hers)).atRest).toBeTrue();
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${anna.id}::uuid, ${groupId}::uuid)`;
      expect(await delivers()).toBeTrue();
      expect((await f.request(ben.headers, `/${chat.shortId}/members/${accessId}`, "DELETE")).status).toBe(200);
      expect(await delivers()).toBeFalse();
      expect(await memberCount(chat)).toBe(2);
    });
  });

  test("the accounts of people and objects never hold a chat; every account of the organization can", async () => {
    for (const kind of ["standalone", "agent"] as const) {
      const anna = await f.person("Anna");
      const chat = await f.fixture(anna);
      const hers = await own(anna);
      const bound = await ofObject("chat", "conversation", chat.shortId);
      expect((await add(anna, chat, hers, bound)).status).toBe(200);
      const boundEntry = await entryOf(anna, chat, bound);
      expect(
        (await f.request(anna.headers, `/${chat.shortId}/members/${boundEntry.accessId}`, "PATCH", { permission: "admin" })).status,
      ).toBe(200);
      expect((await members(anna, chat)).managers).toBe(1);
      const lower = () =>
        f.request(anna.headers, `/${chat.shortId}/members/${chat.entries.get(anna.id)}`, "PATCH", { permission: "write" });
      expect((await lower()).status).toBe(409);
      const hersEntry = await entryOf(anna, chat, hers);
      for (const successor of [boundEntry.accessId, hersEntry.accessId])
        expect((await f.request(anna.headers, `/${chat.shortId}/leave`, "POST", { successor })).status).toBe(409);

      const shared = await organization(kind);
      expect((await add(anna, chat, shared)).status).toBe(200);
      const sharedEntry = await entryOf(anna, chat, shared);
      expect((await f.request(anna.headers, `/${chat.shortId}/leave`, "POST", { successor: sharedEntry.accessId })).status).toBe(200);
      const manager = { headers: await token(shared, ["openid", "read", "write", "admin"]) };
      const after = await members(manager, chat);
      expect(after.managers).toBe(1);
      expect(after.items.map((item) => item.displayName).sort()).toEqual([bound.name, shared.name].sort());
      expect((await entryOf(manager, chat, shared)).permission).toBe("admin");
    }
  });

  test("the own account of a person is suggested to its owner only, and a mention shows its name to every reader", async () => {
    const anna = await f.person("Anna");
    const ben = await f.person("Ben");
    const chat = await f.fixture(anna, [{ person: ben, permission: "admin" }]);
    const word = `Helper${crypto.randomUUID().slice(0, 6)}`;
    const hers = await own(anna, `${word} own`);
    const [one, two] = [await organization("standalone", `${word} one`), await organization("agent", `${word} two`)];
    expect((await add(anna, chat, hers, one, two)).status).toBe(200);
    const offered = async (by: Pick<Person, "headers">) => {
      const response = await f.request(by.headers, `/${chat.shortId}/mention-candidates?q=${word}`);
      expect(response.status).toBe(200);
      return ((await response.json()) as { items: { name: string; agent: boolean }[] }).items.map(({ name, agent }) => ({ name, agent }));
    };
    const shared = [
      { name: one.name, agent: true },
      { name: two.name, agent: true },
    ];
    expect(await offered(ben)).toEqual(shared);
    expect(await offered(anna)).toEqual([...shared, { name: hers.name, agent: false }].sort((a, b) => a.name.localeCompare(b.name)));
    expect(await offered({ headers: await token(await program(anna)) })).toHaveLength(3);
    // An administrator of Cloud who manages the chat is offered no more than any other member.
    await sql`UPDATE auth.users SET admin = true WHERE id = ${ben.id}::uuid`;
    expect(await offered(ben)).toEqual(shared);

    const mention = { principal: { type: "service_account", id: hers.id }, start: 0, end: 5 };
    const sent = await say(ben, chat, "Hello you", { mentions: [mention] });
    expect(sent.mentions).toMatchObject([{ name: hers.name }]);
    const read = MessagePageSchema.parse(await (await f.request(ben.headers, `/${chat.shortId}/messages`)).json());
    expect(read.items.at(-1)?.mentions).toMatchObject([{ name: hers.name }]);
    const forIt = await f.request(await ownToken(hers), `/${chat.shortId}`);
    expect(ConversationSchema.parse(await forIt.json()).mentionsUnread).toBe(1);
  });

  describe("a request that is sent twice", () => {
    const post = chatCapabilities.actions["message.post"];
    const send = async (context: ChatRequestContext, chat: Chat, key: string) => {
      const result = await post.run({ conversation: chat.shortId, body: "Once" }, capability(context, key));
      if (!result.ok) throw new Error(result.error.message);
      return result.data.data.id;
    };
    const hash = (parts: unknown[]) => new Bun.CryptoHasher("sha256").update(JSON.stringify(parts)).digest("hex");

    test("appears once for a person and their programs, in both directions, and twice for others", async () => {
      const anna = await f.person("Anna");
      const ben = await f.person("Ben");
      const chat = await f.fixture(anna, [{ person: ben, permission: "write" }]);
      const hers = await own(anna);
      expect((await add(anna, chat, hers)).status).toBe(200);
      const viaProgram = await contextOf(await program(anna), anna);
      const second = await contextOf(await program(anna), anna);
      const browserFirst = await send(anna.context, chat, "browser-first");
      expect(await send(viaProgram, chat, "browser-first")).toBe(browserFirst);
      const programFirst = await send(viaProgram, chat, "program-first");
      expect(await send(anna.context, chat, "program-first")).toBe(programFirst);
      expect(await send(second, chat, "program-first")).toBe(programFirst);
      const ids = new Set([
        browserFirst,
        await send(ben.context, chat, "browser-first"),
        await send(await contextOf(hers), chat, "browser-first"),
      ]);
      expect(ids.size).toBe(3);
      // A `clientId` over HTTP and an idempotency key are two ways of sending, so the same value makes two messages.
      const overHttp = await say(anna, chat, "Once", { clientId: "both-ways" });
      expect(await send(anna.context, chat, "both-ways")).not.toBe(overHttp.id);
    });

    /** Two programs of Anna that each used the same key for a request of their own before the update. */
    const twoPrograms = async () => {
      const anna = await f.person("Anna");
      const chat = await f.fixture(anna);
      const accounts = [await program(anna), await program(anna)];
      return {
        anna,
        chat,
        programs: await Promise.all(accounts.map(async (account) => ({ account, context: await contextOf(account, anna) }))),
      };
    };

    test("each program finds its own message from before the update first", async () => {
      const { anna, chat, programs } = await twoPrograms();
      for (const [key, bodies] of [
        ["same-words", ["Once", "Once"]],
        ["other-words", ["First", "Second"]],
      ] as const) {
        const before: string[] = [];
        for (const [index, { account }] of programs.entries()) {
          const message = await say(anna, chat, bodies[index]!, { clientId: hash([account.id, "message.post", key]) });
          await sql`UPDATE chat.messages SET client_input_hash = ${new Bun.CryptoHasher("sha256").update(bodies[index]!).digest("hex")}
            WHERE short_id = ${message.id}`;
          before.push(message.id);
        }
        for (const [index, { context }] of programs.entries()) {
          const repeated = await post.run({ conversation: chat.shortId, body: bodies[index]! }, capability(context, key));
          expect(repeated, `${key} ${index}`).toMatchObject({ ok: true, data: { data: { id: before[index]! } } });
        }
      }
    });

    test("each program finds its own edit and its own deletion from before the update first", async () => {
      const { anna, chat, programs } = await twoPrograms();
      const parts = (operation: string) => (sender: { type: string; id: string }, key: string) => [sender, operation, key];
      const inputOf = (context: ChatRequestContext, messageId: string) => ({
        ...context,
        conversationId: chat.shortId,
        permissions: conversationPermissions(context),
        messageId,
      });
      const oldKey = (account: Account, operation: string) => parts(operation)({ type: "service_account", id: account.id }, "same");
      const edited = await say(anna, chat, "Zero");
      const deleted = [await say(anna, chat, "Away"), await say(anna, chat, "Away too")];
      const bodies = ["One", "Two"];
      for (const [index, { account, context }] of programs.entries()) {
        const edit = { clientId: hash(oldKey(account, "message.edit")), revision: index, body: bodies[index]! };
        expect((await messages.edit({ ...inputOf(context, edited.id), input: edit })).ok).toBeTrue();
        const removal = { clientId: hash(oldKey(account, "message.delete")), revision: 0 };
        expect((await messages.delete({ ...inputOf(context, deleted[index]!.id), input: removal })).ok).toBeTrue();
      }
      for (const [index, { context }] of programs.entries()) {
        const editKeys = await requestClientIds(capability(context, "same"), "same", parts("message.edit"));
        const edit = { clientId: editKeys.clientId, revision: index, body: bodies[index]! };
        expect(await messages.edit({ ...inputOf(context, edited.id), ...editKeys, input: edit }), `edit ${index}`).toMatchObject({
          ok: true,
        });
        const deleteKeys = await requestClientIds(capability(context, "same"), "same", parts("message.delete"));
        const removal = { clientId: deleteKeys.clientId, revision: 0 };
        expect(
          await messages.delete({ ...inputOf(context, deleted[index]!.id), ...deleteKeys, input: removal }),
          `deletion ${index}`,
        ).toMatchObject({ ok: true });
      }
    });

    test("finds the key that a program had before the update", async () => {
      const anna = await f.person("Anna");
      const chat = await f.fixture(anna);
      const account = await program(anna);
      const viaProgram = await contextOf(account, anna);
      const before = await say(anna, chat, "Once", { clientId: hash([account.id, "message.post", "just-before"]) });
      await sql`UPDATE chat.messages SET client_input_hash = ${new Bun.CryptoHasher("sha256").update("Once").digest("hex")}
        WHERE short_id = ${before.id}`;
      expect(await send(viaProgram, chat, "just-before")).toBe(before.id);
      expect(await send(anna.context, chat, "just-before")).toBe(before.id);

      const input = {
        ...anna.context,
        conversationId: chat.shortId,
        permissions: conversationPermissions(anna.context),
        messageId: before.id,
      };
      const oldKey = hash([{ type: "service_account", id: account.id }, "message.edit", "edit-before"]);
      const newKey = hash([{ type: "user", id: anna.id }, "message.edit", "edit-before"]);
      const edited = await messages.edit({ ...input, input: { clientId: oldKey, revision: 0, body: "Changed" } });
      expect(edited.ok).toBeTrue();
      const repeated = await messages.edit({
        ...input,
        receiptClientIds: [newKey, oldKey],
        input: { clientId: newKey, revision: 0, body: "Changed" },
      });
      expect(repeated).toMatchObject({ ok: true, data: { contentRevision: 1 } });
      expect(await messages.edit({ ...input, input: { clientId: newKey, revision: 0, body: "Changed" } })).toMatchObject({ ok: false });
    });
  });

  test("a deleted account keeps its name until its person is gone", async () => {
    const anna = await f.person("Anna");
    const ben = await f.person("Ben");
    const chat = await f.fixture(ben, [{ person: anna, permission: "admin" }]);
    const shared = await organization("standalone", named("Backup"));
    const hers = await own(anna, named("Errands"));
    expect((await add(anna, chat, hers, shared)).status).toBe(200);
    const said = await say({ headers: await token(shared) }, chat, "Written by the organization");
    const byHers = await say({ headers: await ownToken(hers) }, chat, "Written for Anna");
    await say(ben, chat, "About you", { mentions: [{ principal: { type: "service_account", id: shared.id }, start: 0, end: 5 }] });
    await say(ben, chat, "Again", { quotes: [{ message: said.id, text: "Written by the organization" }] });
    const entry = await entryOf(ben, chat, shared);
    expect((await f.request(ben.headers, `/${chat.shortId}/members/${entry.accessId}`, "PATCH", { permission: "read" })).status).toBe(200);
    for (const account of [shared, hers]) expect((await serviceAccounts.delete({ id: account.id })).ok).toBeTrue();
    const page = async () => MessagePageSchema.parse(await (await f.request(ben.headers, `/${chat.shortId}/messages`)).json()).items;
    let items = await page();
    expect(items.find((item) => item.id === said.id)?.author.name).toBe(shared.name);
    expect(items.find((item) => item.id === byHers.id)?.author.name).toBe(hers.name);
    expect(items.find((item) => item.body === "About you")?.mentions).toMatchObject([{ name: shared.name }]);
    expect(items.find((item) => item.body === "Again")?.quotes).toMatchObject([{ author: { name: shared.name } }]);
    const changed = items.find((item) => item.system?.code === "permission_changed");
    expect(changed?.systemText).toContain(shared.name);
    const added = items.find((item) => item.system?.code === "members_added");
    expect(added?.systemText).toContain(hers.name);
    expect(ConversationSchema.parse(await (await f.request(ben.headers, `/${chat.shortId}`)).json()).title).toContain(
      shared.name.split(" ")[0]!,
    );

    await sql`DELETE FROM auth.users WHERE id = ${anna.id}::uuid`;
    items = await page();
    expect(items.find((item) => item.id === byHers.id)?.author.name).toBe("Former account");
    expect(items.find((item) => item.id === said.id)?.author.name).toBe(shared.name);
    expect(items.find((item) => item.system?.code === "members_added")?.systemText).not.toContain(hers.name);
  });

  test("updateAccess() gives the own account of a person no Manage, and the account loses the chat with its entry", async () => {
    const anna = await f.person("Anna");
    const chat = await f.fixture(anna);
    const hers = await own(anna);
    expect((await add(anna, chat, hers)).status).toBe(200);
    const { accessId } = await entryOf(anna, chat, hers);
    expect(await updateAccess({ id: accessId, permission: "admin" })).toMatchObject({ ok: false });
    expect((await f.request(anna.headers, `/${chat.shortId}/members/${accessId}`, "DELETE")).status).toBe(200);
    expect((await f.request(await ownToken(hers), `/${chat.shortId}`)).status).toBe(404);
    expect(await memberCount(chat)).toBe(1);
  });
});
