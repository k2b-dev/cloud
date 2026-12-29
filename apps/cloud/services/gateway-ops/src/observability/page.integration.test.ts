import { afterAll, beforeAll, expect, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { testFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { stubRailSnapshot } from "../../../../../../tests/fixtures/rail-snapshot";

const root = mkdtempSync(join(tmpdir(), "observability-overview-meter-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const dbTest = testFor("database");

// The counts below hold for an empty history. Other suites leave failed and stuck runs in the shared test database.
let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
beforeAll(async () => {
  if (testInfra.database) database = await useMigratedDatabase("operations_overview");
}, 60_000);
afterAll(async () => {
  if (!database) return;
  await sql.close();
  await database.drop();
}, 60_000);

const user = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "admin",
  roles: ["user", "admin"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Admin",
  displayName: "Ada Admin",
  mail: "admin@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;

/**
 * The statements of one warm SSR load of the operations overview. The area's shared reads (the health, the services'
 * states) answer from their 30 s caches and are measured where they live; the shell's rail is stubbed, as it belongs
 * to the platform. What stays: eight reads of the page, issued once each in one `Promise.all` (the telemetry overview,
 * its time series, failing routes and requests per app (one grouped read), the log summary and time series, the job
 * statistics), each in its own read-only transaction of six framing statements (BEGIN, two SET LOCAL, SET TRANSACTION,
 * the backend check, COMMIT), plus the layout's screen preference: 8 × 6 + 8 + 1 = 57. Nothing repeats per app or per
 * route; adding a read changes this on purpose. Failed or stuck runs add one bounded read each (a count and at most 20
 * spans) to name whom their signals are about; this file's own database has none, so they stay out of this count.
 */
const OVERVIEW_STATEMENTS = 57;
const OVERVIEW_QUERIES = 9;
const FRAMING = /^(BEGIN|COMMIT|ROLLBACK|SET |SELECT pid, extract\(epoch FROM backend_start\))/;

dbTest(
  "one warm load of the operations overview costs a fixed number of statements, none per app or route",
  async () => {
    const { default: handler } = await import("./page");
    const area = await import("./_components/ObservabilityArea");
    const infrastructure = await import("./infrastructure/sections");
    // the area's shared reads are measured where they live; here they answer from their caches
    const shared = [
      spyOn(area, "readHealth").mockResolvedValue({ status: "ok", apps: [] } as never),
      spyOn(infrastructure, "readInfraStates").mockResolvedValue({ postgres: "ok", valkey: "ok", nats: "ok" }),
    ];
    const rail = stubRailSnapshot();
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", async (c, next) => {
      c.set("actor", { kind: "user", user });
      c.set("user", user);
      c.set("runtime", { apps: [] });
      await next();
    });
    app.get("/admin/observability", ...handler);
    const load = async () => {
      const response = await app.request("/admin/observability", { headers: { "Accept-Language": "de" } });
      expect(response.status).toBe(200);
      await response.text();
    };
    const meter = await meterSql();
    try {
      await load();
      const statements = await meter.during(load);
      const queries = statements.filter((statement) => !FRAMING.test(statement));
      expect({ count: statements.length, queries: queries.length, statements }).toEqual({
        count: OVERVIEW_STATEMENTS,
        queries: OVERVIEW_QUERIES,
        statements: expect.any(Array),
      });
    } finally {
      await meter.close();
      rail.mockRestore();
      for (const spy of shared) spy.mockRestore();
    }
  },
  60_000,
);

/**
 * The statements of one warm SSR load of the gateway routes. The area's health answers from its cache, the router's
 * table comes from NATS and the shell's rail is stubbed. What stays: three telemetry reads in one `Promise.all` (totals
 * by app, totals by prefix, the time series of the hero), each in a read-only transaction of six framing statements,
 * plus the layout's screen preference: 3 × 6 + 4 = 22. Nothing repeats per prefix or app; adding a read changes it on
 * purpose.
 */
const ROUTES_STATEMENTS = 22;
const ROUTES_QUERIES = 4;

dbTest(
  "one warm load of the gateway routes costs a fixed number of statements, none per prefix or app",
  async () => {
    const { default: handler } = await import("./gateway/page");
    const area = await import("./_components/ObservabilityArea");
    const services = await import("@k2b/cloud/services");
    const shared = [
      spyOn(area, "readHealth").mockResolvedValue({ status: "ok", apps: [] } as never),
      // the router's table lives in NATS, not in SQL: a fixed table of two prefixes
      spyOn(services, "latestGatewayRouteSnapshot").mockResolvedValue({
        startedAt: Date.now() - 3_600_000,
        tableVersion: 7,
        routeCount: 2,
        routeWarnings: [],
        routes: [
          { prefix: "/api/mail", appId: "mail" },
          { prefix: "/api/files", appId: "files" },
        ],
      } as never),
    ];
    const rail = stubRailSnapshot();
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", async (c, next) => {
      c.set("actor", { kind: "user", user });
      c.set("user", user);
      c.set("runtime", { apps: [] });
      await next();
    });
    app.get("/admin/observability/gateway/routes", ...handler);
    const load = async () => {
      const response = await app.request("/admin/observability/gateway/routes", { headers: { "Accept-Language": "de" } });
      expect(response.status).toBe(200);
      await response.text();
    };
    const meter = await meterSql();
    try {
      await load();
      const statements = await meter.during(load);
      const queries = statements.filter((statement) => !FRAMING.test(statement));
      expect({ count: statements.length, queries: queries.length, statements: queries }).toEqual({
        count: ROUTES_STATEMENTS,
        queries: ROUTES_QUERIES,
        statements: expect.any(Array),
      });
    } finally {
      await meter.close();
      rail.mockRestore();
      for (const spy of shared) spy.mockRestore();
    }
  },
  60_000,
);

dbTest(
  "the metrics page counts only the tokens that work, and says what stops the others",
  async () => {
    const { default: handler } = await import("./metrics/page");
    const area = await import("./_components/ObservabilityArea");
    const service = await import("./metrics/service");
    const { serviceAccountCredentials } = await import("@k2b/cloud/services");
    const shared = [
      spyOn(area, "readHealth").mockResolvedValue({ status: "ok", apps: [] } as never),
      // the collectors ask NATS and every application; this test is about the tokens
      spyOn(service, "getMetricsSnapshot").mockResolvedValue({
        generatedAt: new Date().toISOString(),
        expiresAt: Date.now() + 60_000,
        text: "",
        series: 0,
        collectors: [],
      }),
    ];
    const rail = stubRailSnapshot();
    const { appId, resourceType, resourceId } = service.METRICS_SERVICE_ACCOUNT;
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES ('Metrics', 'resource_bound', ${appId}, ${resourceType}, ${resourceId}) RETURNING id`;
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", async (c, next) => {
      c.set("actor", { kind: "user", user });
      c.set("user", user);
      c.set("runtime", { apps: [] });
      await next();
    });
    app.get("/admin/observability/metrics", ...handler);
    const page = async () => {
      const response = await app.request("/admin/observability/metrics", { headers: { "Accept-Language": "de" } });
      expect(response.status).toBe(200);
      return (await response.text())
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ");
    };
    try {
      for (const name of ["Monitoring", "Second monitor"]) {
        const token = await serviceAccountCredentials.createApiToken({ serviceAccountId: account!.id, name, scopes: ["metrics:read"] });
        if (!token.ok) throw new Error(token.error.message);
      }
      const working = await page();
      expect(working).toMatch(/Token[^0-9]* 2 aktiv/);
      expect(working).not.toContain("Konto deaktiviert");
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${account!.id}::uuid`;
      const stopped = await page();
      expect(stopped).toMatch(/Token[^0-9]* 0 aktiv/);
      expect(stopped.split("Konto deaktiviert")).toHaveLength(3);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id = ${account!.id}::uuid`;
      rail.mockRestore();
      for (const spy of shared) spy.mockRestore();
    }
  },
  60_000,
);
