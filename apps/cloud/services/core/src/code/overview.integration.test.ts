import { afterAll, beforeAll, expect, jest, setSystemTime, spyOn, test } from "bun:test";
import { appRegistry, capabilityRegistry, redis, sql, startProcessSync } from "@k2b/cloud";
import { migrateCloudCapabilities } from "@k2b/cloud/capabilities/store";
import {
  CAPABILITY_MAX_RESULT_BYTES,
  type CodeCheckedVersionManifest,
  CodeCheckedVersionManifestSchema,
  codeOverviewContracts,
  type User,
} from "@k2b/cloud/contracts";
import { type AuthContext, auth, CodeOverviewError, codeOverview } from "@k2b/cloud/server";
import { requireOAuthMutationScope } from "@k2b/cloud/server/middleware/auth";
import { requireInvocation } from "@k2b/cloud/server/middleware/invocation";
import * as services from "@k2b/cloud/services";
import { migrateApprovals } from "@k2b/cloud/services/approvals";
import {
  CLOUD_INVOCATION_PROTOCOL_VERSION,
  clearIdentityKeyCachesForTest,
  clearInvocationVerifierCachesForTest,
  createIdentityPublicRoutes,
  prepareIdentitySigner,
} from "@k2b/cloud/services/identity";
import { invalidateIdentityRuntimeConfig } from "@k2b/cloud/services/identity/runtime-config";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { Hono } from "hono";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useFreshDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { createCodeOverviewRoutes } from "../api/code-overview";
import { migrate as migrateAuth } from "../migrate/core/auth";
import { migrate as migrateCode } from "../migrate/core/code";
import { migrate as migratePolicy } from "../migrate/core/code-policy";
import { migrate as migrateVersions } from "../migrate/core/code-versions";
import { migrate as migrateRailPreferences } from "../migrate/core/rail-preferences";
import { migrate as migrateRailShortcuts } from "../migrate/core/rail-shortcuts";
import { migrate as migrateSettings } from "../migrate/core/settings";
import * as access from "./access";
import { chatPageManifest } from "./chat-pages.test-fixture";
import * as overview from "./overview";
import { countOverviewFailures, countOverviewRunDays, listManagedOverviewCode } from "./overview";
import { readCodeOwnerPages } from "./owner-pages";
import { codeOwnerCatalogFixture } from "./owner-registration.fixture";
import { backfillCodePages } from "./page-backfill";
import { CodeRequestError } from "./requests";

const fixed = new Date("2026-10-31T12:00:00Z");
// Test Valkey is shared across concurrent suites; each run owns its person keys.
const manager = crypto.randomUUID();
const other = crypto.randomUUID();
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
// Put every slow-app candidate first to catch starvation behind ID ordering.
const managed = Array.from({ length: 55 }, (_, i) => `c_${i % 3 === 1 ? "a" : "m"}${String(i).padStart(4, "0")}`);

