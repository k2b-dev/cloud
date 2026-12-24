import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import * as capabilities from "@k2b/cloud/capabilities/server";
import * as cloudServer from "@k2b/cloud/server";
import { type AuthContext, auth, type RequestAuthority } from "@k2b/cloud/server";
import { Hono } from "hono";
import { z } from "zod";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useFreshDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { createCodeUsageRoutes } from "../api/code-usage";
import { migrate as migrateAuth } from "../migrate/core/auth";
import { migrate as migrateCode } from "../migrate/core/code";
import { migrate as migrateJobs } from "../migrate/core/code-jobs";
import { migrate as migratePolicy } from "../migrate/core/code-policy";
import { migrate as migrateScheduling } from "../migrate/core/code-scheduling";
import { migrate as migrateEvents } from "../migrate/core/events";
import { migrate as migrateSettings } from "../migrate/core/settings";
import * as access from "./access";
import { appendCodeCall, finishCodeCall } from "./store";
import { findCodeUsage, readCodeUsage } from "./usage";
import { codeUsageRoute } from "./usage-contracts";

const viewer = "11111111-1111-4111-8111-111111111111";
const owner = "22222222-2222-4222-8222-222222222222";
const base = { type: "pulse.base", id: "Base01" };
const fields = [
  { capability: "pulse.base.read", field: "id" },
  { capability: "pulse.sql.run", field: "baseId" },
];
const now = new Date("2026-11-21T12:00:00.000Z");
const since = new Date("2026-10-22T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);

const authority: RequestAuthority = {
  actor: {
    kind: "user",
    user: {
      id: viewer,
      uid: "viewer",
      displayName: "Viewer Person",
      roles: ["user"],
      profile: "user",
      provider: "local",
      givenname: "Viewer",
      sn: "Person",
      mail: null,
      avatarHash: null,
      ipa: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
    },
  },
  accessSubject: { type: "user", userId: viewer },
  credentialKind: "session",
  scopes: [],
};
const context = { authority, locale: "en" };
suiteFor("database")("Code usage of one resource (K1)", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  const runs = new Map<string, string>();
  /** One Code with one running run; `active: false` leaves it a draft. */
  const code = async (id: string, userId: string, active = true) => {
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title) VALUES(${id},'person',${userId}::uuid,${`Title ${id}`})`;
    const [version] = await sql<{ id: string }[]>`INSERT INTO code.versions
      (code_id,number,source_files,bundle,source_hash,bundle_hash,source_bytes,bundle_bytes,created_by)
      VALUES(${id},1,'{"code.ts":"fixture"}'::jsonb,'fixture',${"a".repeat(64)},${"b".repeat(64)},7,7,${userId}::uuid) RETURNING id`;
    if (active) await sql`UPDATE code.codes SET state='active',active_version_id=${version!.id}::uuid WHERE id=${id}`;
    const [run] = await sql<{ id: string }[]>`INSERT INTO code.runs(code_id,version_id,trigger,entrypoint,payload_bytes,calls_limit)
      VALUES(${id},${version!.id}::uuid,'manual','run',32768,40) RETURNING id`;
    await sql`UPDATE code.runs SET state='running',started_at=clock_timestamp() WHERE id=${run!.id}::uuid`;
    runs.set(id, run!.id);
  };
  const call = async (
    codeId: string,
    kind: "query" | "action",
    capability: string,
    target: { type: string; id: string } | null,
    input: unknown,
    state: "succeeded" | "failed" | "running",
    endedAt: Date,
    refs: Record<string, { type: string; id: string }> = {},
  ) => {
    const runId = runs.get(codeId)!;
    const ordinal = await sql.begin((tx) => appendCodeCall({ runId, kind, call: { capability, target, refs, input } }, tx));
    if (state !== "running")
      await sql.begin((tx) =>
        finishCodeCall({ runId, ordinal, state, result: state === "succeeded" ? { ok: true } : { ok: false }, endedAt }, tx),
      );
  };

  beforeAll(async () => {
    setSystemTime(now);
    database = await useFreshDatabase("core_code_usage");
    for (const migrate of [migrateAuth, migrateEvents, migrateSettings, migrateCode, migratePolicy, migrateScheduling, migrateJobs])
      await migrate();
    await sql`INSERT INTO auth.users(id,uid,provider,profile,display_name) VALUES
      (${viewer}::uuid,'viewer','local','user','Viewer Person'),(${owner}::uuid,'owner','local','user','')`;
    for (const id of ["c_usetarget", "c_useref", "c_useinput", "c_usemiss"]) await code(id, id === "c_usetarget" ? viewer : owner);
    await code("c_usedraft", owner, false);

    // The target of a Query; the newest of two matching calls counts.
    await call("c_usetarget", "query", "pulse.base.sql.run", base, { sql: "SELECT 1" }, "succeeded", hoursAgo(5));
    await call("c_usetarget", "query", "pulse.base.sql.run", base, { sql: "SELECT 2" }, "succeeded", hoursAgo(1));
    // A ref of a Query.
    await call("c_useref", "query", "pulse.panel.read", { type: "pulse.panel", id: "P1" }, {}, "succeeded", hoursAgo(2), {
      base,
    });
    // An app-wide Query that names the base in a declared input field.
    await call("c_useinput", "query", "pulse.sql.run", null, { baseId: "Base01", sql: "SELECT 1" }, "succeeded", hoursAgo(3));
    // None of these read the base.
    await call("c_usemiss", "query", "pulse.base.sql.run", base, { sql: "x" }, "failed", hoursAgo(1));
    await call("c_usemiss", "action", "pulse.alert.save", base, { name: "n", sql: "x" }, "succeeded", hoursAgo(1));
    await call("c_usemiss", "query", "pulse.base.sql.run", base, { sql: "x" }, "running", hoursAgo(1));
    await call("c_usemiss", "query", "pulse.base.sql.run", { type: "pulse.base", id: "Base02" }, { sql: "x" }, "succeeded", hoursAgo(1));
    await call("c_usemiss", "query", "pulse.base.list", null, { query: "Base01" }, "succeeded", hoursAgo(1));
    // A field that names the base only counts on an app-wide Query, never beside another target.
    await call("c_usemiss", "query", "pulse.sql.run", { type: "pulse.source", id: "S1" }, { baseId: "Base01" }, "succeeded", hoursAgo(1));
    await call("c_usemiss", "query", "pulse.sql.run", null, { baseId: 7 }, "succeeded", hoursAgo(1));
    await call("c_usemiss", "query", "pulse.base.sql.run", base, { sql: "old" }, "succeeded", new Date(since.getTime() - 60_000));
    await call("c_usedraft", "query", "pulse.base.sql.run", base, { sql: "x" }, "succeeded", hoursAgo(1));
  });
  afterAll(async () => {
    setSystemTime();
    await database?.drop();
  });

  test("resource usage includes manually paused pages and excludes policy pauses", async () => {
    try {
      await sql`UPDATE code.codes SET state='paused',pause_reason='manual' WHERE id='c_usetarget'`;
      expect((await findCodeUsage({ ref: base, fields, since }, context)).map((row) => row.id)).toContain("c_usetarget");
      await sql`UPDATE code.codes SET pause_reason='policy_changed' WHERE id='c_usetarget'`;
      expect((await findCodeUsage({ ref: base, fields, since }, context)).map((row) => row.id)).not.toContain("c_usetarget");
    } finally {
      await sql`UPDATE code.codes SET state='active',pause_reason=NULL WHERE id='c_usetarget'`;
    }
  });
  test("target, ref and named input field match in one statement; failed, running, action, other, old and draft calls do not", async () => {
    const meter = await meterSql();
    try {
      let rows: Awaited<ReturnType<typeof findCodeUsage>> = [];
      const statements = await meter.during(async () => {
        rows = await findCodeUsage({ ref: base, fields, since }, context);
      });
      expect(statements).toHaveLength(1);
      expect(rows.map((row) => [row.id, row.last_called_at.toISOString()])).toEqual([
        ["c_usetarget", hoursAgo(1).toISOString()],
        ["c_useref", hoursAgo(2).toISOString()],
        ["c_useinput", hoursAgo(3).toISOString()],
      ]);
      // Candidates contain binding metadata and grants, never titles, owner names or manifests.
      expect(rows.every((row) => !("title" in row) && !("owner_name" in row) && !("manifest" in row))).toBe(true);
      // Without the declared field the app-wide Query names no resource.
      const narrow = await findCodeUsage({ ref: base, fields: [], since }, context);
      expect(narrow.map((row) => row.id)).toEqual(["c_usetarget", "c_useref"]);
      expect(await findCodeUsage({ ref: base, fields, since: hoursAgo(1.5) }, context)).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });

  test("the whole answer costs two statements when the person owns the only openable Code", async () => {
    const facts = spyOn(capabilities, "getCapabilityCodeReadFacts").mockResolvedValue({
      inputRefs: { "pulse.base.read": { id: "pulse.base" }, "pulse.sql.run": { baseId: "pulse.base" } },
      typeReaders: { "pulse.base": "base.read" },
      publicRoutes: false,
    });
    const invoke = spyOn(capabilities, "invokeCapabilityWithDataSchema").mockResolvedValue({
      ok: true,
      data: { data: { view: { title: "Base", permission: "read" } } },
    } as never);
    const meter = await meterSql();
    try {
      let answer: Awaited<ReturnType<typeof readCodeUsage>> | undefined;
      const statements = await meter.during(async () => {
        answer = await readCodeUsage(
          { ref: base, now },
          { authority, locale: "en" },
          // Only the person's own Code: its permission needs no statement.
          { find: async (input, ctx) => (await findCodeUsage(input, ctx)).filter((row) => row.id === "c_usetarget") },
        );
      });
      expect(statements).toHaveLength(2);
      expect(answer).toEqual({
        items: [
          {
            codeId: "c_usetarget",
            title: "Title c_usetarget",
            kind: "automation",
            owner: "Viewer Person",
            lastCalledAt: hoursAgo(1).toISOString(),
            href: "/app/assistant/code/c_usetarget",
          },
        ],
        others: 0,
        since: since.toISOString(),
      });
    } finally {
      await meter.close();
      facts.mockRestore();
      invoke.mockRestore();
    }
  });

  test("Codes the person may not open are counted without names", async () => {
    const facts = spyOn(capabilities, "getCapabilityCodeReadFacts").mockResolvedValue({
      inputRefs: { "pulse.sql.run": { baseId: "pulse.base" } },
      typeReaders: { "pulse.base": "base.read" },
      publicRoutes: false,
    });
    const invoke = spyOn(capabilities, "invokeCapabilityWithDataSchema").mockResolvedValue({
      ok: true,
      data: { data: { view: { title: "Base", permission: "read" } } },
    } as never);
    try {
      const answer = await readCodeUsage({ ref: base, now }, { authority, locale: "en" });
      expect(answer.items.map((item) => item.codeId)).toEqual(["c_usetarget"]);
      expect(answer.others).toBe(2);
      expect(JSON.stringify(answer)).not.toContain("c_useref");
    } finally {
      facts.mockRestore();
      invoke.mockRestore();
    }
  });
  test("HTTP usage preserves names, ordering and unnamed others across grant changes", async () => {
    const facts = spyOn(capabilities, "getCapabilityCodeReadFacts").mockResolvedValue({
      inputRefs: { "pulse.sql.run": { baseId: "pulse.base" } },
      typeReaders: { "pulse.base": "base.read" },
      publicRoutes: false,
    });
    const invoke = spyOn(capabilities, "invokeCapabilityWithDataSchema").mockResolvedValue({
      ok: true,
      data: { data: { view: { title: "Base", permission: "read" } } },
    });
    const authenticate = spyOn(auth, "requireRole").mockReturnValue(async (_c, next) => next());
    const router = new Hono<AuthContext>()
      .use("*", async (c, next) => {
        if (authority.actor.kind !== "user") throw new Error("Expected person fixture");
        c.set("user", authority.actor.user);
        c.set("actor", authority.actor);
        c.set("accessSubject", authority.accessSubject);
        c.set("credentialKind", "session");
        await next();
      })
      .route("/usage", createCodeUsageRoutes());
    const [grant] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,permission) VALUES(${viewer}::uuid,'read') RETURNING id`;
    if (!grant) throw new Error("Missing fixture grant");
    await sql`INSERT INTO code.shares(code_id,access_id) VALUES('c_useref',${grant.id}::uuid)`;
    try {
      for (const permission of ["read", "write", "none"] as const) {
        await sql`UPDATE auth.access SET permission=${permission} WHERE id=${grant.id}::uuid`;
        const response = await router.request("/usage?type=pulse.base&id=Base01");
        expect(response.status).toBe(200);
        const answer = z.object({ data: codeUsageRoute.data }).parse(await response.json()).data;
        expect(answer.items.map((item) => item.codeId)).toEqual(permission === "none" ? ["c_usetarget"] : ["c_usetarget", "c_useref"]);
        expect(answer.others).toBe(permission === "none" ? 2 : 1);
        expect(answer.items.map((item) => item.owner)).toEqual(permission === "none" ? ["Viewer Person"] : ["Viewer Person", "owner"]);
        expect(JSON.stringify(answer)).not.toContain("c_useinput");
      }
    } finally {
      await sql`DELETE FROM code.shares WHERE access_id=${grant.id}::uuid`;
      facts.mockRestore();
      invoke.mockRestore();
      authenticate.mockRestore();
    }
  });
  test("HTTP usage retains shared resource Codes while owner names follow the one current reader answer", async () => {
    const id = "c_useresource";
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind)
      VALUES('code:mail.mailbox:usage-owner','code') RETURNING id`;
    if (!account) throw new Error("Missing fixture account");
    await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,service_account_id,title)
      VALUES(${id},'resource','mail.mailbox','usage-owner',${account.id}::uuid,'Shared resource Code')`;
    const [version] = await sql<{ id: string }[]>`INSERT INTO code.versions
      (code_id,number,source_files,bundle,source_hash,bundle_hash,source_bytes,bundle_bytes,created_by)
      VALUES(${id},1,'{"code.ts":"fixture"}'::jsonb,'fixture',${"a".repeat(64)},${"b".repeat(64)},7,7,${owner}::uuid) RETURNING id`;
    if (!version) throw new Error("Missing fixture version");
    await sql`UPDATE code.codes SET state='active',active_version_id=${version.id}::uuid WHERE id=${id}`;
    const [run] = await sql<{ id: string }[]>`INSERT INTO code.runs(code_id,version_id,trigger,entrypoint,payload_bytes,calls_limit)
      VALUES(${id},${version.id}::uuid,'manual','run',32768,40) RETURNING id`;
    if (!run) throw new Error("Missing fixture run");
    await sql`UPDATE code.runs SET state='running',started_at=clock_timestamp() WHERE id=${run.id}::uuid`;
    runs.set(id, run.id);
    await call(id, "query", "pulse.base.sql.run", base, {}, "succeeded", hoursAgo(1.5));
    const [grant] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,permission) VALUES(${viewer}::uuid,'read') RETURNING id`;
    if (!grant) throw new Error("Missing fixture grant");
    await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${id},${grant.id}::uuid)`;
    const facts = spyOn(capabilities, "getCapabilityCodeReadFacts").mockResolvedValue({
      inputRefs: { "pulse.sql.run": { baseId: "pulse.base" } },
      typeReaders: { "pulse.base": "base.read" },
      publicRoutes: false,
    });
    const invoke = spyOn(capabilities, "invokeCapabilityWithDataSchema").mockResolvedValue({
      ok: true,
      data: { data: { view: { title: "Base", permission: "read" } } },
    });
    const ownerRead = spyOn(access, "readCodeOwner");
    const typeTitle = spyOn(cloudServer, "codeOwnerKindTitle").mockResolvedValue("Mailbox");
    const authenticate = spyOn(auth, "requireRole").mockReturnValue(async (_c, next) => next());
    const router = new Hono<AuthContext>()
      .use("*", async (c, next) => {
        if (authority.actor.kind !== "user") throw new Error("Expected person fixture");
        c.set("user", authority.actor.user);
        c.set("actor", authority.actor);
        c.set("accessSubject", authority.accessSubject);
        c.set("credentialKind", "session");
        await next();
      })
      .route("/usage", createCodeUsageRoutes());
    try {
      for (const permission of ["read", "write"] as const) {
        await sql`UPDATE auth.access SET permission=${permission} WHERE id=${grant.id}::uuid`;
        for (const outcome of ["refused", "unavailable", "readable"] as const) {
          ownerRead.mockClear();
          ownerRead.mockImplementation(async (owner) => {
            expect(owner).toEqual({ kind: "resource", ref: { type: "mail.mailbox", id: "usage-owner" } });
            if (outcome === "unavailable") throw new access.CodeOwnerUnavailableError("Owner reader unavailable");
            return outcome === "readable" ? { title: "Private mailbox name", admin: false } : null;
          });
          const response = await router.request("/usage?type=pulse.base&id=Base01");
          expect(response.status).toBe(200);
          const answer = z.object({ data: codeUsageRoute.data }).parse(await response.json()).data;
          expect(answer.items.map((item) => item.codeId)).toEqual(["c_usetarget", id]);
          expect(answer.items.map((item) => item.lastCalledAt)).toEqual([hoursAgo(1).toISOString(), hoursAgo(1.5).toISOString()]);
          expect(answer.others).toBe(2);
          expect(answer.items[1]?.owner).toBe(outcome === "readable" ? "Private mailbox name" : "Mailbox");
          if (outcome !== "readable") expect(JSON.stringify(answer)).not.toContain("Private mailbox name");
          expect(JSON.stringify(answer)).not.toContain("c_useref");
          expect(JSON.stringify(answer)).not.toContain("c_useinput");
          expect(ownerRead).toHaveBeenCalledTimes(1);
        }
      }
    } finally {
      await sql`DELETE FROM code.codes WHERE id=${id}`;
      await sql`DELETE FROM auth.access WHERE id=${grant.id}::uuid`;
      facts.mockRestore();
      invoke.mockRestore();
      ownerRead.mockRestore();
      typeTitle.mockRestore();
      authenticate.mockRestore();
    }
  });
  test("usage grants stay in one statement for 1, 10 and 50 shared candidates", async () => {
    const ref = { ...base, id: "Budget" };
    const facts = spyOn(capabilities, "getCapabilityCodeReadFacts").mockResolvedValue({
      inputRefs: {},
      typeReaders: { "pulse.base": "base.read" },
      publicRoutes: false,
    });
    const invoke = spyOn(capabilities, "invokeCapabilityWithDataSchema").mockResolvedValue({
      ok: true,
      data: { data: { view: { title: "Base", permission: "read" } } },
    });
    const meter = await meterSql();
    let created = 0;
    try {
      for (const count of [1, 10, 50]) {
        while (created < count) {
          const id = `c_usebudget${String(created++).padStart(3, "0")}`;
          await code(id, owner);
          await call(id, "query", "pulse.base.sql.run", ref, {}, "succeeded", hoursAgo(1));
          const [grant] = await sql<
            { id: string }[]
          >`INSERT INTO auth.access(user_id,permission) VALUES(${viewer}::uuid,'read') RETURNING id`;
          if (!grant) throw new Error("Missing fixture grant");
          await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${id},${grant.id}::uuid)`;
        }
        const statements = await meter.during(async () => {
          const answer = await readCodeUsage({ ref, now }, context);
          expect(answer.items).toHaveLength(count);
          expect(answer.others).toBe(0);
        });
        expect(statements).toHaveLength(2);
        expect(statements.filter((query) => query.startsWith("SELECT c.id,c.owner_kind"))).toHaveLength(1);
      }
      await sql`DELETE FROM code.shares WHERE code_id LIKE 'c_usebudget%'`;
      const denied = await meter.during(async () => {
        const answer = await readCodeUsage({ ref, now }, context);
        expect(answer.items).toEqual([]);
        expect(answer.others).toBe(50);
      });
      expect(denied).toHaveLength(1);
    } finally {
      await meter.close();
      facts.mockRestore();
      invoke.mockRestore();
    }
  });
});
