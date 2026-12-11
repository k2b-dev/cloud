import { expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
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
