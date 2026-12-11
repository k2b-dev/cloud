import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, User } from "@k2b/cloud/contracts";
import { CAPABILITY_MAX_RESULT_BYTES } from "@k2b/cloud/contracts";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { aiCapabilities } from "../capabilities";
import { migrate as migrateAudit } from "../migrate/core/audit";
import { migrate as migrateAuth } from "../migrate/core/auth";
import { migrate as migrateCode } from "../migrate/core/code";
import { migrate as migrateActivation } from "../migrate/core/code-activation";
import { migrate as migratePolicy } from "../migrate/core/code-policy";
import type { CodeContext } from "./access";
import type { Code, CodeRun } from "./contracts";
import { resolveCodePermissions } from "./permissions";
import {
  CODE_ROUTE_COUNT_ITEMS,
  codeRouteRunCountsQuery,
  codeRunCountContracts,
  codeRunFailuresQuery,
  countCodeRouteRuns,
  countCodeRunFailures,
  queryCodeRunFailures,
} from "./run-counts";
import { CODE_SETTINGS, codeSettings } from "./settings";
import { addCodeShare, createCode, createCodeVersion, readCode } from "./store";

const fixed = new Date("2026-10-31T12:00:00.000Z");
const ids = {
  owner: "11111111-1111-4111-8111-111111111111",
  reader: "22222222-2222-4222-8222-222222222222",
  stranger: "33333333-3333-4333-8333-333333333333",
};
const person = (id: string): User => ({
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
const ctx = (id = ids.owner): CodeContext => ({
  authority: {
    actor: { kind: "user", user: person(id) },
    accessSubject: { type: "user", userId: id },
    credentialKind: "session",
    scopes: [],
  },
  locale: "en",
});
const queryContext = (context: CodeContext): CapabilityExecutionContext => ({
  ...context,
  actor: context.authority.actor,
  accessSubject: context.authority.accessSubject,
  user: context.authority.actor.kind === "user" ? context.authority.actor.user : null,
  locale: context.locale ?? "en",
  requestId: "run-counts-test",
  origin: "http",
  signal: new AbortController().signal,
});
const route = (entrypoint: string) => ({ kind: "route", entrypoint, route: { method: "GET", path: `/${entrypoint}`, public: false } });

databaseSuite()("Code failure and route counts", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  let settings: ReturnType<typeof spyOn<typeof codeSettings, "get">>;
  let code: Code;
  let versionId: string;
  let latestFailureId: string;
  let sequence = 0;
  const version = async (
    codeId: string,
    entrypoints: Array<ReturnType<typeof route> | { kind: "manual"; entrypoint: string }>,
    baseVersionId: string | null = null,
  ) =>
    createCodeVersion(
      {
        codeId,
        sourceFiles: { "code.ts": "export {};" },
        bundle: "export {};",
        manifest: { entrypoints },
        baseVersionId,
      },
      await resolveCodePermissions(codeId, ctx(), "write"),
    );
  const run = async (
    state: CodeRun["state"],
    at: string,
    entrypoint = "page",
    trigger: CodeRun["trigger"] = "path",
    outcome: string | null = null,
  ) => {
    const id = `00000000-0000-4000-8000-${(++sequence).toString(16).padStart(12, "0")}`;
    const ended = ["failed", "cancelled", "skipped", "succeeded"].includes(state) ? at : null;
    await sql`INSERT INTO code.runs(id,code_id,version_id,trigger,entrypoint,state,outcome,created_at,ended_at,payload_bytes,calls_limit)
      VALUES(${id}::uuid,${code.id},${versionId}::uuid,${trigger},${entrypoint},${state},${outcome},${at}::timestamptz,${ended}::timestamptz,32768,200)`;
    return id;
  };
  beforeAll(async () => {
    setSystemTime(fixed);
    database = await useFreshDatabase("core_code_run_counts");
    await migrateAuth();
    await migrateAudit();
    await migrateCode();
    await migrateActivation();
    await migratePolicy();
    for (const [name, id] of Object.entries(ids))
      await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${id}::uuid,${name},'local','user')`;
    settings = spyOn(codeSettings, "get").mockImplementation(async (key) => {
      const definition = Object.entries(CODE_SETTINGS).find(([name]) => name === key)?.[1];
      if (!definition) throw new Error(`Unexpected setting ${key}`);
      return definition.default;
    });
    code = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Route counts" }, ctx());
    // Duplicate names cannot multiply counts; historical run names cannot introduce routes.
    versionId = (await version(code.id, [route("page"), route("page"), route("unused"), { kind: "manual", entrypoint: "daily" }])).id;
    await addCodeShare(code.id, { type: "user", userId: ids.reader }, "reader", await resolveCodePermissions(code.id, ctx(), "write"));
    await run("failed", "2026-10-24T11:59:59.999Z"); // Outside the seven-day window.
    await run("failed", "2026-10-24T12:00:00.000Z", "page", "path", "wall_clock_limit");
    await run("succeeded", "2026-10-30T08:00:00.000Z");
    await run("cancelled", "2026-10-30T09:00:00.000Z", "page", "path", "lease_lost");
    await run("failed", "2026-10-31T10:00:00.000Z", "daily", "manual", "memory_limit");
    latestFailureId = await run("failed", "2026-10-31T10:00:00.000Z", "page", "path", "wall_clock_limit");
    await run("queued", "2026-10-31T11:00:00.000Z");
    await run("running", "2026-10-31T11:01:00.000Z");
    await run("skipped", "2026-10-31T11:02:00.000Z");
    await run("succeeded", "2026-10-31T12:00:00.000Z"); // Inclusive upper bound.
    await run("failed", "2026-10-31T12:00:00.001Z"); // Future rows cannot affect a read.
    await run("succeeded", "2026-10-31T11:00:00.000Z", "page", "manual"); // A manual test is no HTTP call.
    await run("succeeded", "2026-10-31T11:00:00.000Z", "removed");
  });
  afterAll(async () => {
    settings?.mockRestore();
    setSystemTime();
    await database?.drop();
  });

  test("counts failures across triggers, newest first with deterministic ties and a localized safe reason", async () => {
    const expected = {
      failed: 4,
      latestFailure: {
        runId: latestFailureId,
        at: "2026-10-31T10:00:00.000Z",
        outcome: "wall_clock_limit",
        reason: "Time limit reached",
      },
    };
    const result = await aiCapabilities.queries["code.run.failures"].run({ codeId: code.id, days: 7 }, queryContext(ctx()));
    expect(result).toMatchObject({ ok: true, data: { data: expected } });
    expect(
      codeRunCountContracts.failures.data.parse(
        await countCodeRunFailures({ codeId: code.id }, await resolveCodePermissions(code.id, ctx(ids.reader), "read")),
      ),
    ).toEqual(expected);
    expect(
      (await countCodeRunFailures({ codeId: code.id, days: 1 }, await resolveCodePermissions(code.id, { ...ctx(), locale: "de" }, "read")))
        .latestFailure?.reason,
    ).toBe("Zeitlimit erreicht");
    expect((await countCodeRunFailures({ codeId: code.id, days: 1 }, await resolveCodePermissions(code.id, ctx(), "read"))).failed).toBe(2);
  });

  test("groups only HTTP calls of manifest routes and retains zero counts", async () => {
    const expected = {
      items: [
        { entrypoint: "page", calls: 8, failed: 3 },
        { entrypoint: "unused", calls: 0, failed: 0 },
      ],
      truncated: false,
    };
    const result = await aiCapabilities.queries["code.run.routes"].run({ codeId: code.id, days: 7 }, queryContext(ctx(ids.reader)));
    expect(result).toMatchObject({ ok: true, data: { data: expected } });
    expect(
      codeRunCountContracts.routes.data.parse(
        await countCodeRouteRuns({ codeId: code.id }, await resolveCodePermissions(code.id, ctx(), "read")),
      ),
    ).toEqual(expected);
    expect((await countCodeRouteRuns({ codeId: code.id, days: 1 }, await resolveCodePermissions(code.id, ctx(), "read"))).items[0]).toEqual(
      {
        entrypoint: "page",
        calls: 5,
        failed: 1,
      },
    );
  });

  test("uses the running manifest ahead of a newer proposal, including while paused", async () => {
    const proposal = await version(code.id, [route("proposal")], versionId);
    await sql`UPDATE code.codes SET active_version_id=${versionId}::uuid,state='paused' WHERE id=${code.id}`;
    try {
      expect(
        (await countCodeRouteRuns({ codeId: code.id }, await resolveCodePermissions(code.id, ctx(), "read"))).items.map(
          (item) => item.entrypoint,
        ),
      ).toEqual(["page", "unused"]);
      await sql`UPDATE code.codes SET active_version_id=NULL,state='draft' WHERE id=${code.id}`;
      expect((await countCodeRouteRuns({ codeId: code.id }, await resolveCodePermissions(code.id, ctx(), "read"))).items).toEqual([
        { entrypoint: "proposal", calls: 0, failed: 0 },
      ]);
    } finally {
      // Other tests keep using the original fixture; versions are immutable.
      await sql`UPDATE code.codes SET active_version_id=${versionId}::uuid,state='active' WHERE id=${code.id}`;
    }
    expect(proposal.number).toBe(2);
  });

  test("returns empty counts without versions or runs, and tolerates a legacy manifest without entrypoints", async () => {
    const empty = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Empty" }, ctx());
    expect(await countCodeRunFailures({ codeId: empty.id }, await resolveCodePermissions(empty.id, ctx(), "read"))).toEqual({
      failed: 0,
      latestFailure: null,
    });
    expect(await countCodeRouteRuns({ codeId: empty.id }, await resolveCodePermissions(empty.id, ctx(), "read"))).toEqual({
      items: [],
      truncated: false,
    });
    await createCodeVersion(
      { codeId: empty.id, sourceFiles: { "code.ts": "export {};" }, bundle: "export {};", manifest: {}, baseVersionId: null },
      await resolveCodePermissions(empty.id, ctx(), "write"),
    );
    expect(await countCodeRouteRuns({ codeId: empty.id }, await resolveCodePermissions(empty.id, ctx(), "read"))).toEqual({
      items: [],
      truncated: false,
    });
  });

  test.each([CODE_ROUTE_COUNT_ITEMS, CODE_ROUTE_COUNT_ITEMS + 1])(
    "bounds a %i-route manifest at the item cap without overflowing the capability result",
    async (length) => {
      const many = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Many routes" }, ctx());
      const routes = Array.from({ length }, (_, i) => {
        const path = `/${i.toString().padStart(199, "0")}`;
        return { kind: "route" as const, entrypoint: `route:DELETE:${path}`, route: { method: "DELETE", path, public: false } };
      });
      await version(many.id, routes);
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          const result = await aiCapabilities.queries["code.run.routes"].run({ codeId: many.id, days: 7 }, queryContext(ctx()));
          const expected = {
            items: routes.slice(0, CODE_ROUTE_COUNT_ITEMS).map(({ entrypoint }) => ({ entrypoint, calls: 0, failed: 0 })),
            truncated: length > CODE_ROUTE_COUNT_ITEMS,
          };
          expect(result).toEqual({ ok: true, data: { data: expected } });
          expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
          // Check the derivation with the largest canonical route names and two maximum PostgreSQL int counts.
          const maximum = {
            ...expected,
            items: expected.items.map((item) => ({ ...item, calls: 2147483647, failed: 2147483647 })),
          };
          expect(Buffer.byteLength(JSON.stringify({ ok: true, data: { data: maximum } }))).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
          expect(codeRunCountContracts.routes.data.parse(expected)).toEqual(expected);
        });
        expect(statements).toHaveLength(4);
      } finally {
        await meter.close();
      }
    },
  );

  test("also bounds serialized bytes for legacy names longer than checker-produced route names", async () => {
    const legacy = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Long legacy route" }, ctx());
    // JSON escaping makes this single name exceed 256 KiB; the manifest itself still fits its 4 MiB limit.
    await version(legacy.id, [route("\u0001".repeat(50000))]);
    const result = await aiCapabilities.queries["code.run.routes"].run({ codeId: legacy.id, days: 7 }, queryContext(ctx()));
    expect(result).toEqual({ ok: true, data: { data: { items: [], truncated: true } } });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
  });

  test("reuses Code authorization and the exact access subject, with bounded windows", async () => {
    for (const count of [countCodeRunFailures, countCodeRouteRuns]) {
      await expect(
        (async () => count({ codeId: code.id }, await resolveCodePermissions(code.id, ctx(ids.stranger), "read")))(),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        (async () => count({ codeId: "c_missing" }, await resolveCodePermissions("c_missing", ctx(), "read")))(),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        (async () => count({ codeId: code.id, days: 8 }, await resolveCodePermissions(code.id, ctx(), "read")))(),
      ).rejects.toThrow();
      await expect(
        (async () => count({ codeId: code.id, days: 0 }, await resolveCodePermissions(code.id, ctx(), "read")))(),
      ).rejects.toThrow();
      await expect(
        (async () => count({ codeId: code.id, days: Number.NaN }, await resolveCodePermissions(code.id, ctx(), "read")))(),
      ).rejects.toThrow();
      // The actor is the reader; grants come only from the request's access subject.
      const differentSubject = ctx(ids.reader);
      differentSubject.authority.accessSubject = { type: "user", userId: ids.stranger };
      await expect(
        (async () => count({ codeId: code.id }, await resolveCodePermissions(code.id, differentSubject, "read")))(),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const noScope = ctx(ids.reader);
      noScope.authority.credentialKind = "oauth";
      await expect(
        (async () => count({ codeId: code.id }, await resolveCodePermissions(code.id, noScope, "read")))(),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  test("adds exactly one statement to the authorized Code read for either query, independent of days", async () => {
    const meter = await meterSql();
    try {
      for (const [context, budget] of [
        [ctx(), 3],
        [ctx(ids.reader), 3],
      ] as const) {
        const base = await meter.during(async () => readCode(code.id, await resolveCodePermissions(code.id, context, "read")));
        expect(base).toHaveLength(budget);
        for (const days of [1, 7])
          for (const count of [countCodeRunFailures, countCodeRouteRuns]) {
            const statements = await meter.during(async () =>
              count({ codeId: code.id, days }, await resolveCodePermissions(code.id, context, "read")),
            );
            expect(statements.length).toBe(base.length + 1);
          }
        console.info(`Code counts SQL budget: readCode=${base.length}, each count=${base.length + 1}`);
      }
    } finally {
      await meter.close();
    }
  });

  test("shares one bounded aggregate across a 50-Code page, preserving zero counts and per-Code newest failures", async () => {
    const emptyIds = Array.from({ length: 49 }, (_, i) => `c_batch${i.toString().padStart(4, "0")}`);
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title)
      SELECT id,'person',${ids.owner}::uuid,'Batch fixture' FROM unnest(${sql.array(emptyIds, "text")}) AS id`;
    const secondId = emptyIds[0]!;
    const secondVersion = await version(secondId, []);
    await sql`INSERT INTO code.runs(code_id,version_id,trigger,entrypoint,state,outcome,created_at,ended_at,payload_bytes,calls_limit)
      VALUES(${secondId},${secondVersion.id}::uuid,'manual','daily','failed','memory_limit',${fixed},${fixed},32768,200)`;
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        const result = await queryCodeRunFailures([code.id, ...emptyIds], 7, "de");
        expect(result.items).toHaveLength(50);
        expect(result.items[0]).toMatchObject({ codeId: code.id, failed: 4, latestFailure: { runId: latestFailureId } });
        expect(result.items[1]).toMatchObject({
          codeId: secondId,
          failed: 1,
          latestFailure: { at: fixed.toISOString(), reason: "Speicherlimit des Runners erreicht" },
        });
        expect(result.items.slice(2)).toEqual(emptyIds.slice(1).map((codeId) => ({ codeId, failed: 0, latestFailure: null })));
      });
      expect(statements).toHaveLength(1);
      expect(
        await meter.during(async () => {
          expect(await queryCodeRunFailures([], 7, "en")).toEqual({ items: [] });
        }),
      ).toHaveLength(0);
      // The bound applies to raw input length: 51 entries are rejected even if the last repeats an authorized ID.
      await expect(queryCodeRunFailures([code.id, ...emptyIds, code.id], 7, "en")).rejects.toThrow();
      await expect(queryCodeRunFailures([code.id], 8, "en")).rejects.toThrow();
    } finally {
      await meter.close();
    }
  });

  test("the existing code/time history index covers the bounded aggregate scans", async () => {
    const noise = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Other history" }, ctx());
    const noiseVersion = await version(noise.id, []);
    await sql`INSERT INTO code.runs(code_id,version_id,trigger,entrypoint,state,outcome,created_at,ended_at,payload_bytes,calls_limit)
      SELECT ${noise.id},${noiseVersion.id}::uuid,'path','page','failed','wall_clock_limit',${fixed}::timestamptz - g * interval '1 minute',${fixed}::timestamptz,32768,200
      FROM generate_series(1,20000) g`;
    await sql`ANALYZE code.runs`;
    const since = new Date(fixed.getTime() - 7 * 86_400_000);
    const failures = await sql`EXPLAIN (FORMAT JSON) ${codeRunFailuresQuery([code.id], since, fixed)}`;
    const routes = await sql`EXPLAIN (FORMAT JSON) ${codeRouteRunCountsQuery(code.id, versionId, since, fixed)}`;
    for (const [name, plan] of [
      ["failures", failures],
      ["route aggregate", routes],
    ]) {
      const text = JSON.stringify(plan);
      expect(text).toContain("runs_code_history");
      console.info(`Code counts EXPLAIN ${name}: ${text}`);
    }
  });
});
