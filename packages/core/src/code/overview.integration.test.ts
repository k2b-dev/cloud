import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { appRegistry, capabilityRegistry, sql, startProcessSync } from "@k2b/cloud";
import { migrateCloudCapabilities } from "@k2b/cloud/capabilities/store";
import { codeOverviewContracts, type User } from "@k2b/cloud/contracts";
import { type AuthContext, auth, codeOverview } from "@k2b/cloud/server";
import { requireOAuthMutationScope } from "@k2b/cloud/server/middleware/auth";
import { requireInvocation } from "@k2b/cloud/server/middleware/invocation";
import {
  clearIdentityKeyCachesForTest,
  clearInvocationVerifierCachesForTest,
  createIdentityPublicRoutes,
  prepareIdentitySigner,
} from "@k2b/cloud/services/identity";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { Hono } from "hono";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { createCodeOverviewRoutes } from "../api/code-overview";
import { migrate as migrateAuth } from "../migrate/core/auth";
import { migrate as migrateCode } from "../migrate/core/code";
import { migrate as migrateRailPreferences } from "../migrate/core/rail-preferences";
import { migrate as migrateRailShortcuts } from "../migrate/core/rail-shortcuts";
import { migrate as migrateSettings } from "../migrate/core/settings";
import * as access from "./access";
import { countOverviewFailures, countOverviewRunDays, listManagedOverviewCode } from "./overview";
import { codeOwnerCatalogFixture } from "./owner-registration.fixture";

const fixed = new Date("2026-10-31T12:00:00Z");
const manager = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const user = (id: string): User => ({
  id,
  uid: id,
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Code",
  sn: "Test",
  displayName: "Code Test",
  mail: null,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
});
const context = (id = manager): access.CodeContext => ({
  authority: {
    actor: { kind: "user", user: user(id) },
    accessSubject: { type: "user", userId: id },
    credentialKind: "session",
    scopes: [],
  },
  locale: "en",
});
const personal = Array.from({ length: 50 }, (_, i) => `c_p${String(i).padStart(4, "0")}`);
const managed = Array.from({ length: 55 }, (_, i) => `c_m${String(i).padStart(4, "0")}`);

