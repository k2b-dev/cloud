import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { UserSchema } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import * as cloudServer from "@k2b/cloud/server";
import { type AuthContext, createAccess, type PermissionLevel, REQUEST_IDLE_TIMEOUT_SECONDS } from "@k2b/cloud/server";
import { serviceAccountCredentials, toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import { inLockOrder } from "../../../../../../scripts/fixtures/lock-order";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { chatCapabilities } from "../capabilities";
import { app as chatApp } from "../config";
import { resolveConversation } from "../conversation-entry";
import { chatMessages } from "../messages";
import { migrate } from "../migrate";
import {
  ChangesPageSchema,
  ChatSnapshotSchema,
  ConversationPageSchema,
  ConversationSchema,
  CreateOutcomeSchema,
  DiscoveryPreviewSchema,
  DiscoveryStateSchema,
  MemberPageSchema,
  MemberPreviewSchema,
  MemberRemovalSchema,
  MessagePageSchema,
  MessageViewSchema,
  PeoplePageSchema,
} from "../service/contracts";
import { chatLiveChannels } from "../service/live-channels";
import { systemNotificationDependencies } from "../service/system-notification-access";
import chatApi from ".";
import { authorizedConversation } from "./messages.test-fixture";

// Core triggers enqueue live events during fixture cleanup; keep them out of the shared database.
if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("chat_conversations");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

setDefaultTimeout(30_000);
const suite = suiteFor("database", "nats", "valkey");
const server = new Hono<AuthContext>().route("/api/chat", chatApi);
type Headers = Record<string, string>;
const request = (headers: Headers, path = "", method = "GET", body?: unknown) =>
  server.request(`https://cloud.example.test/api/chat/conversations${path}`, {
    method,
    headers: {
      "x-forwarded-for": uniqueCallerAddress(),
      ...headers,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

// Observe an actual PostgreSQL wait before releasing its blocker. No timing
// sleep or request retry may make the contention regressions pass.
const waitForBlockedGrant = async (blocker: number, pending: Promise<Response>) => {
  let settled = false;
  void pending.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  const deadline = performance.now() + (REQUEST_IDLE_TIMEOUT_SECONDS * 1000) / 2;
  for (;;) {
    if (settled) throw new Error("Grant returned before its directory blocker committed");
    const [waiting] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (
      SELECT 1 FROM pg_stat_activity a JOIN pg_locks l USING (pid)
      WHERE a.datname = current_database() AND NOT l.granted
        AND ${blocker} = ANY(pg_blocking_pids(a.pid))) AS waiting`;
    if (waiting?.waiting) return;
    if (performance.now() >= deadline) throw new Error("Grant did not wait on the directory lock within its budget");
    await Bun.sleep(10);
  }
};

suite("chat conversations, people, and directory groups", () => {
  const trackedUsers: string[] = [];
  const trackedAccounts: string[] = [];
  // Bulk agents act nowhere; deleting a person checks about ten times as many references.
  const trackedAgents: string[] = [];
  const trackedGroups: string[] = [];
  const trackedConversations: string[] = [];
  const trackedAccessIds: string[] = [];
  const user = async (profile = "user", expired = false) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, given_name, account_expires)
      VALUES (${`chat-${crypto.randomUUID()}`}, 'local', ${profile}, 'Lea Example', 'Lea', ${expired ? new Date(0) : null}) RETURNING id`;
    trackedUsers.push(row!.id);
    return row!.id;
  };
  const group = async (ids: string[] = [], provider = "local", name = `Team ${crypto.randomUUID()}`) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, provider, name)
      VALUES (${`chat-${crypto.randomUUID()}`}, ${provider}, ${name}) RETURNING id`;
    if (!row) throw new Error("Missing test group");
    trackedGroups.push(row.id);
    if (ids.length)
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id)
      SELECT id, ${row.id}::uuid FROM auth.users WHERE id = ANY(${toPgUuidArray(ids)}::uuid[])`;
    return row.id;
  };
  const bulkUsers = async (count: number, tracked = trackedUsers) => {
    const prefix = `chat-bulk-${crypto.randomUUID()}`;
    const rows = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      SELECT ${prefix} || '-' || i, 'local', 'user', 'Person ' || lpad(i::text, 4, '0') FROM generate_series(1, ${count}) i RETURNING id`;
    tracked.push(...rows.map((row) => row.id));
    return rows.map((row) => row.id);
  };
  const bulkAgents = async (count: number) => {
    const prefix = `Chat bulk ${crypto.randomUUID()}`;
    const rows = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
      SELECT ${prefix} || ' ' || i, 'agent' FROM generate_series(1, ${count}) i RETURNING id`;
    trackedAgents.push(...rows.map((row) => row.id));
    return rows.map((row) => row.id);
  };
  const groupGrant = async (chat: { id: string }, groupId: string, owner: string, permission: PermissionLevel = "write") => {
    const access = await createAccess({ principal: { type: "group", groupId }, permission });
    if (!access.ok) throw new Error(access.error.message);
    trackedAccessIds.push(access.data.id);
    await sql`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
      VALUES (${chat.id}::uuid, ${access.data.id}::uuid, 'member', 'user', ${owner}::uuid)`;
    return access.data.id;
  };
  const cookie = async (id: string): Promise<Headers> => ({ cookie: `session_token=${await createTestSession(id)}` });
  const credential = async (
    kind: "standalone" | "agent" | "user_delegated",
    delegatedUserId: string | null = null,
    scopes = ["openid", "read"],
  ): Promise<{ id: string; headers: Headers }> => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
      VALUES (${`Chat ${crypto.randomUUID()}`}, ${kind}, ${delegatedUserId}::uuid) RETURNING id`;
    trackedAccounts.push(row!.id);
    const result = await serviceAccountCredentials.createApiToken({ serviceAccountId: row!.id, name: "chat test", scopes });
    if (!result.ok) throw new Error(result.error.message);
    return { id: row!.id, headers: { authorization: `Bearer ${result.data.token}` } };
  };
  const grant = async (id: string, userId: string, permission: PermissionLevel, authorId: string, role = "member") => {
    const result = await createAccess({ principal: { type: "user", userId }, permission });
    if (!result.ok) throw new Error(result.error.message);
    trackedAccessIds.push(result.data.id);
    await sql`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
      VALUES (${id}::uuid, ${result.data.id}::uuid, ${role}, 'user', ${authorId}::uuid)`;
    if (role === "member") {
      await sql`INSERT INTO chat.participants (principal_type, principal_id, conversation_id, origin, joined_seq)
        VALUES ('user', ${userId}::uuid, ${id}::uuid, 'direct', 0)`;
      await sql`UPDATE chat.conversations SET member_count = member_count + 1 WHERE id = ${id}::uuid`;
    }
    return result.data.id;
  };
  const fixture = async (owner: string, members: { id: string; permission: PermissionLevel }[] = []) => {
    const shortId = testShortId();
    const [row] = await sql<{ id: string }[]>`INSERT INTO chat.conversations (short_id, created_by_type, created_by_id)
      VALUES (${shortId}, 'user', ${owner}::uuid) RETURNING id`;
    trackedConversations.push(shortId);
    const ownerAccess = await grant(row!.id, owner, "admin", owner);
    const entries = new Map([[owner, ownerAccess]]);
    for (const member of members) entries.set(member.id, await grant(row!.id, member.id, member.permission, owner));
    return { id: row!.id, shortId, entries, ownerAccess };
  };
  const create = async (headers: Headers, members: string[], other: Record<string, unknown> = {}) => {
    const response = await request(headers, "", "POST", { members: members.map((userId) => ({ type: "user", userId })), ...other });
    expect(response.status).toBe(201);
    const result = CreateOutcomeSchema.parse(await response.json());
    if (result.outcome !== "created") throw new Error("Expected a new chat");
    trackedConversations.push(result.conversation.id);
    return result.conversation;
  };
  beforeAll(async () => {
    createAppEventTestHarness("chat", chatCapabilities);
    await migrate();
  });
  const cleanup = async () => {
    // A rejected or timed-out hook must never retry another test's fixtures.
    const users = trackedUsers.splice(0);
    const accounts = trackedAccounts.splice(0);
    const agents = trackedAgents.splice(0);
    const groups = trackedGroups.splice(0);
    const conversations = trackedConversations.splice(0);
    const accessIds = trackedAccessIds.splice(0);

    if (agents.length) {
      // Bun reports body + hook timeouts as a hook failure. Capture the original
      // query before cleanup can queue behind its locks; bound diagnostic output.
      const pending = await sql<
        { pid: number; state: string; wait_event_type: string | null; wait_event: string | null; blockers: number[]; query: string }[]
      >`SELECT pid, state, wait_event_type, wait_event, pg_blocking_pids(pid) AS blockers, query
        FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND state <> 'idle' AND query_start < clock_timestamp() - interval '5 seconds'
        ORDER BY query_start LIMIT 10`;
      if (pending.length) console.error("Chat bulk fixture cleanup found unfinished SQL", pending);
    }

    // Junctions cascade from the conversation, but platform access entries have their own owner.
    const rows = conversations.length
      ? await sql<{ access_id: string }[]>`SELECT ca.access_id FROM chat.conversation_access ca
      JOIN chat.conversations c ON c.id = ca.conversation_id WHERE c.short_id = ANY(${toPgTextArray(conversations)}::text[])`
      : [];
    // One statement per table: a separate audit scan per conversation can outlast the hook's budget.
    if (conversations.length) {
      const keys = conversations.flatMap((shortId) => ["c:" + shortId, "l:" + shortId]);
      await sql`DELETE FROM events.outbox WHERE app_id = 'chat' AND ordering_key = ANY(${toPgTextArray(keys)}::text[])`;
      await sql`DELETE FROM events.outbox WHERE app_id = 'chat' AND kind = 'event'
        AND payload->'place'->>'id' = ANY(${toPgTextArray(conversations)}::text[])`;
      await sql`DELETE FROM audit.events WHERE target_type = 'chat_conversation' AND target_id = ANY(${toPgTextArray(conversations)}::text[])`;
      await sql`DELETE FROM chat.conversations WHERE short_id = ANY(${toPgTextArray(conversations)}::text[])`;
    }
    const allAccess = [...new Set([...accessIds, ...rows.map((row) => row.access_id)])];
    // Match the fixture's 500-person group batches; cap foreign-key/trigger work per statement.
    for (let start = 0; start < allAccess.length; start += 500)
      await sql`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(allAccess.slice(start, start + 500))}::uuid[])`;
    if (groups.length) await sql`DELETE FROM auth.groups WHERE id = ANY(${toPgUuidArray(groups)}::uuid[])`;
    if (accounts.length)
      await sql`DELETE FROM chat.account_prefs WHERE principal_type = 'service_account' AND principal_id = ANY(${toPgUuidArray(accounts)}::uuid[])`;
    for (let start = 0; start < agents.length; start += 500)
      await sql`DELETE FROM auth.service_accounts WHERE id = ANY(${toPgUuidArray(agents.slice(start, start + 500))}::uuid[])`;
    for (const id of accounts) {
      await sql`DELETE FROM events.outbox WHERE app_id = 'chat' AND ordering_key = ${"p:service_account:" + id}`;
      await sql`DELETE FROM audit.events WHERE target_id = ${id} OR actor_uid = ${id} OR metadata->>'serviceAccountId' = ${id}`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    }
    await deleteUsers(users);
  };
  const deleteUsers = async (users: string[]) => {
    if (!users.length) return;
    await sql`DELETE FROM chat.account_prefs WHERE principal_type = 'user' AND principal_id = ANY(${toPgUuidArray(users)}::uuid[])`;
    await sql`DELETE FROM events.outbox WHERE app_id = 'chat' AND ordering_key = ANY(${toPgTextArray(users.map((id) => "p:" + id))}::text[])`;
    await sql`DELETE FROM audit.events WHERE actor_user_id = ANY(${toPgUuidArray(users)}::uuid[]) OR target_id = ANY(${toPgTextArray(users)}::text[])`;
    for (let start = 0; start < users.length; start += 500)
      await sql`DELETE FROM auth.users WHERE id = ANY(${toPgUuidArray(users.slice(start, start + 500))}::uuid[])`;
  };
  afterEach(cleanup);

  test("a failed cleanup releases its fixtures before the next test starts", async () => {
    const owner = await user();
    const chat = await fixture(owner);
    await group([owner]);
    await credential("standalone");
    await bulkAgents(1);
    const retained = {
      users: [...trackedUsers],
      accounts: [...trackedAccounts],
      agents: [...trackedAgents],
      groups: [...trackedGroups],
      conversations: [...trackedConversations],
      accessIds: [...trackedAccessIds],
    };
    const triggerName = `test_chat_cleanup_${crypto.randomUUID().replaceAll("-", "")}`;
    await sql.unsafe(`CREATE FUNCTION chat.${triggerName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'test cleanup failure'; END $$`);
    try {
      await sql.unsafe(
        `CREATE TRIGGER ${triggerName} BEFORE DELETE ON chat.conversations FOR EACH ROW WHEN (OLD.id = '${chat.id}'::uuid) EXECUTE FUNCTION chat.${triggerName}()`,
      );
      await expect(cleanup()).rejects.toThrow("test cleanup failure");
      for (const tracked of [trackedUsers, trackedAccounts, trackedAgents, trackedGroups, trackedConversations, trackedAccessIds])
        expect(tracked).toEqual([]);
      // The old row still rejects deletion: only the next fixture may be touched.
      const next = await fixture(await user());
      await cleanup();
      expect(await sql<{ id: string }[]>`SELECT id FROM chat.conversations WHERE id = ${next.id}::uuid`).toEqual([]);
      expect(await sql<{ id: string }[]>`SELECT id FROM chat.conversations WHERE id = ${chat.id}::uuid`).toHaveLength(1);
    } finally {
      await sql.unsafe(`DROP TRIGGER IF EXISTS ${triggerName} ON chat.conversations`);
      await sql.unsafe(`DROP FUNCTION IF EXISTS chat.${triggerName}()`);
      trackedUsers.push(...retained.users);
      trackedAccounts.push(...retained.accounts);
      trackedAgents.push(...retained.agents);
      trackedGroups.push(...retained.groups);
      trackedConversations.push(...retained.conversations);
      trackedAccessIds.push(...retained.accessIds);
    }
  });

  test("person preselection reads current guest membership and expiration without creating a chat", async () => {
    const owner = await user();
    const guest = await user("guest");
    const stranger = await user();
    const expired = await user("user", true);
    const shared = await fixture(owner, [{ id: guest, permission: "write" }]);
    const guestHeaders = await cookie(guest);
    const ownerHeaders = await cookie(owner);
    const resolve = (headers: Headers, userId: string) =>
      server.request(`https://cloud.example.test/api/chat/people/${userId}`, {
        headers: { "x-forwarded-for": uniqueCallerAddress(), ...headers },
      });
    const counts = () => sql<{ chats: number; messages: number; grants: number; audits: number; outbox: number }[]>`SELECT
      (SELECT count(*)::int FROM chat.conversations WHERE created_by_id = ${guest}::uuid) AS chats,
      (SELECT count(*)::int FROM chat.messages WHERE conversation_id = ${shared.id}::uuid) AS messages,
      (SELECT count(*)::int FROM auth.access WHERE user_id = ${guest}::uuid) AS grants,
      (SELECT count(*)::int FROM audit.events WHERE actor_user_id = ${guest}::uuid) AS audits,
      (SELECT count(*)::int FROM events.outbox WHERE app_id = 'chat' AND ordering_key = ${"p:" + guest}) AS outbox`;
    const before = await counts();
    const allowed = await resolve(guestHeaders, owner.toUpperCase());
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ id: owner, displayName: "Lea Example" });
    const unknown = await resolve(guestHeaders, "00000000-0000-4000-8000-000000000000");
    const denied = await resolve(guestHeaders, stranger);
    expect(unknown.status).toBe(400);
    expect(denied.status).toBe(400);
    expect(await denied.json()).toEqual(await unknown.json());
    expect((await resolve(ownerHeaders, stranger)).status).toBe(200);
    expect((await resolve(ownerHeaders, expired)).status).toBe(400);
    await sql`UPDATE auth.users SET profile = 'guest' WHERE id = ${owner}::uuid`;
    expect((await resolve(ownerHeaders, stranger)).status).toBe(400);
    expect((await resolve(guestHeaders, "not-a-uuid")).status).toBe(400);
    expect(await counts()).toEqual(before);
    await sql`UPDATE auth.access SET permission = 'none' WHERE id = ${shared.entries.get(guest)!}::uuid`;
    expect((await resolve(guestHeaders, owner)).status).toBe(400);
    // A person resolved moments ago is still rechecked by the normal submit path.
    expect((await request(guestHeaders, "", "POST", { members: [{ type: "user", userId: owner }] })).status).toBe(400);
    expect(await counts()).toEqual(before);
  });

  const operations = ["create", "list", "detail", "update", "members", "add", "permission", "remove", "leave"] as const;
  for (const identity of ["session", "delegated", "group", "nested", "guest"] as const)
    for (const permission of ["none", "read", "write", "admin"] as const)
      for (const operation of operations) {
        test(`${identity}: ${permission} → ${operation}`, async () => {
          const owner = await user();
          const caller = await user(identity === "guest" ? "guest" : "user");
          const target = await user();
          const newcomer = await user();
          const chat = await fixture(owner, [
            { id: target, permission: "write" },
            ...(permission === "none" || identity === "group" || identity === "nested" ? [] : [{ id: caller, permission }]),
          ]);
          // Read scopes cap the delegated user’s inherited grants.
          if ((identity === "group" || identity === "nested") && permission !== "none") {
            const child = await group([caller]);
            const parent = identity === "nested" ? await group() : child;
            if (parent !== child)
              await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parent}::uuid, ${child}::uuid)`;
            await groupGrant(chat, parent, owner, permission);
          }
          const headers =
            identity === "delegated" ? (await credential("user_delegated", caller, ["openid", "read"])).headers : await cookie(caller);
          const effective = identity === "delegated" && permission !== "none" ? "read" : permission;
          const scopeDenied = identity === "delegated" && ["create", "update", "add", "permission", "remove", "leave"].includes(operation);
          const events = () => sql`SELECT count(*)::int AS count FROM audit.events WHERE target_id = ${chat.shortId}`;
          const eventsBefore = scopeDenied ? await events() : null;
          const path = `/${chat.shortId}`;
          const response =
            operation === "create"
              ? await request(headers, "", "POST", { members: [{ type: "user", userId: newcomer }] })
              : operation === "list"
                ? await request(headers)
                : operation === "detail"
                  ? await request(headers, path)
                  : operation === "update"
                    ? await request(headers, path, "PATCH", { name: "Changed" })
                    : operation === "members"
                      ? await request(headers, `${path}/members`)
                      : operation === "add"
                        ? await request(headers, `${path}/members`, "POST", { members: [{ type: "user", userId: newcomer }] })
                        : operation === "permission"
                          ? await request(headers, `${path}/members/${chat.entries.get(target)}`, "PATCH", { permission: "read" })
                          : operation === "remove"
                            ? await request(headers, `${path}/members/${chat.entries.get(target)}`, "DELETE")
                            : await request(headers, `${path}/leave`, "POST", {});
          const expected = scopeDenied
            ? 403
            : operation === "create"
              ? identity === "guest"
                ? 400
                : 201
              : operation === "list"
                ? 200
                : permission === "none"
                  ? 404
                  : operation === "update" && effective === "read"
                    ? 403
                    : ["add", "permission", "remove"].includes(operation) && effective !== "admin"
                      ? 403
                      : operation === "leave" && (identity === "group" || identity === "nested")
                        ? 409
                        : operation === "add" && identity === "guest"
                          ? 400
                          : 200;
          expect(response.status).toBe(expected);
          if (scopeDenied) expect(await events()).toEqual(eventsBefore);
          if (expected === 400 && identity === "guest")
            expect((await response.clone().json()).message).toBe("Guests can add only people they already share a chat with.");
          if (expected === 409)
            expect((await response.clone().json()).message).toBe(
              "You belong to this chat through a group, so you cannot leave it. Archive the chat instead.",
            );
          if (operation === "create" && expected === 201) {
            const result = CreateOutcomeSchema.parse(await response.json());
            if (result.outcome !== "created") throw new Error("Expected creation");
            trackedConversations.push(result.conversation.id);
          } else if (operation === "list") {
            const result = ConversationPageSchema.parse(await response.json());
            expect(result.items.some((item) => item.id === chat.shortId)).toBe(permission !== "none");
          } else if (operation === "detail" && expected === 200 && effective !== "none") {
            expect(ConversationSchema.parse(await response.json()).permission).toBe(effective);
          } else if (operation === "members" && expected === 200) {
            const page = MemberPageSchema.parse(await response.json());
            if (identity === "group" || identity === "nested") expect(page.self).toBeNull();
            else {
              const accessId = chat.entries.get(caller);
              if (!accessId || permission === "none") throw new Error("Expected a direct member");
              expect(page.self).toEqual({ accessId, permission, active: true });
            }
          } else if (!scopeDenied && expected === 403 && ["add", "permission", "remove"].includes(operation)) {
            const [event] = await sql<
              { outcome: string }[]
            >`SELECT outcome FROM audit.events WHERE target_id = ${chat.shortId} ORDER BY id DESC LIMIT 1`;
            expect(event?.outcome).toBe("denied");
          }
        });
      }

  for (const kind of ["standalone", "agent"] as const)
    test(`${kind} accounts get clear creation/member errors and no conversation access`, async () => {
      const owner = await user();
      const target = await user();
      const chat = await fixture(owner, [{ id: target, permission: "write" }]);
      const account = await credential(kind, null, ["openid", "read", "write", "admin"]);
      const response = await request(account.headers, "", "POST", {});
      expect(response.status).toBe(400);
      expect((await response.json()).message).toBe("Create chats with a personal account.");
      const ownerHeaders = await cookie(owner);
      for (const path of ["", `/${chat.shortId}/members`]) {
        const rejected = await request(ownerHeaders, path, "POST", { members: [{ type: "user", userId: account.id }] });
        expect(rejected.status).toBe(400);
        expect((await rejected.json()).message).toBe("A selected account does not exist or is no longer active.");
      }
      const path = `/${chat.shortId}`;
      for (const [suffix, method, body] of [
        [path, "GET", undefined],
        [path, "PATCH", { name: "Blocked" }],
        [`${path}/members`, "GET", undefined],
        [`${path}/members`, "POST", { members: [{ type: "user", userId: target }] }],
        [`${path}/members/${chat.ownerAccess}`, "PATCH", { permission: "read" }],
        [`${path}/members/${chat.ownerAccess}`, "DELETE", undefined],
        [`${path}/leave`, "POST", {}],
      ] as const) {
        const denied = await request(account.headers, suffix, method, body);
        expect(denied.status).toBe(404);
        expect((await denied.json()).code).toBe("NOT_FOUND");
      }
      expect(ConversationPageSchema.parse(await (await request(account.headers)).json()).items).toEqual([]);
    });

  test("matches exact direct sets for pairs, groups, and only-you chats; excludes channels", async () => {
    const ids = await Promise.all(Array.from({ length: 4 }, () => user()));
    const owner = ids[0]!;
    const headers = await cookie(owner);
    const pair = await create(headers, [ids[1]!, owner, ids[1]!]);
    const many = await create(headers, ids.slice(1));
    const self = await create(headers, []);
    for (const [members, expected] of [
      [ids.slice(1), many.id],
      [[ids[1]!], pair.id],
      [[], self.id],
    ] as const) {
      const response = await request(headers, "", "POST", { members: [...members].reverse().map((userId) => ({ type: "user", userId })) });
      expect(response.status).toBe(200);
      const result = CreateOutcomeSchema.parse(await response.json());
      expect(result).toMatchObject({ outcome: "existing", matches: [{ id: expected }] });
    }
    const duplicate = await create(headers, [ids[1]!], { allowDuplicate: true });
    const [row] = await sql<{ id: string }[]>`SELECT id FROM chat.conversations WHERE short_id = ${pair.id}`;
    await grant(row!.id, ids[2]!, "read", owner, "discoverable");
    const found = CreateOutcomeSchema.parse(
      await (await request(headers, "", "POST", { members: [{ type: "user", userId: ids[1]! }] })).json(),
    );
    expect(found).toMatchObject({ outcome: "existing", matches: [{ id: duplicate.id }] });
    const otherSelf = await create(await cookie(ids[1]!), []);
    expect(otherSelf.id).not.toBe(self.id);
    await sql`UPDATE chat.participants SET archived_at = now() WHERE conversation_id = (SELECT id FROM chat.conversations WHERE short_id = ${duplicate.id}) AND principal_id = ${owner}::uuid`;
    const archived = CreateOutcomeSchema.parse(
      await (await request(headers, "", "POST", { members: [{ type: "user", userId: ids[1]! }] })).json(),
    );
    expect(archived).toMatchObject({ outcome: "existing", matches: [{ id: duplicate.id, archived: true }] });
  });

  test("concurrent create intents survive a lost response without duplicating allowDuplicate or group chats", async () => {
    const owner = await user();
    const other = await user();
    const headers = await cookie(owner);
    const groupId = await group([other]);
    for (const members of [[{ type: "user", userId: other }], [{ type: "group", groupId }]]) {
      const body = { createKey: crypto.randomUUID(), members, allowDuplicate: members[0]!.type === "user", name: "One intent" };
      const responses = await Promise.all(Array.from({ length: 4 }, () => request(headers, "", "POST", body)));
      const ids = new Set<string>();
      for (const response of responses) {
        expect(response.status).toBe(201);
        const result = CreateOutcomeSchema.parse(await response.json());
        if (result.outcome !== "created") throw new Error("Expected created");
        ids.add(result.conversation.id);
        trackedConversations.push(result.conversation.id);
      }
      expect(ids.size).toBe(1);
      const [effects] = await sql<{ messages: number; audits: number }[]>`SELECT
        (SELECT count(*)::int FROM chat.messages m JOIN chat.conversations c ON c.id = m.conversation_id WHERE c.short_id = ${[...ids][0]!}) AS messages,
        (SELECT count(*)::int FROM audit.events WHERE target_type = 'chat_conversation' AND target_id = ${[...ids][0]!} AND action = 'chat.conversation.create') AS audits`;
      expect(effects).toEqual({ messages: members[0]!.type === "user" ? 1 : 2, audits: 1 });
      // The caller never receives this accepted response; a subsequent HTTP request must reconcile it.
      await request(headers, "", "POST", body);
      const retry = CreateOutcomeSchema.parse(await (await request(headers, "", "POST", body)).json());
      expect(retry).toMatchObject({ outcome: "created", conversation: { id: [...ids][0] } });
      const [count] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM chat.conversations
        WHERE created_by_id = ${owner}::uuid AND name = 'One intent'`;
      expect(count!.count).toBe(members[0]!.type === "user" ? 1 : 2);
    }
  });

  test("failed creation does not reserve a key and normalized retries survive migration replay", async () => {
    const owner = await user();
    const other = await user();
    const headers = await cookie(owner);
    const createKey = crypto.randomUUID();
    expect((await request(headers, "", "POST", { createKey, members: [{ type: "user", userId: crypto.randomUUID() }] })).status).toBe(400);
    const chat = await create(headers, [other], { createKey, name: "  Intent  ", allowDuplicate: true });
    await migrate();
    const replay = await request(headers, "", "POST", {
      createKey: createKey.toUpperCase(),
      members: [
        { type: "user", userId: owner },
        { type: "user", userId: other },
        { type: "user", userId: other },
      ],
      name: "Intent",
      icon: null,
      purpose: "",
      allowDuplicate: true,
    });
    expect(replay.status).toBe(201);
    expect(CreateOutcomeSchema.parse(await replay.json())).toMatchObject({ outcome: "created", conversation: { id: chat.id } });
    const [mapping] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM chat.create_intents WHERE user_id = ${owner}::uuid`;
    expect(mapping!.count).toBe(1);
    const entries = await sql<
      { access_id: string }[]
    >`SELECT access_id FROM chat.conversation_access WHERE conversation_id = (SELECT id FROM chat.conversations WHERE short_id = ${chat.id})`;
    trackedAccessIds.push(...entries.map((entry) => entry.access_id));
    await sql`DELETE FROM chat.conversations WHERE short_id = ${chat.id}`;
    const [removed] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM chat.create_intents WHERE user_id = ${owner}::uuid`;
    expect(removed!.count).toBe(0);
  });

  test("create keys reject changed input, isolate subjects, and replay only currently readable chats", async () => {
    const owner = await user();
    const other = await user();
    const headers = await cookie(owner);
    const body = { createKey: crypto.randomUUID(), members: [{ type: "user", userId: other }], allowDuplicate: true };
    const chat = await create(headers, [], body);
    for (const patch of [{ name: "Changed" }, { members: [] }, { allowDuplicate: false }, { icon: "ti ti-star" }, { purpose: "Changed" }]) {
      const response = await request(headers, "", "POST", { ...body, ...patch });
      expect(response.status).toBe(409);
      expect((await response.json()).code).toBe("CONFLICT");
    }
    const distinct = await create(headers, [], { ...body, createKey: crypto.randomUUID() });
    expect(distinct.id).not.toBe(chat.id);
    const anotherSubject = await create(await cookie(other), [], body);
    expect(anotherSubject.id).not.toBe(chat.id);
    const delegated = await credential("user_delegated", owner, ["openid", "read", "write"]);
    expect(CreateOutcomeSchema.parse(await (await request(delegated.headers, "", "POST", body)).json())).toMatchObject({
      outcome: "created",
      conversation: { id: chat.id },
    });
    await sql`UPDATE auth.access SET permission = 'read' WHERE id IN (SELECT ca.access_id FROM chat.conversation_access ca
      JOIN chat.conversations c ON c.id = ca.conversation_id WHERE c.short_id = ${chat.id}) AND user_id = ${owner}::uuid`;
    const replay = CreateOutcomeSchema.parse(await (await request(headers, "", "POST", body)).json());
    expect(replay).toMatchObject({ outcome: "created", conversation: { id: chat.id, permission: "read" } });
    await sql`DELETE FROM auth.access WHERE id IN (SELECT ca.access_id FROM chat.conversation_access ca
      JOIN chat.conversations c ON c.id = ca.conversation_id WHERE c.short_id = ${chat.id}) AND user_id = ${owner}::uuid`;
    expect((await request(headers, "", "POST", body)).status).toBe(404);
    const [count] = await sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM chat.conversations WHERE created_by_id = ${owner}::uuid`;
    expect(count!.count).toBe(2);
  });

  test("a chat with a group entry is not an exact match for a direct-only set", async () => {
    const owner = await user();
    const other = await user();
    const headers = await cookie(owner);
    const groupId = await group([], "local", "Engineering Team");
    const grouped = await create(headers, [], {
      members: [
        { type: "user", userId: other },
        { type: "group", groupId },
      ],
    });
    expect(grouped.title).toBe("Lea, Engineering Team");
    const direct = await create(headers, [other]);
    expect(direct.id).not.toBe(grouped.id);
  });

  test("discoverable users and service accounts get the no-direct-entry leave message", async () => {
    const owner = await user();
    const reader = await user();
    const chat = await fixture(owner);
    await grant(chat.id, reader, "read", owner, "discoverable");
    const headers = await cookie(reader);
    expect((await request(headers, `/${chat.shortId}`)).status).toBe(200);
    for (const [locale, message] of [
      ["en", "You are not a direct member of this chat."],
      ["de", "Du bist kein direktes Mitglied dieses Chats."],
    ]) {
      const response = await request({ ...headers, "accept-language": locale! }, `/${chat.shortId}/leave`, "POST", {});
      expect(response.status).toBe(409);
      expect((await response.json()).message).toBe(message);
    }
    const account = await credential("standalone", null, ["openid", "read", "write"]);
    const access = await createAccess({ principal: { type: "service_account", serviceAccountId: account.id }, permission: "read" });
    if (!access.ok) throw new Error(access.error.message);
    trackedAccessIds.push(access.data.id);
    await sql`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
      VALUES (${chat.id}::uuid, ${access.data.id}::uuid, 'discoverable', 'user', ${owner}::uuid)`;
    const response = await request(account.headers, `/${chat.shortId}/leave`, "POST", {});
    expect(response.status).toBe(409);
    expect((await response.json()).message).toBe("You are not a direct member of this chat.");
  });

  test("a deleted account cannot hide an existing chat from the duplicate check", async () => {
    const owner = await user();
    const b = await user();
    const c = await user();
    const headers = await cookie(owner);
    const chat = await create(headers, [b, c]);
    await sql`DELETE FROM auth.users WHERE id = ${c}::uuid`;
    const response = await request(headers, "", "POST", { members: [{ type: "user", userId: b }] });
    const result = CreateOutcomeSchema.parse(await response.json());
    if (result.outcome === "created") trackedConversations.push(result.conversation.id);
    expect(response.status).toBe(200);
    if (result.outcome !== "existing") throw new Error("Expected the existing chat after account deletion");
    expect(result.matches.map((match) => match.id)).toEqual([chat.id]);
  });

  test("parallel creates with the same people make one chat", async () => {
    const owner = await user();
    const other = await user();
    const headers = await cookie(owner);
    const blocker = await sql.reserve();
    const pending: Promise<{ status: number; result: ReturnType<typeof CreateOutcomeSchema.parse> }>[] = [];
    try {
      await blocker`BEGIN`;
      await blocker`SELECT id FROM auth.users WHERE id = ${owner}::uuid FOR UPDATE`;
      const [connection] = await blocker<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      if (!connection) throw new Error("Expected the blocker backend");
      for (let i = 0; i < 4; i++)
        pending.push(
          Promise.resolve(request(headers, "", "POST", { members: [{ type: "user", userId: other }] })).then(async (response) => {
            const result = CreateOutcomeSchema.parse(await response.json());
            if (result.outcome === "created") trackedConversations.push(result.conversation.id);
            return { status: response.status, result };
          }),
        );
      const deadline = Date.now() + 5_000;
      while (true) {
        const [waiting] = await sql<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE '%auth.users%'
            AND ${connection.pid} = ANY(pg_blocking_pids(pid))`;
        if (waiting && waiting.count >= 4) break;
        if (Date.now() >= deadline) throw new Error("Timed out waiting for all four chat creates to block on the owner row");
        await Bun.sleep(25);
      }
      await blocker`COMMIT`;
      const responses = await Promise.all(pending);
      const created = responses.filter((response) => response.result.outcome === "created");
      expect(created).toHaveLength(1);
      const first = created[0];
      if (!first || first.result.outcome !== "created") throw new Error("Expected exactly one new chat");
      expect(first.status).toBe(201);
      const existing = responses.filter((response) => response.result.outcome === "existing");
      expect(existing).toHaveLength(3);
      for (const response of existing) {
        expect(response.status).toBe(200);
        if (response.result.outcome !== "existing") throw new Error("Expected the existing chat");
        expect(response.result.matches.map((match) => match.id)).toEqual([first.result.conversation.id]);
      }
      const rows = await sql<{ short_id: string; members: string[] }[]>`SELECT c.short_id,
        array_agg(a.user_id::text ORDER BY a.user_id) AS members
        FROM chat.conversations c JOIN chat.conversation_access ca ON ca.conversation_id = c.id
        JOIN auth.access a ON a.id = ca.access_id
        WHERE c.created_by_type = 'user' AND c.created_by_id = ${owner}::uuid AND ca.role = 'member'
        GROUP BY c.id`;
      expect(rows).toEqual([{ short_id: first.result.conversation.id, members: [owner, other].sort() }]);
    } finally {
      try {
        await blocker`ROLLBACK`;
      } finally {
        blocker.release();
        await Promise.allSettled(pending);
      }
    }
  });

  test("keeps the last manager and transfers management atomically on leave", async () => {
    const owner = await user();
    const other = await user();
    const chat = await fixture(owner, [{ id: other, permission: "read" }]);
    const headers = await cookie(owner);
    const path = `/${chat.shortId}`;
    for (const [method, body] of [
      ["PATCH", { permission: "write" }],
      ["DELETE", undefined],
    ] as const) {
      const response = await request(headers, `${path}/members/${chat.ownerAccess}`, method, body);
      expect(response.status).toBe(409);
      expect((await response.json()).code).toBe("LAST_MANAGER");
    }
    expect((await request(headers, `${path}/leave`, "POST", {})).status).toBe(409);
    expect((await request(headers, `${path}/leave`, "POST", { successor: chat.ownerAccess })).status).toBe(400);
    expect((await request(headers, `${path}/leave`, "POST", { successor: chat.entries.get(other) })).status).toBe(200);
    expect((await request(headers, path)).status).toBe(404);
    const member = ConversationSchema.parse(await (await request(await cookie(other), path)).json());
    expect(member).toMatchObject({ permission: "admin", memberCount: 1 });
    expect((await request(await cookie(other), `${path}/leave`, "POST", {})).status).toBe(409);
    const [counts] = await sql<{ access_count: number; participants: number }[]>`SELECT
      (SELECT COUNT(*)::int FROM chat.conversation_access WHERE conversation_id = ${chat.id}::uuid) AS access_count,
      (SELECT COUNT(*)::int FROM chat.participants WHERE conversation_id = ${chat.id}::uuid) AS participants`;
    expect(counts).toEqual({ access_count: 1, participants: 1 });
  });

  test("keeps an active manager when another member's account has expired", async () => {
    const owner = await user();
    const expired = await user("user", true);
    const chat = await fixture(owner, [{ id: expired, permission: "write" }]);
    const headers = await cookie(owner);
    const path = `/${chat.shortId}`;
    const unavailable = await request({ ...headers, "accept-language": "de-DE" }, `${path}/leave`, "POST", {
      successor: chat.entries.get(expired),
    });
    expect(unavailable.status).toBe(400);
    expect((await unavailable.json()).message).toBe("Ein ausgewähltes Konto existiert nicht oder ist nicht mehr aktiv.");
    const members = MemberPageSchema.parse(await (await request(headers, `${path}/members`)).json());
    expect(members.items.some((member) => member.accessId === chat.ownerAccess && member.permission === "admin")).toBeTrue();
    expect((await request(headers, `${path}/members/${chat.entries.get(expired)}`, "PATCH", { permission: "admin" })).status).toBe(200);
    for (const [method, body] of [
      ["PATCH", { permission: "write" }],
      ["DELETE", undefined],
    ] as const) {
      const response = await request(headers, `${path}/members/${chat.ownerAccess}`, method, body);
      expect(response.status).toBe(409);
      expect((await response.json()).code).toBe("LAST_MANAGER");
    }
    const leave = await request(headers, `${path}/leave`, "POST", {});
    expect(leave.status).toBe(409);
    expect((await leave.json()).message).toBe("Choose another direct member as successor before leaving as the last manager.");
    const successor = await user();
    expect((await request(headers, `${path}/members`, "POST", { members: [{ type: "user", userId: successor }] })).status).toBe(200);
    const updatedMembers = MemberPageSchema.parse(await (await request(headers, `${path}/members`)).json());
    const successorEntry = updatedMembers.items.find((member) => member.principal.type === "user" && member.principal.userId === successor);
    if (!successorEntry) throw new Error("Expected the active successor's member entry");
    expect((await request(headers, `${path}/leave`, "POST", { successor: successorEntry.accessId })).status).toBe(200);
    const conversation = ConversationSchema.parse(await (await request(await cookie(successor), path)).json());
    expect(conversation.permission).toBe("admin");
  });

  test("rejects unavailable people and groups, permits guests, and checks guest co-members", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    const guest = await user("guest");
    for (const id of [crypto.randomUUID(), await user("user", true)]) {
      const response = await request({ ...headers, "accept-language": "de-DE" }, "", "POST", { members: [{ type: "user", userId: id }] });
      expect(response.status).toBe(400);
      expect((await response.json()).message).toBe("Ein ausgewähltes Konto existiert nicht oder ist nicht mehr aktiv.");
    }
    const missing = await request(headers, "", "POST", { members: [{ type: "group", groupId: crypto.randomUUID() }] });
    expect(missing.status).toBe(400);
    expect((await missing.json()).message).toBe("A selected group does not exist.");
    const guestHeaders = await cookie(guest);
    const rejected = await request(guestHeaders, "", "POST", { members: [{ type: "user", userId: owner }] });
    expect(rejected.status).toBe(400);
    expect((await rejected.json()).message).toBe("Guests can add only people they already share a chat with.");
    const shared = await create(headers, [guest]);
    expect(shared.withGuests).toBeTrue();
    const accepted = await create(guestHeaders, [owner], { allowDuplicate: true });
    expect(accepted.withGuests).toBeTrue();
  });

  test("deduplicates member additions, preserves sequence/read state, and leaves activity unchanged", async () => {
    const owner = await user();
    const other = await user();
    const chat = await fixture(owner);
    const headers = await cookie(owner);
    await sql`UPDATE chat.conversations SET seq_head = 42 WHERE id = ${chat.id}::uuid`;
    const before = ConversationSchema.parse(await (await request(headers, `/${chat.shortId}`)).json());
    expect(
      (
        await request(headers, `/${chat.shortId}/members`, "POST", {
          members: [other, other, owner].map((userId) => ({ type: "user", userId })),
        })
      ).status,
    ).toBe(200);
    const repeated = await request(headers, `/${chat.shortId}/members`, "POST", { members: [{ type: "user", userId: other }] });
    expect(await repeated.json()).toEqual({ added: 0 });
    const [participant] = await sql<
      { joined_seq: bigint; last_read_seq: bigint | null; origin: string }[]
    >`SELECT joined_seq, last_read_seq, origin FROM chat.participants
      WHERE conversation_id = ${chat.id}::uuid AND principal_id = ${other}::uuid`;
    expect(String(participant?.joined_seq)).toBe("42");
    expect(participant?.last_read_seq).toBeNull();
    expect(participant?.origin).toBe("direct");
    const after = ConversationSchema.parse(
      await (await request(headers, `/${chat.shortId}`, "PATCH", { name: "  ", purpose: " secret content " })).json(),
    );
    expect(after).toMatchObject({ name: null, purpose: "secret content", memberCount: 2, lastActivityAt: before.lastActivityAt });
    const members = MemberPageSchema.parse(await (await request(headers, `/${chat.shortId}/members`)).json());
    expect(members.items).toHaveLength(2);
    expect(members.items.every((member) => member.displayName === "Lea Example")).toBeTrue();
  });

  test("serializes concurrent manager demotions so one manager remains", async () => {
    const owner = await user();
    const other = await user();
    const chat = await fixture(owner, [{ id: other, permission: "admin" }]);
    const [ownerHeaders, otherHeaders] = await Promise.all([cookie(owner), cookie(other)]);
    const responses = await Promise.all([
      request(ownerHeaders, `/${chat.shortId}/members/${chat.ownerAccess}`, "PATCH", { permission: "write" }),
      request(otherHeaders, `/${chat.shortId}/members/${chat.entries.get(other)}`, "PATCH", { permission: "write" }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const [count] = await sql<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM chat.conversation_access ca
      JOIN auth.access a ON a.id = ca.access_id WHERE ca.conversation_id = ${chat.id}::uuid AND a.permission = 'admin'`;
    expect(count?.count).toBe(1);
  });

  test("migration is idempotent and retains existing records", async () => {
    const chat = await fixture(await user());
    const definitions = () =>
      sql<{ definition: string }[]>`SELECT indexdef AS definition FROM pg_indexes WHERE schemaname = 'chat' ORDER BY indexname`;
    const before = await definitions();
    await migrate();
    await migrate();
    expect(await definitions()).toEqual(before);
    const [row] = await sql<{ member_count: number }[]>`SELECT member_count FROM chat.conversations WHERE id = ${chat.id}::uuid`;
    expect(row?.member_count).toBe(1);
    const columns = await sql<
      { column_name: string }[]
    >`SELECT column_name FROM information_schema.columns WHERE table_schema = 'chat' AND table_name = 'participants'`;
    expect(columns.map((row) => row.column_name)).not.toContain("read_at");
    const [prefs] = await sql<{ name: string | null }[]>`SELECT to_regclass('chat.account_prefs')::text AS name`;
    expect(prefs?.name).toBe("chat.account_prefs");
  });

  test("rejects creation atomically, including a failure after access rows have been written", async () => {
    const owner = await user();
    const other = await user();
    const headers = await cookie(owner);
    const counts = () =>
      sql<
        { count: number }[]
      >`SELECT COUNT(*)::int AS count FROM auth.access WHERE user_id = ANY(${toPgUuidArray([owner, other])}::uuid[])`;
    const before = await counts();
    expect((await request(headers, "", "POST", { members: [{ type: "user", userId: crypto.randomUUID() }] })).status).toBe(400);
    expect(await counts()).toEqual(before);
    // This trigger is restricted to the test member, so concurrent suites remain unaffected.
    const triggerName = `test_chat_atomic_${crypto.randomUUID().replaceAll("-", "")}`;
    await sql.unsafe(
      `CREATE FUNCTION chat.${triggerName}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test member insert failure'; END $$`,
    );
    try {
      await sql.unsafe(
        `CREATE TRIGGER ${triggerName} BEFORE INSERT ON chat.participants FOR EACH ROW WHEN (NEW.principal_id = '${other}'::uuid) EXECUTE FUNCTION chat.${triggerName}()`,
      );
      const response = await request(headers, "", "POST", { members: [{ type: "user", userId: other }] });
      expect(response.status).toBe(500);
      expect(await counts()).toEqual(before);
      const rows = await sql`SELECT id FROM chat.conversations WHERE created_by_id = ${owner}::uuid`;
      expect(rows).toHaveLength(0);
    } finally {
      await sql.unsafe(`DROP TRIGGER IF EXISTS ${triggerName} ON chat.participants`);
      await sql.unsafe(`DROP FUNCTION chat.${triggerName}()`);
    }
  });

  test("limits new chats to 30 per acting account, but existing matches do not consume the limit", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    const keyed = { createKey: crypto.randomUUID(), allowDuplicate: true };
    const first = await create(headers, [], keyed);
    for (let i = 1; i < 30; i++) await create(headers, [], { allowDuplicate: true });
    const replay = await request(headers, "", "POST", keyed);
    expect(replay.status).toBe(201);
    expect(CreateOutcomeSchema.parse(await replay.json())).toMatchObject({ outcome: "created", conversation: { id: first.id } });
    const response = await request({ ...headers, "accept-language": "de" }, "", "POST", { allowDuplicate: true });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      code: "RATE_LIMITED",
      message: "Du kannst höchstens 30 neue Chats pro Stunde erstellen. Versuche es später erneut.",
    });
    const existing = await request(headers, "", "POST", {});
    expect(existing.status).toBe(200);
    const matches = CreateOutcomeSchema.parse(await existing.json());
    if (matches.outcome !== "existing") throw new Error("Expected matches");
    expect(matches.matches).toHaveLength(10);
  });

  test("pages conversations without losing sub-millisecond activity ties", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    const chats = [];
    for (let i = 0; i < 52; i++) chats.push(await fixture(owner));
    for (let i = 0; i < chats.length; i++)
      await sql`UPDATE chat.conversations
      SET last_activity_at = '2026-10-09T12:00:00Z'::timestamptz + ${i} * interval '1 microsecond' WHERE id = ${chats[i]!.id}::uuid`;
    const first = ConversationPageSchema.parse(await (await request(headers)).json());
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).not.toBeNull();
    const second = ConversationPageSchema.parse(await (await request(headers, `?cursor=${encodeURIComponent(first.nextCursor!)}`)).json());
    expect(second.items).toHaveLength(2);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.items, ...second.items].map((chat) => chat.id)).size).toBe(52);
    expect(first.items[0]?.id).toBe(chats[51]!.shortId);
  });

  // Directory writes and cascades publish identity events for thousands of people. Keep that fixture work in
  // this block's setup/teardown hooks: Bun counts afterEach toward the request test's 30 s (#4589, #5417).
  // Set-based writes retain the real constraints and triggers; statement budgets prevent per-person setup returning.
  describe("the 5,000-member cap", () => {
    const capPeople: string[] = [];
    const capGroups = Array.from({ length: 10 }, () => crypto.randomUUID());
    let directIds: string[] = [];
    let directAccessIds: string[] = [];
    let groupAccessIds: string[] = [];
    let meter: Awaited<ReturnType<typeof meterSql>>;
    beforeAll(async () => {
      meter = await meterSql();
      const statements = await meter.during(async () => {
        directIds = await bulkUsers(101, capPeople);
        const ids = await bulkUsers(4897, capPeople);
        await sql.begin(async (db) => {
          await db`INSERT INTO auth.groups (id, cn, provider, name)
            SELECT id, 'chat-' || id::text, 'local', 'Team ' || id::text
            FROM unnest(${toPgUuidArray(capGroups)}::uuid[]) AS g(id)`;
          await db`INSERT INTO auth.user_groups_v2 (user_id, group_id)
            SELECT id, (${toPgUuidArray(capGroups)}::uuid[])[((i - 1) / 500 + 1)::int]
            FROM unnest(${toPgUuidArray(ids)}::uuid[]) WITH ORDINALITY AS u(id, i)`;
          const grants = await db<{ id: string; user_id: string | null }[]>`INSERT INTO auth.access (user_id, group_id, permission)
            SELECT id, NULL::uuid, 'write'::auth.permission_level FROM unnest(${toPgUuidArray(directIds)}::uuid[]) AS u(id)
            UNION ALL SELECT NULL::uuid, id, 'write'::auth.permission_level FROM unnest(${toPgUuidArray(capGroups)}::uuid[]) AS g(id)
            RETURNING id, user_id`;
          directAccessIds = grants.filter((row) => row.user_id !== null).map((row) => row.id);
          groupAccessIds = grants.filter((row) => row.user_id === null).map((row) => row.id);
          trackedAccessIds.push(...grants.map((row) => row.id));
        });
        // Bulk-loading outruns auto-analyze. CI retained a one-person estimate and repeatedly
        // scanned thousands of memberships until the request timed out and raced its own cleanup.
        await sql`ANALYZE auth.users, auth.groups, auth.user_groups_v2, auth.group_groups_v2, auth.access`;
      });
      expect(statements).toHaveLength(8);
      expect(directAccessIds).toHaveLength(101);
      expect(groupAccessIds).toHaveLength(10);
      const [estimates] = await sql<{ people: number; memberships: number }[]>`SELECT
        (SELECT reltuples::int FROM pg_class WHERE oid = 'auth.users'::regclass) AS people,
        (SELECT reltuples::int FROM pg_class WHERE oid = 'auth.user_groups_v2'::regclass) AS memberships`;
      expect(estimates!.people).toBeGreaterThanOrEqual(capPeople.length);
      expect(estimates!.memberships).toBeGreaterThanOrEqual(4897);
    });
    afterAll(async () => {
      await sql`DELETE FROM auth.groups WHERE id = ANY(${toPgUuidArray(capGroups)}::uuid[])`;
      await meter?.close();
      await deleteUsers(capPeople.splice(0));
    });
    test("pages direct members and rejects adding participant 5,001", async () => {
      const owner = await user();
      const headers = await cookie(owner);
      const chat = await fixture(owner);
      const directStatements = await meter.during(async () => {
        await sql.begin(async (db) => {
          await db`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
            SELECT ${chat.id}::uuid, id, 'member', 'user', ${owner}::uuid
            FROM unnest(${toPgUuidArray(directAccessIds)}::uuid[]) AS a(id)`;
          await db`INSERT INTO chat.participants (principal_type, principal_id, conversation_id, origin, joined_seq)
            SELECT 'user', id, ${chat.id}::uuid, 'direct', 0 FROM unnest(${toPgUuidArray(directIds)}::uuid[]) AS u(id)`;
          await db`UPDATE chat.conversations SET member_count = member_count + ${directIds.length} WHERE id = ${chat.id}::uuid`;
        });
      });
      expect(directStatements).toHaveLength(5);
      const path = `/${chat.shortId}/members`;
      const first = MemberPageSchema.parse(await (await request(headers, path)).json());
      expect(first.items).toHaveLength(100);
      const second = MemberPageSchema.parse(await (await request(headers, `${path}?cursor=${first.nextCursor}`)).json());
      expect(second.items).toHaveLength(2);
      expect(second.nextCursor).toBeNull();
      expect(new Set([...first.items, ...second.items].map((member) => member.accessId)).size).toBe(102);
      const groupStatements = await meter.during(async () => {
        await sql`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
          SELECT ${chat.id}::uuid, id, 'member', 'user', ${owner}::uuid
          FROM unnest(${toPgUuidArray(groupAccessIds)}::uuid[]) AS a(id)`;
      });
      expect(groupStatements).toHaveLength(1);
      const last = await user();
      const reached = await request(headers, path, "POST", { members: [{ type: "user", userId: last }] });
      expect(reached.status).toBe(200);
      expect(ConversationSchema.parse(await (await request(headers, `/${chat.shortId}`)).json()).memberCount).toBe(5000);
      const newcomer = await user();
      const before = await sql`SELECT a.id FROM auth.access a WHERE a.user_id = ${newcomer}::uuid`;
      const added = await request(headers, path, "POST", { members: [{ type: "user", userId: newcomer }] });
      expect(added.status).toBe(400);
      expect((await added.json()).message).toBe("A chat can have at most 5,000 members.");
      expect(await sql`SELECT a.id FROM auth.access a WHERE a.user_id = ${newcomer}::uuid`).toEqual(before);
      expect(ConversationSchema.parse(await (await request(headers, `/${chat.shortId}`)).json()).memberCount).toBe(5000);
      const additional = await group([...directIds, last, newcomer]);
      const groups = [...capGroups, additional];
      const beforeCreation = await sql`SELECT id FROM chat.conversations WHERE created_by_id = ${owner}::uuid ORDER BY id`;
      expect(beforeCreation).toEqual([{ id: chat.id }]);
      const grants = () => sql`SELECT id FROM auth.access
        WHERE user_id = ${owner}::uuid OR group_id = ANY(${toPgUuidArray(groups)}::uuid[]) ORDER BY id`;
      const beforeGrants = await grants();
      const createOverLimit = await request(headers, "", "POST", {
        members: groups.map((groupId) => ({ type: "group", groupId })),
      });
      // The owner plus 4,897 grouped people and 103 additional people exceeds the cap.
      expect(createOverLimit.status).toBe(400);
      expect((await createOverLimit.json()).message).toBe("A chat can have at most 5,000 members.");
      expect(await sql`SELECT id FROM chat.conversations WHERE created_by_id = ${owner}::uuid ORDER BY id`).toEqual(beforeCreation);
      expect(await grants()).toEqual(beforeGrants);
    });
  });

  test("attributes delegated creations to the acting account while granting the person access", async () => {
    const owner = await user();
    const delegated = await credential("user_delegated", owner, ["openid", "read", "write"]);
    const chat = await create(delegated.headers, []);
    const [row] = await sql<
      { created_by_type: string; created_by_id: string; added_by_type: string; added_by_id: string; user_id: string }[]
    >`
      SELECT c.created_by_type, c.created_by_id, ca.added_by_type, ca.added_by_id, a.user_id
      FROM chat.conversations c JOIN chat.conversation_access ca ON ca.conversation_id = c.id JOIN auth.access a ON a.id = ca.access_id
      WHERE c.short_id = ${chat.id}`;
    expect(row).toEqual({
      created_by_type: "service_account",
      created_by_id: delegated.id,
      added_by_type: "service_account",
      added_by_id: delegated.id,
      user_id: owner,
    });
    const [event] = await sql<{ actor_uid: string; actor_user_id: string | null }[]>`SELECT actor_uid, actor_user_id FROM audit.events
      WHERE action = 'chat.conversation.create' AND target_id = ${chat.id}`;
    expect(event).toEqual({ actor_uid: delegated.id, actor_user_id: null });
  });

  test("writes every mutation's audit action without conversation content", async () => {
    const owner = await user();
    const other = await user();
    const newcomer = await user();
    const headers = await cookie(owner);
    const chat = await create(headers, [other], { name: "Private title", purpose: "Private purpose", icon: "ti ti-lock" });
    const path = `/${chat.id}`;
    await request(headers, path, "PATCH", { purpose: "Private updated purpose" });
    await request(headers, `${path}/members`, "POST", { members: [{ type: "user", userId: newcomer }] });
    const members = MemberPageSchema.parse(await (await request(headers, `${path}/members`)).json());
    const otherEntry = members.items.find((entry) => entry.principal.type === "user" && entry.principal.userId === other)!;
    const newEntry = members.items.find((entry) => entry.principal.type === "user" && entry.principal.userId === newcomer)!;
    await request(headers, `${path}/members/${otherEntry.accessId}`, "PATCH", { permission: "admin" });
    await request(headers, `${path}/members/${newEntry.accessId}`, "DELETE");
    await request(headers, `${path}/leave`, "POST", {});
    const rows = await sql<
      { action: string; metadata: Record<string, unknown>; target_label: string | null }[]
    >`SELECT action, metadata, target_label FROM audit.events
      WHERE target_type = 'chat_conversation' AND target_id = ${chat.id} ORDER BY id`;
    expect(rows.map((row) => row.action)).toEqual([
      "chat.conversation.create",
      "chat.conversation.update",
      "chat.member.add",
      "chat.member.update",
      "chat.member.remove",
      "chat.member.leave",
    ]);
    expect(JSON.stringify(rows)).not.toContain("Private");
    expect(JSON.stringify(rows)).not.toContain("ti ti-lock");
    expect(rows.every((row) => row.target_label === null)).toBeTrue();
  });
  test("bounds effective group size at 500, expands nested groups, and terminates cycles", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    const ids = await bulkUsers(501);
    const child = await group(ids.slice(0, 500));
    const parent = await group([ids[0]!, ids[500]!]);
    await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parent}::uuid, ${child}::uuid), (${child}::uuid, ${parent}::uuid)`;
    for (const [locale, text] of [
      ["en", "A group with more than 500 people cannot be a chat member. Use “Discoverable by” for larger groups."],
      ["de", "Eine Gruppe mit mehr als 500 Personen kann kein Chat-Mitglied sein. Nutze für größere Gruppen „Auffindbar für“."],
    ]) {
      const rejected = await request({ ...headers, "accept-language": locale! }, "", "POST", {
        members: [{ type: "group", groupId: parent }],
      });
      expect(rejected.status).toBe(400);
      expect((await rejected.json()).message).toBe(text);
    }
    await sql`DELETE FROM auth.user_groups_v2 WHERE group_id = ${parent}::uuid AND user_id = ${ids[500]}::uuid`;
    const response = await request(headers, "", "POST", { members: [{ type: "group", groupId: child }] });
    expect(response.status).toBe(201);
    const outcome = CreateOutcomeSchema.parse(await response.json());
    if (outcome.outcome !== "created") throw new Error("Expected group chat");
    trackedConversations.push(outcome.conversation.id);
    expect(outcome.conversation.memberCount).toBe(501);
    for (const people of [[], [{ type: "user", userId: ids[500]! }]]) {
      const repeated = await request(headers, "", "POST", { members: [...people, { type: "group", groupId: child }] });
      expect(repeated.status).toBe(201);
      const result = CreateOutcomeSchema.parse(await repeated.json());
      if (result.outcome !== "created") throw new Error("Group inputs must bypass direct-set matching");
      trackedConversations.push(result.conversation.id);
      const page = MessagePageSchema.parse(await (await request(headers, `/${result.conversation.id}/messages`)).json());
      expect(page.items.map((message) => message.system?.code)).toEqual(["conversation_created", "groups_added"]);
    }
    expect((await request(await cookie(ids[500]!), `/${outcome.conversation.id}`)).status).toBe(404);
    const [count] = await sql<
      { count: number }[]
    >`SELECT COUNT(*)::int AS count FROM chat.participants p JOIN chat.conversations c ON c.id = p.conversation_id WHERE c.short_id = ${outcome.conversation.id}`;
    expect(count?.count).toBe(501);
    const chat = await fixture(owner);
    await sql`INSERT INTO auth.user_groups_v2 (group_id, user_id) VALUES (${parent}::uuid, ${ids[500]}::uuid)`;
    const rejectedAdd = await request(headers, `/${chat.shortId}/members`, "POST", { members: [{ type: "group", groupId: parent }] });
    expect(rejectedAdd.status).toBe(400);
    expect((await rejectedAdd.json()).message).toContain("more than 500");
  });

  test("two groups of 300 people seed all 600 ondemand participants on create and add", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    const ids = await bulkUsers(600);
    const members = [
      { type: "group", groupId: await group(ids.slice(0, 300)) },
      { type: "group", groupId: await group(ids.slice(300)) },
    ];
    const created = await create(headers, [], { members });
    const added = await fixture(owner);
    expect((await request(headers, `/${added.shortId}/members`, "POST", { members })).status).toBe(200);
    for (const shortId of [created.id, added.shortId]) {
      const [count] = await sql<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM chat.participants p
        JOIN chat.conversations c ON c.id = p.conversation_id WHERE c.short_id = ${shortId} AND p.origin = 'ondemand'
        AND p.principal_type = 'user' AND p.principal_id = ANY(${toPgUuidArray(ids)}::uuid[])`;
      expect(count?.count).toBe(600);
      expect(ConversationSchema.parse(await (await request(headers, `/${shortId}`)).json()).memberCount).toBe(601);
      const [row] = await sql<{ member_count: number }[]>`SELECT member_count FROM chat.conversations WHERE short_id = ${shortId}`;
      expect(row?.member_count).toBe(601);
    }
  });

  test("directory maintenance waits within the request budget and mixed member additions succeed without retry", async () => {
    const owner = await user();
    const direct = await user();
    const grouped = await user();
    const groupId = await group([grouped]);
    const headers = await cookie(owner);
    const chat = await fixture(owner);
    const members = [
      { type: "group", groupId },
      { type: "user", userId: direct },
    ];
    const writer = await sql.reserve();
    let pending: Promise<Response> | undefined;
    try {
      await writer`BEGIN`;
      // Exactly the lock held by autovacuum VACUUM ANALYZE auth.groups.
      await writer`LOCK TABLE auth.groups IN SHARE UPDATE EXCLUSIVE MODE`;
      const [backend] = await writer<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      const started = performance.now();
      pending = Promise.resolve(request(headers, `/${chat.shortId}/members`, "POST", { members }));
      await waitForBlockedGrant(backend!.pid, pending);
      // Directory writers may also update identity rows. The waiting grant
      // must not retain the manager row and deadlock that writer.
      await writer`SELECT id FROM auth.users WHERE id = ${owner}::uuid FOR UPDATE NOWAIT`;
      // The POSIX configuration writer locks groups before updating settings.
      await writer`LOCK TABLE settings.entries IN ROW EXCLUSIVE MODE NOWAIT`;
      await writer`COMMIT`;
      const response = await pending;
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toEqual({ added: 2 });
      expect(performance.now() - started).toBeLessThan((REQUEST_IDLE_TIMEOUT_SECONDS * 1000) / 2);
      const [after] = await sql<{ grants: number; participants: number }[]>`SELECT
        (SELECT count(*)::int FROM chat.conversation_access WHERE conversation_id = ${chat.id}::uuid) AS grants,
        (SELECT count(*)::int FROM chat.participants WHERE conversation_id = ${chat.id}::uuid) AS participants`;
      expect(after).toEqual({ grants: 3, participants: 3 });
    } finally {
      await writer`ROLLBACK`;
      writer.release();
      await pending?.catch(() => {});
    }
  });

  for (const blockedTable of ["auth.user_groups_v2", "auth.ipa_user_effective_groups"] as const) {
    test(`directory writers can finish reverse lock orders while a grant waits on ${blockedTable}`, async () => {
      const owner = await user();
      const recipient = await user();
      const chat = await fixture(owner);
      const headers = await cookie(owner);
      const writer = await sql.reserve();
      let pending: Promise<Response> | undefined;
      try {
        await writer`BEGIN`;
        await writer.unsafe(`LOCK TABLE ${blockedTable} IN ROW EXCLUSIVE MODE`);
        const [backend] = await writer<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        pending = Promise.resolve(
          request(headers, `/${chat.shortId}/members`, "POST", {
            members: [{ type: "user", userId: recipient }],
          }),
        );
        await waitForBlockedGrant(backend!.pid, pending);
        // Full IPA sync can touch groups after stale-user cascades; provider
        // transitions touch the effective projection before user membership.
        await writer`LOCK TABLE auth.groups, auth.user_groups_v2 IN ROW EXCLUSIVE MODE NOWAIT`;
        await writer`COMMIT`;
        expect((await pending).status).toBe(200);
      } finally {
        await writer`ROLLBACK`;
        writer.release();
        await pending?.catch(() => {});
      }
    });
  }

  test("a grant revoked while waiting on the authority lock prevents the pending mutation", async () => {
    const owner = await user();
    const manager = await user();
    const recipient = await user();
    const chat = await fixture(owner, [{ id: manager, permission: "read" }]);
    const groupId = await group([manager]);
    await groupGrant(chat, groupId, owner, "admin");
    const headers = await cookie(manager);
    expect(
      (
        await authorizedConversation({
          ...userContext(manager),
          authority: { ...userContext(manager), credentialKind: "session", scopes: [] },
          conversationId: chat.shortId,
          required: "admin",
        })
      ).ok,
    ).toBe(true);
    const state = () => sql<{ grants: number; participants: number; messages: number; audits: number }[]>`SELECT
      (SELECT count(*)::int FROM chat.conversation_access WHERE conversation_id = ${chat.id}::uuid) AS grants,
      (SELECT count(*)::int FROM chat.participants WHERE conversation_id = ${chat.id}::uuid) AS participants,
      (SELECT count(*)::int FROM chat.messages WHERE conversation_id = ${chat.id}::uuid) AS messages,
      (SELECT count(*)::int FROM audit.events WHERE target_type = 'chat_conversation' AND target_id = ${chat.shortId}) AS audits`;
    const before = await state();
    const baseline = before[0];
    if (!baseline) throw new Error("Missing conversation state");
    const writer = await sql.reserve();
    let pending: Promise<Response> | undefined;
    try {
      await writer`BEGIN`;
      await writer`DELETE FROM auth.user_groups_v2 WHERE user_id = ${manager}::uuid AND group_id = ${groupId}::uuid`;
      const [backend] = await writer<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      pending = Promise.resolve(request(headers, `/${chat.shortId}/members`, "POST", { members: [{ type: "user", userId: recipient }] }));
      await waitForBlockedGrant(backend!.pid, pending);
      await writer`COMMIT`;
      expect((await pending).status).toBe(403);
      expect(await state()).toEqual([
        {
          ...baseline,
          audits: baseline.audits + 1,
        },
      ]);
      expect((await request(headers, `/${chat.shortId}/members`, "POST", { members: [{ type: "user", userId: recipient }] })).status).toBe(
        403,
      );
      const [denial] = await sql<{ outcome: string }[]>`SELECT outcome FROM audit.events
        WHERE target_type = 'chat_conversation' AND target_id = ${chat.shortId} AND action = 'chat.member.add' ORDER BY id DESC LIMIT 1`;
      expect(denial?.outcome).toBe("denied");
    } finally {
      await writer`ROLLBACK`;
      writer.release();
      await pending?.catch(() => {});
    }
  });

  test("group adds seed ondemand state, retain it on direct upgrades, and grant future group members access", async () => {
    const owner = await user();
    const direct = await user();
    const grouped = await user();
    const later = await user();
    const groupId = await group([grouped], "local", "");
    const headers = await cookie(owner);
    const chat = await fixture(owner);
    await sql`UPDATE chat.conversations SET seq_head = 42 WHERE id = ${chat.id}::uuid`;
    const path = `/${chat.shortId}`;
    const added = await request(headers, `${path}/members`, "POST", {
      members: [
        { type: "group", groupId },
        { type: "user", userId: direct },
      ],
    });
    expect(added.status, await added.clone().text()).toBe(200);
    expect(await added.json()).toEqual({ added: 2 });
    const participant = () =>
      sql<
        { origin: string; joined_seq: string; last_read_seq: string | null }[]
      >`SELECT origin, joined_seq, last_read_seq FROM chat.participants WHERE conversation_id = ${chat.id}::uuid AND principal_id = ${grouped}::uuid`;
    expect(await participant()).toEqual([{ origin: "ondemand", joined_seq: "42", last_read_seq: null }]);
    await sql`UPDATE chat.participants SET last_read_seq = 7 WHERE conversation_id = ${chat.id}::uuid AND principal_id = ${grouped}::uuid`;
    expect((await request(headers, `${path}/members`, "POST", { members: [{ type: "user", userId: grouped }] })).status).toBe(200);
    expect(await participant()).toEqual([{ origin: "direct", joined_seq: "42", last_read_seq: "7" }]);
    expect(ConversationSchema.parse(await (await request(headers, path)).json()).memberCount).toBe(3);
    await sql`INSERT INTO auth.user_groups_v2 (group_id, user_id) VALUES (${groupId}::uuid, ${later}::uuid)`;
    const laterHeaders = await cookie(later);
    expect(ConversationPageSchema.parse(await (await request(laterHeaders)).json()).items.map((item) => item.id)).toContain(chat.shortId);
    expect((await request(laterHeaders, `${path}/snapshot`)).status).toBe(200);
    const members = MemberPageSchema.parse(await (await request(headers, `${path}/members`)).json());
    expect(members.items.find((entry) => entry.principal.type === "group")).toMatchObject({
      principal: { type: "group", groupId },
      permission: "write",
    });
    const lines = MessagePageSchema.parse(await (await request(headers, `${path}/messages`)).json()).items;
    expect(lines.slice(0, 2).map((message) => message.system?.code)).toEqual(["members_added", "groups_added"]);
    const [g] = await sql<{ cn: string }[]>`SELECT cn FROM auth.groups WHERE id = ${groupId}::uuid`;
    expect(lines[1]?.system).toEqual({ code: "groups_added", params: { groups: [{ id: groupId, name: g!.cn }] } });
    expect((await request(headers, `${path}/members`, "POST", { members: [{ type: "group", groupId }] })).status).toBe(200);
    const left = await request(await cookie(grouped), `${path}/leave`, "POST", {});
    expect(left.status).toBe(200);
    expect(MemberRemovalSchema.parse(await left.json())).toEqual({ success: true, keptThroughGroup: true });
    expect(await participant()).toEqual([{ origin: "ondemand", joined_seq: "42", last_read_seq: "7" }]);
    expect((await request(await cookie(grouped), path)).status).toBe(200);
    const groupEntry = members.items.find((entry) => entry.principal.type === "group")!;
    expect((await request(headers, `${path}/members/${groupEntry.accessId}`, "PATCH", { permission: "admin" })).status).toBe(404);
    expect((await request(await cookie(direct), `${path}/members/${groupEntry.accessId}`, "DELETE")).status).toBe(403);
    const removedGroup = await request(headers, `${path}/members/${groupEntry.accessId}`, "DELETE");
    expect(removedGroup.status).toBe(200);
    expect(MemberRemovalSchema.parse(await removedGroup.json())).toEqual({ success: true, keptThroughGroup: false });
    expect(await participant()).toEqual([]);
    expect(ConversationSchema.parse(await (await request(headers, path)).json()).memberCount).toBe(2);
    expect((await request(await cookie(grouped), path)).status).toBe(404);
    const after = MessagePageSchema.parse(await (await request(headers, `${path}/messages`)).json());
    expect(after.items.at(-1)?.system).toEqual({ code: "group_removed", params: { group: { id: groupId, name: g!.cn } } });
  });

  test("removing direct membership preserves a group reader and deletes an exclusively direct participant", async () => {
    const owner = await user();
    const other = await user();
    const chat = await fixture(owner, [{ id: other, permission: "write" }]);
    const headers = await cookie(owner);
    await groupGrant(chat, await group([other]), owner);
    const removed = await request(headers, `/${chat.shortId}/members/${chat.entries.get(other)}`, "DELETE");
    expect(removed.status).toBe(200);
    expect(MemberRemovalSchema.parse(await removed.json())).toEqual({ success: true, keptThroughGroup: true });
    const [remaining] = await sql<
      { origin: string }[]
    >`SELECT origin FROM chat.participants WHERE conversation_id = ${chat.id}::uuid AND principal_id = ${other}::uuid`;
    expect(remaining?.origin).toBe("ondemand");
    const standalone = await fixture(owner, [{ id: other, permission: "write" }]);
    const left = await request(await cookie(other), `/${standalone.shortId}/leave`, "POST", {});
    expect(left.status).toBe(200);
    expect(MemberRemovalSchema.parse(await left.json())).toEqual({ success: true, keptThroughGroup: false });
    expect(
      await sql`SELECT principal_id FROM chat.participants WHERE conversation_id = ${standalone.id}::uuid AND principal_id = ${other}::uuid`,
    ).toHaveLength(0);
    const directOnly = await fixture(owner, [{ id: other, permission: "write" }]);
    const plainRemoval = await request(headers, `/${directOnly.shortId}/members/${directOnly.entries.get(other)}`, "DELETE");
    expect(plainRemoval.status).toBe(200);
    expect(MemberRemovalSchema.parse(await plainRemoval.json())).toEqual({ success: true, keptThroughGroup: false });
    expect((await request(await cookie(other), `/${directOnly.shortId}`)).status).toBe(404);
  });

  test("guest people pages expose only direct co-members, search literally, and enforce the same rule for delegated guests", async () => {
    const owner = await user();
    const guest = await user("guest");
    const groupOnly = await user();
    const stranger = await user();
    const expired = await user("user", true);
    const ids = await bulkUsers(22);
    const shared = await fixture(owner, [
      { id: guest, permission: "admin" },
      { id: expired, permission: "write" },
    ]);
    for (const id of ids) await grant(shared.id, id, "write", owner);
    await groupGrant(shared, await group([groupOnly]), owner);
    await sql`UPDATE auth.users SET display_name = 'Literal %_ Test' WHERE id = ${ids[0]}::uuid`;
    const headers = await cookie(guest);
    const people = (headers: Headers, query = "") =>
      server.request(`/api/chat/people${query}`, { headers: { ...headers, "x-forwarded-for": uniqueCallerAddress() } });
    const first = PeoplePageSchema.parse(await (await people(headers)).json());
    expect(first.items).toHaveLength(20);
    expect(first.nextCursor).not.toBeNull();
    const second = PeoplePageSchema.parse(await (await people(headers, `?cursor=${encodeURIComponent(first.nextCursor!)}`)).json());
    expect(second.items).toHaveLength(3);
    expect(second.nextCursor).toBeNull();
    const all = [...first.items, ...second.items].map((person) => person.id);
    expect(new Set(all)).toEqual(new Set([owner, ...ids]));
    const search = PeoplePageSchema.parse(await (await people(headers, "?search=%25_")).json());
    expect(search.items.map((person) => person.id)).toEqual([ids[0]!]);
    // Bulk uids share a prefix ("…-2" also matches "…-20"), so give the searched account a unique uid.
    const uid = `chat-search-${crypto.randomUUID()}`;
    await sql`UPDATE auth.users SET uid = ${uid} WHERE id = ${ids[1]}::uuid`;
    expect(PeoplePageSchema.parse(await (await people(headers, `?search=${uid}`)).json()).items.map((person) => person.id)).toEqual([
      ids[1]!,
    ]);
    for (const guestHeaders of [headers, (await credential("user_delegated", guest, ["openid", "read", "admin"])).headers]) {
      for (const suffix of ["", `/${shared.shortId}/members`]) {
        for (const requested of [stranger, groupOnly]) {
          const denied = await request(guestHeaders, suffix, "POST", { members: [{ type: "user", userId: requested }] });
          expect(denied.status).toBe(400);
          expect((await denied.json()).message).toBe("Guests can add only people they already share a chat with.");
        }
        const denied = await request(guestHeaders, suffix, "POST", { members: [{ type: "group", groupId: await group() }] });
        expect(denied.status).toBe(400);
        expect((await denied.json()).message).toBe("Only full accounts can add groups to chats.");
      }
    }
    const own = await create(headers, [], { allowDuplicate: true });
    expect((await request(headers, `/${own.id}/members`, "POST", { members: [{ type: "user", userId: ids[0] }] })).status).toBe(200);
    expect(PeoplePageSchema.parse(await (await people((await credential("standalone")).headers)).json()).items).toEqual([]);
    const directPeer = await user();
    const throughGroup = await fixture(directPeer);
    await groupGrant(throughGroup, await group([guest, groupOnly]), directPeer);
    expect(PeoplePageSchema.parse(await (await people(headers, "?search=Lea")).json()).items.map((person) => person.id)).toContain(
      directPeer,
    );
  });

  test("guest and expired-peer flags agree on list and detail without lowering write access", async () => {
    const owner = await user();
    const guest = await user("guest");
    const headers = await cookie(owner);
    const chat = await create(headers, [guest]);
    await sql`UPDATE auth.users SET account_expires = now() WHERE id = ${guest}::uuid`;
    const detail = ConversationSchema.parse(await (await request(headers, `/${chat.id}`)).json());
    expect(detail).toMatchObject({ withGuests: true, peerDeactivated: true, permission: "admin", title: "Lea Example" });
    expect(ConversationPageSchema.parse(await (await request(headers)).json()).items.find((item) => item.id === chat.id)).toEqual(detail);
    expect((await request(headers, `/${chat.id}/messages`, "POST", { clientId: "still-writable", body: "Hello" })).status).toBe(201);
    const [row] = await sql<{ id: string }[]>`SELECT id FROM chat.conversations WHERE short_id = ${chat.id}`;
    await groupGrant({ id: row!.id }, await group(), owner);
    expect(ConversationSchema.parse(await (await request(headers, `/${chat.id}`)).json()).peerDeactivated).toBeFalse();
  });

  test("deleted people have localized former names in every message projection, params, titles, and sidebar", async () => {
    const owner = await user();
    const other = await user();
    const headers = await cookie(owner);
    const chat = await create(headers, [other]);
    const removed = await user();
    expect((await request(headers, `/${chat.id}/members`, "POST", { members: [{ type: "user", userId: removed }] })).status).toBe(200);
    const beforeRemoval = MemberPageSchema.parse(await (await request(headers, `/${chat.id}/members`)).json());
    const removedEntry = beforeRemoval.items.find((member) => member.principal.type === "user" && member.principal.userId === removed)!;
    expect((await request(headers, `/${chat.id}/members/${removedEntry.accessId}`, "DELETE")).status).toBe(200);
    await sql`DELETE FROM auth.users WHERE id = ${removed}::uuid`;
    const otherHeaders = await cookie(other);
    const sent = MessageViewSchema.parse(
      await (await request(otherHeaders, `/${chat.id}/messages`, "POST", { clientId: "former", body: "Kept" })).json(),
    );
    const members = MemberPageSchema.parse(await (await request(headers, `/${chat.id}/members`)).json());
    const entry = members.items.find((member) => member.principal.type === "user" && member.principal.userId === other)!;
    expect((await request(headers, `/${chat.id}/members/${entry.accessId}`, "PATCH", { permission: "read" })).status).toBe(200);
    await sql`DELETE FROM auth.users WHERE id = ${other}::uuid`;
    for (const [locale, label] of [
      ["en", "Former account"],
      ["de", "Ehemaliges Konto"],
    ]) {
      const localized = { ...headers, "accept-language": locale! };
      const detail = ConversationSchema.parse(await (await request(localized, `/${chat.id}`)).json());
      expect(detail.title).toBe(label!);
      expect(detail.lastMessage?.author.name).toBe(label!);
      const list = ConversationPageSchema.parse(await (await request(localized)).json());
      expect(list.items.find((item) => item.id === chat.id)).toEqual(detail);
      const page = MessagePageSchema.parse(await (await request(localized, `/${chat.id}/messages`)).json());
      expect(page.items.find((message) => message.id === sent.id)?.author.name).toBe(label!);
      for (const message of page.items.filter((message) =>
        ["members_added", "member_removed", "permission_changed"].includes(message.system?.code ?? ""),
      )) {
        expect(JSON.stringify(message.system?.params)).toContain(label!);
        expect(message.systemText).toContain(label!);
      }
      const single = MessageViewSchema.parse(await (await request(localized, `/${chat.id}/messages/${sent.id}`)).json());
      expect(single.author.name).toBe(label!);
      const snapshot = ChatSnapshotSchema.parse(await (await request(localized, `/${chat.id}/snapshot`)).json());
      expect(snapshot.page.items).toEqual(page.items);
      const changes = ChangesPageSchema.parse(await (await request(localized, `/${chat.id}/changes?afterRev=0`)).json());
      expect(changes.messages).toEqual(page.items);
    }
  });

  test("a deleted leave successor is substituted in params and rendered text", async () => {
    const owner = await user();
    const successor = await user();
    const reader = await user();
    const headers = await cookie(owner);
    const chat = await create(headers, [successor, reader]);
    const members = MemberPageSchema.parse(await (await request(headers, `/${chat.id}/members`)).json());
    const entry = members.items.find((member) => member.principal.type === "user" && member.principal.userId === successor)!;
    expect((await request(headers, `/${chat.id}/leave`, "POST", { successor: entry.accessId })).status).toBe(200);
    await sql`DELETE FROM auth.users WHERE id = ${successor}::uuid`;
    const readerHeaders = await cookie(reader);
    for (const [locale, label] of [
      ["en", "Former account"],
      ["de", "Ehemaliges Konto"],
    ]) {
      const page = MessagePageSchema.parse(
        await (await request({ ...readerHeaders, "accept-language": locale! }, `/${chat.id}/messages`)).json(),
      );
      const left = page.items.find((message) => message.system?.code === "member_left");
      expect(left?.system).toEqual({ code: "member_left", params: { successor: { id: successor, name: label! } } });
      expect(left?.systemText).toContain(label!);
    }
  });

  test("group add and removal publish access updates and personal membership hints in the transaction", async () => {
    const owner = await user();
    const ids = await bulkUsers(2);
    const groupId = await group(ids);
    const headers = await cookie(owner);
    const chat = await fixture(owner);
    const keys = [`c:${chat.shortId}`, `l:${chat.shortId}`, ...ids.map((id) => `p:${id}`)];
    for (const operation of ["add", "remove"]) {
      await sql`DELETE FROM events.outbox WHERE app_id = 'chat' AND ordering_key = ANY(${toPgTextArray(keys)}::text[])`;
      if (operation === "add")
        expect((await request(headers, `/${chat.shortId}/members`, "POST", { members: [{ type: "group", groupId }] })).status).toBe(200);
      else {
        const members = MemberPageSchema.parse(await (await request(headers, `/${chat.shortId}/members`)).json());
        const entry = members.items.find((member) => member.principal.type === "group")!;
        expect((await request(headers, `/${chat.shortId}/members/${entry.accessId}`, "DELETE")).status).toBe(200);
      }
      const rows = await sql<
        { ordering_key: string; payload: unknown }[]
      >`SELECT ordering_key, payload FROM events.outbox WHERE app_id = 'chat' AND ordering_key = ANY(${toPgTextArray(keys)}::text[]) ORDER BY seq`;
      for (const key of keys.slice(0, 2))
        expect(rows.find((row) => row.ordering_key === key)?.payload).toMatchObject({ v: 1, k: key, a: true });
      for (const key of keys.slice(2))
        expect(rows.find((row) => row.ordering_key === key)?.payload).toMatchObject({
          v: 1,
          k: key,
          d: { type: "membership", conversationId: chat.shortId },
        });
    }
  });
  test("250 direct members page in name order, including ties, and search pages without gaps", async () => {
    const owner = await user();
    const ids = await bulkUsers(249);
    await sql`UPDATE auth.users SET display_name = 'Manager' WHERE id = ${owner}::uuid`;
    await sql`UPDATE auth.users SET display_name = 'Person 0100' WHERE id = ${ids[100]}::uuid`;
    const chat = await fixture(
      owner,
      ids.map((id) => ({ id, permission: "write" as const })),
    );
    const headers = await cookie(owner);
    const expected = await sql<{ access_id: string; name: string }[]>`
      SELECT ca.access_id, COALESCE(NULLIF(u.display_name, ''), u.uid) AS name FROM chat.conversation_access ca JOIN auth.access a ON a.id = ca.access_id
      JOIN auth.users u ON u.id = a.user_id WHERE ca.conversation_id = ${chat.id}::uuid
      ORDER BY lower(COALESCE(NULLIF(u.display_name, ''), u.uid)), ca.access_id
    `;
    for (const q of ["", "pErSoN"]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      const matching = expected.filter((row) => !q || row.name.toLowerCase().includes(q.toLowerCase()));
      for (const size of [100, 100, matching.length - 200]) {
        const query = new URLSearchParams({ q, ...(cursor ? { cursor } : {}) });
        const response = await request(headers, `/${chat.shortId}/members?${query}`);
        expect(response.status).toBe(200);
        const page = MemberPageSchema.parse(await response.json());
        expect(page.items).toHaveLength(size);
        expect(page.managers).toBe(1);
        expect(page.self).toEqual({ accessId: chat.ownerAccess, permission: "admin", active: true });
        seen.push(...page.items.map((row) => row.accessId));
        cursor = page.nextCursor;
      }
      expect(cursor).toBeNull();
      expect(new Set(seen).size).toBe(matching.length);
      expect(seen).toEqual(matching.map((row) => row.access_id));
    }
    for (const query of [
      new URLSearchParams({ q: "x".repeat(101) }),
      new URLSearchParams({ cursor: "not-json" }),
      new URLSearchParams({ cursor: "x".repeat(2001) }),
      new URLSearchParams({ cursor: JSON.stringify({ name: "person", id: owner, extra: true }) }),
      new URLSearchParams({ cursor: JSON.stringify({ name: "person", id: "not-a-uuid" }) }),
    ]) {
      const response = await request(headers, `/${chat.shortId}/members?${query}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "BAD_INPUT" });
    }
  });

  test("member search escapes wildcards and includes group size, guest, expiry and active direct managers", async () => {
    const owner = await user();
    const guest = await user("guest");
    const expired = await user("user", true);
    const reader = await user();
    const discoverer = await user();
    const headers = await cookie(owner);
    const chat = await fixture(owner, [
      { id: guest, permission: "read" },
      { id: expired, permission: "admin" },
      { id: reader, permission: "write" },
    ]);
    await grant(chat.id, discoverer, "admin", owner, "discoverable");
    const groupId = await group([owner, reader], "local", "Support_% Team");
    await groupGrant(chat, groupId, owner, "admin");
    const login = `Needle-${crypto.randomUUID()}`;
    await sql`UPDATE auth.users SET uid = ${login}, display_name = 'Guest_% Name' WHERE id = ${guest}::uuid`;
    const read = async (q = "") =>
      MemberPageSchema.parse(await (await request(headers, `/${chat.shortId}/members?${new URLSearchParams({ q })}`)).json());
    const page = await read();
    expect(page.managers).toBe(1);
    expect(page.self).toEqual({ accessId: chat.ownerAccess, permission: "admin", active: true });
    // Effective admin through the group does not change the caller's direct write entry.
    const readerPage = MemberPageSchema.parse(await (await request(await cookie(reader), `/${chat.shortId}/members?q=Support`)).json());
    expect(readerPage.self).toEqual({ accessId: chat.entries.get(reader)!, permission: "write", active: true });
    const discovererPage = MemberPageSchema.parse(await (await request(await cookie(discoverer), `/${chat.shortId}/members`)).json());
    expect(discovererPage.self).toBeNull();
    expect(page.items.find((entry) => entry.principal.type === "group")).toMatchObject({
      displayName: "Support_% Team",
      groupSize: 2,
      guest: false,
      deactivated: false,
    });
    const guestResponse = await request(await cookie(guest), `/${chat.shortId}/members`);
    expect(guestResponse.status).toBe(200);
    const guestPage = MemberPageSchema.parse(await guestResponse.json());
    expect(guestPage.self).toEqual({ accessId: chat.entries.get(guest)!, permission: "read", active: true });
    expect(guestPage.items.find((entry) => entry.principal.type === "group")).toMatchObject({
      principal: { type: "group", groupId },
      displayName: "Support_% Team",
      groupSize: null,
    });
    expect(page.items.find((entry) => entry.principal.type === "user" && entry.principal.userId === guest)).toMatchObject({
      guest: true,
      deactivated: false,
      groupSize: null,
      avatarHash: null,
    });
    expect(page.items.find((entry) => entry.principal.type === "user" && entry.principal.userId === expired)).toMatchObject({
      guest: false,
      deactivated: true,
      groupSize: null,
    });
    expect((await read("gUeSt_%")).items).toHaveLength(1);
    expect((await read(login.toUpperCase())).items).toHaveLength(1);
    expect((await read("sUpPoRt")).items).toHaveLength(1);
    for (const q of ["%", "_"]) expect((await read(q)).items.map((entry) => entry.displayName)).toEqual(["Guest_% Name", "Support_% Team"]);
    await sql`UPDATE auth.users SET display_name = 'Back\\slash' WHERE id = ${reader}::uuid`;
    expect((await read("\\")).items.map((entry) => entry.displayName)).toEqual(["Back\\slash"]);
    // Group names are unique per provider, so the cn search runs on a named group.
    const [groupRow] = await sql<{ cn: string }[]>`SELECT cn FROM auth.groups WHERE id = ${groupId}::uuid`;
    expect((await read(groupRow!.cn.toUpperCase())).items.map((entry) => entry.principal)).toEqual([{ type: "group", groupId }]);
    const large = await group(await bulkUsers(501));
    await groupGrant(chat, large, owner);
    expect((await read()).items.find((entry) => entry.principal.type === "group" && entry.principal.groupId === large)?.groupSize).toBe(
      501,
    );
  });

  test("standalone accounts with discoverable admin access cannot expand or add groups", async () => {
    const owner = await user();
    const chat = await fixture(owner);
    const listedGroup = await group([owner]);
    await groupGrant(chat, listedGroup, owner);
    const account = await credential("standalone", null, ["openid", "read", "admin"]);
    const access = await createAccess({ principal: { type: "service_account", serviceAccountId: account.id }, permission: "admin" });
    if (!access.ok) throw new Error(access.error.message);
    trackedAccessIds.push(access.data.id);
    await sql`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
      VALUES (${chat.id}::uuid, ${access.data.id}::uuid, 'discoverable', 'user', ${owner}::uuid)`;
    const path = `/${chat.shortId}`;
    const response = await request(account.headers, `${path}/members`);
    expect(response.status).toBe(200);
    const page = MemberPageSchema.parse(await response.json());
    expect(page.self).toBeNull();
    expect(page.items.find((entry) => entry.principal.type === "group")).toMatchObject({
      principal: { type: "group", groupId: listedGroup },
      groupSize: null,
    });
    const ownerPage = MemberPageSchema.parse(await (await request(await cookie(owner), `${path}/members`)).json());
    expect(ownerPage.items.find((entry) => entry.principal.type === "group")?.groupSize).toBe(1);
    // Discovery never authorizes management, even for a credential with admin scope.
    const newcomer = await user();
    const preview = await request(account.headers, `${path}/members/preview`, "POST", { members: [{ type: "user", userId: newcomer }] });
    expect(preview.status).toBe(403);
    const members = [{ type: "group", groupId: await group([newcomer]) }];
    for (const suffix of ["/members/preview", "/members"]) {
      const rejected = await request(account.headers, path + suffix, "POST", { members });
      expect(rejected.status).toBe(403);
      expect(await rejected.json()).toMatchObject({ code: "FORBIDDEN" });
    }
    const after = MemberPageSchema.parse(await (await request(await cookie(owner), `${path}/members`)).json());
    expect(after).toEqual(ownerPage);
  });

  test("member preview authorizes admin, deduplicates joining people and leaves all chat state untouched", async () => {
    const owner = await user();
    const writer = await user();
    const direct = await user();
    const groupOnly = await user();
    const inherited = await user();
    const chat = await fixture(owner, [{ id: writer, permission: "write" }]);
    const headers = await cookie(owner);
    const existingGroup = await group([inherited]);
    expect(
      (await request(headers, `/${chat.shortId}/members`, "POST", { members: [{ type: "group", groupId: existingGroup }] })).status,
    ).toBe(200);
    const nested = await group([groupOnly]);
    const groupId = await group([owner, writer, direct, inherited]);
    await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${groupId}::uuid, ${nested}::uuid)`;
    const members = [
      { type: "group", groupId },
      { type: "user", userId: direct },
      { type: "user", userId: owner },
    ];
    const state = async () => {
      const [row] = await sql<
        {
          member_count: number;
          seq_head: bigint | string;
          rev: bigint | string;
          entries: bigint | string;
          participants: bigint | string;
          messages: bigint | string;
        }[]
      >`
        SELECT c.member_count, c.seq_head, c.rev,
          (SELECT COUNT(*) FROM chat.conversation_access WHERE conversation_id = c.id) AS entries,
          (SELECT COUNT(*) FROM chat.participants WHERE conversation_id = c.id) AS participants,
          (SELECT COUNT(*) FROM chat.messages WHERE conversation_id = c.id) AS messages
        FROM chat.conversations c WHERE c.id = ${chat.id}::uuid
      `;
      if (!row) throw new Error("Missing chat state");
      return row;
    };
    const before = await state();
    expect((await request(await cookie(writer), `/${chat.shortId}/members/preview`, "POST", { members })).status).toBe(403);
    const response = await request(headers, `/${chat.shortId}/members/preview`, "POST", { members });
    expect(response.status).toBe(200);
    expect(MemberPreviewSchema.parse(await response.json())).toEqual({ joining: 2, throughGroups: 1, memberCount: 5 });
    expect(await state()).toEqual(before);
    expect((await request(headers, `/${chat.shortId}/members`, "POST", { members })).status).toBe(200);
    expect((await state()).member_count).toBe(5);
    const repeated = await request(headers, `/${chat.shortId}/members/preview`, "POST", { members });
    expect(MemberPreviewSchema.parse(await repeated.json())).toEqual({ joining: 0, throughGroups: 0, memberCount: 5 });
  });

  test("member preview counts current people despite a stale cached count at the participant limit", async () => {
    const owner = await user();
    const peer = await user();
    const newcomer = await user();
    const headers = await cookie(owner);
    const chat = await fixture(owner, [{ id: peer, permission: "write" }]);
    for (const staleCount of [4999, 5000]) {
      await sql`UPDATE chat.conversations SET member_count = ${staleCount} WHERE id = ${chat.id}::uuid`;
      const response = await request(headers, `/${chat.shortId}/members/preview`, "POST", {
        members: [{ type: "user", userId: newcomer }],
      });
      expect(response.status).toBe(200);
      expect(MemberPreviewSchema.parse(await response.json())).toEqual({ joining: 1, throughGroups: 0, memberCount: 3 });
    }
  });

  test("preview and add return identical member validation failures", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    const chat = await fixture(owner);
    const large = await group(await bulkUsers(501));
    const expired = await user("user", true);
    for (const members of [
      [{ type: "group", groupId: large }],
      [{ type: "user", userId: crypto.randomUUID() }],
      [{ type: "user", userId: expired }],
    ]) {
      const preview = await request(headers, `/${chat.shortId}/members/preview`, "POST", { members });
      const add = await request(headers, `/${chat.shortId}/members`, "POST", { members });
      expect(preview.status).toBe(400);
      expect(add.status).toBe(400);
      expect(await preview.json()).toEqual(await add.json());
    }
    const guest = await user("guest");
    const guestChat = await fixture(guest);
    const guestHeaders = await cookie(guest);
    for (const members of [[{ type: "group", groupId: large }], [{ type: "user", userId: owner }]]) {
      const preview = await request(guestHeaders, `/${guestChat.shortId}/members/preview`, "POST", { members });
      const add = await request(guestHeaders, `/${guestChat.shortId}/members`, "POST", { members });
      expect(preview.status).toBe(400);
      expect(await preview.json()).toEqual(await add.json());
    }
  });
  test("a personal update returns the new name and permission after waiting for the account lock", async () => {
    const manager = await user();
    const chat = await fixture(await user(), [{ id: manager, permission: "admin" }]);
    const headers = await cookie(manager);
    const [response] = await inLockOrder(
      async (db) => {
        await db`SELECT pg_advisory_xact_lock(hashtextextended(${`chat.personal:user:${manager}`}, 0))`;
        await db`UPDATE auth.access SET permission = 'read' WHERE id = ${chat.entries.get(manager)!}::uuid`;
        await db`UPDATE chat.conversations SET name = 'Renamed' WHERE id = ${chat.id}::uuid`;
      },
      [async () => request(headers, `/${chat.shortId}/personal`, "PUT", { pinned: true, archived: true })],
    );
    expect(response!.status).toBe(200);
    expect(ConversationSchema.parse(await response!.json())).toMatchObject({
      name: "Renamed",
      permission: "read",
      archived: true,
      pinnedRank: 0,
    });
  });

  test("personal archive survives incoming messages and restores its saved pin position without changing membership", async () => {
    const owner = await user(),
      other = await user();
    const headers = await cookie(owner),
      otherHeaders = await cookie(other);
    const first = await fixture(owner, [{ id: other, permission: "write" }]);
    const second = await fixture(owner);
    const personal = (id: string, patch: unknown, caller = headers) => request(caller, `/${id}/personal`, "PUT", patch);
    expect((await personal(first.shortId, { pinned: true })).status).toBe(200);
    expect((await personal(second.shortId, { pinned: true })).status).toBe(200);
    const archived = ConversationSchema.parse(await (await personal(first.shortId, { archived: true })).json());
    expect(archived).toMatchObject({ archived: true, pinnedRank: 0, member: true });
    const sent = await request(otherHeaders, `/${first.shortId}/messages`, "POST", { clientId: "archive-message", body: "Still archived" });
    expect(sent.status).toBe(201);
    expect(ConversationSchema.parse(await (await request(headers, `/${first.shortId}`)).json()).archived).toBe(true);
    expect(ConversationPageSchema.parse(await (await request(headers)).json()).items.map((row) => row.id)).toEqual([second.shortId]);
    expect(ConversationPageSchema.parse(await (await request(headers, "?archived=true")).json()).items.map((row) => row.id)).toEqual([
      first.shortId,
    ]);
    expect(ConversationPageSchema.parse(await (await request(otherHeaders)).json()).items.map((row) => row.id)).toContain(first.shortId);
    expect((await personal(first.shortId, { archived: false })).status).toBe(200);
    expect(ConversationPageSchema.parse(await (await request(headers)).json()).items.map((row) => row.id)).toEqual([
      first.shortId,
      second.shortId,
    ]);
    const [count] = await sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM chat.conversation_access WHERE conversation_id = ${first.id}::uuid AND role = 'member'`;
    expect(count!.count).toBe(2);
  });

  test("personal pin order is saved, retry-safe, unbounded at fifteen, and validates neighbors before writes", async () => {
    const owner = await user(),
      outsider = await user();
    const headers = await cookie(owner);
    const chats = [];
    for (let i = 0; i < 18; i++) chats.push(await fixture(owner));
    const pin = (id: string, patch: unknown, caller = headers) => request(caller, `/${id}/personal`, "PUT", patch);
    const results = await Promise.all(chats.map((chat) => pin(chat.shortId, { pinned: true })));
    expect(results.every((response) => response.status === 200)).toBe(true);
    const page = async () => ConversationPageSchema.parse(await (await request(headers)).json());
    const original = (await page()).items.map((row) => row.id);
    expect(original).toHaveLength(18);
    expect(new Set((await page()).items.map((row) => row.pinnedRank)).size).toBe(18);
    const last = original.at(-1)!;
    expect((await pin(last, { pinned: true, before: original[0] })).status).toBe(200);
    expect((await pin(last, { pinned: true, before: original[0] })).status).toBe(200);
    expect((await pin(last, { pinned: true })).status).toBe(200);
    expect((await page()).items.map((row) => row.id)).toEqual([last, ...original.slice(0, -1)]);
    expect((await pin(last, { archived: true, pinned: true, before: last })).status).toBe(400);
    expect((await page()).items[0]!.archived).toBe(false);
    expect((await pin(last, { pinned: true, before: "ZZZZZZ" })).status).toBe(400);
    expect((await pin(last, { pinned: true, after: original[0] })).status).toBe(200);
    expect((await pin(last, { pinned: true, after: original[0] })).status).toBe(200);
    expect((await page()).items.slice(0, 3).map((row) => row.id)).toEqual([original[0]!, last, original[1]!]);
    expect((await pin(last, { pinned: true, after: last })).status).toBe(400);
    expect((await pin(last, { pinned: true, before: original[0], after: original[1] })).status).toBe(400);
    expect((await pin(last, { pinned: false })).status).toBe(200);
    expect((await page()).items.find((row) => row.id === last)!.pinnedRank).toBeNull();
    expect((await pin(last, { archived: true }, await cookie(outsider))).status).toBe(404);
  });

  test("sidebar pages preserve pins ahead of activity and archive pagination is separate", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    const chats = [];
    for (let i = 0; i < 53; i++) chats.push(await fixture(owner));
    const oldest = chats[0]!;
    await sql`UPDATE chat.conversations SET last_activity_at = '2020-01-01T00:00:00Z'::timestamptz WHERE id = ${oldest.id}::uuid`;
    expect((await request(headers, `/${oldest.shortId}/personal`, "PUT", { pinned: true })).status).toBe(200);
    const first = ConversationPageSchema.parse(await (await request(headers)).json());
    expect(first.items[0]!.id).toBe(oldest.shortId);
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).not.toBeNull();
    const second = ConversationPageSchema.parse(await (await request(headers, `?cursor=${encodeURIComponent(first.nextCursor!)}`)).json());
    expect(second.items).toHaveLength(3);
    expect(new Set([...first.items, ...second.items].map((row) => row.id)).size).toBe(53);
    expect(ConversationPageSchema.parse(await (await request(headers, "?unread=true")).json()).items).toEqual([]);
    expect((await request(headers, `/${oldest.shortId}/personal`, "PUT", { pinned: false })).status).toBe(200);
    expect((await request(headers, `/${oldest.shortId}/messages`, "POST", { clientId: "explicit-mark", body: "Own message" })).status).toBe(
      201,
    );
    expect((await request(headers, `/${oldest.shortId}/read`, "POST", { seq: 1 })).status).toBe(200);
    expect((await request(headers, `/${oldest.shortId}/unread`, "POST", {})).status).toBe(200);
    await sql`UPDATE chat.conversations SET last_activity_at = '2020-01-01T00:00:00Z'::timestamptz WHERE id = ${oldest.id}::uuid`;
    expect(ConversationPageSchema.parse(await (await request(headers)).json()).items.map((row) => row.id)).not.toContain(oldest.shortId);
    expect(ConversationPageSchema.parse(await (await request(headers, "?unread=true")).json()).items.map((row) => row.id)).toEqual([
      oldest.shortId,
    ]);
    expect(
      ConversationPageSchema.parse(await (await request(headers, `?ids=${oldest.shortId}`)).json()).items.map((row) => row.id),
    ).toEqual([oldest.shortId]);
    const outsider = await cookie(await user());
    expect(ConversationPageSchema.parse(await (await request(outsider, `?ids=${oldest.shortId}`)).json()).items).toEqual([]);
    // Seed pagination data without making an artificial burst of personal writes against the real user rate limit.
    await sql`UPDATE chat.participants SET archived_at = now()
      WHERE principal_type = 'user' AND principal_id = ${owner}::uuid
        AND conversation_id = ANY(${toPgUuidArray(chats.map((chat) => chat.id))}::uuid[])`;
    expect(ConversationPageSchema.parse(await (await request(headers)).json()).items).toEqual([]);
    const archived = ConversationPageSchema.parse(await (await request(headers, "?archived=true")).json());
    const remainder = ConversationPageSchema.parse(
      await (await request(headers, `?archived=true&cursor=${encodeURIComponent(archived.nextCursor!)}`)).json(),
    );
    expect(new Set([...archived.items, ...remainder.items].map((row) => row.id)).size).toBe(53);
  });

  test("collapsed sections are persisted per account and anonymous requests cannot read or write them", async () => {
    const owner = await user(),
      other = await user();
    const pref = (headers: Headers, method = "GET", body?: unknown) =>
      server.request("https://cloud.example.test/api/chat/preferences", {
        method,
        headers: { "x-forwarded-for": uniqueCallerAddress(), ...headers, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    const ownerHeaders = await cookie(owner);
    const saved = await pref(ownerHeaders, "PUT", { collapsed: ["pinned", "chats", "channels"] });
    expect(saved.status).toBe(200);
    expect(await (await pref(ownerHeaders)).json()).toEqual({ collapsed: ["pinned", "chats", "channels"] });
    expect(await (await pref(await cookie(other))).json()).toEqual({ collapsed: [] });
    expect((await pref(ownerHeaders, "PUT", { collapsed: ["invented"] })).status).toBe(400);
    expect((await pref({})).status).toBe(401);
    expect((await pref({}, "PUT", { collapsed: [] })).status).toBe(401);
    await sql`DELETE FROM chat.account_prefs WHERE principal_id = ${owner}::uuid`;
  });

  test("a 300-chat sidebar pages every chat with bounded responses", async () => {
    const reader = spyOn(systemNotificationDependencies, "read").mockRejectedValue(
      new Error("Ordinary chats must not call system readers"),
    );
    try {
      const started = performance.now();
      const timings: string[] = [];
      // Bun stops waiting at 30 s but not the test body; its later requests then met cleanup and failed as 401
      // between tests. Fail inside the body first, naming where the time went.
      const budget = 25_000;
      const within = async <T>(phase: string, work: T | PromiseLike<T>): Promise<T> => {
        const begin = performance.now();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const left = budget - (begin - started);
        try {
          return await Promise.race([
            Promise.resolve(work),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error(`300-chat sidebar ${phase} passed the ${budget} ms budget after ${timings.join(", ")}`)),
                Math.max(0, left),
              );
            }),
          ]);
        } finally {
          clearTimeout(timer);
          timings.push(`${phase} ${Math.round(performance.now() - begin)} ms`);
        }
      };
      const owner = await user();
      const headers = await cookie(owner);
      // Four set-based inserts instead of about 900 round trips, so runner load cannot spend the deadline on setup.
      const fixtures = Array.from({ length: 300 }, () => ({
        id: crypto.randomUUID(),
        shortId: testShortId(),
        access: crypto.randomUUID(),
      }));
      trackedConversations.push(...fixtures.map((row) => row.shortId));
      const conversationIds = toPgUuidArray(fixtures.map((row) => row.id));
      await within(
        "setup",
        sql.begin(async (db) => {
          await db`INSERT INTO chat.conversations (id, short_id, created_by_type, created_by_id, member_count)
            SELECT id, short_id, 'user', ${owner}::uuid, 1
            FROM unnest(${conversationIds}::uuid[], ${toPgTextArray(fixtures.map((row) => row.shortId))}::text[]) AS f(id, short_id)`;
          await db`INSERT INTO auth.access (id, user_id, permission)
            SELECT id, ${owner}::uuid, 'admin' FROM unnest(${toPgUuidArray(fixtures.map((row) => row.access))}::uuid[]) AS f(id)`;
          await db`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
            SELECT conversation_id, access_id, 'member', 'user', ${owner}::uuid
            FROM unnest(${conversationIds}::uuid[], ${toPgUuidArray(fixtures.map((row) => row.access))}::uuid[]) AS f(conversation_id, access_id)`;
          await db`INSERT INTO chat.participants (principal_type, principal_id, conversation_id, origin, joined_seq)
            SELECT 'user', ${owner}::uuid, id, 'direct', 0 FROM unnest(${conversationIds}::uuid[]) AS f(id)`;
        }),
      );
      // Bulk-loading outruns auto-analyze on a fresh CI database; with stale statistics the sidebar query picked a
      // plan that ran for about a second per page (run 42526165208: active, unblocked). Read with current statistics,
      // as the large-channel test does.
      await within(
        "analyze",
        sql`ANALYZE auth.users, auth.groups, auth.user_groups_v2, auth.group_groups_v2, auth.service_accounts, auth.access, chat.conversations, chat.conversation_access, chat.participants`,
      );
      const ids = new Set<string>();
      let cursor: string | null = null;
      do {
        const response = await within(`page ${ids.size / 50 + 1}`, request(headers, cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""));
        expect(response.status).toBe(200);
        const page = ConversationPageSchema.parse(await response.json());
        expect(page.items.length).toBeLessThanOrEqual(50);
        for (const row of page.items) {
          expect(ids.has(row.id)).toBe(false);
          ids.add(row.id);
        }
        cursor = page.nextCursor;
      } while (cursor);
      expect(ids.size).toBe(300);
      const elapsed: number[] = [];
      for (let sample = 0; sample < 20; sample++) {
        const start = performance.now();
        const response = await within(`read ${sample + 1}`, request(headers));
        expect(response.status).toBe(200);
        expect(ConversationPageSchema.parse(await response.json()).items).toHaveLength(50);
        elapsed.push(performance.now() - start);
      }
      elapsed.sort((a, b) => a - b);
      console.info(
        `300-chat sidebar endpoint p95: ${elapsed[Math.ceil(elapsed.length * 0.95) - 1]!.toFixed(2)} ms (20 warm reads, local integration fixture)`,
      );
      expect(reader).not.toHaveBeenCalled();
    } finally {
      reader.mockRestore();
    }
  });

  test("Unread excludes inherited chats until their participant read position exists", async () => {
    const owner = await user(),
      reader = await user();
    const chat = await fixture(owner);
    const groupId = await group([reader]);
    await groupGrant(chat, groupId, owner, "read");
    expect(
      (await request(await cookie(owner), `/${chat.shortId}/messages`, "POST", { clientId: "inherited-unread", body: "Earlier message" }))
        .status,
    ).toBe(201);
    const response = await request(await cookie(reader), "?unread=true");
    expect(response.status).toBe(200);
    expect(ConversationPageSchema.parse(await response.json()).items).toEqual([]);
  });

  const userContext = (id: string) => ({
    accessSubject: { type: "user" as const, userId: id },
    actor: {
      kind: "user" as const,
      user: UserSchema.parse({
        id,
        uid: "fixture",
        provider: "local",
        profile: "user",
        roles: ["user"],
        givenname: "Fixture",
        sn: "",
        displayName: "Fixture",
        mail: null,
        avatarHash: null,
        ipa: null,
        accountExpires: null,
        lastLoginLocal: null,
        memberofGroup: [],
        memberofGroupIds: [],
        manages: [],
        managesGroupIds: [],
      }),
    },
  });

  test("ordinary member grants accept Code View/Edit and refuse Manage", async () => {
    const owner = await user(),
      headers = await cookie(owner),
      chat = await fixture(owner);
    const account = await insertCodeAccount("demo.item:chat-member");
    trackedAccounts.push(account.id);
    const response = await request(headers, `/${chat.shortId}/members`, "POST", {
      members: [{ type: "service_account", serviceAccountId: account.id }],
    });
    expect(response.status).toBe(200);
    const [grant] = await sql<{ id: string }[]>`SELECT a.id FROM auth.access a JOIN chat.conversation_access ca ON ca.access_id=a.id
      WHERE ca.conversation_id=${chat.id}::uuid AND a.service_account_id=${account.id}::uuid`;
    if (!grant) throw new Error("Missing Code grant");
    for (const permission of ["read", "write"]) {
      expect((await request(headers, `/${chat.shortId}/members/${grant.id}`, "PATCH", { permission })).status).toBe(200);
      expect((await sql`SELECT permission FROM auth.access WHERE id=${grant.id}::uuid`)[0].permission).toBe(permission);
    }
    expect((await request(headers, `/${chat.shortId}/members/${grant.id}`, "PATCH", { permission: "admin" })).status).toBe(400);
    expect((await request(headers, `/${chat.shortId}/members/${grant.id}`, "DELETE")).status).toBe(200);
  });

  test("an account with all rights of a person cannot become a member, an account of an object can", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    const chat = await fixture(owner);
    for (const kind of ["resource_bound", "user_delegated"] as const) {
      const [account] = await sql<
        { id: string }[]
      >`INSERT INTO auth.service_accounts (name, kind, delegated_user_id, app_id, resource_type, resource_id)
        VALUES ('Unavailable member', ${kind}, ${kind === "user_delegated" ? owner : null}::uuid, ${kind === "resource_bound" ? "chat" : null}, ${kind === "resource_bound" ? "conversation" : null}, ${kind === "resource_bound" ? testShortId() : null}) RETURNING id`;
      if (!account) throw new Error("Missing fixture service account");
      trackedAccounts.push(account.id);
      const response = await request(headers, `/${chat.shortId}/members`, "POST", {
        members: [{ type: "service_account", serviceAccountId: account.id }],
      });
      expect(response.status, kind).toBe(kind === "resource_bound" ? 200 : 400);
    }
  });

  const discoveryRequest = (headers: Headers, path: string, method = "GET", body?: unknown) =>
    server.request(`https://cloud.example.test/api/chat/channels${path}`, {
      method,
      headers: { ...headers, "x-forwarded-for": uniqueCallerAddress(), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  test("discovery audience counts people only; agents and bound credentials are not all signed-in people", async () => {
    const owner = await user(),
      outsider = await user();
    const headers = await cookie(owner),
      outsiderHeaders = await cookie(outsider);
    const entries = [{ principal: { type: "authenticated" }, permission: "write" }];
    const channel = await create(headers, [], { name: "Audience", purpose: "Count eligible readers", discovery: entries });
    const count = async (conversation?: string) => {
      const response = await discoveryRequest(headers, `/preview${conversation ? `?conversation=${conversation}` : ""}`, "POST", entries);
      expect(response.status).toBe(200);
      return DiscoveryPreviewSchema.parse(await response.json()).audienceCount;
    };
    const before = await count();
    await credential("standalone");
    await credential("agent");
    await credential("user_delegated", owner);
    const disabled = await credential("standalone");
    await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${disabled.id}::uuid`;
    for (const binding of [
      { appId: "chat", resourceType: "conversation", resourceId: channel.id },
      { appId: "chat", resourceType: "conversation", resourceId: testShortId() },
      { appId: "files", resourceType: "file", resourceId: testShortId() },
    ]) {
      const [row] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES ('Audience binding', 'resource_bound', ${binding.appId}, ${binding.resourceType}, ${binding.resourceId}) RETURNING id`;
      trackedAccounts.push(row!.id);
    }
    expect(await count()).toBe(before);
    expect(await count(channel.id)).toBe(before);
    const settings = await request(headers, `/${channel.id}/discovery`);
    expect(settings.status).toBe(200);
    expect(DiscoveryStateSchema.parse(await settings.json()).audienceCount).toBe(before);
    expect((await discoveryRequest(outsiderHeaders, `/preview?conversation=${channel.id}`, "POST", entries)).status).toBe(403);
  });
  test("a bound channel manager can preview only its existing channel audience", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    const entries = [{ principal: { type: "authenticated" }, permission: "read" }];
    const channel = await create(headers, [], { name: "Bound manager", purpose: "Manage this channel", discovery: entries });
    const other = await fixture(owner);
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES ('Bound channel manager', 'resource_bound', 'chat', 'conversation', ${channel.id}) RETURNING id`;
    trackedAccounts.push(account!.id);
    expect(
      (
        await request(headers, `/${channel.id}/members`, "POST", {
          members: [{ type: "service_account", serviceAccountId: account!.id }],
        })
      ).status,
    ).toBe(200);
    const members = MemberPageSchema.parse(await (await request(headers, `/${channel.id}/members`)).json());
    const member = members.items.find(
      (entry) => entry.principal.type === "service_account" && entry.principal.serviceAccountId === account!.id,
    );
    if (!member) throw new Error("Missing bound channel member");
    expect((await request(headers, `/${channel.id}/members/${member.accessId}`, "PATCH", { permission: "admin" })).status).toBe(200);
    const token = await serviceAccountCredentials.createApiToken({
      serviceAccountId: account!.id,
      name: "channel manager",
      scopes: ["openid", "read", "admin"],
    });
    if (!token.ok) throw new Error(token.error.message);
    const managerHeaders = { authorization: `Bearer ${token.data.token}` };
    const preview = await discoveryRequest(managerHeaders, `/preview?conversation=${channel.id}`, "POST", entries);
    expect(preview.status).toBe(200);
    expect(DiscoveryPreviewSchema.parse(await preview.json()).includesAuthenticated).toBe(true);
    // Preparing a new channel is for people. Another channel stays hidden, like for everybody who is no member.
    expect((await discoveryRequest(managerHeaders, "/preview", "POST", entries)).status).toBe(400);
    expect((await discoveryRequest(managerHeaders, `/preview?conversation=${other.shortId}`, "POST", entries)).status).toBe(404);
    // Saving holds the same boundary: its own channel, and neither a new one nor another one.
    const saved = async (id: string) => (await request(managerHeaders, `/${id}/discovery`, "PUT", { entries, purpose: "Managed" })).status;
    expect(await saved(channel.id)).toBe(200);
    expect(await saved(other.shortId)).toBe(404);
    // Creating refuses every account that is no person, before it looks at the channel the account is bound to.
    const second = await request(managerHeaders, "", "POST", { name: "Second", purpose: "Updates", discovery: entries });
    expect({ status: second.status, message: (await second.json()).message }).toEqual({
      status: 400,
      message: chatMessages.resolve(["en"]).t.personalAccountRequired,
    });
  });
  test("channel create intents compare normalized audience order and reject changed roles", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    const groupId = await group([owner]);
    const anotherGroupId = await group();
    const createKey = crypto.randomUUID();
    const discovery = [
      { principal: { type: "group", groupId }, permission: "read" },
      { principal: { type: "authenticated" }, permission: "write" },
      { principal: { type: "group", groupId: anotherGroupId }, permission: "write" },
    ];
    const chat = await create(headers, [], { createKey, name: "Research", purpose: "Shared planning", discovery });
    const replay = await request(headers, "", "POST", {
      createKey: createKey.toUpperCase(),
      name: " Research ",
      purpose: "Shared planning",
      discovery: [
        { principal: { type: "group", groupId: anotherGroupId.toUpperCase() }, permission: "write" },
        { principal: { type: "authenticated" }, permission: "write" },
        { principal: { type: "group", groupId: groupId.toUpperCase() }, permission: "read" },
      ],
    });
    expect(replay.status).toBe(201);
    expect(CreateOutcomeSchema.parse(await replay.json())).toMatchObject({ outcome: "created", conversation: { id: chat.id } });
    for (const changed of [[{ principal: { type: "group", groupId }, permission: "write" }, ...discovery.slice(1)], discovery.slice(1)]) {
      const response = await request(headers, "", "POST", { createKey, name: "Research", purpose: "Shared planning", discovery: changed });
      expect(response.status).toBe(409);
      expect((await response.json()).code).toBe("CONFLICT");
    }
    const [count] = await sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM chat.conversations WHERE created_by_id = ${owner}::uuid`;
    expect(count!.count).toBe(1);
  });

  test("empty and omitted discovery retain ordinary chat create intent meaning", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    for (const explicit of [false, true]) {
      const createKey = crypto.randomUUID();
      const body = { createKey, allowDuplicate: true, ...(explicit ? { discovery: [] } : {}) };
      const chat = await create(headers, [], body);
      const replay = await request(headers, "", "POST", { createKey, allowDuplicate: true, ...(!explicit ? { discovery: [] } : {}) });
      expect(replay.status).toBe(201);
      expect(CreateOutcomeSchema.parse(await replay.json())).toMatchObject({
        outcome: "created",
        conversation: { id: chat.id, channel: false },
      });
    }
  });

  test("channel discovery is read-only until joining, removal keeps joined members", async () => {
    const owner = await user(),
      reader = await user(),
      outsider = await user();
    const ownerHeaders = await cookie(owner),
      readerHeaders = await cookie(reader),
      outsiderHeaders = await cookie(outsider);
    const channel = await create(ownerHeaders, [], {
      name: "Project Atlas",
      purpose: "Coordinate the Atlas work",
      discovery: [{ principal: { type: "authenticated" }, permission: "write" }],
    });
    const readKey = await credential("standalone");
    // All signed-in people are people: an independent machine does not even find the channel.
    expect((await request(readKey.headers, `/${channel.id}/join`, "POST")).status).toBe(403);

    const browse = ConversationPageSchema.parse(await (await discoveryRequest(readerHeaders, "?q=Atlas")).json());
    expect(browse.items.some((row) => row.id === channel.id && !row.member && row.permission === "read")).toBe(true);
    expect((await request(readerHeaders, `/${channel.id}/messages`)).status).toBe(200);
    expect(
      (await request(readerHeaders, `/${channel.id}/messages`, "POST", { clientId: "before-join", body: "Should not send" })).status,
    ).toBe(403);
    expect((await request(ownerHeaders, `/${channel.id}`, "PATCH", { purpose: null })).status).toBe(400);
    expect(
      (
        await request(ownerHeaders, `/${channel.id}/discovery`, "PUT", {
          purpose: " ",
          entries: [{ principal: { type: "authenticated" }, permission: "write" }],
        })
      ).status,
    ).toBe(400);
    expect(ConversationSchema.parse(await (await request(readerHeaders, `/${channel.id}/join`, "POST")).json())).toMatchObject({
      member: true,
      permission: "write",
    });
    expect((await request(readerHeaders, `/${channel.id}/join`, "POST")).status).toBe(200);
    expect((await request(readerHeaders, `/${channel.id}/messages`, "POST", { clientId: "after-join", body: "Joined" })).status).toBe(201);
    const before = MemberPageSchema.parse(await (await request(ownerHeaders, `/${channel.id}/members`)).json());
    expect(before.items).toHaveLength(2);
    expect((await request(ownerHeaders, `/${channel.id}/discovery`, "PUT", { entries: [] })).status).toBe(200);
    expect((await request(outsiderHeaders, `/${channel.id}`)).status).toBe(404);
    expect(ConversationSchema.parse(await (await request(readerHeaders, `/${channel.id}`)).json())).toMatchObject({
      member: true,
      channel: false,
    });
    expect(MemberPageSchema.parse(await (await request(ownerHeaders, `/${channel.id}/members`)).json()).items).toHaveLength(2);
  });
  test("directory discovery rechecks nested group membership and join permission", async () => {
    const owner = await user(),
      reader = await user(),
      outsider = await user();
    const child = await group([reader]),
      parent = await group([]);
    await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parent}::uuid, ${child}::uuid)`;
    const chat = await fixture(owner);
    const ownerHeaders = await cookie(owner),
      readerHeaders = await cookie(reader);
    const entries = [{ principal: { type: "group", groupId: parent }, permission: "read" }];
    expect((await request(ownerHeaders, `/${chat.shortId}/discovery`, "PUT", { name: "Design", entries })).status).toBe(400);
    expect(
      (await request(ownerHeaders, `/${chat.shortId}/discovery`, "PUT", { name: "Design", purpose: "Design decisions", entries })).status,
    ).toBe(200);
    expect(ConversationSchema.parse(await (await request(ownerHeaders, `/${chat.shortId}`)).json())).toMatchObject({
      channel: true,
    });
    const stable = async () =>
      sql`SELECT c.rev, a.id AS access_id FROM chat.conversations c JOIN chat.conversation_access ca ON ca.conversation_id = c.id JOIN auth.access a ON a.id = ca.access_id WHERE c.id = ${chat.id}::uuid ORDER BY a.id`;
    const unchanged = await stable();
    expect(
      (await request(ownerHeaders, `/${chat.shortId}/discovery`, "PUT", { name: " Design ", purpose: " Design decisions ", entries }))
        .status,
    ).toBe(200);
    expect(await stable()).toEqual(unchanged);
    expect((await request(await cookie(outsider), `/${chat.shortId}`)).status).toBe(404);
    const timeline = () => sql`SELECT seq, system_code FROM chat.messages WHERE conversation_id = ${chat.id}::uuid ORDER BY seq`;
    const beforeJoin = await timeline();
    expect((await request(readerHeaders, `/${chat.shortId}/join`, "POST")).status).toBe(200);
    expect(await timeline()).toEqual(beforeJoin);
    expect(ConversationSchema.parse(await (await request(readerHeaders, `/${chat.shortId}`)).json()).permission).toBe("read");
    expect((await request(readerHeaders, `/${chat.shortId}/messages`, "POST", { clientId: "read-member", body: "No" })).status).toBe(403);
    expect((await request(readerHeaders, `/${chat.shortId}/leave`, "POST", {})).status).toBe(200);
    expect(await timeline()).toEqual(beforeJoin);
    expect(ConversationSchema.parse(await (await request(ownerHeaders, `/${chat.shortId}`)).json()).memberCount).toBe(1);
    expect((await request(readerHeaders, `/${chat.shortId}`)).status).toBe(200);
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${reader}::uuid AND group_id = ${child}::uuid`;
    expect((await request(readerHeaders, `/${chat.shortId}`)).status).toBe(404);
    expect(ConversationPageSchema.parse(await (await discoveryRequest(readerHeaders, "?q=Design")).json()).items).toEqual([]);
  });
  test("service accounts are added, send, appear in members, take management and leave; discovery is for people", async () => {
    const owner = await user();
    const ownerHeaders = await cookie(owner);
    const agent = await credential("agent", null, ["openid", "read", "write", "admin"]);
    const channel = await create(ownerHeaders, [], {
      name: "Automation",
      purpose: "Coordinate automated work",
      discovery: [{ principal: { type: "authenticated" }, permission: "write" }],
    });
    // All signed-in people are people: the agent neither finds nor joins the channel until a manager adds it.
    expect((await request(agent.headers, `/${channel.id}/messages`, "POST", { clientId: "agent-before", body: "No" })).status).toBe(404);
    expect((await request(agent.headers, `/${channel.id}/join`, "POST")).status).toBe(404);
    expect(
      (
        await request(ownerHeaders, `/${channel.id}/members`, "POST", {
          members: [{ type: "service_account", serviceAccountId: agent.id }],
        })
      ).status,
    ).toBe(200);
    expect((await request(agent.headers, `/${channel.id}/messages`, "POST", { clientId: "agent-after", body: "Agent here" })).status).toBe(
      201,
    );
    const answer = await (await request(agent.headers, `/${channel.id}/members`)).json();
    // Before the schema reads it, because the schema drops a field that it does not know.
    expect(JSON.stringify(answer)).not.toContain("serviceAccountKind");
    const members = MemberPageSchema.parse(answer);
    const self = members.items.find((row) => row.principal.type === "service_account" && row.principal.serviceAccountId === agent.id)!;
    expect(self.serviceAccountOwner).toBe("organization");
    expect(members.self?.accessId).toBe(self.accessId);
    expect((await request(ownerHeaders, `/${channel.id}/members/${self.accessId}`, "PATCH", { permission: "admin" })).status).toBe(200);
    expect((await request(ownerHeaders, `/${channel.id}/leave`, "POST", {})).status).toBe(200);
    // The active agent is the sole manager; removing its own admin grant is refused.
    expect((await request(agent.headers, `/${channel.id}/members/${self.accessId}`, "PATCH", { permission: "read" })).status).toBe(409);
    expect((await request(ownerHeaders, `/${channel.id}/join`, "POST")).status).toBe(200);
    const back = MemberPageSchema.parse(await (await request(agent.headers, `/${channel.id}/members`)).json());
    const successor = back.items.find((row) => row.principal.type === "user" && row.principal.userId === owner)!;
    expect((await request(agent.headers, `/${channel.id}/leave`, "POST", { successor: successor.accessId })).status).toBe(200);
    const history = MessagePageSchema.parse(await (await request(ownerHeaders, `/${channel.id}/messages`)).json());
    expect(history.items.at(-1)?.system).toMatchObject({ code: "permission_changed", params: { permission: "admin" } });
    expect((await request(agent.headers, `/${channel.id}/join`, "POST")).status).toBe(404);
  });
  test("deleted service accounts retain messages and their name", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    const account = await credential("standalone", null, ["openid", "read", "write"]);
    const chat = await create(headers, [], { members: [{ type: "service_account", serviceAccountId: account.id }] });
    expect((await request(account.headers, `/${chat.id}/messages`, "POST", { clientId: "service-history", body: "Retained" })).status).toBe(
      201,
    );
    const [{ name }] = await sql<[{ name: string }]>`SELECT name FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
    await sql`DELETE FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
    expect(ConversationSchema.parse(await (await request(headers, `/${chat.id}`)).json())).toMatchObject({
      title: name,
      lastMessage: { author: { name } },
    });
    const history = MessagePageSchema.parse(await (await request(headers, `/${chat.id}/messages`)).json());
    expect(history.items.find((row) => row.body === "Retained")?.author.name).toBe(name);
  });
  test("a 5000-member channel resolves permission with the SQL principal condition", async () => {
    const owner = await user(),
      outside = await user();
    const chat = await fixture(owner);
    // The person whose permission is resolved shares the channel with 4,998 agents; every member is its own principal.
    const member = await user();
    const ids = await bulkAgents(4998);
    await sql`WITH grants AS (
        INSERT INTO auth.access (user_id, service_account_id, permission)
        SELECT ${member}::uuid, NULL::uuid, 'write'::auth.permission_level UNION ALL
        SELECT NULL::uuid, id, 'write' FROM auth.service_accounts WHERE id = ANY(${toPgUuidArray(ids)}::uuid[])
        RETURNING id)
      INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id) SELECT ${chat.id}::uuid, id, 'member', 'user', ${owner}::uuid FROM grants`;
    await sql`UPDATE chat.conversations SET name = 'Large channel', member_count = 5000 WHERE id = ${chat.id}::uuid`;
    const discovery = await createAccess({ principal: { type: "authenticated" }, permission: "read" });
    if (!discovery.ok) throw new Error(discovery.error.message);
    await sql`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id) VALUES (${chat.id}::uuid, ${discovery.data.id}::uuid, 'discoverable', 'user', ${owner}::uuid)`;
    // Bulk-loading outruns auto-analyze on a fresh CI database. Measure with current statistics,
    // including the member-count query in the join transaction.
    await sql`ANALYZE auth.users, auth.groups, auth.user_groups_v2, auth.group_groups_v2, auth.service_accounts, auth.access, chat.conversations, chat.conversation_access`;
    const allowed = await authorizedConversation({
      ...userContext(member),
      authority: { ...userContext(member), credentialKind: "session", scopes: [] },
      conversationId: chat.shortId,
      required: "write",
    });
    expect(allowed.ok && allowed.data.member_count).toBe(5000);
    const denied = await authorizedConversation({
      ...userContext(outside),
      authority: { ...userContext(outside), credentialKind: "session", scopes: [] },
      conversationId: chat.shortId,
      required: "write",
    });
    expect(!denied.ok && denied.error.status).toBe(403);
    // Decorate the canonical resolver executor to explain the exact admission statement,
    // retaining its original parameters and all three facets.
    type PlanNode = {
      "Node Type": string;
      "Relation Name"?: string;
      "Actual Rows": number;
      "Actual Loops": number;
      Filter?: string;
      "Index Cond"?: string;
      "Sort Key"?: string[];
      Plans?: PlanNode[];
    };
    const plans: PlanNode[] = [];
    const resolve = cloudServer.getEffectivePermissions;
    const explain = spyOn(cloudServer, "getEffectivePermissions").mockImplementation((params, db = sql) =>
      resolve(
        params,
        new Proxy(db, {
          apply(target, _receiver, args: unknown[]) {
            if (!Array.isArray(args[0])) throw new Error("Expected SQL template");
            const strings = args[0].map((piece: unknown) => {
              if (typeof piece !== "string") throw new Error("Expected SQL text");
              return piece;
            });
            const template = Object.defineProperty(Object.assign(strings, { raw: [...strings] }), "raw", { enumerable: false });
            if (!strings[0]?.includes("SELECT s.position")) return target(template, ...args.slice(1));
            return target<{ "QUERY PLAN": { Plan: PlanNode }[] }[]>`
            EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${target(template, ...args.slice(1))}`.then((rows) => {
              const plan = rows[0]?.["QUERY PLAN"][0]?.Plan;
              if (!plan) throw new Error("Missing admission plan");
              plans.push(plan);
              return target(template, ...args.slice(1));
            });
          },
        }),
      ),
    );
    try {
      expect(
        (
          await resolveConversation({
            ...userContext(member),
            authority: { ...userContext(member), credentialKind: "session", scopes: [] },
            conversationId: chat.shortId,
          })
        ).ok,
      ).toBe(true);
    } finally {
      explain.mockRestore();
    }
    expect(plans).toHaveLength(1);
    const root = plans[0]!;
    const nodes = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(nodes)];
    const executed = nodes(root);
    expect(root["Actual Rows"]).toBe(2);
    expect(root["Actual Loops"]).toBe(1);
    // Each facet returns one permission rather than materializing its members in JavaScript.
    expect(executed.some((node) => node["Node Type"] === "Limit" && node["Actual Rows"] <= 1)).toBe(true);
    expect(executed.some((node) => node["Relation Name"] === "conversation_access")).toBe(true);
    const principalFilters = executed
      .filter((node) => node["Relation Name"] === "access")
      .map((node) => `${node.Filter ?? ""} ${node["Index Cond"] ?? ""}`)
      .join(" ");
    expect(principalFilters).toContain(member);
    expect(principalFilters).toContain("user_id");
    expect(executed.some((node) => node["Sort Key"]?.some((key) => key.includes("permission")))).toBe(true);
    const full = await request(await cookie(outside), `/${chat.shortId}/join`, "POST");
    expect(full.status).toBe(400);
    expect((await full.json()).message).toContain("5,000");
  });
  test("disabling authenticated discovery removes nonmembers from reads, browse and live while keeping members", async () => {
    const owner = await user(),
      joined = await user(),
      outside = await user("guest");
    const ownerHeaders = await cookie(owner),
      joinedHeaders = await cookie(joined),
      outsideHeaders = await cookie(outside);
    const channel = await create(ownerHeaders, [], {
      name: "Operations",
      purpose: "Daily coordination",
      discovery: [{ principal: { type: "authenticated" }, permission: "write" }],
    });
    expect((await request(outsideHeaders, `/${channel.id}`)).status).toBe(200);
    expect((await request(joinedHeaders, `/${channel.id}/join`, "POST")).status).toBe(200);
    const view = { ...userContext(outside), id: "guest-viewer", scopes: [] };
    expect(await chatLiveChannels.conversation.authorize(`c:${channel.id}`, [view])).toEqual(new Set([view.id]));
    const setting = spyOn(chatApp.settings, "get").mockResolvedValue(false);
    try {
      expect((await request(outsideHeaders, `/${channel.id}`)).status).toBe(404);
      expect((await request(joinedHeaders, `/${channel.id}`)).status).toBe(200);
      expect(ConversationPageSchema.parse(await (await discoveryRequest(outsideHeaders, "?q=Operations")).json()).items).toEqual([]);
      expect(await chatLiveChannels.conversation.authorize(`c:${channel.id}`, [view])).toEqual(new Set());
      expect((await request(ownerHeaders, `/${channel.id}/discovery`, "PUT", { entries: [] })).status).toBe(200);
    } finally {
      setting.mockRestore();
    }
  });
  test("browse searches literally and pages only the viewer's audience, including subscriptions", async () => {
    const owner = await user(),
      reader = await user(),
      outside = await user();
    const headers = await cookie(owner),
      readerHeaders = await cookie(reader);
    const audience = await group([reader]);
    const privateAudience = await group([outside]);
    // Bulk fixtures exercise the public page size without consuming the create rate budget.
    const ids: string[] = [];
    for (let i = 0; i < 53; i++) {
      const chat = await fixture(owner);
      ids.push(chat.shortId);
      await sql`UPDATE chat.conversations SET name = ${`Paging ${String(i).padStart(2, "0")}`}, purpose = 'Search 100%_literal' WHERE id = ${chat.id}::uuid`;
      const access = await createAccess({ principal: { type: "group", groupId: audience }, permission: "read" });
      if (!access.ok) throw new Error(access.error.message);
      trackedAccessIds.push(access.data.id);
      await sql`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
        VALUES (${chat.id}::uuid, ${access.data.id}::uuid, 'discoverable', 'user', ${owner}::uuid)`;
    }
    await create(headers, [], {
      name: "Paging hidden",
      purpose: "Search 100%_literal",
      discovery: [{ principal: { type: "group", groupId: privateAudience }, permission: "read" }],
    });
    expect((await request(readerHeaders, `/${ids[0]}/join`, "POST")).status).toBe(200);
    const first = ConversationPageSchema.parse(await (await discoveryRequest(readerHeaders, "?q=100%25_literal")).json());
    expect(first.items).toHaveLength(50);
    expect(first.items[0]).toMatchObject({ id: ids[0], channel: true, member: true, permission: "read" });
    expect(first.items.slice(1).every((row) => !row.member)).toBeTrue();
    const second = ConversationPageSchema.parse(
      await (await discoveryRequest(readerHeaders, `?q=100%25_literal&cursor=${encodeURIComponent(first.nextCursor!)}`)).json(),
    );
    expect(second.items).toHaveLength(3);
    expect(second.nextCursor).toBeNull();
    expect([...first.items, ...second.items].map((row) => row.id)).toEqual(ids);
    expect(ConversationPageSchema.parse(await (await discoveryRequest(readerHeaders, "?q=missing")).json()).items).toEqual([]);
  });

  test("guest discovery excludes groups for reads, browse, join, preview and live", async () => {
    const owner = await user(),
      guest = await user("guest"),
      reader = await user();
    const headers = await cookie(owner),
      guestHeaders = await cookie(guest);
    const groupId = await group([guest, reader]);
    const entries = [{ principal: { type: "group", groupId }, permission: "write" }];
    const channel = await create(headers, [], { name: "Group discovery", purpose: "Team updates", discovery: entries });
    expect((await request(guestHeaders, `/${channel.id}`)).status).toBe(404);
    expect((await request(guestHeaders, `/${channel.id}/join`, "POST")).status).toBe(404);
    expect(ConversationPageSchema.parse(await (await discoveryRequest(guestHeaders, "?q=Group discovery")).json()).items).toEqual([]);
    expect((await discoveryRequest(guestHeaders, "/preview", "POST", entries)).status).toBe(400);
    expect((await request(guestHeaders, "", "POST", { name: "Guest channel", purpose: "Updates", discovery: entries })).status).toBe(400);
    const viewer = { ...userContext(guest), id: "guest", scopes: [] };
    expect(await chatLiveChannels.conversation.authorize(`c:${channel.id}`, [viewer])).toEqual(new Set());
    const preview = DiscoveryPreviewSchema.parse(await (await discoveryRequest(headers, "/preview", "POST", entries)).json());
    expect(preview.audienceCount).toBe(1);
    const publicEntries = [{ principal: { type: "authenticated" }, permission: "read" }];
    expect((await request(headers, `/${channel.id}/discovery`, "PUT", { entries: publicEntries })).status).toBe(200);
    expect((await request(guestHeaders, `/${channel.id}/join`, "POST")).status).toBe(200);
    const history = MessagePageSchema.parse(await (await request(headers, `/${channel.id}/messages`)).json());
    expect(history.items.some((row) => row.system?.code === "discovery_changed")).toBeTrue();
  });

  test("audience removal refuses joins, and channel subscriptions update reads, list and live hints", async () => {
    const owner = await user(),
      reader = await user(),
      outside = await user();
    const headers = await cookie(owner),
      readerHeaders = await cookie(reader),
      outsideHeaders = await cookie(outside);
    const groupId = await group([reader]);
    const entries = [{ principal: { type: "group", groupId }, permission: "read" }];
    const channel = await create(headers, [], { name: "Read channel", purpose: "Read updates", discovery: entries });
    expect((await request(outsideHeaders, `/${channel.id}/join`, "POST")).status).toBe(404);
    expect((await request(readerHeaders, `/${channel.id}/join`, "POST")).status).toBe(200);
    const sent = MessageViewSchema.parse(
      await (await request(headers, `/${channel.id}/messages`, "POST", { clientId: "channel-unread", body: "Update" })).json(),
    );
    expect(ConversationSchema.parse(await (await request(readerHeaders, `/${channel.id}`)).json()).unread).toBe(1);
    expect((await request(readerHeaders, `/${channel.id}/read`, "POST", { seq: sent.seq })).status).toBe(200);
    expect(ConversationSchema.parse(await (await request(readerHeaders, `/${channel.id}`)).json()).unread).toBe(0);
    const viewer = { ...userContext(reader), id: "reader", scopes: [] };
    expect(await chatLiveChannels.list.keys({}, viewer)).toContain(`l:${channel.id}`);
    // Access hints ({ a: true }) carry no data; the membership and summary events follow them.
    const hints = await sql<
      { ordering_key: string; payload: { a?: true; d?: { type: string } } }[]
    >`SELECT ordering_key, payload FROM events.outbox WHERE app_id = 'chat'
      AND ordering_key IN (${"c:" + channel.id}, ${"l:" + channel.id}, ${"p:" + reader}) ORDER BY seq`;
    for (const key of [`c:${channel.id}`, `l:${channel.id}`, `p:${reader}`])
      expect(hints.some((row) => row.ordering_key === key && row.payload.d?.type === "membership")).toBeTrue();
    expect(hints.some((row) => row.ordering_key === `l:${channel.id}` && row.payload.d?.type === "summary")).toBeTrue();
    expect((await request(readerHeaders, `/${channel.id}/leave`, "POST", {})).status).toBe(200);
    expect(ConversationPageSchema.parse(await (await request(readerHeaders)).json()).items).toEqual([]);
    expect(await chatLiveChannels.list.keys({}, viewer)).not.toContain(`l:${channel.id}`);
    expect(ConversationPageSchema.parse(await (await discoveryRequest(readerHeaders, "?q=Read channel")).json()).items).toHaveLength(1);
    expect((await request(headers, `/${channel.id}/discovery`, "PUT", { entries: [] })).status).toBe(200);
    expect((await request(readerHeaders, `/${channel.id}/join`, "POST")).status).toBe(404);
  });

  test("channels reject existing threads and operator-disabled authenticated discovery", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    const chat = await create(headers, [], { name: "Threaded", purpose: "Discussion" });
    expect((await request(headers, `/${chat.id}/threads`, "POST", { name: "Topic" })).status).toBe(201);
    const entries = [{ principal: { type: "authenticated" }, permission: "read" }];
    const conversion = await request(headers, `/${chat.id}/discovery`, "PUT", { entries });
    expect(conversion.status).toBe(409);
    expect((await conversion.json()).code).toBe("THREADS_UNAVAILABLE");
    const setting = spyOn(chatApp.settings, "get").mockResolvedValue(false);
    try {
      expect((await request(headers, "", "POST", { name: "Disabled", purpose: "Updates", discovery: entries })).status).toBe(400);
      expect((await discoveryRequest(headers, "/preview", "POST", entries)).status).toBe(400);
      expect(await (await discoveryRequest(headers, "/options")).json()).toEqual({ allowAuthenticated: false });
    } finally {
      setting.mockRestore();
    }
  });
  test("service-account memberships keep scope caps, and an account of a chat reads another one only as its member", async () => {
    const owner = await user();
    const headers = await cookie(owner);
    const service = await credential("standalone", null, ["openid", "read", "write", "admin"]);
    const channel = await create(headers, [], {
      name: "Scoped account",
      purpose: "Account updates",
      members: [{ type: "service_account", serviceAccountId: service.id }],
      discovery: [{ principal: { type: "authenticated" }, permission: "read" }],
    });
    const members = MemberPageSchema.parse(await (await request(headers, `/${channel.id}/members`)).json());
    const entry = members.items.find((member) => member.principal.type === "service_account")!;
    expect((await request(headers, `/${channel.id}/members/${entry.accessId}`, "PATCH", { permission: "admin" })).status).toBe(200);
    for (const scope of ["read", "write", "admin"] as const) {
      const result = await serviceAccountCredentials.createApiToken({
        serviceAccountId: service.id,
        name: scope,
        scopes: ["openid", scope],
      });
      if (!result.ok) throw new Error(result.error.message);
      const scoped = { authorization: `Bearer ${result.data.token}` };
      expect(ConversationSchema.parse(await (await request(scoped, `/${channel.id}`)).json()).permission).toBe(scope);
      expect((await request(scoped, `/${channel.id}/messages`, "POST", { clientId: scope, body: "Scoped message" })).status).toBe(
        scope === "read" ? 403 : 201,
      );
      expect((await request(scoped, `/${channel.id}/discovery`)).status).toBe(scope === "admin" ? 200 : 403);
    }
    const [bound] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES ('Bound member', 'resource_bound', 'chat', 'conversation', ${channel.id}) RETURNING id`;
    trackedAccounts.push(bound!.id);
    expect(
      (await request(headers, `/${channel.id}/members`, "POST", { members: [{ type: "service_account", serviceAccountId: bound!.id }] }))
        .status,
    ).toBe(200);
    const token = await serviceAccountCredentials.createApiToken({
      serviceAccountId: bound!.id,
      name: "bound",
      scopes: ["openid", "read", "admin"],
    });
    if (!token.ok) throw new Error(token.error.message);
    const boundHeaders = { authorization: `Bearer ${token.data.token}` };
    const other = await create(headers, [], {
      name: "Other scoped channel",
      purpose: "Other updates",
      discovery: [{ principal: { type: "authenticated" }, permission: "read" }],
    });
    // All signed-in people are people: a bound account discovers no channel through that audience.
    expect(ConversationPageSchema.parse(await (await discoveryRequest(boundHeaders, "")).json()).items.map((row) => row.id)).toEqual([]);
    expect(ConversationPageSchema.parse(await (await request(boundHeaders)).json()).items.map((row) => row.id)).toEqual([channel.id]);
    for (const path of [`/${other.id}`, `/${other.id}/discovery`]) expect((await request(boundHeaders, path)).status).toBe(404);
    expect((await request(boundHeaders, `/${other.id}/join`, "POST")).status).toBe(404);
    expect(
      (await request(headers, `/${other.id}/members`, "POST", { members: [{ type: "service_account", serviceAccountId: bound!.id }] }))
        .status,
    ).toBe(200);
    expect((await request(boundHeaders, `/${other.id}`)).status).toBe(200);
    const elsewhere = MemberPageSchema.parse(await (await request(headers, `/${other.id}/members`)).json());
    const place = elsewhere.items.find((member) => member.principal.type === "service_account")!;
    // Only at its own chat it can manage.
    expect((await request(headers, `/${other.id}/members/${place.accessId}`, "PATCH", { permission: "admin" })).status).toBe(403);
  });
});
