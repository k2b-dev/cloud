import { expect, spyOn, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { z } from "zod";
import { databaseSuite, suiteFor } from "../../../../scripts/fixtures/test-infra";
import { type AppAccessDeclaration, appAccess } from "../contracts/app-access";
import { CAPABILITY_PROTOCOL_VERSION } from "../contracts/capabilities";
import { GrantAccessSchema } from "../contracts/shared";
import { sql } from "../runtime/clients";
import type { AuthContext } from "../server";
import * as auth from "../server/middleware/auth";
import { createAccess, getEffectivePermission } from "../server/services/access";
import * as settings from "../services/settings";
import { inventory, person, publishedEntry } from "./define-app.test-fixture";

// This application's ordinary share endpoint has no Code declaration or adapter.
// PermissionEditor exercises the matching ordinary grant callback in its behavior suite.
// publishedEntry owns Sync; mocked authentication needs no real Core authority preload.
databaseSuite()("an app with no Code declaration accepts a service account through normal sharing", () => {
  test("the app's normal share route grants View/Edit without generating Code rights operations", async () => {
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind)
      VALUES(${`code:demo.item:${crypto.randomUUID()}`},'code') RETURNING id`;
    if (!account) throw new Error("Missing fixture account");
    const principal = { type: "service_account" as const, serviceAccountId: account.id };
    const authenticated = spyOn(auth, "loadAuthenticatedActor").mockImplementation(async (c) => {
      c.set("actor", { kind: "user", user: person });
      c.set("accessSubject", { type: "user", userId: person.id });
      c.set("credentialKind", "session");
      return { token: "fixture-session", user: person, actor: c.get("actor") };
    });
    const routes = new Hono<AuthContext>().post("/api/inventory/items/item-1/access", async (c) => {
      const grant = GrantAccessSchema.parse(await c.req.json());
      const result = await sql.begin((tx) => createAccess(grant, tx));
      return result.ok ? c.json(result.data) : c.json(result.error, 400);
    });
    try {
      const entry = await publishedEntry(
        { ...inventory, access: appAccess.signedIn() },
        async (server) => {
          for (const permission of ["read", "write"] as const) {
            const response = await server.fetch(
              new Request("http://inventory/api/inventory/items/item-1/access", {
                method: "POST",
                headers: { "content-type": "application/json", origin: "http://inventory" },
                body: JSON.stringify({ principal, permission }),
              }),
            );
            expect(response.status).toBe(200);
            const { id } = z.object({ id: z.uuid() }).parse(await response.json());
            expect(await getEffectivePermission({ accessIds: [id], subject: principal })).toBe(permission);
          }
        },
        undefined,
        { fetch: routes.fetch },
      );
      expect(entry.capabilities).toBeUndefined();
    } finally {
      authenticated.mockRestore();
      await sql`DELETE FROM auth.service_accounts WHERE id=${account.id}::uuid`;
    }
  });
});

suiteFor("database", "valkey")("an app that declares service accounts for its objects", () => {
  test("gets the routes and their documentation from defineApp(), behind its rule for access", async () => {
    const authenticated = spyOn(auth, "loadAuthenticatedActor").mockImplementation(async (c) => {
      c.set("actor", { kind: "user", user: person });
      c.set("accessSubject", { type: "user", userId: person.id });
      c.set("credentialKind", "session");
      return { token: "fixture-session", user: person, actor: c.get("actor") };
    });
    // The started application has no connection for settings. Only the limit of the routes reads one here.
    const setting = spyOn(settings, "get").mockResolvedValue(100);
    const asked: string[] = [];
    const route = "/api/inventory/_cloud/service-accounts/item";
    const answers = async (access: AppAccessDeclaration) => {
      const seen: unknown[] = [];
      await publishedEntry(
        { ...inventory, access, openapi: "/api/inventory/openapi.json" },
        async (server) => {
          const response = await server.fetch(new Request(`http://inventory${route}/item-1`));
          seen.push(response.status, await response.json());
          const document = await server.fetch(new Request("http://inventory/api/inventory/openapi.json"));
          seen.push(
            document.ok ? Object.keys(z.object({ paths: z.record(z.string(), z.unknown()) }).parse(await document.json()).paths) : [],
          );
        },
        undefined,
        {
          openapi: new Hono(),
          capabilities: {
            protocolVersion: CAPABILITY_PROTOCOL_VERSION,
            types: {
              item: {
                title: "Item",
                description: "An example object",
                serviceAccounts: {
                  levels: ["write"],
                  authorize: async (_tx, { id }) => {
                    asked.push(id);
                    return ok(null);
                  },
                },
              },
            },
          },
        },
      );
      return seen;
    };
    try {
      const [status, body, paths] = await answers(appAccess.signedIn());
      // The answer of the routes for an object that does not exist. Without them the application itself would answer.
      expect({ status, body, asked }).toMatchObject({ status: 404, body: { code: "NOT_FOUND" }, asked: ["item-1"] });
      expect(paths).toContain("/item/{objectId}");
      asked.length = 0;
      expect(await answers(appAccess.roles(["admin"]))).toMatchObject([403, { code: "app_access_denied", app: "inventory" }, []]);
      expect(asked).toEqual([]);
    } finally {
      setting.mockRestore();
      authenticated.mockRestore();
    }
  });
});
