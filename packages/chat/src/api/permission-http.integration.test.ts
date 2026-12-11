import { expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { createAccess } from "@k2b/cloud/server";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { ConversationSchema, MessageViewSchema } from "../service/contracts";
import { mockDiscussionCatalog } from "../service/discussions.test-fixture";
import * as resources from "../service/resource-access";
import { messageFixtures } from "./messages.test-fixture";

const suite = suiteFor("database", "nats", "valkey");
suite("conversation HTTP admission parity", () => {
  const f = messageFixtures();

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
          expect(view.permission).toBe(permission);
        }
        const posted = await f.request(headers, `/${chat.shortId}/messages`, "POST", {
          clientId: `${permission}-${credential}`,
          body: "Hello",
        });
        const expected = permission === "none" ? 404 : permission === "read" ? 403 : 201;
        expect(posted.status).toBe(expected);
        if (posted.ok) expect(MessageViewSchema.parse(await posted.json()).conversationId).toBe(chat.shortId);
        const renamed = await f.request(headers, `/${chat.shortId}`, "PATCH", { name: "Renamed" });
        expect(renamed.status).toBe(permission === "none" ? 404 : permission === "read" ? 403 : 200);
      }
    }
  });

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
    const headers = await f.credential();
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
    const chat = await f.fixture(owner);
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
            owner.headers,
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
      expect(counts).toEqual([21, 22, 23]);
    } finally {
      await meter.close();
    }
  });
});
