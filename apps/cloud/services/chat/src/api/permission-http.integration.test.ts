import { beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { createAccess } from "@k2b/cloud/server";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { capabilityHttp } from "../../../../../../scripts/fixtures/capability-http";
import { personalApiKeys } from "../../../../../../scripts/fixtures/personal-api-keys";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { initializeTestPlatform, suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { chatCapabilities } from "../capabilities";
import { ConversationSchema, CreateOutcomeSchema, MessageViewSchema } from "../service/contracts";
import { mockDiscussionCatalog } from "../service/discussions.test-fixture";
import { notificationOutbox } from "../service/notification-delivery";
import * as resources from "../service/resource-access";
import chatApi from ".";
import { messageFixtures } from "./messages.test-fixture";

const suite = suiteFor("database", "nats", "valkey");
suite("conversation HTTP admission parity", () => {
  beforeAll(() => initializeTestPlatform("chat"));
  useRegisteredTestApp("chat");
  const f = messageFixtures();

  test("sessions and full personal keys retain access while read-only credentials stay capped at every entry", async () => {
    const owner = await f.person();
    const chat = await f.fixture(owner);
    const sessionToken = owner.headers.cookie?.replace("session_token=", "");
    if (!sessionToken) throw new Error("Missing fixture session");
    const keys = await personalApiKeys(owner.id, sessionToken);
    const http = capabilityHttp("chat", chatCapabilities);
    for (const [tier, headers] of [
      ["session", owner.headers],
      ["full", keys.full],
      ["read", keys.read],
      ["write", keys.write],
    ] as const) {
      expect((await f.request(headers, `/${chat.shortId}`)).status).toBe(200);
      const posted = await f.request(headers, `/${chat.shortId}/messages`, "POST", { clientId: tier, body: tier });
      expect(posted.status).toBe(tier === "read" ? 403 : 201);
      const conversation = await http.request("/api/capabilities/v1/queries/chat/conversation.read", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ input: { id: chat.shortId } }),
      });
      expect(conversation.status).toBe(200);
      for (const [action, input] of [
        ["notifications.set", { notifications: { level: "all" } }],
        ["thread.follow", { thread: "Absent", following: true }],
      ] as const) {
        const state = () => sql`SELECT
          (SELECT count(*)::int FROM events.outbox WHERE app_id = 'chat') AS outbox,
          (SELECT jsonb_agg(p) FROM chat.participants p WHERE conversation_id = ${chat.id}::uuid) AS participants,
          (SELECT count(*)::int FROM chat.thread_follows) AS follows,
          (SELECT count(*)::int FROM audit.events WHERE outcome = 'allowed' AND action LIKE 'chat.%') AS audits`;
        const before = await state();
        const response = await http.request(`/api/capabilities/v1/actions/chat/${action}`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ target: { type: "chat.conversation", id: chat.shortId }, input }),
        });
        if (tier === "read") {
          expect(response.status).toBe(403);
          expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
          expect(await state()).toEqual(before);
        } else if (action === "notifications.set") {
          expect({ status: response.status, body: response.ok ? "" : await response.text() }).toEqual({ status: 200, body: "" });
          const [participant] = await sql<{ notify: string }[]>`SELECT notify FROM chat.participants
            WHERE conversation_id = ${chat.id}::uuid AND principal_id = ${owner.id}::uuid`;
          expect(participant?.notify).toBe("all");
        }
      }
    }
  });

  test("a forwarded session can follow an accessible system thread", async () => {
    const owner = await f.person();
    const chat = await f.fixture(owner);
    const thread = testShortId();
    await sql`UPDATE chat.conversations SET kind = 'system', resource_type = 'spaces.space', resource_id = ${chat.shortId} WHERE id = ${chat.id}::uuid`;
    await sql`INSERT INTO chat.threads (short_id, conversation_id, name, created_by_type, created_by_id, resource_type, resource_id)
      VALUES (${thread}, ${chat.id}::uuid, 'Item', 'user', ${owner.id}::uuid, 'spaces.item', ${thread})`;
    const reader = spyOn(resources, "readResource").mockResolvedValue({
      title: "Item",
      typeTitle: "Item",
      icon: "folder",
      permission: "read",
      container: { ref: { type: "spaces.space", id: chat.shortId }, title: "Place" },
    });
    try {
      const http = capabilityHttp("chat", chatCapabilities);
      for (const following of [true, false]) {
        const response = await http.request("/api/capabilities/v1/actions/chat/thread.follow", {
          method: "POST",
          headers: { ...owner.headers, "content-type": "application/json" },
          body: JSON.stringify({ target: { type: "chat.conversation", id: chat.shortId }, input: { thread, following } }),
        });
        expect(response.status).toBe(200);
        expect(
          await sql`SELECT 1 FROM chat.thread_follows f JOIN chat.threads t ON t.id = f.thread_id
          WHERE t.short_id = ${thread} AND f.principal_id = ${owner.id}::uuid`,
        ).toHaveLength(following ? 1 : 0);
      }
    } finally {
      reader.mockRestore();
    }
  });

  test("delegated app-specific scopes alone do not grant conversation access", async () => {
    for (const scope of ["chat:write", "chat:admin"]) {
      const owner = await f.person();
      const chat = await f.fixture(owner);
      const headers = await f.credential(owner, [scope]);
      const path = `/${chat.shortId}`;
      expect((await f.request(headers, path)).status).toBe(404);
      const message = { clientId: "scoped-message", body: "Hello" };
      expect((await f.request(headers, `${path}/messages`, "POST", message)).status).toBe(404);
      expect(await sql`SELECT id FROM chat.messages WHERE conversation_id=${chat.id}::uuid`).toHaveLength(0);
      expect((await f.request(owner.headers, `${path}/messages`, "POST", message)).status).toBe(201);
    }
  });

  test("direct and read credentials keep the exact visibility and mutation tiers", async () => {
    const owner = await f.person();
    for (const permission of ["none", "read", "write", "admin"] as const) {
      const person = await f.person();
      const chat = await f.fixture(owner, permission === "none" ? [] : [{ person, permission }]);
      for (const credential of ["session", "read"] as const) {
        const headers = credential === "read" ? await f.credential(person) : person.headers;
        const response = await f.request(headers, `/${chat.shortId}`);
        expect(response.status).toBe(permission === "none" ? 404 : 200);
        if (response.ok && permission !== "none") {
          const view = ConversationSchema.parse(await response.json());
          expect(view.id).toBe(chat.shortId);
          expect(view.permission).toBe(credential === "read" ? "read" : permission);
        }
        const posted = await f.request(headers, `/${chat.shortId}/messages`, "POST", {
          clientId: `${permission}-${credential}`,
          body: "Hello",
        });
        const expected = credential === "read" ? 403 : permission === "none" ? 404 : permission === "read" ? 403 : 201;
        expect(posted.status).toBe(expected);
        if (posted.ok) expect(MessageViewSchema.parse(await posted.json()).conversationId).toBe(chat.shortId);
        const renamed = await f.request(headers, `/${chat.shortId}`, "PATCH", { name: `Renamed ${credential}` });
        expect(renamed.status).toBe(credential === "read" ? 403 : permission === "none" ? 404 : permission === "read" ? 403 : 200);
      }
    }
  });

  test("conversation creation requires a write credential before making changes", async () => {
    const owner = await f.person();
    const input = { name: "Scope creation", allowDuplicate: true };
    const state = () => sql`SELECT
      (SELECT count(*)::int FROM chat.conversations) AS conversations,
      (SELECT count(*)::int FROM auth.access) AS grants,
      (SELECT count(*)::int FROM events.outbox WHERE app_id = 'chat') AS outbox,
      (SELECT count(*)::int FROM audit.events WHERE outcome = 'allowed' AND action LIKE 'chat.%') AS audits`;
    for (const person of [owner, undefined]) {
      const headers = await f.credential(person);
      const before = await state();
      const response = await f.request(headers, "", "POST", input);
      expect(response.status).toBe(403);
      expect(await state()).toEqual(before);
    }
    const writer = await f.person();
    for (const headers of [await f.credential(writer, ["openid", "read", "write"]), owner.headers]) {
      const response = await f.request(headers, "", "POST", input);
      expect(response.status).toBe(201);
      const result = CreateOutcomeSchema.parse(await response.json());
      if (result.outcome !== "created") throw new Error("Expected a new conversation");
      f.trackChat(result.conversation.id);
    }
  });

  test("account and read-authorized mutations reject Read credentials before domain queries", async () => {
    const owner = await f.person();
    const headers = await f.credential(owner);
    const meter = await meterSql();
    try {
      for (const [method, path] of [
        ["PUT", "/preferences"],
        ["PUT", "/conversations/Absent/personal"],
        ["POST", "/system-chats/spaces.space/Absent/open"],
        ["POST", "/system-chats/for-resource"],
        ["POST", "/conversations"],
        ["POST", "/conversations/Absent/join"],
        ["POST", "/conversations/read-all"],
        ["POST", "/conversations/Absent/read"],
        ["POST", "/conversations/Absent/unread"],
        ["POST", "/conversations/Absent/leave"],
        ["DELETE", "/conversations/Absent/attachments/Absent"],
        ["PUT", "/conversations/Absent/messages/Absent/reactions/👍"],
        ["DELETE", "/conversations/Absent/messages/Absent/reactions/👍"],
      ] as const) {
        const statements = await meter.during(async () => {
          const response = await chatApi.request(path, { method, headers });
          expect(response.status, `${method} ${path}`).toBe(403);
        });
        expect(statements.filter((statement) => /\bchat\./.test(statement))).toEqual([]);
      }
    } finally {
      await meter.close();
    }
  });

  for (const operation of ["message", "rename"] as const) {
    test(`delegated Read credentials deny ${operation} without effects while sessions retain writes`, async () => {
      const owner = await f.person();
      for (const permission of ["write", "admin"] as const) {
        const viewer = await f.person();
        const chat = await f.fixture(owner, [{ person: viewer, permission }]);
        const headers = await f.credential(viewer);
        expect((await f.request(headers, `/${chat.shortId}`)).status).toBe(200);
        const state = () => sql`SELECT name,
          (SELECT count(*)::int FROM chat.messages WHERE conversation_id = ${chat.id}::uuid) AS messages,
          (SELECT count(*)::int FROM events.outbox WHERE app_id = 'chat') AS outbox,
          (SELECT count(*)::int FROM audit.events WHERE target_id = ${chat.shortId} AND outcome = 'allowed') AS audits
          FROM chat.conversations WHERE id = ${chat.id}::uuid`;
        const before = await state();
        const path = `/${chat.shortId}${operation === "message" ? "/messages" : ""}`;
        const method = operation === "message" ? "POST" : "PATCH";
        const input =
          operation === "message" ? { clientId: "delegated-denied", body: "Denied message" } : { name: "Distinct delegated rename" };
        expect((await f.request(headers, path, method, input)).status).toBe(403);
        expect(await state()).toEqual(before);
        const control = await f.request(viewer.headers, path, method, input);
        expect(control.status).toBe(operation === "message" ? 201 : 200);
        expect(await state()).not.toEqual(before);
        const read = await f.request(headers, `/${chat.shortId}`);
        expect(read.status).toBe(200);
        expect(ConversationSchema.parse(await read.json()).permission).toBe("read");
      }
    });
  }

  test("system owners decide visibility and write access even with a local manager grant", async () => {
    const owner = await f.person();
    const reader = spyOn(resources, "readResource");
    const catalog = mockDiscussionCatalog([]);
    try {
      for (const permission of ["none", "read", "write", "admin"] as const) {
        const chat = await f.fixture(owner);
        await sql`UPDATE chat.conversations SET kind = 'system', resource_type = 'spaces.space', resource_id = ${chat.shortId} WHERE id = ${chat.id}::uuid`;
        reader.mockResolvedValue(permission === "none" ? null : { title: "Place", typeTitle: "Space", icon: "folder", permission });
        const response = await f.request(owner.headers, `/${chat.shortId}`);
        expect(response.status).toBe(permission === "none" ? 404 : 200);
        if (response.ok && permission !== "none") {
          const view = ConversationSchema.parse(await response.json());
          expect(view.id).toBe(chat.shortId);
          expect(view.permission).toBe(permission);
          expect(view.title).toBe("Place");
        }
        const posted = await f.request(owner.headers, `/${chat.shortId}/messages`, "POST", {
          clientId: permission,
          body: "Hello from a system discussion",
        });
        expect(posted.status).toBe(permission === "none" ? 404 : permission === "read" ? 403 : 201);
        if (posted.ok) expect(MessageViewSchema.parse(await posted.json()).conversationId).toBe(chat.shortId);
      }
    } finally {
      reader.mockRestore();
      catalog.mockRestore();
    }
  });

  test("system joins require local membership or discovery independently of provider access", async () => {
    const owner = await f.person();
    const viewer = await f.person();
    const chat = await f.fixture(owner);
    await sql`UPDATE chat.conversations SET kind = 'system', resource_type = 'spaces.space', resource_id = ${chat.shortId} WHERE id = ${chat.id}::uuid`;
    const reader = spyOn(resources, "readResource").mockResolvedValue({
      title: "Place",
      typeTitle: "Space",
      icon: "folder",
      permission: "read",
    });
    const catalog = mockDiscussionCatalog([]);
    try {
      expect((await f.request(viewer.headers, `/${chat.shortId}`)).status).toBe(200);
      expect((await f.request(viewer.headers, `/${chat.shortId}/join`, "POST")).status).toBe(403);
      const joined = await f.request(owner.headers, `/${chat.shortId}/join`, "POST");
      expect(joined.status).toBe(200);
      expect(ConversationSchema.parse(await joined.json()).permission).toBe("read");
      const [participant] =
        await sql`SELECT 1 FROM chat.participants WHERE conversation_id = ${chat.id}::uuid AND principal_id = ${viewer.id}::uuid`;
      expect(participant).toBeUndefined();
    } finally {
      reader.mockRestore();
      catalog.mockRestore();
    }
  });

  test("system joins return the provider tier independently of the discovery tier", async () => {
    const owner = await f.person();
    const reader = spyOn(resources, "readResource");
    const catalog = mockDiscussionCatalog([]);
    try {
      for (const provider of ["read", "write", "admin"] as const) {
        for (const discovery of ["read", "write"] as const) {
          const viewer = await f.person();
          const chat = await f.fixture(owner);
          await sql`UPDATE chat.conversations SET kind = 'system', resource_type = 'spaces.space', resource_id = ${chat.shortId} WHERE id = ${chat.id}::uuid`;
          const grant = await createAccess({ principal: { type: "user", userId: viewer.id }, permission: discovery });
          if (!grant.ok) throw new Error(grant.error.message);
          await sql`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
            VALUES (${chat.id}::uuid, ${grant.data.id}::uuid, 'discoverable', 'user', ${owner.id}::uuid)`;
          reader.mockResolvedValue({ title: "Place", typeTitle: "Space", icon: "folder", permission: provider });
          const joined = await f.request(viewer.headers, `/${chat.shortId}/join`, "POST");
          expect(joined.status, `${provider}/${discovery}`).toBe(200);
          expect(ConversationSchema.parse(await joined.json()).permission).toBe(provider);
          const current = await f.request(viewer.headers, `/${chat.shortId}`);
          expect(current.status).toBe(200);
          expect(ConversationSchema.parse(await current.json()).permission).toBe(provider);
          const [membership] = await sql<{ permission: string }[]>`SELECT a.permission FROM chat.conversation_access ca
            JOIN auth.access a ON a.id = ca.access_id WHERE ca.conversation_id = ${chat.id}::uuid
              AND ca.role = 'member' AND a.user_id = ${viewer.id}::uuid`;
          expect(membership?.permission).toBe(discovery);
        }
      }
    } finally {
      reader.mockRestore();
      catalog.mockRestore();
    }
  });

  test("read credentials reject scoped writes before resolving missing or unreadable targets", async () => {
    const owner = await f.person();
    const viewer = await f.person();
    const hidden = await f.fixture(owner);
    const headers = await f.credential(viewer);
    const meter = await meterSql();
    try {
      for (const conversation of ["Absent", hidden.shortId]) {
        for (const [suffix, method, body] of [
          ["notifications", "PUT", { level: "all" }],
          ["threads/Thread/follow", "PUT", undefined],
          ["threads/Thread/follow", "DELETE", undefined],
          ["messages/Msg0000001", "PATCH", { clientId: "scope-edit", revision: 0, body: "Changed" }],
          ["messages/Msg0000001", "DELETE", { clientId: "scope-delete", revision: 0 }],
        ] as const) {
          const statements = await meter.during(async () => {
            const response = await f.request(headers, `/${conversation}/${suffix}`, method, body);
            expect(response.status, `${method} ${conversation}/${suffix}`).toBe(403);
            expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
          });
          expect(statements.filter((statement) => statement.startsWith("SELECT s.position"))).toEqual([]);
          expect(statements.filter((statement) => /\bchat\./.test(statement))).toEqual([]);
        }
      }
    } finally {
      await meter.close();
    }
  });

  test("non-admin successor handovers keep the exact denial and record it at the entry", async () => {
    const owner = await f.person();
    for (const permission of ["read", "write"] as const) {
      const viewer = await f.person();
      const chat = await f.fixture(owner, [{ person: viewer, permission }]);
      const response = await f.request(viewer.headers, `/${chat.shortId}/leave`, "POST", { successor: chat.entries.get(owner.id) });
      expect(response.status, permission).toBe(403);
      expect(await response.json()).toEqual({ code: "FORBIDDEN", message: "You do not have permission for this action." });
      const events = await sql<{ outcome: string; actor_user_id: string }[]>`SELECT outcome, actor_user_id FROM audit.events
        WHERE target_type = 'chat_conversation' AND target_id = ${chat.shortId} AND action = 'chat.member.leave'`;
      expect(events).toEqual([{ outcome: "denied", actor_user_id: viewer.id }]);
    }
  });

  test("reaction methods and item events conceal mismatched resource bindings", async () => {
    const owner = await f.person();
    const bound = await f.fixture(owner);
    const foreign = await f.fixture(owner);
    const posted = await f.request(owner.headers, `/${foreign.shortId}/messages`, "POST", { clientId: "binding-target", body: "Hello" });
    expect(posted.status).toBe(201);
    const message = MessageViewSchema.parse(await posted.json());
    const headers = await f.credential(undefined, ["openid", "read", "write"]);
    const credential = await serviceAccountCredentials.authenticateApiToken(headers.authorization.slice("Bearer ".length));
    if (!credential) throw new Error("Missing fixture credential");
    await sql`UPDATE auth.service_accounts SET kind = 'resource_bound', app_id = 'chat', resource_type = 'conversation', resource_id = ${bound.shortId}
      WHERE id = ${credential.serviceAccount.id}::uuid`;
    const reactions = `/${foreign.shortId}/messages/${message.id}/reactions`;
    for (const [path, method] of [
      [reactions, "GET"],
      [`${reactions}/${encodeURIComponent("👍")}`, "PUT"],
      [`${reactions}/${encodeURIComponent("👍")}`, "DELETE"],
      [`/${foreign.shortId}/events`, "GET"],
    ] as const) {
      const response = await f.request(headers, path, method);
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
    }
    expect((await f.request(headers, `/${foreign.shortId}`)).status).toBe(403);
  });

  test("message mutations keep fixed statement budgets (DATA-13)", async () => {
    const owner = await f.person();
    const reader = await f.person();
    const chat = await f.fixture(owner, [{ person: reader, permission: "read" }]);
    // The send wakes the notification outbox without waiting for it; its pass would count in whichever window is open.
    const wake = spyOn(notificationOutbox, "notify").mockResolvedValue(undefined);
    const sent = await f.request(owner.headers, `/${chat.shortId}/messages`, "POST", { clientId: "budget-message", body: "Original" });
    expect(sent.status).toBe(201);
    const message = MessageViewSchema.parse(await sent.json());
    const path = `/${chat.shortId}/messages/${message.id}`;
    let revision = message.contentRevision ?? 0;
    const meter = await meterSql();
    const counts: number[] = [];
    try {
      for (const [operation, method, body] of [
        ["reaction", "PUT", undefined],
        ["edit", "PATCH", { clientId: "budget-edit", body: "Edited" }],
        ["delete", "DELETE", { clientId: "budget-delete" }],
      ] as const) {
        const statements = await meter.during(async () => {
          const response = await f.request(
            operation === "reaction" ? reader.headers : owner.headers,
            operation === "reaction" ? `${path}/reactions/${encodeURIComponent("👍")}` : path,
            method,
            body ? { ...body, revision } : undefined,
          );
          expect(response.status, operation).toBe(operation === "reaction" ? 204 : 200);
          if (operation !== "reaction") revision = MessageViewSchema.parse(await response.json()).contentRevision ?? 0;
        });
        expect(
          statements.filter((statement) => statement.startsWith("SELECT s.position")),
          operation,
        ).toHaveLength(1);
        counts.push(statements.length);
      }
      expect(counts).toEqual([15, 22, 23]);
    } finally {
      await meter.close();
      wake.mockRestore();
    }
  });
});