suiteFor(
  "database",
  "nats",
  "valkey",
)("Code overview grouped reads and private owner discovery", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  let owner: ReturnType<typeof spyOn<typeof access, "readCodeOwner">>;
  let inFlight = 0,
    peak = 0;
  let slow = false;
  beforeAll(async () => {
    setSystemTime(fixed);
    database = await useFreshDatabase("core_code_overview");
    await migrateAuth();
    await migrateSettings();
    await migrateRailPreferences();
    await migrateRailShortcuts();
    await migrateCode();
    for (const id of [manager, other]) await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${id}::uuid,${id},'local','user')`;
    for (const id of personal)
      await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,created_by) VALUES(${id},'person',${manager}::uuid,${id},${manager}::uuid)`;
    for (const [i, id] of managed.entries()) {
      const [sa] = await sql<
        { id: string }[]
      >`INSERT INTO auth.service_accounts(name,kind,title,handle) VALUES(${`code:fixture${i % 3}.item:private-${i}`},'code',${`Private ${i}`},${`code-${String(i).padStart(10, "0")}`}) RETURNING id`;
      await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,title,service_account_id) VALUES(${id},'resource',${`fixture${i % 3}.item`},${`private-${i}`},${`Secret ${i}`},${sa!.id}::uuid)`;
    }
    owner = spyOn(access, "readCodeOwner").mockImplementation(async (owner, ctx) => {
      expect(ctx.authority.actor).toEqual(context().authority.actor);
      expect(ctx.authority.accessSubject).toEqual(context().authority.accessSubject);
      if (owner.kind !== "resource") return null;
      inFlight++;
      peak = Math.max(peak, inFlight);
      try {
        if (slow && owner.ref.type === "fixture1.item")
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 2000);
            ctx.signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                reject(ctx.signal?.reason);
              },
              { once: true },
            );
          });
        ctx.signal?.throwIfAborted();
        return owner.ref.id === "private-2" ? null : { title: `Owner ${owner.ref.id}`, admin: owner.ref.id !== "private-1" };
      } finally {
        inFlight--;
      }
    });
  });
  useTestSettings({ "app.url": "https://cloud.example" });
  afterAll(async () => {
    owner?.mockRestore();
    setSystemTime();
    await database?.drop();
  });

  test("one Core statement per candidate page; denied and missing owners reveal no row or partial state", async () => {
    const meter = await meterSql();
    try {
      let page: Awaited<ReturnType<typeof listManagedOverviewCode>> | undefined;
      const statements = await meter.during(async () => {
        page = await listManagedOverviewCode({}, context());
      });
      expect(statements).toHaveLength(1);
      expect(page!.items).toHaveLength(48);
      expect(page!.nextCursor).toBeString();
      expect(page!.nextCursor).not.toContain(managed[49]!);
      expect(page!.partial).toBe(false);
      expect(JSON.stringify(page)).not.toContain('private-1"');
      expect(JSON.stringify(page)).not.toContain('private-2"');
      expect(JSON.stringify(page)).not.toContain('Secret 1"');
      expect(peak).toBeLessThanOrEqual(8);
      expect((await listManagedOverviewCode({ cursor: page!.nextCursor! }, context())).items).toHaveLength(5);
      await expect(listManagedOverviewCode({ cursor: page!.nextCursor! }, context(other))).rejects.toThrow("cursor");
    } finally {
      await meter.close();
    }
  });

  test("slow providers leave a partial group inside 800 ms and cancel their in-flight reads", async () => {
    slow = true;
    try {
      const start = performance.now();
      const page = await listManagedOverviewCode({}, context());
      expect(performance.now() - start).toBeLessThan(1100);
      expect(page.partial).toBe(true);
      expect(page.items.every((item) => item.owner.type !== "fixture1.item")).toBe(true);
      const fast = managed.slice(0, 50).filter((_id, index) => index % 3 !== 1 && index !== 2);
      expect(page.items.map((item) => item.codeId)).toEqual(fast);
      expect(inFlight).toBe(0);
    } finally {
      slow = false;
    }
  });

  test("cancellation propagates instead of turning a cancelled request into a partial success", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(listManagedOverviewCode({}, { ...context(), signal: controller.signal })).rejects.toThrow();
    const invocation = context();
    invocation.authority.credentialKind = "invocation";
    invocation.authority.scopes = ["read"];
    await expect(listManagedOverviewCode({}, invocation)).rejects.toThrow("top-level");
  });

  test("statistics bound their canonical owner rechecks to the same request budget", async () => {
    peak = 0;
    const admitted = managed.slice(0, 50).filter((_id, index) => index !== 1 && index !== 2);
    expect((await countOverviewFailures({ codeIds: admitted }, context())).items).toHaveLength(48);
    expect(peak).toBeLessThanOrEqual(8);
    slow = true;
    try {
      const start = performance.now();
      await expect(countOverviewRunDays({ codeIds: admitted, timeZone: "UTC" }, context())).rejects.toThrow();
      expect(performance.now() - start).toBeLessThan(1100);
      expect(inFlight).toBe(0);
    } finally {
      slow = false;
    }
  });

  test("fifty charts cost two statements total: one shared authorization and one grouped thirty-day read", async () => {
    const [version] = await sql<
      { id: string }[]
    >`INSERT INTO code.versions(code_id,number,source_files,bundle,source_hash,bundle_hash,source_bytes,bundle_bytes)
      VALUES(${personal[0]!},1,'{}','',${"a".repeat(64)},${"b".repeat(64)},0,0) RETURNING id`;
    for (const [state, at] of [
      ["succeeded", "2026-10-29T23:30:00Z"],
      ["failed", "2026-10-31T09:00:00Z"],
      ["cancelled", "2026-10-31T10:00:00Z"],
      ["running", "2026-10-31T11:00:00Z"],
      ["succeeded", "2026-11-01T10:00:00Z"],
    ])
      await sql`INSERT INTO code.runs(code_id,version_id,trigger,entrypoint,state,payload_bytes,calls_limit,created_at,started_at,ended_at)
        VALUES(${personal[0]!},${version!.id}::uuid,'manual','test',${state!},32768,100,${at!}::timestamptz,${at!}::timestamptz,${state === "running" ? null : at!}::timestamptz)`;
    const meter = await meterSql();
    try {
      let result: Awaited<ReturnType<typeof countOverviewRunDays>> | undefined;
      const statements = await meter.during(async () => {
        result = await countOverviewRunDays({ codeIds: personal, timeZone: "Europe/Berlin" }, context());
      });
      expect(statements).toHaveLength(2);
      expect(statements.filter((statement) => statement.includes("generate_series"))).toHaveLength(1);
      expect(result!.items).toHaveLength(50);
      expect(result!.items.every((item) => item.days.length === 30)).toBe(true);
      const days = result!.items.find((item) => item.codeId === personal[0])!.days;
      expect(days.at(-1)).toEqual({ day: "2026-10-31", succeeded: 0, failed: 2 });
      expect(days.at(-2)).toEqual({ day: "2026-10-30", succeeded: 1, failed: 0 });
      expect(result!.items[1]!.days.every((day) => day.succeeded === 0 && day.failed === 0)).toBe(true);
      console.info("overview 50 chart payload bytes", Buffer.byteLength(JSON.stringify(result)));
    } finally {
      await meter.close();
    }
    await expect(countOverviewRunDays({ codeIds: personal, timeZone: "UTC" }, context(other))).rejects.toThrow("Code not found");
    await expect(countOverviewRunDays({ codeIds: [...personal, "c_overflow"], timeZone: "UTC" }, context())).rejects.toThrow();
    await expect(countOverviewRunDays({ codeIds: personal, timeZone: "Mars/Olympus" }, context())).rejects.toThrow("time zone");
    expect(await countOverviewRunDays({ codeIds: [], timeZone: "UTC" }, context())).toEqual({ items: [] });
  });

  test("query planner can use the existing history index and additive managed-candidate index", async () => {
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title)
      SELECT 'c_z'||lpad(g::text,5,'0'),'person',${manager}::uuid,'Unrelated fixture' FROM generate_series(1,5000) g`;
    await sql`ANALYZE code.codes`;
    await sql`ANALYZE code.runs`;
    // Tiny fixtures favor sequential scans. Prove eligibility without imposing a production planner choice.
    await sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan=off`;
      await tx`SET LOCAL enable_bitmapscan=off`;
      const history = await tx`EXPLAIN SELECT code_id,count(*) FROM code.runs WHERE code_id=${personal[0]!}
        AND created_at>='2026-10-02'::timestamptz AND created_at<'2026-11-01'::timestamptz GROUP BY code_id`;
      const candidates =
        await tx`EXPLAIN SELECT id FROM code.codes WHERE owner_kind='resource' AND state<>'deleting' AND id>'c_m0000' ORDER BY id LIMIT 51`;
      expect(JSON.stringify(history)).toContain("runs_code_history");
      expect(JSON.stringify(candidates)).toContain("codes_managed_overview");
      console.info("overview EXPLAIN", JSON.stringify({ history, candidates }));
    });
  });

  test("direct reader shares use the same permission decision and revocation as ordinary Code reads", async () => {
    const [grant] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,permission) VALUES(${other}::uuid,'read') RETURNING id`;
    await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${personal[0]!},${grant!.id}::uuid)`;
    expect((await countOverviewRunDays({ codeIds: [personal[0]!], timeZone: "UTC" }, context(other))).items).toHaveLength(1);
    await sql`DELETE FROM code.shares WHERE access_id=${grant!.id}::uuid`;
    await expect(countOverviewRunDays({ codeIds: [personal[0]!], timeZone: "UTC" }, context(other))).rejects.toThrow("Code not found");
  });

  test("fifty seven-day summaries share C1's query and return the newest failure reason", async () => {
    const meter = await meterSql();
    try {
      let result: Awaited<ReturnType<typeof countOverviewFailures>> | undefined;
      const statements = await meter.during(async () => {
        result = await countOverviewFailures({ codeIds: personal }, context());
      });
      expect(statements).toHaveLength(2);
      expect(codeOverviewContracts.failures.data.safeParse(result).success).toBe(true);
      const summary = result!.items.find((item) => item.codeId === personal[0])!;
      expect(summary.failed).toBe(2);
      expect(summary.latestFailure?.at).toBe("2026-10-31T10:00:00.000Z");
      expect(result!.items.filter((item) => item.failed === 0)).toHaveLength(49);
    } finally {
      await meter.close();
    }
  });

  test("the public helper reaches Core's root read routes and rejects invocation credentials before the service", async () => {
    let current = context().authority;
    const role = spyOn(auth, "requireRole").mockReturnValue(auth.readOnlyMiddleware(requireOAuthMutationScope));
    const authority = spyOn(auth, "getAuthority").mockImplementation(() => current);
    try {
      const routes = new Hono<AuthContext>()
        .use(
          "*",
          auth.readOnlyMiddleware(async (c, next) => {
            c.set("oauthScopes", ["read"]);
            return next();
          }),
        )
        .route("/api/code/overview", createCodeOverviewRoutes());
      const caller = {
        cookie: "session_token=fixture",
        locale: "en",
        transport: async (request: Request) => {
          expect(new URL(request.url).pathname).toStartWith("/api/code/overview/");
          expect(request.headers.get("cookie")).toBe("session_token=fixture");
          return routes.fetch(request);
        },
      };
      expect((await codeOverview.managed({}, caller)).items).toHaveLength(48);
      expect((await codeOverview.days({ codeIds: [personal[0]!], timeZone: "UTC" }, caller)).items).toHaveLength(1);
      expect((await codeOverview.failures({ codeIds: [personal[0]!] }, caller)).items[0]!.failed).toBe(2);
      current = { ...current, credentialKind: "oauth", scopes: ["read"] };
      expect((await codeOverview.days({ codeIds: [personal[0]!], timeZone: "UTC" }, caller)).items).toHaveLength(1);
      current = { ...current, credentialKind: "invocation", scopes: ["read"] };
      await expect(codeOverview.managed({}, caller)).rejects.toThrow("unavailable");
    } finally {
      role.mockRestore();
      authority.mockRestore();
    }
  });

  test("fifty canonical root calls retain the person and target audience through real issuance, HTTP and audit", async () => {
    owner.mockRestore();
    // Identity keys use the database clock. Dated chart fixtures above stay frozen;
    // this transport benchmark has no time-dependent expected data.
    setSystemTime();
    bindProcessApplicationId("core");
    const originalJwks = process.env.CLOUD_IDENTITY_JWKS_ORIGIN;
    const runtime = await startProcessSync({ application: "core" });
    const servers: ReturnType<typeof Bun.serve>[] = [];
    const identity = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: createIdentityPublicRoutes().fetch });
    process.env.CLOUD_IDENTITY_JWKS_ORIGIN = identity.url.origin;
    let calls = 0;
    let refused: "FORBIDDEN" | "NOT_FOUND" | undefined;
    try {
      await migrateCloudCapabilities();
      await prepareIdentitySigner("invocation");
      for (let i = 0; i < 3; i++) {
        const appId = `fixture${i}`;
        const { manifest } = codeOwnerCatalogFixture(appId, "item");
        const provider = new Hono<AuthContext>().post(
          "/api/_internal/capabilities/v1/queries/item.read",
          requireInvocation(() => ({
            targetAppId: appId,
            operation: "capability.query:item.read",
            schemaHash: manifest.queries[0]!.schemaHash,
          })),
          async (c) => {
            calls++;
            expect(c.get("actor")).toMatchObject({ kind: "user", user: { id: manager } });
            expect(c.get("accessSubject")).toEqual(context().authority.accessSubject);
            expect(c.get("actor").delegation?.parentInvocationId).toBeUndefined();
            expect(c.req.header("cookie")).toBeUndefined();
            expect(c.req.header("authorization")).not.toContain("session_token");
            const body = await c.req.json<{ input: { id: string } }>();
            if (refused && body.input.id === "private-1")
              return c.json({ code: refused, message: "Resource not found" }, refused === "FORBIDDEN" ? 403 : 404);
            return c.json({ data: { view: { title: "Fixture place", permission: "admin" } } });
          },
        );
        const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: provider.fetch });
        servers.push(server);
        await appRegistry().upsert({
          key: `apps/${appId}`,
          value: {
            id: appId,
            name: "Fixture",
            icon: "ti ti-box",
            description: "Owner fixture",
            routes: [],
            baseUrl: server.url.origin,
            access: { kind: "signedIn" },
            capabilities: { protocolVersion: 2, manifestHash: manifest.manifestHash },
          },
        });
        await capabilityRegistry().upsert({ key: `capabilities/${appId}`, value: { appId, manifest } });
      }
      // Warm registry, signer and verifier caches exactly as a running Core has them.
      expect(await access.readCodeOwner({ kind: "resource", ref: { type: "fixture0.item", id: "private-0" } }, context())).toMatchObject({
        admin: true,
      });
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          calls = 0;
          const page = await listManagedOverviewCode({}, context());
          expect(page.partial).toBe(false);
          expect(page.items).toHaveLength(50);
          expect(calls).toBe(50);
        });
        expect(statements.filter((statement) => statement.startsWith("SELECT c.*,"))).toHaveLength(1);
        // Includes BEGIN/COMMIT and statement_timeout: 1 candidate read,
        // 50 × 10 Core issuance/history statements, 50 × 2 receiver rechecks.
        expect(statements).toHaveLength(601);
        console.info(
          "overview complete root boundary SQL",
          statements.length,
          JSON.stringify(Object.fromEntries([...new Set(statements)].map((s) => [s, statements.filter((x) => x === s).length]))),
        );
      } finally {
        await meter.close();
      }
      const samples: number[] = [];
      for (let i = 0; i < 20; i++) {
        calls = 0;
        const start = performance.now();
        const page = await listManagedOverviewCode({}, context());
        samples.push(performance.now() - start);
        expect(page.partial).toBe(false);
        expect(page.items).toHaveLength(50);
        expect(calls).toBe(50);
      }
      samples.sort((a, b) => a - b);
      console.info(
        "overview VM complete root issuance, receiver verification and HTTP fixture",
        JSON.stringify({ p50: samples[9], p95: samples[18], ownerCalls: 50, apps: 3 }),
      );
      refused = "FORBIDDEN";
      const denied = await listManagedOverviewCode({}, context());
      refused = "NOT_FOUND";
      const missing = await listManagedOverviewCode({}, context());
      expect(denied.items).toHaveLength(49);
      expect(missing.items).toEqual(denied.items);
      expect(denied.partial).toBe(false);
      expect(missing.partial).toBe(false);
      expect(!!denied.nextCursor).toBe(!!missing.nextCursor);
      for (const page of [denied, missing]) {
        expect(Object.keys(page).sort()).toEqual(["items", "nextCursor", "partial"]);
        expect(JSON.stringify(page)).not.toContain('private-1"');
        expect(JSON.stringify(page)).not.toContain('Secret 1"');
      }
    } finally {
      for (const server of servers) await server.stop(true);
      await identity.stop(true);
      await runtime.stop();
      if (originalJwks === undefined) delete process.env.CLOUD_IDENTITY_JWKS_ORIGIN;
      else process.env.CLOUD_IDENTITY_JWKS_ORIGIN = originalJwks;
      clearIdentityKeyCachesForTest();
      clearInvocationVerifierCachesForTest();
      clearProcessApplicationId();
      setSystemTime(fixed);
    }
  }, 30_000);
});
