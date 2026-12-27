import { afterAll, beforeAll, expect, test } from "bun:test";
import { Hono } from "hono";
import { meterSql, type SqlMeter } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { withRequestSql } from "../../runtime/request-sql";
import "../../../../../scripts/fixtures/authorization-preload";
import { appRegistry } from "../../_internal/registry";
import type { AppRegistryEntry } from "../../contracts/registry";
import { serviceAccountCredentials } from "../../services/service-account-credentials";
import { session } from "../../services/session";
import { createTestSession } from "../../services/session/session.test-fixture";
import { getEffectivePermission } from "../services/access";
import { requireAppAccess } from "./app-access";
import { type AuthContext, auth } from "./auth";

const suite = suiteFor("database", "nats", "valkey");
const appId = "requestbudget";
const entry: AppRegistryEntry = {
  id: appId,
  name: "Request budget",
  icon: "ti ti-test-pipe",
  description: "Fixture",
  baseUrl: "http://requestbudget:3000",
  routes: ["/api/requestbudget"],
  access: { kind: "grants", publicRoutes: [] },
};
let userId = "";
let token = "";
let accessId = "";
let accountId = "";
let accountAccessId = "";
let meter: SqlMeter | undefined;

suite("statement budget of an ordinary signed-in request", () => {
  beforeAll(async () => {
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`budget-${crypto.randomUUID()}`}, 'local', 'user', 'Request budget') RETURNING id`;
    userId = user!.id;
    token = await createTestSession(userId);
    await sql`INSERT INTO auth.app_access_state (app_id, configured_at) VALUES (${appId}, now())`;
    const [access] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (user_id, permission) VALUES (${userId}::uuid, 'read') RETURNING id`;
    accessId = access!.id;
    await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES (${appId}, ${accessId}::uuid)`;
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
      VALUES (${`Request budget ${crypto.randomUUID()}`}, 'standalone') RETURNING id`;
    accountId = account!.id;
    const [accountAccess] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (service_account_id, permission) VALUES (${accountId}::uuid, 'read') RETURNING id`;
    accountAccessId = accountAccess!.id;
    await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES (${appId}, ${accountAccessId}::uuid)`;
    await appRegistry().upsert({ key: `apps/${appId}`, value: entry });
    meter = await meterSql();
  });

  afterAll(async () => {
    await meter?.close();
    if (token) await session.revokeAllForUser(userId);
    await appRegistry().delete({ key: `apps/${appId}` });
    await sql`DELETE FROM auth.app_access WHERE app_id = ${appId}`;
    await sql`DELETE FROM auth.app_access_state WHERE app_id = ${appId}`;
    if (accessId) await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
    if (accountAccessId) await sql`DELETE FROM auth.access WHERE id = ${accountAccessId}::uuid`;
    if (accountId) await sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });

  test("session, actor and application access cost a fixed number of statements per request", async () => {
    const app = new Hono<AuthContext>()
      .use(requireAppAccess(entry, async (_c, message) => new Response(message, { status: 403 })))
      .get("/private", auth.requireRole("authenticated"), (c) => c.body(null, 204));
    const call = () => {
      const request = new Request("http://localhost/private", { headers: { cookie: `session_token=${token}` } });
      return withRequestSql(request, () => app.fetch(request));
    };
    // The first request fills the process caches; the budget is for every request after it.
    expect((await call()).status).toBe(204);
    const requests = 5;
    const statements = await meter!.during(async () => {
      for (let index = 0; index < requests; index++) expect((await call()).status).toBe(204);
    });
    // One statement resolves session and actor, one the application grant (identity-performance.md).
    expect({ perRequest: statements.length / requests, statements }).toEqual({ perRequest: 2, statements: expect.any(Array) });
  });

  test("a request with a key costs a fixed number of statements, including the level at a shared thing", async () => {
    const created = await serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: "Budget", scopes: ["read"] });
    if (!created.ok) throw new Error(created.error.message);
    const app = new Hono<AuthContext>()
      .use(requireAppAccess(entry, async (_c, message) => new Response(message, { status: 403 })))
      .get("/shared", auth.requireRole("authenticated"), async (c) =>
        c.text(await getEffectivePermission({ accessIds: [accountAccessId], subject: c.get("accessSubject") })),
      );
    const call = async () => {
      const request = new Request("http://localhost/shared", { headers: { authorization: `Bearer ${created.data.token}` } });
      const response = await withRequestSql(request, () => app.fetch(request));
      return `${response.status} ${await response.text()}`;
    };
    expect(await call()).toBe("200 read");
    const requests = 5;
    const statements = await meter!.during(async () => {
      for (let index = 0; index < requests; index++) expect(await call()).toBe("200 read");
    });
    // Two statements resolve the key and its account, one the application grant, one the level at the shared thing.
    expect({ perRequest: statements.length / requests, statements }).toEqual({ perRequest: 4, statements: expect.any(Array) });
  });
});
