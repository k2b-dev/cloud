import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redis, sql } from "@k2b/cloud";
import type { CloudRuntime } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { migrate } from "../migrate";
import { ChatHealthSchema, chatService } from "../service";
import { SYSTEM_READER_HEALTH_KEY } from "../service/system-notification-access";
import chatApi from ".";

const root = mkdtempSync(join(tmpdir(), "chat-api-integration-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { adminPages } = await import("../frontend");

// rateLimit() in front of every chat API route reads its limit from settings and counts in Valkey.
const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(30_000);

const origin = "https://cloud.example.test";
const server = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>()
  .use("*", async (c, next) => {
    c.set("runtime", { apps: [] });
    await next();
  })
  .route("/api/chat", chatApi)
  .route("/admin/chat", adminPages);
const request = (path: string, headers: Record<string, string> = {}) =>
  server.request(`${origin}${path}`, { headers: { "x-forwarded-for": uniqueCallerAddress(), ...headers } });

suite("chat skeleton", () => {
  const accountIds: string[] = [];
  const userIds: string[] = [];

  afterEach(async () => {
    await redis.del(SYSTEM_READER_HEALTH_KEY);
  });

  beforeAll(async () => {
    // Setup runs on every start; a second run must change nothing.
    await migrate();
    await migrate();
  });

  afterAll(async () => {
    for (const id of accountIds) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    for (const id of userIds) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  test("reports a healthy database once the chat schema exists", async () => {
    const health = await chatService.health();
    expect(health.status).toBe("ok");
    expect(health.database.status).toBe("ok");
    expect(health.database.latencyMs).toBeGreaterThanOrEqual(0);
    expect(Number.isNaN(Date.parse(health.observedAt))).toBeFalse();
  });

  test("keeps the health endpoint for administrators", async () => {
    expect((await request("/api/chat/admin/health")).status).toBe(401);

    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind) VALUES (${`Chat test ${crypto.randomUUID()}`}, 'standalone') RETURNING id`;
    accountIds.push(account!.id);
    const created = await serviceAccountCredentials.createApiToken({
      serviceAccountId: account!.id,
      name: "chat test",
      scopes: ["openid", "read"],
    });
    if (!created.ok) throw new Error(created.error.message);
    const response = await request("/api/chat/admin/health", { authorization: `Bearer ${created.data.token}` });
    expect(response.status).toBe(403);
  });

  test("shows an administrator the health snapshot through the API and on the admin page in both languages", async () => {
    const [admin] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`chat-admin-${crypto.randomUUID()}`}, 'local', 'user', 'Chat Admin', true) RETURNING id`;
    userIds.push(admin!.id);
    const cookie = `session_token=${await createTestSession(admin!.id)}`;

    await redis.del(SYSTEM_READER_HEALTH_KEY);
    const response = await request("/api/chat/admin/health", { cookie });
    expect(response.status).toBe(200);
    const health = ChatHealthSchema.parse(await response.json());
    expect(health).toMatchObject({ status: "ok", database: { status: "ok" } });

    const english = await request("/admin/chat", { cookie, "accept-language": "en" });
    expect(english.status).toBe(200);
    const englishHtml = await english.text();
    expect(englishHtml).toContain("Operations");
    expect(englishHtml).toContain("Healthy");
    expect(englishHtml).toContain("Checked at");
    expect(englishHtml).toContain("Not checked yet");

    await redis.send("HSET", [
      SYSTEM_READER_HEALTH_KEY,
      "inventory.item",
      JSON.stringify({
        status: "not_configured",
        reason: "not_admitted",
        resourceType: "inventory.item",
        checkedAt: "2026-10-29T12:00:00Z",
      }),
    ]);
    const checked = await request("/api/chat/admin/health", { cookie });
    expect(ChatHealthSchema.parse(await checked.json()).systemNotifications).toEqual({
      providers: [{ status: "not_configured", reason: "not_admitted", resourceType: "inventory.item", checkedAt: "2026-10-29T12:00:00Z" }],
      status: "not_configured",
      reason: "not_admitted",
      resourceType: "inventory.item",
      checkedAt: "2026-10-29T12:00:00Z",
    });
    const german = await request("/admin/chat", { cookie, "accept-language": "de-DE" });
    expect(german.status).toBe(200);
    const germanHtml = await german.text();
    expect(germanHtml).toContain("Betrieb");
    expect(germanHtml).toContain("Geprüft um");
    expect(germanHtml).not.toContain("Operations");
    expect(germanHtml).toContain("Nicht eingerichtet");
    expect(germanHtml).toContain("Core hat Chats Plattformrecht");
    expect(germanHtml).toContain("inventory.item");
    for (const check of [
      { resourceType: "archive.record", status: "not_configured", reason: "no_credential" },
      { resourceType: "healthy.entry", status: "ok", reason: null },
    ])
      await redis.send("HSET", [
        SYSTEM_READER_HEALTH_KEY,
        check.resourceType,
        JSON.stringify({ ...check, checkedAt: "2026-10-29T12:00:00Z" }),
      ]);
    const providersHtml = await (await request("/admin/chat", { cookie, "accept-language": "en" })).text();
    expect(providersHtml).toContain("inventory.item");
    expect(providersHtml).toContain("archive.record");
    expect(providersHtml).toContain("Core has not admitted");
    expect(providersHtml).toContain("app credential is unavailable");
    expect(providersHtml).not.toContain("Reader checks working");
  });
});
