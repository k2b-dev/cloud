import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { listCapabilityExecutions, migrateCloudCapabilities } from "@k2b/cloud/capabilities/store";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../packages/ui/test/ssr-test-plugin";
import { assertAdminMutationsRejectReadOAuth, withAdminOAuth } from "../../../../../scripts/fixtures/admin-oauth";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import { migrate as migrateNotifications } from "../../core/src/migrate/core/notifications";
import { migrate as migrateWorkflows } from "../../core/src/migrate/core/workflows";
import "../../../../../scripts/fixtures/authorization-preload";

const root = mkdtempSync(join(tmpdir(), "gateway-admin-routes-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const { definitionRows, legacyRows } = await import("./observability/notifications/rows");
const { readWorkflowQueue } = await import("./observability/workflows/queue");
const { router } = await import("./router");

// Use the mounted handlers without SSR runtime/settings middleware: the exact
// route-level authentication and API sub-router guards still run unchanged.
const routes = new Hono();
for (const { method, path, handler } of router.routes) {
  if (method !== "ALL" || path.startsWith("/api/")) routes.on(method, path, handler);
}

suiteFor(
  "database",
  "nats",
  "valkey",
)("Gateway Ops administrator OAuth ceiling", () => {
  test("the workflow queue keeps tied events in order and requires the admin role on each read", async () => {
    await migrateWorkflows();
    const app = "queue-" + testShortId();
    const address = "/api/gateway/workflows/queue?view=events&app=" + app;
    await withAdminOAuth(
      async ({ sessionHeaders }) => {
        expect((await routes.request(address, { headers: sessionHeaders })).status).toBe(403);
      },
      { admin: false },
    );
    const rows = await sql<{ id: string }[]>`WITH added AS (
      INSERT INTO workflows.event(app_id,scope_id,type,occurred_at,dispatched_at)
      SELECT ${app}, 'test', 'test.event', '2026-10-10T01:00:00Z', '2026-10-10T01:00:00Z' FROM generate_series(1,51)
      RETURNING id
    ) SELECT id FROM added ORDER BY id`;
    try {
      await withAdminOAuth(async ({ readHeaders, writeHeaders, adminHeaders }) => {
        expect((await routes.request(address, { headers: writeHeaders })).status).toBe(403);
        expect((await routes.request(address, { headers: adminHeaders })).status).toBe(200);
        for (const page of [1, 2]) {
          const response = await routes.request(address + "&page=" + page, { headers: readHeaders });
          expect(response.status).toBe(200);
          expect(response.headers.get("cache-control")).toContain("no-store");
          const result = await response.json();
          expect(result).toMatchObject({ view: "events", page, hasMore: page === 1 });
          expect(result.items.map((row: { key: string }) => row.key)).toEqual(rows.slice((page - 1) * 50, page * 50).map((row) => row.id));
        }
        expect((await routes.request(address + "&page=0", { headers: readHeaders })).status).toBe(400);
      });
      const meter = await meterSql();
      try {
        for (const view of ["runs", "effects", "events"] as const) {
          expect(
            await meter.during(() =>
              readWorkflowQueue({ view, page: 2, app, window: "24h", since: new Date("2026-10-09T00:00:00Z"), locale: "en" }),
            ),
          ).toHaveLength(1);
        }
      } finally {
        await meter.close();
      }
    } finally {
      await sql`DELETE FROM workflows.event WHERE app_id=${app}`;
    }
  }, 120_000);

  test("admin execution rows keep tied calls across the cursor without exposing extra metadata", async () => {
    await migrateCloudCapabilities();
    const app = "calls-" + testShortId();
    const address = "/api/gateway/capabilities/rows?app=" + app + "&window=7d&status=failed&origin=mcp&destructive=1";
    await withAdminOAuth(
      async ({ sessionHeaders }) => {
        expect((await routes.request(address, { headers: sessionHeaders })).status).toBe(403);
      },
      { admin: false },
    );
    await withAdminOAuth(async ({ readHeaders, writeHeaders }) => {
      try {
        const rows = await sql<{ id: string }[]>`WITH added AS (
          INSERT INTO capabilities.executions(request_id, origin, app_id, capability, kind, status, destructive, started_at, idempotency_key)
          SELECT ${app}, 'mcp', ${app}, 'mail.send', 'action', 'failed', i<=51, ${new Date(Date.now() - 3_600_000)}, 'internal'
          FROM generate_series(1,52) i RETURNING id,destructive
        ) SELECT id FROM added WHERE destructive ORDER BY id DESC`;
        expect((await routes.request(address, { headers: writeHeaders })).status).toBe(403);
        const first = await routes.request(address, { headers: readHeaders });
        expect(first.status).toBe(200);
        expect(first.headers.get("cache-control")).toContain("no-store");
        const page = await first.json();
        expect(page.items).toHaveLength(50);
        expect(page.items[0]).not.toHaveProperty("idempotencyKey");
        expect(page.items[0]).not.toHaveProperty("inputMeta");
        expect(page.nextCursor).toContain(rows[49]!.id);
        const second = await routes.request(address + "&cursor=" + encodeURIComponent(page.nextCursor), { headers: readHeaders });
        expect(second.status).toBe(200);
        const tail = await second.json();
        expect(tail.nextCursor).toBeNull();
        expect([...page.items, ...tail.items].map((row) => row.id)).toEqual(rows.map((row) => row.id));
        const meter = await meterSql();
        try {
          expect(
            await meter.during(() => listCapabilityExecutions({ appId: app, destructive: true, limit: 50, cursor: page.nextCursor })),
          ).toHaveLength(1);
        } finally {
          await meter.close();
        }
      } finally {
        await sql`DELETE FROM capabilities.executions WHERE app_id=${app}`;
      }
    });
  });

  test("admin notification tables read exactly one page of filtered headers, without message bodies", async () => {
    await migrateNotifications();
    const search = "headers-" + testShortId();
    const address = "/api/notifications/admin/rows?page=2&q=" + search;
    await withAdminOAuth(
      async ({ sessionHeaders }) => {
        for (const tab of ["legacy", "registry"])
          expect((await routes.request(address + "&tab=" + tab, { headers: sessionHeaders })).status).toBe(403);
      },
      { admin: false },
    );
    try {
      const messages = await sql<{ id: string }[]>`WITH added AS (
        INSERT INTO notifications.messages(recipient,subject,content,created_at,sent_at)
        SELECT 'user@example.test', ${search}, 'private body', '2026-10-10T01:00:00Z', CASE WHEN i<=101 THEN '2026-10-10T01:01:00Z'::timestamptz ELSE NULL END
        FROM generate_series(1,102) i RETURNING id,sent_at
      ) SELECT id FROM added WHERE sent_at IS NOT NULL ORDER BY id DESC`;
      const definitions = await sql<{ id: string }[]>`WITH added AS (
        INSERT INTO notifications.definitions(id,app_id,kind,label,description,recipient_kind,active)
        SELECT ${search}||i::text, ${search},'test.'||i::text, ${search},'','email', i<=101
        FROM generate_series(1,102) i RETURNING id,active
      ) SELECT id FROM added WHERE active ORDER BY id`;
      await withAdminOAuth(async ({ readHeaders, writeHeaders, userId }) => {
        for (const [tab, filter, expected] of [
          ["legacy", "&status=sent", messages],
          ["registry", "&status=active&app=" + search, definitions],
        ] as const) {
          const url = address + "&tab=" + tab + filter;
          expect((await routes.request(url, { headers: writeHeaders })).status).toBe(403);
          const response = await routes.request(url, { headers: readHeaders });
          expect(response.status).toBe(200);
          expect(response.headers.get("cache-control")).toContain("no-store");
          const result = await response.json();
          expect(result).toMatchObject({ view: tab, page: 2, total: 101 });
          expect(result.items.map((row: { id: string }) => row.id)).toEqual([expected[100]!.id]);
          expect(result.items[0]).not.toHaveProperty("content");
        }
        const meter = await meterSql();
        try {
          const date = { locale: "en", timeZone: "UTC", firstDayOfWeek: 1 } as const;
          expect(
            await meter.during(() => legacyRows(2, { search, filters: { status: "sent" } }, { sentBy: userId, isAdmin: true }, date)),
          ).toHaveLength(2);
          expect(
            await meter.during(() => definitionRows(2, { search, filters: { status: "active", app: [search] } }, [], date)),
          ).toHaveLength(2);
        } finally {
          await meter.close();
        }
      });
    } finally {
      await sql`DELETE FROM notifications.messages WHERE subject=${search}`;
      await sql`DELETE FROM notifications.definitions WHERE app_id=${search}`;
    }
  }, 120_000);

  test("API mutations and the SSR schedule action reject a real read-only administrator token", () =>
    withAdminOAuth(async ({ readHeaders }) => {
      await assertAdminMutationsRejectReadOAuth(routes, readHeaders);
    }));
});