suiteFor(
  "database",
  "nats",
  "valkey",
)("Code overview grouped reads and private owner discovery", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  let runtime: Awaited<ReturnType<typeof startProcessSync>>;
  let owner: ReturnType<typeof spyOn<typeof access, "readCodeOwner">>;
  let inFlight = 0,
    peak = 0;
  let slow = false;
  let delayed = false;
  let gapFailure = false;
  let gapFailureReads = 0;
  let longOwnerTitle: string | undefined;
  let readerOnly = false;
  beforeAll(async () => {
    database = await useFreshDatabase("core_code_overview");
    await migrateAuth();
    await migrateSettings();
    await migrateRailPreferences();
    await migrateRailShortcuts();
    await migrateCode();
    await migrateApprovals();
    await migrateVersions();
    await migratePolicy();
    bindProcessApplicationId("core");
    runtime = await startProcessSync({ application: "core" });
    for (let i = 0; i < 3; i++)
      await appRegistry().upsert({
        key: `apps/fixture${i}`,
        value: {
          id: `fixture${i}`,
          name: "Fixture",
          icon: "ti ti-box",
          description: "Fixture",
          routes: [],
          baseUrl: "http://fixture.invalid",
          invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
          access: { kind: "signedIn" },
        },
      });
    setSystemTime(fixed);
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
      expect(ctx.authority.actor.kind).toBe("user");
      if (ctx.authority.accessSubject.type === "user" && ctx.authority.accessSubject.userId === other) return null;
      expect(ctx.authority.accessSubject).toEqual(context().authority.accessSubject);
      if (owner.kind !== "resource") return null;
      inFlight++;
      peak = Math.max(peak, inFlight);
      try {
        if (gapFailure && owner.ref.type === "fixture0.item") {
          gapFailureReads++;
          throw new access.CodeOwnerUnavailableError("fixture0");
        }
        if (slow && owner.ref.type === "fixture1.item") {
          const signal = ctx.signal;
          if (!signal) throw new Error("Slow owner reads require the bounded request signal.");
          // The overview's provider/request deadline must cancel this stalled owner.
          await new Promise<never>((_resolve, reject) => {
            signal.throwIfAborted();
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        if (delayed) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 40);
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
          return owner.ref.id === "private-54" ? { title: "Last owner", admin: true } : null;
        }
        ctx.signal?.throwIfAborted();
        return owner.ref.id === "private-2"
          ? null
          : { title: longOwnerTitle ?? `Owner ${owner.ref.id}`, admin: !readerOnly && owner.ref.id !== "private-1" };
      } finally {
        inFlight--;
      }
    });
  });
  useTestSettings({ "app.url": "https://cloud.example" });
  afterAll(async () => {
    owner?.mockRestore();
    setSystemTime();
    await runtime?.stop();
    clearProcessApplicationId();
    await database?.drop();
  });

  test("one Core statement per candidate page; denied and missing owners reveal no row or partial state", async () => {
    const meter = await meterSql();
    try {
      let page: Awaited<ReturnType<typeof listManagedOverviewCode>> | undefined;
      const statements = await meter.during(async () => {
        page = await listManagedOverviewCode({}, context());
      });
      expect(statements).toHaveLength(2);
      expect(page!.items).toHaveLength(50);
      expect(page!.nextCursor).toBeString();
      expect(page!.nextCursor).not.toContain(managed[49]!);
      expect(page!.partial).toBe(false);
      expect(JSON.stringify(page)).not.toContain('private-1"');
      expect(JSON.stringify(page)).not.toContain('private-2"');
      expect(JSON.stringify(page)).not.toContain('Secret 1"');
      expect(peak).toBeLessThanOrEqual(8);
      expect((await listManagedOverviewCode({ cursor: page!.nextCursor! }, context())).items).toHaveLength(3);
      await expect(listManagedOverviewCode({ cursor: page!.nextCursor! }, context(other))).rejects.toThrow("cursor");
    } finally {
      await meter.close();
    }
  });

  test("Code service accounts cannot read any overview, even when delegated to a manager", async () => {
    const accountContext: access.CodeContext = {
      ...context(),
      authority: {
        ...context().authority,
        actor: {
          kind: "service_account",
          serviceAccount: {
            id: crypto.randomUUID(),
            name: "Code",
            owner: { kind: "organization" },
            access: "own",
            managedBy: { appId: "core", for: { type: "core.code", id: "code" } },
            status: "active",
            appId: null,
            resourceType: null,
            resourceId: null,
            createdBy: manager,
            createdAt: fixed.toISOString(),
          },
          delegatedUser: user(manager),
          scopes: [],
        },
      },
    };
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        for (const read of [
          () => listManagedOverviewCode({}, accountContext),
          () => countOverviewRunDays({ codeIds: [personal[0]!], timeZone: "Europe/Berlin" }, accountContext),
          () => countOverviewFailures({ codeIds: [personal[0]!] }, accountContext),
        ])
          await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
      });
      expect(statements).toHaveLength(0);
    } finally {
      await meter.close();
    }
  });

  test("waiting versions and bounded active pages stay in the candidate batch and behind owner management", async () => {
    const codeId = "c_details1";
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,title,handle)
      VALUES('code:fixture0.item:details','code','Details','code-0000009999') RETURNING id`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,title,service_account_id,state)
      VALUES(${codeId},'resource','fixture0.item','details','Details',${account!.id}::uuid,'active')`;
    const approvals: string[] = [];
    const versions: string[] = [];
    const route = (path: string) => ({
      ...chatPageManifest.entrypoints[0]!,
      entrypoint: `GET:${path}`,
      title: `Page ${path}`,
      route: { method: "GET" as const, path, public: false, page: true },
    });
    const manifest: CodeCheckedVersionManifest = {
      ...chatPageManifest,
      policyRows: ["public_routes"],
      entrypoints: [
        route("/archive"),
        route("/"),
        { ...route("/public"), route: { ...route("/public").route, public: true } },
        { ...route("/data"), route: { ...route("/data").route, page: false } },
        route("/item/:id"),
        ...Array.from({ length: 51 }, (_, i) => route(`/page-${i}`)),
      ],
    };
    expect(CodeCheckedVersionManifestSchema.safeParse(manifest).success).toBe(true);
    try {
      for (let number = 1; number <= 10; number++) {
        const [version] = await sql<{ id: string }[]>`INSERT INTO code.versions(code_id,number,source_files,bundle,source_hash,bundle_hash,
          manifest,source_bytes,bundle_bytes) VALUES(${codeId},${number},'{}','',${"a".repeat(64)},${"b".repeat(64)},
          ${JSON.stringify(number === 2 ? manifest : number === 10 ? {} : chatPageManifest)}::text::jsonb,0,0) RETURNING id`;
        versions.push(version!.id);
        if (number >= 9) continue; // An unsent version is not awaiting approval.
        const [approval] = await sql<{ id: string }[]>`INSERT INTO approvals.requests(app_id,action,kind,requester_kind,requester_ref,
          requester_app_id,approver_role,assurance,sentence,args_digest,review_digest,status,expires_at)
          VALUES('core','code_version','code_version','code_version',${version!.id},'core','admin','confirm','Review','a','b',
            ${number === 8 ? "rejected" : "pending"},${number === 5 ? "2020-01-01" : "2099-01-01"}::timestamptz) RETURNING id`;
        approvals.push(approval!.id);
        await sql`INSERT INTO code.version_submissions(version_id,code_id,binding,approval_id)
          VALUES(${version!.id}::uuid,${codeId},'{}',${approval!.id}::uuid)`;
      }
      await sql`UPDATE code.codes SET active_version_id=${versions[1]!}::uuid WHERE id=${codeId}`;
      for (const index of [1, 5])
        await sql`INSERT INTO code.version_decisions(version_id,binding,approved,sole_admin,decided_by,decided_via,auth_epoch,outcome)
        VALUES(${versions[index]!}::uuid,'{}',true,false,${manager}::uuid,'web_session',0,'approved')`;
      await sql`INSERT INTO code.version_withdrawals(version_id) VALUES(${versions[6]!}::uuid)`;
      while (await backfillCodePages()) {}
      const meter = await meterSql();
      try {
        let page: Awaited<ReturnType<typeof listManagedOverviewCode>> | undefined;
        const statements = await meter.during(async () => {
          page = await listManagedOverviewCode({}, context());
        });
        expect(statements).toHaveLength(2); // Same two candidate batches as before, no statement per Code or page.
        expect(statements.every((statement) => statement.includes("v.checked_pages END") && !statement.includes("v.manifest"))).toBe(true);
        const item = page!.items.find((item) => item.codeId === codeId)!;
        expect(item.waitingVersion).toBe(4);
        expect(item.pages).toHaveLength(5);
        expect(item.pageCount).toBe(53);
        expect(item.pages[0]).toEqual({ title: "Page /", href: `/code/${codeId}/` });
        expect(item.pages[1]).toEqual({ title: "Page /archive", href: `/code/${codeId}/archive` });
        expect(JSON.stringify(item.pages)).not.toMatch(/public|data|:id/);
        expect(codeOverviewContracts.managed.data.parse(page)).toEqual(page!);
        expect(page!.items.find((item) => item.codeId === managed[0])).toMatchObject({ waitingVersion: null, pages: [] });
        expect((await listManagedOverviewCode({}, context(other))).items).toEqual([]);
        readerOnly = true;
        try {
          expect((await listManagedOverviewCode({}, context())).items).toEqual([]);
        } finally {
          readerOnly = false;
        }
        console.info("managed detail payload bytes", Buffer.byteLength(JSON.stringify(page)));
      } finally {
        await meter.close();
      }
      await sql`UPDATE approvals.requests SET status='expired' WHERE id=ANY(${sql.array([approvals[2]!, approvals[3]!], "uuid")})`;
      const read = async () => (await listManagedOverviewCode({}, context())).items.find((item) => item.codeId === codeId)!;
      expect((await readCodeOwnerPages({ owner: { type: "fixture0.item", id: "details" } }, context())).pages.length).toBeGreaterThan(0);
      for (const invalid of [
        { ...manifest, policyRows: undefined },
        { ...manifest, policyRows: [] },
        { ...manifest, unknown: true },
        { ...manifest, version: 2 },
      ]) {
        expect(CodeCheckedVersionManifestSchema.shape.entrypoints.safeParse(invalid.entrypoints).success).toBe(true);
        expect(CodeCheckedVersionManifestSchema.safeParse(invalid).success).toBe(false);
        const [invalidVersion] = await sql<
          { id: string }[]
        >`INSERT INTO code.versions(code_id,number,source_files,bundle,source_hash,bundle_hash,
          manifest,source_bytes,bundle_bytes) VALUES(${codeId},${versions.length + 1},'{}','',${"a".repeat(64)},${"b".repeat(64)},
          ${JSON.stringify(invalid)}::text::jsonb,0,0) RETURNING id`;
        versions.push(invalidVersion!.id);
        expect(await backfillCodePages()).toBe(true);
        await sql`UPDATE code.codes SET active_version_id=${invalidVersion!.id}::uuid WHERE id=${codeId}`;
        const meter = await meterSql();
        try {
          const statements = await meter.during(async () => {
            expect(await read()).toMatchObject({ pages: [], pageCount: 0 });
          });
          expect(statements).toHaveLength(2);
        } finally {
          await meter.close();
        }
        expect(await readCodeOwnerPages({ owner: { type: "fixture0.item", id: "details" } }, context())).toEqual({
          pages: [],
          hasMore: false,
        });
      }
      await sql`UPDATE code.codes SET active_version_id=${versions[1]!}::uuid WHERE id=${codeId}`;
      expect((await read()).waitingVersion).toBeNull(); // Old pending, expired, decided, withdrawn and unsent versions do not wait.
      await sql`UPDATE code.codes SET state='paused',pause_reason='manual' WHERE id=${codeId}`;
      expect((await read()).pages).toHaveLength(5);
      await sql`UPDATE code.codes SET pause_reason='policy_changed' WHERE id=${codeId}`;
      expect((await read()).pages).toEqual([]);
      await sql`UPDATE code.codes SET state='active',pause_reason=NULL WHERE id=${codeId}`;
      await sql`INSERT INTO code.version_revocations(version_id) VALUES(${versions[1]!}::uuid)`;
      expect((await read()).pages).toEqual([]);
      expect((await read()).waitingVersion).toBeNull();
      await sql`UPDATE code.codes SET active_version_id=${versions[9]!}::uuid WHERE id=${codeId}`;
      expect((await read()).pages).toEqual([]);
    } finally {
      await sql`DELETE FROM code.codes WHERE id=${codeId}`;
      await sql`DELETE FROM approvals.requests WHERE id=ANY(${sql.array(approvals, "uuid")})`;
    }
  });

  test("maximum multi-byte page previews and metadata paginate under the transport byte budget without losing a Code", async () => {
    const originals = await sql`SELECT id,title,state,active_version_id FROM code.codes WHERE id=ANY(${sql.array(managed, "text")})`;
    const manifest: CodeCheckedVersionManifest = {
      ...chatPageManifest,
      entrypoints: Array.from({ length: 55 }, (_, i) => {
        const path = `/${String(i).padStart(199, "p")}`;
        return {
          ...chatPageManifest.entrypoints[0]!,
          entrypoint: `GET:${path}`,
          title: "界".repeat(200),
          route: { method: "GET", path, public: false, page: true },
        };
      }),
    };
    expect(CodeCheckedVersionManifestSchema.safeParse(manifest).success).toBe(true);
    await sql`INSERT INTO code.versions(code_id,number,source_files,bundle,source_hash,bundle_hash,
      manifest,source_bytes,bundle_bytes) SELECT id,1,'{}','',${"a".repeat(64)},${"b".repeat(64)},${JSON.stringify(manifest)}::text::jsonb,0,0
      FROM code.codes WHERE id=ANY(${sql.array(managed, "text")})`;
    while (await backfillCodePages()) {}
    try {
      longOwnerTitle = "界".repeat(500);
      await sql`UPDATE code.codes c SET title=${"界".repeat(200)},state='active',active_version_id=v.id
        FROM code.versions v WHERE c.id=ANY(${sql.array(managed, "text")}) AND v.code_id=c.id AND v.number=1`;
      const meter = await meterSql();
      let first: Awaited<ReturnType<typeof listManagedOverviewCode>>;
      try {
        let result: typeof first | undefined;
        const statements = await meter.during(async () => {
          result = await listManagedOverviewCode({}, context());
        });
        expect(statements).toHaveLength(2);
        first = result!;
      } finally {
        await meter.close();
      }
      const size = Buffer.byteLength(JSON.stringify(first));
      console.info("managed maximum metadata response bytes", size, "items", first.items.length);
      expect(size).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
      expect(first.items.length).toBeGreaterThan(0);
      expect(first.items.length).toBeLessThan(50);
      expect(first.items.every((item) => item.pages.length === 5 && item.pageCount === 55)).toBe(true);
      expect(await codeOverview.managed({}, { authorization: "Bearer fixture", transport: async () => Response.json(first) })).toEqual(
        first,
      );
      const second = await listManagedOverviewCode({ cursor: first.nextCursor! }, context());
      expect(Buffer.byteLength(JSON.stringify(second))).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
      expect(second.nextCursor).toBeNull();
      const ids = [...first.items, ...second.items].map((item) => item.codeId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.sort()).toEqual(managed.filter((_, i) => i !== 1 && i !== 2).sort());
      expect(codeOverviewContracts.managed.data.parse(second)).toEqual(second);
    } finally {
      longOwnerTitle = undefined;
      await sql`UPDATE code.codes c SET title=p.title,state=p.state,active_version_id=p.active_version_id
        FROM jsonb_to_recordset(${JSON.stringify(originals)}::text::jsonb) AS p(id text,title text,state text,active_version_id uuid) WHERE c.id=p.id`;
    }
  });

  test("one batch per app admits only managed references and a stalled batch preserves every healthy row", async () => {
    let stall = false;
    const calls = new Map<string, number>();
    const batches = spyOn(access, "readCodeOwners").mockImplementation(async (refs, ctx) => {
      const app = refs[0]!.type;
      calls.set(app, (calls.get(app) ?? 0) + 1);
      expect(refs.length).toBeLessThanOrEqual(50);
      expect(refs.every((ref) => ref.type === app)).toBe(true);
      expect(ctx.authority).toEqual(context().authority);
      if (stall && app === "fixture1.item") {
        const signal = ctx.signal!;
        await new Promise<never>((_resolve, reject) => {
          signal.throwIfAborted();
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      return new Map(
        refs
          .filter((ref) => !["private-1", "private-2"].includes(ref.id))
          .map((ref) => [JSON.stringify(ref), { title: `Owner ${ref.id}`, admin: true }]),
      );
    });
    try {
      owner.mockClear();
      const page = await listManagedOverviewCode({}, context());
      expect(page.items).toHaveLength(50);
      expect(page.partial).toBe(false);
      expect(JSON.stringify(page)).not.toContain('private-1"');
      expect(JSON.stringify(page)).not.toContain('private-2"');
      expect([...calls.values()].every((count) => count <= 2)).toBe(true);
      expect(owner).not.toHaveBeenCalled();
      calls.clear();
      stall = true;
      const partial = await listManagedOverviewCode({}, context());
      expect(partial.partial).toBe(true);
      expect(partial.items.map((item) => item.codeId)).toEqual(managed.filter((_id, index) => index % 3 !== 1 && index !== 2).sort());
      expect(calls.get("fixture1.item")).toBe(1);
      expect([...calls.values()].every((count) => count <= 2)).toBe(true);
      expect(owner).not.toHaveBeenCalled();
    } finally {
      batches.mockRestore();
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
      const fast = managed.filter((_id, index) => index % 3 !== 1 && index !== 2).sort();
      expect(page.items.map((item) => item.codeId)).toEqual(fast);
      expect(inFlight).toBe(0);
    } finally {
      slow = false;
    }
  });

  test("candidate scanning stops after two batches and empty pages retain a progress cursor", async () => {
    await sql`UPDATE code.codes SET state='deleting' WHERE id=ANY(${sql.array(managed, "text")})`;
    try {
      for (const count of [10, 500]) {
        await sql`INSERT INTO auth.service_accounts(name,kind,title,handle)
          SELECT 'code:fixture0.item:hidden-'||g,'code','Fixture','code-'||lpad((10000+g)::text,10,'0') FROM generate_series(1,${count}) g`;
        await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,title,service_account_id)
          SELECT 'c_h'||lpad(g::text,5,'0'),'resource','fixture0.item','hidden-'||g,'Hidden',sa.id
          FROM generate_series(1,${count}) g JOIN auth.service_accounts sa ON sa.name='code:fixture0.item:hidden-'||g`;
        owner.mockClear();
        const page = await listManagedOverviewCode({}, context(other));
        expect(page.items).toEqual([]);
        expect(page.partial).toBe(false);
        expect(!!page.nextCursor).toBe(count > 100);
        expect(owner.mock.calls).toHaveLength(Math.min(count, 100));
        await sql`DELETE FROM code.codes WHERE id LIKE 'c_h%'`;
        await sql`DELETE FROM auth.service_accounts WHERE name LIKE 'code:fixture0.item:hidden-%'`;
      }
    } finally {
      await sql`DELETE FROM code.codes WHERE id LIKE 'c_h%'`;
      await sql`DELETE FROM auth.service_accounts WHERE name LIKE 'code:fixture0.item:hidden-%'`;
      await sql`UPDATE code.codes SET state='draft' WHERE id=ANY(${sql.array(managed, "text")})`;
    }
  });

  test("budget continuation reaches a managed Code beyond the first request horizon", async () => {
    const original = services.usableAppIds;
    const apps = spyOn(services, "usableAppIds").mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 620));
      return original(...args);
    });
    delayed = true;
    try {
      let cursor: string | undefined;
      const seen: string[] = [];
      let pages = 0;
      do {
        const start = performance.now();
        const page = await listManagedOverviewCode(cursor ? { cursor } : {}, context());
        expect(performance.now() - start).toBeLessThan(1100);
        expect(page.partial).toBe(false);
        if (pages === 0) {
          expect(page.items).toEqual([]);
          expect(page.nextCursor).toBeString();
        }
        seen.push(...page.items.map((item) => item.codeId));
        cursor = page.nextCursor ?? undefined;
        pages++;
      } while (cursor && pages < 15);
      expect(cursor).toBeUndefined();
      expect(pages).toBeGreaterThan(1);
      expect(seen).toEqual([managed[54]!]);
      expect(inFlight).toBe(0);
    } finally {
      delayed = false;
      apps.mockRestore();
    }
  }, 20_000);

  test("provider failures beyond an unresolved gap do not mark the returned prefix partial", async () => {
    const original = services.usableAppIds;
    const apps = spyOn(services, "usableAppIds").mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 620));
      return original(...args);
    });
    slow = true;
    gapFailure = true;
    gapFailureReads = 0;
    try {
      const page = await listManagedOverviewCode({}, context());
      expect(gapFailureReads).toBeGreaterThan(0);
      expect(page.items).toEqual([]);
      expect(page.nextCursor).toBeString();
      expect(page.partial).toBe(false);
      expect(inFlight).toBe(0);
      slow = false;
      gapFailure = false;
      apps.mockRestore();
      const continued = await listManagedOverviewCode({ cursor: page.nextCursor! }, context());
      expect(continued.items).toHaveLength(50);
      expect(continued.partial).toBe(false);
    } finally {
      slow = false;
      gapFailure = false;
      apps.mockRestore();
    }
  });

  test("an undecided app-access probe leaves a visible partial result without admitting its rows", async () => {
    const apps = spyOn(services, "usableAppIds").mockImplementation(async (_authority, _apps, options) => {
      options?.onUnavailable?.("fixture2");
      return new Set(["fixture0", "fixture1"]);
    });
    owner.mockClear();
    try {
      const page = await listManagedOverviewCode({}, context());
      expect(page.partial).toBe(true);
      expect(page.items).not.toBeEmpty();
      expect(page.items.every((item) => item.owner.type !== "fixture2.item")).toBe(true);
      expect(owner.mock.calls.every(([owner]) => owner.kind !== "resource" || owner.ref.type !== "fixture2.item")).toBe(true);
    } finally {
      apps.mockRestore();
    }
  });

  test("a page whose access discovery consumes the budget retains a retryable progress cursor", async () => {
    const apps = spyOn(services, "usableAppIds").mockImplementation(
      async (_authority, _apps, options) =>
        new Promise<Set<string>>((resolve) => {
          options?.signal?.addEventListener("abort", () => resolve(new Set()), { once: true });
        }),
    );
    let cursor: string | null = null;
    try {
      const page = await listManagedOverviewCode({}, context());
      expect(page.items).toEqual([]);
      expect(page.partial).toBe(false);
      expect(page.nextCursor).toBeString();
      cursor = page.nextCursor;
    } finally {
      apps.mockRestore();
    }
    expect((await listManagedOverviewCode({ cursor: cursor! }, context())).items).toHaveLength(50);
  });

  test("app-entry permission filters candidates before an owner reader sees them", async () => {
    const app = {
      id: "fixture2",
      name: "Fixture",
      icon: "ti ti-box",
      description: "Fixture",
      routes: [],
      baseUrl: "http://fixture.invalid",
      invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
    };
    await appRegistry().upsert({ key: "apps/fixture2", value: { ...app, access: { kind: "roles", roles: ["admin"] } } });
    owner.mockClear();
    try {
      const page = await listManagedOverviewCode({}, context());
      expect(page.items.map((item) => item.codeId)).toEqual(managed.filter((_id, index) => index % 3 !== 2 && index !== 1).sort());
      expect(owner.mock.calls.every(([owner]) => owner.kind !== "resource" || owner.ref.type !== "fixture2.item")).toBe(true);
    } finally {
      await appRegistry().upsert({ key: "apps/fixture2", value: { ...app, access: { kind: "signedIn" } } });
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
      await expect(countOverviewRunDays({ codeIds: admitted, timeZone: "Europe/Berlin" }, context())).rejects.toMatchObject({
        status: 504,
      });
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
    await expect(countOverviewRunDays({ codeIds: personal, timeZone: "Europe/Berlin" }, context(other))).rejects.toThrow("Code not found");
    await expect(countOverviewRunDays({ codeIds: [...personal, "c_overflow"], timeZone: "Europe/Berlin" }, context())).rejects.toThrow();
    await expect(countOverviewRunDays({ codeIds: personal, timeZone: "Mars/Olympus" }, context())).rejects.toThrow("time zone");
    await expect(countOverviewRunDays({ codeIds: personal, timeZone: "+01:00" }, context())).rejects.toThrow("time zone");
    for (const timeZone of ["Asia/Calcutta", "Europe/Kiev", "Etc/UTC", "GMT", "US/Eastern"])
      expect((await countOverviewRunDays({ codeIds: [personal[0]!], timeZone }, context())).items).toHaveLength(1);
    expect(await countOverviewRunDays({ codeIds: [], timeZone: "Europe/Berlin" }, context())).toEqual({ items: [] });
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
    expect((await countOverviewRunDays({ codeIds: [personal[0]!], timeZone: "Europe/Berlin" }, context(other))).items).toHaveLength(1);
    await sql`DELETE FROM code.shares WHERE access_id=${grant!.id}::uuid`;
    await expect(countOverviewRunDays({ codeIds: [personal[0]!], timeZone: "Europe/Berlin" }, context(other))).rejects.toThrow(
      "Code not found",
    );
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
      const page = await codeOverview.managed({}, caller);
      expect(page.items).toHaveLength(50);
      expect((await codeOverview.days({ codeIds: [personal[0]!], timeZone: "Europe/Berlin" }, caller)).items).toHaveLength(1);
      expect((await codeOverview.failures({ codeIds: [personal[0]!] }, caller)).items[0]!.failed).toBe(2);
      // Bad cursors do not spend the valid caller's page allowance.
      for (let i = 0; i < 4; i++)
        await expect(codeOverview.managed({ cursor: "invalid" }, caller)).rejects.toMatchObject({ status: 400, code: "BAD_INPUT" });
      // Three complete renders share nine requests across all three read routes.
      for (let render = 0; render < 2; render++) {
        await codeOverview.managed({}, caller);
        await codeOverview.days({ codeIds: [personal[0]!], timeZone: "Europe/Berlin" }, caller);
        await codeOverview.failures({ codeIds: [personal[0]!] }, caller);
      }
      const limited = await codeOverview.managed({}, caller).catch((error: unknown) => error);
      expect(limited).toMatchObject({ status: 429, code: "RATE_LIMITED", retryAfterMs: 6000 });
      await expect(codeOverview.days({ codeIds: [personal[0]!], timeZone: "Europe/Berlin" }, caller)).rejects.toMatchObject({
        status: 429,
      });
      await expect(codeOverview.failures({ codeIds: [personal[0]!] }, caller)).rejects.toMatchObject({ status: 429 });
      if (!(limited instanceof CodeOverviewError)) throw new Error("Expected the shared overview rate limit");
      setSystemTime(new Date(fixed.getTime() + limited.retryAfterMs!));
      expect((await codeOverview.managed({}, caller)).items).toHaveLength(50);
      current = context(other).authority;
      await expect(codeOverview.managed({ cursor: page.nextCursor! }, caller)).rejects.toMatchObject({ status: 400, code: "BAD_INPUT" });
      current = context().authority;
      expect((await codeOverview.failures({ codeIds: [personal[0]!] }, caller)).items[0]!.failed).toBe(2);
      current = { ...current, credentialKind: "oauth", scopes: ["read"] };
      expect((await codeOverview.days({ codeIds: [personal[0]!], timeZone: "Europe/Berlin" }, caller)).items).toHaveLength(1);
      current = { ...current, credentialKind: "invocation", scopes: ["read"] };
      await expect(codeOverview.managed({}, caller)).rejects.toThrow("unavailable");
    } finally {
      role.mockRestore();
      authority.mockRestore();
      setSystemTime(fixed);
    }
  });

  test("overview HTTP errors retain read status, retry metadata and safe wording", async () => {
    let failure: Error = new CodeRequestError("code_request_timeout", 504);
    const service = spyOn(overview, "countOverviewRunDays").mockImplementation(async () => {
      throw failure;
    });
    const role = spyOn(auth, "requireRole").mockReturnValue(async (_c, next) => next());
    const authority = spyOn(auth, "getAuthority").mockReturnValue(context(crypto.randomUUID()).authority);
    try {
      const routes = new Hono<AuthContext>().route("/api/code/overview", createCodeOverviewRoutes());
      const caller = { transport: async (request: Request) => routes.fetch(request) };
      const input = { codeIds: [personal[0]!], timeZone: "Europe/Berlin" };
      for (const [error, status, code] of [
        [new CodeRequestError("code_request_timeout", 504), 504, "code_request_timeout"],
        [new CodeRequestError("code_unavailable", 503), 503, "code_unavailable"],
        [new access.CodeOwnerUnavailableError("fixture"), 503, "code_owner_unavailable"],
        [new access.CodeDataError("BAD_INPUT", "Use a supported time zone."), 400, "BAD_INPUT"],
        [new Error("private server message"), 500, "code_overview_failed"],
        [new overview.CodeOverviewResultError("private metadata exceeds budget"), 500, "code_overview_failed"],
      ] as const) {
        authority.mockReturnValue(context(crypto.randomUUID()).authority);
        failure = error;
        const result = await codeOverview.days(input, caller).catch((error: unknown) => error);
        expect(result).toBeInstanceOf(CodeOverviewError);
        expect(result).toMatchObject({ status, code });
        const response = await routes.request("/api/code/overview/days", { method: "POST", body: JSON.stringify(input) });
        expect(response.status).toBe(status);
        const body = await response.text();
        expect(body).not.toContain("private");
        expect(body).not.toContain("command");
        expect(body).not.toContain("write");
        expect(body.includes("timed out")).toBe(status === 504);
      }
    } finally {
      service.mockRestore();
      role.mockRestore();
      authority.mockRestore();
    }
  });

  test("all overview routes return retryable 503 when the shared limiter is unavailable", async () => {
    const role = spyOn(auth, "requireRole").mockReturnValue(async (_c, next) => next());
    const authority = spyOn(auth, "getAuthority").mockReturnValue(context(crypto.randomUUID()).authority);
    const send = spyOn(redis, "send").mockRejectedValue(new Error("private Valkey failure"));
    try {
      const routes = new Hono<AuthContext>().route("/api/code/overview", createCodeOverviewRoutes());
      const caller = { transport: async (request: Request) => routes.fetch(request) };
      for (const result of [
        () => codeOverview.managed({}, caller),
        () => codeOverview.days({ codeIds: [personal[0]!], timeZone: "Europe/Berlin" }, caller),
        () => codeOverview.failures({ codeIds: [personal[0]!] }, caller),
      ])
        await expect(result()).rejects.toMatchObject({ status: 503, code: "code_overview_unavailable", retryAfterMs: 3000 });
      expect(send).toHaveBeenCalledTimes(3);
    } finally {
      send.mockRestore();
      role.mockRestore();
      authority.mockRestore();
    }
  });

  for (const batch of [false, true])
    test(`canonical ${batch ? "batch" : "individual"} root calls retain the person and target audience through real issuance, HTTP and audit`, async () => {
      const expectedCalls = batch ? 3 : 50;
      owner.mockRestore();
      // Identity keys use the database clock. Dated chart fixtures above stay frozen;
      // this transport benchmark has no time-dependent expected data.
      setSystemTime();
      const originalJwks = process.env.CLOUD_IDENTITY_JWKS_ORIGIN;
      const servers: ReturnType<typeof Bun.serve>[] = [];
      const identity = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: createIdentityPublicRoutes().fetch });
      process.env.CLOUD_IDENTITY_JWKS_ORIGIN = identity.url.origin;
      invalidateIdentityRuntimeConfig();
      // Cancelled HTTP can still reach the receiver; count only the signed page request.
      const calls = new Map<string, number>();
      let refused: "FORBIDDEN" | "NOT_FOUND" | undefined;
      let invalidProjection: "foreign" | "duplicate" | undefined;
      let boundary = false;
      let ownerDelayMs = 0;
      try {
        await migrateCloudCapabilities();
        await prepareIdentitySigner("invocation");
        for (let i = 0; i < 3; i++) {
          const appId = `fixture${i}`;
          const { manifest } = codeOwnerCatalogFixture(appId, "item", batch);
          const query = manifest.queries.find((query) => query.localId === (batch ? "owner.read" : "item.read"))!;
          const provider = new Hono<AuthContext>().post(
            `/api/_internal/capabilities/v1/queries/${query.localId}`,
            requireInvocation(() => ({
              targetAppId: appId,
              operation: `capability.query:${query.localId}`,
              schemaHash: query.schemaHash,
            })),
            async (c) => {
              const requestId = c.get("actor").delegation?.requestId;
              expect(requestId).toBeString();
              if (requestId) calls.set(requestId, (calls.get(requestId) ?? 0) + 1);
              expect(c.get("actor")).toMatchObject({ kind: "user", user: { id: manager } });
              expect(c.get("accessSubject")).toEqual(context().authority.accessSubject);
              expect(c.get("actor").delegation?.parentInvocationId).toBeUndefined();
              expect(c.req.header("cookie")).toBeUndefined();
              expect(c.req.header("authorization")).not.toContain("session_token");
              if (ownerDelayMs) {
                // fixed wait: model a healthy provider taking 50 ms for its domain read.
                await new Promise<void>((resolve) => setTimeout(resolve, ownerDelayMs));
              }
              const body = await c.req.json<{ input: { id: string; owners: { type: string; id: string }[] } }>();
              if (batch) {
                const items = body.input.owners
                  .filter(
                    (ref) =>
                      !(boundary && ref.id.startsWith("boundary-") && Number(ref.id.slice(9)) <= 100) &&
                      !(refused && ref.id === "private-1"),
                  )
                  .map((ref) => ({ ref, title: "Fixture place" }));
                if (invalidProjection === "foreign") items.push({ ref: { type: "fixture0.item", id: "unrequested" }, title: "Hidden" });
                if (invalidProjection === "duplicate" && items[0]) items.push(items[0]);
                return c.json({
                  data: { items },
                });
              }
              if (boundary && body.input.id.startsWith("boundary-") && Number(body.input.id.slice(9)) <= 100)
                return c.json({ code: "NOT_FOUND", message: "Resource not found" }, 404);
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
              invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
              capabilities: { protocolVersion: 3, manifestHash: manifest.manifestHash },
            },
          });
          await capabilityRegistry().upsert({ key: `capabilities/${appId}`, value: { appId, manifest } });
        }
        // Warm registry, signer and verifier caches exactly as a running Core has them.
        if (batch)
          expect(
            (await access.readCodeOwners([{ type: "fixture0.item", id: "private-0" }], { ...context(), requestId: "batch-warm" }))?.size,
          ).toBe(1);
        if (!batch)
          expect(
            await access.readCodeOwner({ kind: "resource", ref: { type: "fixture0.item", id: "private-0" } }, context()),
          ).toMatchObject({ admin: true });
        // Transport identity and SQL shape are independent of runner throughput.
        // Real deadlines are checked by the stalled-provider tests and load phase.
        jest.useFakeTimers();
        const meter = await meterSql();
        try {
          const statements = await meter.during(async () => {
            const page = await listManagedOverviewCode({}, { ...context(), requestId: "overview-meter" });
            expect(page.partial).toBe(false);
            expect(page.items).toHaveLength(50);
            expect(calls.get("overview-meter")).toBe(expectedCalls);
          });
          expect(statements.filter((statement) => statement.startsWith("SELECT c.*,"))).toHaveLength(1);
          // Includes BEGIN/COMMIT and statement_timeout: 1 candidate read,
          // (batch: 3, legacy: 50) × 10 Core issuance/history and × 2 receiver rechecks.
          expect(statements).toHaveLength(batch ? 37 : 601);
          console.info(
            "overview complete root boundary SQL",
            statements.length,
            JSON.stringify(Object.fromEntries([...new Set(statements)].map((s) => [s, statements.filter((x) => x === s).length]))),
          );
        } finally {
          await meter.close();
        }
        refused = "FORBIDDEN";
        const denied = await listManagedOverviewCode({}, context());
        refused = "NOT_FOUND";
        const missing = await listManagedOverviewCode({}, context());
        expect(denied.items).toHaveLength(50);
        expect(missing.items).toEqual(denied.items);
        expect(denied.partial).toBe(false);
        expect(missing.partial).toBe(false);
        expect(!!denied.nextCursor).toBe(!!missing.nextCursor);
        for (const page of [denied, missing]) {
          expect(Object.keys(page).sort()).toEqual(["items", "nextCursor", "partial"]);
          expect(JSON.stringify(page)).not.toContain('private-1"');
          expect(JSON.stringify(page)).not.toContain('Secret 1"');
        }
        if (batch) {
          for (const invalid of ["foreign", "duplicate"] as const) {
            invalidProjection = invalid;
            await expect(access.readCodeOwners([{ type: "fixture0.item", id: "private-0" }], context())).rejects.toThrow(
              "Invalid Code owner projection",
            );
          }
          invalidProjection = undefined;
          await expect(
            access.readCodeOwners([{ type: "fixture0.item", id: "private-0" }], {
              ...context(),
              authority: { ...context().authority, credentialKind: "invocation" },
            }),
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
        }
        await sql`UPDATE code.codes SET state='deleting' WHERE id=ANY(${sql.array(managed, "text")})`;
        try {
          await sql`INSERT INTO auth.service_accounts(name,kind,title,handle)
          SELECT 'code:fixture'||(g%3)||'.item:boundary-'||g,'code','Fixture','code-'||lpad((20000+g)::text,10,'0') FROM generate_series(1,101) g`;
          await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,title,service_account_id)
          SELECT 'c_b'||lpad(g::text,5,'0'),'resource','fixture'||(g%3)||'.item','boundary-'||g,'Boundary',sa.id
          FROM generate_series(1,101) g JOIN auth.service_accounts sa ON sa.name='code:fixture'||(g%3)||'.item:boundary-'||g`;
          boundary = true;
          const worst = await meterSql();
          let nextCursor: string | null = null;
          try {
            const statements = await worst.during(async () => {
              const page = await listManagedOverviewCode({}, { ...context(), requestId: "overview-worst" });
              expect(page.items).toEqual([]);
              expect(page.partial).toBe(false);
              expect(page.nextCursor).toBeString();
              nextCursor = page.nextCursor;
            });
            expect(calls.get("overview-worst")).toBe(expectedCalls * 2);
            expect(statements.filter((statement) => statement.startsWith("SELECT c.*,"))).toHaveLength(2);
            // Worst page: 2 candidate queries + (batch: 6, legacy: 100) × 10
            // Core broker/history + × 2 fixture-owner revalidation, including transaction control.
            expect(statements).toHaveLength(batch ? 74 : 1202);
            console.info("overview bounded worst page SQL", statements.length, "owner calls", calls.get("overview-worst"));
          } finally {
            await worst.close();
          }
          const last = await listManagedOverviewCode({ cursor: nextCursor! }, context());
          expect(last.items.map((item) => item.codeId)).toEqual(["c_b00101"]);
          expect(last.nextCursor).toBeNull();
        } finally {
          boundary = false;
          await sql`DELETE FROM code.codes WHERE id LIKE 'c_b%'`;
          await sql`DELETE FROM auth.service_accounts WHERE name LIKE 'code:fixture%.item:boundary-%'`;
          await sql`UPDATE code.codes SET state='draft' WHERE id=ANY(${sql.array(managed, "text")})`;
        }
        jest.useRealTimers();
        // Equal healthy-provider latency on both contracts: keep the actual 400/800 ms deadlines.
        refused = undefined;
        ownerDelayMs = 50;
        const loadStart = performance.now();
        const loaded = await listManagedOverviewCode({}, { ...context(), requestId: "overview-healthy-latency" });
        console.info(
          "overview healthy-provider latency comparison",
          JSON.stringify({
            batch,
            providerReadMs: ownerDelayMs,
            elapsed: performance.now() - loadStart,
            admitted: loaded.items.length,
            partial: loaded.partial,
            ownerCalls: calls.get("overview-healthy-latency"),
            apps: 3,
          }),
        );
        // Healthy batches must remain complete with the real deadlines; legacy capacity is diagnostic.
        // Keep elapsed times diagnostic and exact transport behavior pinned by the fake-clock phase.
        if (batch) {
          expect(loaded.items).toHaveLength(50);
          expect(loaded.partial).toBe(false);
        }
        expect(calls.get("overview-healthy-latency") ?? 0).toBeLessThanOrEqual(expectedCalls);
        ownerDelayMs = 0;
        // Measure last: aborted samples may finish receiver audit work after their response.
        refused = undefined;
        const samples: number[] = [];
        let incompleteSamples = 0;
        for (let i = 0; i < 20; i++) {
          const requestId = `overview-sample-${i}`;
          const start = performance.now();
          const page = await listManagedOverviewCode({}, { ...context(), requestId });
          const elapsed = performance.now() - start;
          if (page.partial || page.items.length < 50) {
            incompleteSamples++;
            continue;
          }
          samples.push(elapsed);
          expect(page.items).toHaveLength(50);
          expect(calls.get(requestId)).toBe(expectedCalls);
        }
        if (batch) expect(samples.length).toBeGreaterThan(0);
        samples.sort((a, b) => a - b);
        console.info(
          "overview VM complete root issuance, receiver verification and HTTP fixture",
          JSON.stringify({
            p50: samples[Math.ceil(samples.length * 0.5) - 1] ?? null,
            p95: samples[Math.ceil(samples.length * 0.95) - 1] ?? null,
            completeSamples: samples.length,
            incompleteSamples,
            ownerCalls: expectedCalls,
            apps: 3,
          }),
        );
      } finally {
        jest.useRealTimers();
        for (const server of servers) await server.stop(true);
        await identity.stop(true);
        if (originalJwks === undefined) delete process.env.CLOUD_IDENTITY_JWKS_ORIGIN;
        else process.env.CLOUD_IDENTITY_JWKS_ORIGIN = originalJwks;
        invalidateIdentityRuntimeConfig();
        clearIdentityKeyCachesForTest();
        clearInvocationVerifierCachesForTest();
        setSystemTime(fixed);
      }
    }, 30_000);
});
