import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, spyOn } from "bun:test";
import { bindProcessSync, getProcessSync, sql, unbindProcessSync } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import type { AuthContext } from "@k2b/cloud/server";
import { type ServiceAccount, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { Hono } from "hono";
import { asCore, bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import api from "../api/v2-retention";
import { gridsCapabilities } from "../capabilities";
import * as auditErasureEngine from "../engine/audit-erasure";
import { auditImageInventory } from "../engine/audit-images";
import { GridsBase } from "../engine/base";
import { advanceDestructionFence } from "../engine/destruction-fence";
import { frozenClock } from "../engine/engine.test-fixture";
import { applySchema } from "../engine/schema-change";
import { GridsDbError } from "../engine/store";
import { activeTableIdentity } from "../engine/table-lifetimes";
import { testUuid } from "../integration-test-utils";
import { startGridsTestSync } from "../sync-test-utils";
import { type BaseCaller, baseCaller, grantBaseAccess } from "./access";
import { testCaller, testIdentity } from "./access.test-fixture";
import * as auditErasure from "./audit-erasure";
import { cleanBaseBackups, createBase, deleteBase, openBase, restoreBackup } from "./bases";
import * as contentDestruction from "./content-destruction";
import { reconcileCopyDestruction, reviewAuditImages, reviewRetainedCopies } from "./content-destruction";
import { DESTRUCTION_LEASE_MS, type DestructionInput, DestructionInputSchema, DestructionSchema } from "./destruction-contracts";
import {
  cancelDestruction,
  createDestruction,
  getDestruction,
  loadDestruction,
  reconcileDestructionItem,
  reconcileDestructions,
  retryDestruction,
  runDestruction,
  startV2Destructions,
  stopV2Destructions,
  submitDestruction,
} from "./destruction-jobs";
import * as destructionState from "./destruction-state";
import { beginAuditDestruction, checkDestructionRestore, prepareAuditDestruction, resetUnstartedContent } from "./destruction-state";
import { PlatformHost } from "./platform-store";
import * as records from "./records";
import { createHold, releaseHold, setRetentionPolicy } from "./retention";
import { installRetentionGuards } from "./retention-guard";

const jobTest = testFor("database", "valkey", "rsql", "nats");
const person = (name: string): User => ({
  id: testUuid(),
  uid: `destruction-${name}`,
  provider: "local",
  profile: "user",
  roles: ["user"],
  givenname: name,
  sn: "Fixture",
  displayName: `${name} Fixture`,
  mail: null,
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
});
const callerOf = (user: User): BaseCaller =>
  testIdentity({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } });
const context = (signal = new AbortController().signal) => ({
  signal,
  heartbeat: async () => {},
  resubmit: (_options: { delayMs: number }) => {},
});
const retentionApi = (caller: BaseCaller) =>
  new Hono<AuthContext>()
    .use("*", async (c, next) => {
      c.set("actor", caller.actor);
      c.set("accessSubject", caller.accessSubject);
      c.set("credentialKind", caller.actor.kind === "user" ? "session" : "api_key");
      c.set("credentialScopes", caller.actor.kind === "service_account" ? caller.actor.scopes : []);
      await next();
    })
    .route("/bases/:id/retention", api);

describe("Grids durable destruction jobs", () => {
  const anna = person("Anna"),
    ben = person("Ben");
  const caller = callerOf(anna),
    other = callerOf(ben);
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  let stopSync: (() => Promise<void>) | undefined;
  const bases: string[] = [];
  beforeAll(async () => {
    if (!testInfra.database || !testInfra.valkey || !testInfra.rsql || !testInfra.nats) return;
    database = await useMigratedDatabase("grids_destruction_jobs");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    createAppEventTestHarness("grids", gridsCapabilities);
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    stopSync = await startGridsTestSync();
    for (const user of [anna, ben])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,display_name) VALUES(${user.id}::uuid,${user.uid},'local','user',${user.displayName})`;
    installRetentionGuards();
  }, 120_000);
  afterEach(async () => {
    await stopV2Destructions();
    setSystemTime();
  });
  afterAll(async () => {
    await stopV2Destructions();
    if (database) for (const id of bases) await deleteBase(id, caller).catch(() => undefined);
    await stopSync?.();
    clearProcessApplicationId();
    await database?.drop();
  }, 120_000);

  const fixture = async (count = 2) => {
    setSystemTime(new Date("2026-12-10T12:00:00Z"));
    const made = await createBase({ name: "Destruction fixture" }, caller);
    if (!made.ok) throw new Error(made.error.message);
    const id = made.data.id;
    bases.push(id);
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const base = new GridsBase(opened.data.store, opened.data.schema, frozenClock());
    await applySchema(
      base,
      { id: `account:${anna.id}` },
      { version: 2, tables: [{ name: "entry", label: "Entries", fields: [{ name: "body", type: "text" }], rules: {} }] },
      { expectVersion: 1, backupName: "job-fixture" },
    );
    const tableId = await activeTableIdentity(base.store, "entry");
    const policy = await setRetentionPolicy(id, "entry", { tableId, revision: 0, minimumDays: 1 }, caller);
    if (!policy.ok) throw new Error(policy.error.message);
    const items = [];
    for (let n = 0; n < count; n++) {
      const record = await base.insert({ id: `account:${anna.id}` }, "entry", { body: "Fictional draft" });
      await base.delete({ id: `account:${anna.id}` }, "entry", record);
      const trash = await base.getTrashed("entry", record);
      if (!trash) throw new Error("Missing fixture tombstone");
      items.push({
        table: "entry",
        tableId,
        recordId: String(record),
        revision: Number(trash.record.revision),
        deletionId: trash.deletion.deletionId,
      });
    }
    return { id, base, input: { id: testUuid(), generation: 0, items } };
  };
  const done = async (id: string) => {
    const deadline = AbortSignal.timeout(15_000);
    while (true) {
      deadline.throwIfAborted();
      const row = await loadDestruction(id);
      if (row && !["running", "queued"].includes(row.status)) return row;
      await Bun.sleep(20);
    }
  };

  const imageTarget = async (f: Awaited<ReturnType<typeof fixture>>) => {
    const page = await auditImageInventory(f.base.store);
    return {
      kind: "audit_images" as const,
      selection: {
        jobId: testUuid(),
        schemaVersion: f.base.schema.version,
        throughAuditId: page.throughAuditId,
        binding: page.binding,
        items: page.entries
          .filter((event) => event.images.before || event.images.after)
          .map((event) => ({
            auditId: event.auditId,
            tableId: f.input.items[0]!.tableId,
            before: event.images.before,
            after: event.images.after && event.successor !== null,
          })),
      },
    };
  };
  const copyTarget = async (f: Awaited<ReturnType<typeof fixture>>) => {
    const copy = await f.base.store.duplicate("content-fixture");
    const reviewed = await reviewRetainedCopies(f.id, caller);
    if (!reviewed.ok) throw new Error(reviewed.error.message);
    const entry = reviewed.data.entries.find((item) => item.object === copy.name)!;
    return { kind: "copy" as const, jobId: testUuid(), object: copy.name, createdAt: entry.createdAt! };
  };
  /** A key without scopes, as Core creates it. */
  const keyOf = async (account: ServiceAccount) => {
    const made = await asCore(() => serviceAccountCredentials.createApiToken({ serviceAccountId: account.id, name: "Key", scopes: null }));
    if (!made.ok) throw new Error(made.error.message);
    return made.data.credential.id;
  };
  /** A program with all rights of Anna, signed in with a real key. */
  const annasProgram = async () => {
    const made = await asCore(() => serviceAccounts.createUserDelegated({ name: "Night script", delegatedUserId: anna.id }));
    if (!made.ok) throw new Error(made.error.message);
    const account = made.data;
    const key = await keyOf(account);
    const program: BaseCaller = testIdentity({
      actor: { kind: "service_account", serviceAccount: account, delegatedUser: anna, scopes: [], unscoped: true, credentialId: key },
      // What the sign-in with an API key sets: the person alone.
      accessSubject: { type: "user", userId: anna.id },
    });
    return { account, key, program };
  };
  const finishSteps = async (id: string, attempt = 1) => {
    for (let n = 0; n < 10; n++) {
      await runDestruction(id, attempt, context());
      const row = (await loadDestruction(id))!;
      if (row.status !== "queued") return row;
    }
    throw new Error("The bounded fixture did not settle");
  };

  jobTest(
    "mixed content jobs finish every confirmed target and preserve audit identities before removing a copy",
    async () => {
      const f = await fixture(1);
      const images = await imageTarget(f);
      const copy = await copyTarget(f);
      const before = await f.base.store.query("SELECT id,at,actor,table_name,row_id,op FROM grids_audit ORDER BY id");
      const selection = { ...f.input, items: [...f.input.items, images, copy] };
      setSystemTime(new Date("2026-12-12T12:00:00Z"));
      await startV2Destructions();
      expect(await createDestruction(f.id, selection, caller)).toMatchObject({ ok: true });
      expect(await done(selection.id)).toMatchObject({
        status: "done",
        results: [{ state: "done" }, { state: "done" }, { state: "done" }],
      });
      expect(await new PlatformHost(async () => 1_048_576).exists(copy.object)).toBe(false);
      expect(
        await f.base.store.query("SELECT id,at,actor,table_name,row_id,op FROM grids_audit WHERE id<=? ORDER BY id", [
          Number(before.at(-1)!.id),
        ]),
      ).toEqual(before);
      expect(
        await f.base.store.query("SELECT id FROM grids_audit WHERE id<=? AND (before IS NOT NULL OR after IS NOT NULL)", [
          Number(before.at(-1)!.id),
        ]),
      ).toHaveLength(1);
      const archived =
        await sql`SELECT audit_id,table_id,table_name,row_id,actor,operation,event FROM grids.copy_audit_metadata WHERE base_id=${f.id}::uuid ORDER BY audit_id`;
      expect(archived).toHaveLength(before.length);
      expect(archived[0]).toMatchObject({ audit_id: String(before[0]!.id), actor: before[0]!.actor, table_id: f.input.items[0]!.tableId });
      expect(JSON.stringify(archived)).not.toContain("Fictional draft");
      expect(archived[1]!.event).toMatchObject({ action: "trash", revision: f.input.items[0]!.revision, changed: [] });
      expect(await sql.begin((tx) => checkDestructionRestore(f.id, tx))).toMatchObject({
        ok: false,
        error: { code: "RESTORE_CONTENT_DESTROYED" },
      });
    },
    30_000,
  );

  jobTest("copy destruction checks every period and Hold at the boundary, and never starts from an unconfigured policy", async () => {
    const f = await fixture(1),
      copy = await copyTarget(f);
    const selection = { ...f.input, items: [copy] };
    setSystemTime(new Date(Date.parse(copy.createdAt) + 86_400_000 - 1));
    await createDestruction(f.id, selection, caller);
    expect(await finishSteps(selection.id)).toMatchObject({
      status: "failed",
      results: [{ state: "failed", error: { code: "RETENTION_PENDING" } }],
    });
    setSystemTime(new Date(Date.parse(copy.createdAt) + 86_400_000));
    const held = await createHold(
      f.id,
      { id: testUuid(), scope: { type: "table", table: "entry", tableId: f.input.items[0]!.tableId }, reason: "Fictional hold" },
      caller,
    );
    if (!held.ok) throw new Error(held.error.message);
    await retryDestruction(f.id, selection.id, caller);
    expect(await finishSteps(selection.id, 2)).toMatchObject({ status: "failed", results: [{ error: { code: "PURGE_HELD" } }] });
    await releaseHold(f.id, held.data.id, { reason: "Fictional release" }, caller);
    await setRetentionPolicy(f.id, "entry", { tableId: f.input.items[0]!.tableId, revision: 1, minimumDays: null }, caller);
    await retryDestruction(f.id, selection.id, caller);
    expect(await finishSteps(selection.id, 3)).toMatchObject({
      status: "failed",
      results: [{ error: { code: "RETENTION_POLICY_REQUIRED" } }],
    });
    await setRetentionPolicy(f.id, "entry", { tableId: f.input.items[0]!.tableId, revision: 2, minimumDays: 1 }, caller);
    await retryDestruction(f.id, selection.id, caller);
    expect(await finishSteps(selection.id, 4)).toMatchObject({ status: "done" });
  });

  jobTest(
    "copy metadata is checkpointed before destruction, and a lost removal completion stays locked until receipt recovery",
    async () => {
      const f = await fixture(1),
        copy = await copyTarget(f);
      setSystemTime(new Date("2026-12-12T12:00:00Z"));
      const selection = { ...f.input, items: [copy] };
      await createDestruction(f.id, selection, caller);
      await runDestruction(selection.id, 1, context()); // intent
      expect(await loadDestruction(selection.id)).toMatchObject({ status: "queued", results: [{ state: "pending" }] });
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => runDestruction(selection.id, 1, context()));
        expect(statements.filter((statement) => statement.includes("INSERT INTO grids.copy_audit_metadata"))).toHaveLength(1);
        expect(statements).toHaveLength(28);
      } finally {
        await meter.close();
      }
      await runDestruction(selection.id, 1, context()); // empty page proves archive complete
      expect(await new PlatformHost(async () => 1_048_576).exists(copy.object)).toBe(true);
      const original = PlatformHost.prototype.remove;
      const lost = spyOn(PlatformHost.prototype, "remove").mockImplementation(async function (this: PlatformHost, ...args) {
        await original.apply(this, args);
        throw new GridsDbError("Lost copy removal completion", "unavailable");
      });
      try {
        await runDestruction(selection.id, 1, context());
      } finally {
        lost.mockRestore();
      }
      expect(await loadDestruction(selection.id)).toMatchObject({ status: "failed", results: [{ state: "unknown" }] });
      expect(await sql.begin((tx) => checkDestructionRestore(f.id, tx))).toMatchObject({
        ok: false,
        error: { code: "RESTORE_DESTRUCTION_UNKNOWN" },
      });
      expect(await sql`SELECT audit_id FROM grids.copy_audit_metadata WHERE base_id=${f.id}::uuid`).toHaveLength(2);
      await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
      await sql`UPDATE auth.access SET permission='read' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
      expect(await reconcileCopyDestruction(f.id, copy, 0, caller, `account:${anna.id}`)).toMatchObject({
        ok: false,
        error: { status: 403 },
      });
      const path = `/bases/${f.id}/retention/jobs/${selection.id}/items/0/reconcile`;
      expect((await retentionApi(caller).request(path, { method: "POST" })).status).toBe(403);
      const routeMeter = await meterSql();
      try {
        const statements = await routeMeter.during(async () => {
          const response = await retentionApi(other).request(path, { method: "POST" });
          expect(response.status).toBe(200);
          expect(await response.json()).toMatchObject({ status: "done", items: [{ state: "done" }] });
        });
        // Includes namespace resolution and idempotent placement deletion after physical absence is proven.
        expect(statements).toHaveLength(40);
      } finally {
        await routeMeter.close();
      }
      expect([...(await sql`SELECT state,resolved_by FROM grids.content_destructions WHERE base_id=${f.id}::uuid`)]).toMatchObject([
        { state: "destroyed", resolved_by: `account:${ben.id}` },
      ]);
      await sql`UPDATE auth.access SET permission='admin' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
      await retryDestruction(f.id, selection.id, caller);
      expect(await finishSteps(selection.id, 2)).toMatchObject({ status: "done" });
    },
  );

  jobTest("cancellation settles a pending copy intent, preserves it, and retry resumes the exact confirmation", async () => {
    const f = await fixture(1),
      copy = await copyTarget(f);
    setSystemTime(new Date("2026-12-12T12:00:00Z"));
    const selection = { ...f.input, items: [copy] };
    await createDestruction(f.id, selection, caller);
    await runDestruction(selection.id, 1, context());
    expect(await cancelDestruction(f.id, selection.id, caller)).toMatchObject({ ok: true, data: { status: "cancelled" } });
    expect(await sql.begin((tx) => checkDestructionRestore(f.id, tx))).toMatchObject({ ok: true });
    expect(await new PlatformHost(async () => 1_048_576).exists(copy.object)).toBe(true);
    await retryDestruction(f.id, selection.id, caller);
    expect(await finishSteps(selection.id, 2)).toMatchObject({ status: "done" });
  });

  jobTest("cancellation after an archive commit resolves the unfinished worker checkpoint as not started", async () => {
    const f = await fixture(1),
      copy = await copyTarget(f);
    setSystemTime(new Date("2026-12-12T12:00:00Z"));
    const selection = { ...f.input, items: [copy] };
    await createDestruction(f.id, selection, caller);
    await runDestruction(selection.id, 1, context()); // intent
    const destroy = contentDestruction.destroyContentTarget;
    const checkpoint = spyOn(contentDestruction, "destroyContentTarget").mockImplementation(async (...args) => {
      const result = await destroy(...args); // archive committed; parent is still running
      expect(result).toMatchObject({ ok: true, data: false });
      expect(await loadDestruction(selection.id)).toMatchObject({ results: [{ state: "running" }] });
      expect(await cancelDestruction(f.id, selection.id, caller)).toMatchObject({
        ok: true,
        data: { status: "cancelled", items: [{ state: "pending", error: null }] },
      });
      return result;
    });
    try {
      await runDestruction(selection.id, 1, context());
    } finally {
      checkpoint.mockRestore();
    }
    expect(await loadDestruction(selection.id)).toMatchObject({ status: "cancelled", results: [{ state: "pending", error: null }] });
    expect([...(await sql`SELECT state,archived_through FROM grids.content_destructions WHERE base_id=${f.id}::uuid`)]).toMatchObject([
      { state: "cancelled", archived_through: "2" },
    ]);
    expect(await sql.begin((tx) => checkDestructionRestore(f.id, tx))).toMatchObject({ ok: true });
    expect(await new PlatformHost(async () => 1_048_576).absent(copy.object, AbortSignal.timeout(5000))).toBe(false);
    expect((await retryDestruction(f.id, selection.id, caller)).ok).toBe(true);
    expect(await finishSteps(selection.id, 2)).toMatchObject({ status: "done", results: [{ state: "done" }] });
  });

  jobTest("cancellation before content preparation proves neither copy nor audit-image effects started", async () => {
    for (const kind of ["copy", "images"]) {
      const f = await fixture(1);
      const target = kind === "copy" ? await copyTarget(f) : await imageTarget(f);
      const selection = { ...f.input, items: [target] };
      setSystemTime(new Date("2026-12-12T12:00:00Z"));
      await createDestruction(f.id, selection, caller);
      const destroy = contentDestruction.destroyContentTarget;
      const checkpoint = spyOn(contentDestruction, "destroyContentTarget").mockImplementation(async (...args) => {
        expect(await cancelDestruction(f.id, selection.id, caller)).toMatchObject({
          ok: true,
          data: { status: "cancelled", items: [{ state: "pending", error: null }] },
        });
        return destroy(...args);
      });
      try {
        await runDestruction(selection.id, 1, context());
      } finally {
        checkpoint.mockRestore();
      }
      expect(await loadDestruction(selection.id)).toMatchObject({ status: "cancelled", results: [{ state: "pending", error: null }] });
      expect(await sql`SELECT state FROM grids.content_destructions WHERE base_id=${f.id}::uuid`).toHaveLength(0);
      expect(await sql.begin((tx) => checkDestructionRestore(f.id, tx))).toMatchObject({ ok: true });
      expect(await f.base.store.query("SELECT id FROM grids_audit WHERE before IS NOT NULL OR after IS NOT NULL")).toHaveLength(2);
      if (target.kind === "copy")
        expect(await new PlatformHost(async () => 1_048_576).absent(target.object, AbortSignal.timeout(5000))).toBe(false);
    }
  });

  jobTest("copy destruction refuses endpoint absence and requires physical absence before completion", async () => {
    const upstream = new URL(requireInfraUrl("rsql"));
    let response: "endpoint_missing" | "accepted_without_removal" | "normal" = "normal";
    let removals = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        if (request.method === "DELETE" && response !== "normal") {
          removals++;
          return response === "endpoint_missing"
            ? Response.json({ error: "not_found", message: "Endpoint not found" }, { status: 404 })
            : new Response(null, { status: 204 });
        }
        return fetch(new Request(new URL(new URL(request.url).pathname, upstream), request));
      },
    });
    const host = new PlatformHost(async () => 1_048_576);
    const owned: string[] = [];
    try {
      await writeKey("rsql.url", server.url.toString());
      await writeKey("rsql.allowed_targets", ["127.0.0.1"]);
      await invalidateSettingsCache(["rsql.url", "rsql.allowed_targets"]);
      for (const failure of ["endpoint_missing", "accepted_without_removal"] as const) {
        const f = await fixture(1),
          copy = await copyTarget(f);
        owned.push(f.id);
        setSystemTime(new Date("2026-12-12T12:00:00Z"));
        const selection = { ...f.input, items: [copy] };
        await createDestruction(f.id, selection, caller);
        for (let step = 0; step < 3; step++) await runDestruction(selection.id, 1, context());
        response = failure;
        await runDestruction(selection.id, 1, context());
        expect(await loadDestruction(selection.id)).toMatchObject({ status: "failed", results: [{ state: "unknown" }] });
        expect(await host.absent(copy.object, AbortSignal.timeout(5000))).toBe(false);
        if (failure === "endpoint_missing") expect(await host.exists(copy.object)).toBe(true);
        expect([...(await sql`SELECT state FROM grids.content_destructions WHERE base_id=${f.id}::uuid`)]).toMatchObject([
          { state: "unknown" },
        ]);
        expect(await cancelDestruction(f.id, selection.id, caller)).toMatchObject({
          ok: true,
          data: { status: "cancelled", items: [{ state: "unknown" }] },
        });
        expect(await reconcileDestructionItem(f.id, selection.id, 0, caller)).toMatchObject({ ok: false, error: { status: 409 } });
        expect(await restoreBackup(f.id, { version: 2, before: 2 }, caller)).toMatchObject({
          ok: false,
          error: { code: "RESTORE_DESTRUCTION_UNKNOWN" },
        });
        response = "normal";
        // Recovery must address the physical namespace even after the earlier answer removed its placement.
        if (failure === "accepted_without_removal") expect(await host.exists(copy.object)).toBe(false);
        expect((await retryDestruction(f.id, selection.id, caller)).ok).toBe(true);
        expect(await finishSteps(selection.id, 2)).toMatchObject({ status: "done", results: [{ state: "done" }] });
        expect(await host.absent(copy.object, AbortSignal.timeout(5000))).toBe(true);
        expect(await host.exists(copy.object)).toBe(false);
      }
      expect(removals).toBe(2);
    } finally {
      response = "normal";
      try {
        for (const id of owned) await host.remove(id);
      } finally {
        await writeKey("rsql.url", upstream.toString().replace(/\/+$/, ""));
        await writeKey("rsql.allowed_targets", [upstream.hostname]);
        await invalidateSettingsCache(["rsql.url", "rsql.allowed_targets"]);
        await server.stop(true);
      }
    }
  });

  jobTest("a colliding child ID cannot borrow or cancel another principal's confirmation", async () => {
    for (const state of ["pending", "unknown"]) {
      const f = await fixture(1),
        copy = await copyTarget(f);
      setSystemTime(new Date("2026-12-12T12:00:00Z"));
      const original = { ...f.input, items: [copy] };
      await createDestruction(f.id, original, caller);
      await runDestruction(original.id, 1, context());
      if (state === "unknown") {
        await runDestruction(original.id, 1, context());
        await runDestruction(original.id, 1, context());
        const remove = PlatformHost.prototype.remove;
        const lost = spyOn(PlatformHost.prototype, "remove").mockImplementation(async function (this: PlatformHost, ...args) {
          await remove.apply(this, args);
          throw new GridsDbError("Lost copy completion", "unavailable");
        });
        try {
          await runDestruction(original.id, 1, context());
        } finally {
          lost.mockRestore();
        }
      } else await sql`UPDATE grids.destruction_jobs SET status='failed' WHERE id=${original.id}::uuid`;
      await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
      const next = { ...original, id: testUuid() };
      await createDestruction(f.id, next, other);
      expect(await finishSteps(next.id)).toMatchObject({ status: "failed", results: [{ state: "failed", error: { status: 409 } }] });
      await cancelDestruction(f.id, next.id, other);
      expect(
        (await retentionApi(other).request(`/bases/${f.id}/retention/jobs/${next.id}/items/0/reconcile`, { method: "POST" })).status,
      ).toBe(409);
      expect([...(await sql`SELECT state,created_by FROM grids.content_destructions WHERE base_id=${f.id}::uuid`)]).toMatchObject([
        { state, created_by: `account:${anna.id}` },
      ]);
      expect(DestructionInputSchema.safeParse({ ...original, items: [copy, { ...copy, jobId: testUuid() }] }).success).toBe(false);
    }
  });

  jobTest("a Hold between the committed start and effect keeps both copy and image confirmations cancellable", async () => {
    for (const kind of ["copy", "images"]) {
      const f = await fixture(1);
      const target = kind === "copy" ? await copyTarget(f) : await imageTarget(f);
      const child = target.kind === "copy" ? target.jobId : target.selection.jobId;
      const selection = { ...f.input, items: [target] };
      setSystemTime(new Date("2026-12-12T12:00:00Z"));
      await sql`CREATE FUNCTION grids.hold_at_content_start() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN INSERT INTO grids.preservation_holds(id,base_id,reason,created_by)
          VALUES(gen_random_uuid(),NEW.base_id,'Fictional concurrent Hold','fixture'); RETURN NEW; END $$`.simple();
      await sql`CREATE TRIGGER hold_at_content_start AFTER UPDATE OF state ON grids.content_destructions FOR EACH ROW
        WHEN (OLD.state='pending' AND NEW.state='unknown') EXECUTE FUNCTION grids.hold_at_content_start()`.simple();
      try {
        await createDestruction(f.id, selection, caller);
        expect(await finishSteps(selection.id)).toMatchObject({
          status: "failed",
          results: [{ state: "failed", error: { code: "PURGE_HELD" } }],
        });
        expect([
          ...(await sql`SELECT state FROM grids.content_destructions WHERE base_id=${f.id}::uuid AND job_id=${child}::uuid`),
        ]).toMatchObject([{ state: "pending" }]);
        expect(await f.base.store.query("SELECT id FROM grids_audit WHERE before IS NOT NULL OR after IS NOT NULL")).toHaveLength(2);
        if (target.kind === "copy") expect(await new PlatformHost(async () => 1_048_576).exists(target.object)).toBe(true);
        await cancelDestruction(f.id, selection.id, caller);
        expect(await sql.begin((tx) => checkDestructionRestore(f.id, tx))).toMatchObject({ ok: true });
      } finally {
        await sql`DROP TRIGGER hold_at_content_start ON grids.content_destructions`.simple();
        await sql`DROP FUNCTION grids.hold_at_content_start()`.simple();
      }
    }
  });

  jobTest("cancellation between committed content start and effect preserves non-execution without clearing a newer parent", async () => {
    for (const kind of ["copy", "images"]) {
      const f = await fixture(1);
      const target = kind === "copy" ? await copyTarget(f) : await imageTarget(f);
      const child = target.kind === "copy" ? target.jobId : target.selection.jobId;
      const selection = { ...f.input, items: [target] };
      setSystemTime(new Date("2026-12-12T12:00:00Z"));
      // Commit the exact cancellation transition with unknown, so effect admission observes it in the next transaction.
      await sql`CREATE FUNCTION grids.cancel_at_content_start() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN UPDATE grids.destruction_jobs SET
          status=CASE WHEN NEW.selection->>'kind'='copy' THEN 'cancelled' ELSE 'cancelling' END,fence=fence+1
          WHERE base_id=NEW.base_id AND status='running'; RETURN NEW; END $$`.simple();
      await sql`CREATE TRIGGER cancel_at_content_start AFTER UPDATE OF state ON grids.content_destructions FOR EACH ROW
        WHEN (OLD.state='pending' AND NEW.state='unknown') EXECUTE FUNCTION grids.cancel_at_content_start()`.simple();
      try {
        await createDestruction(f.id, selection, caller);
        for (let step = 0; step < 4; step++) await runDestruction(selection.id, 1, context());
        expect(await loadDestruction(selection.id)).toMatchObject({
          status: kind === "copy" ? "cancelled" : "cancelling",
          results: [{ state: "pending" }],
        });
        expect([
          ...(await sql`SELECT state FROM grids.content_destructions WHERE base_id=${f.id}::uuid AND job_id=${child}::uuid`),
        ]).toMatchObject([{ state: "cancelled" }]);
      } finally {
        await sql`DROP TRIGGER cancel_at_content_start ON grids.content_destructions`.simple();
        await sql`DROP FUNCTION grids.cancel_at_content_start()`.simple();
      }
      expect(await cancelDestruction(f.id, selection.id, caller)).toMatchObject({
        ok: true,
        data: { status: "cancelled", items: [{ state: "pending" }] },
      });
      expect(await sql.begin((tx) => checkDestructionRestore(f.id, tx))).toMatchObject({ ok: true });
      const hold = await createHold(f.id, { id: testUuid(), scope: { type: "base" }, reason: "Fictional review" }, caller);
      expect(hold.ok).toBe(true);
      if (!hold.ok) throw new Error(hold.error.message);
      expect((await releaseHold(f.id, hold.data.id, { reason: "Review complete" }, caller)).ok).toBe(true);
      expect(await f.base.store.query("SELECT id FROM grids_audit WHERE before IS NOT NULL OR after IS NOT NULL")).toHaveLength(2);
      if (target.kind === "copy") expect(await new PlatformHost(async () => 1_048_576).exists(target.object)).toBe(true);
      const cancelled = (await loadDestruction(selection.id))!;
      const stale = { id: selection.id, attempt: 1, fence: Number(cancelled.fence) - 1, item: 0 };
      const next = { ...selection, id: testUuid() };
      await createDestruction(f.id, next, caller);
      const unavailable = spyOn(PlatformHost.prototype, target.kind === "copy" ? "remove" : "finishErasure").mockRejectedValue(
        new GridsDbError("Unresolved effect", "unavailable"),
      );
      try {
        await finishSteps(next.id);
      } finally {
        unavailable.mockRestore();
      }
      expect(await loadDestruction(next.id)).toMatchObject({ status: "failed", results: [{ state: "unknown" }] });
      const meter = await meterSql();
      try {
        const statements = await meter.during(() => resetUnstartedContent(f.id, child, 0, stale));
        // Base lock, parent fence, conditional reset, BEGIN and COMMIT.
        expect(statements).toHaveLength(5);
      } finally {
        await meter.close();
      }
      expect([
        ...(await sql`SELECT state FROM grids.content_destructions WHERE base_id=${f.id}::uuid AND job_id=${child}::uuid`),
      ]).toMatchObject([{ state: "unknown" }]);
      expect(await sql.begin((tx) => checkDestructionRestore(f.id, tx))).toMatchObject({
        ok: false,
        error: { code: "RESTORE_DESTRUCTION_UNKNOWN" },
      });
      expect(await f.base.store.query("SELECT id FROM grids_audit WHERE before IS NOT NULL OR after IS NOT NULL")).toHaveLength(
        kind === "copy" ? 2 : 1,
      );
      if (target.kind === "copy") expect(await new PlatformHost(async () => 1_048_576).exists(target.object)).toBe(true);
    }
  });

  jobTest("an uncertain copy refuses new Holds and stays locked when its outcome cannot be established", async () => {
    const f = await fixture(1),
      copy = await copyTarget(f);
    setSystemTime(new Date("2026-12-12T12:00:00Z"));
    const selection = { ...f.input, items: [copy] };
    await createDestruction(f.id, selection, caller);
    await runDestruction(selection.id, 1, context());
    await runDestruction(selection.id, 1, context());
    await runDestruction(selection.id, 1, context()); // complete the archive before attempting removal
    const refused = spyOn(PlatformHost.prototype, "remove").mockRejectedValueOnce(new GridsDbError("Unknown removal", "unavailable"));
    try {
      await runDestruction(selection.id, 1, context());
    } finally {
      refused.mockRestore();
    }
    expect(await createHold(f.id, { id: testUuid(), scope: { type: "base" }, reason: "Fictional later Hold" }, caller)).toMatchObject({
      ok: false,
      error: { code: "PURGE_IN_PROGRESS" },
    });
    expect(await loadDestruction(selection.id)).toMatchObject({ status: "failed", results: [{ state: "unknown" }] });
    expect(await sql.begin((tx) => checkDestructionRestore(f.id, tx))).toMatchObject({
      ok: false,
      error: { code: "RESTORE_DESTRUCTION_UNKNOWN" },
    });
    expect(await reconcileCopyDestruction(f.id, copy, 0, caller, `account:${anna.id}`)).toMatchObject({
      ok: false,
      error: { status: 409 },
    });
  });

  jobTest("a timed-out copy removal that commits later cannot be overtaken by a successful Hold", async () => {
    const f = await fixture(1),
      copy = await copyTarget(f);
    setSystemTime(new Date("2026-12-12T12:00:00Z"));
    const selection = { ...f.input, items: [copy] };
    await createDestruction(f.id, selection, caller);
    for (let step = 0; step < 3; step++) await runDestruction(selection.id, 1, context());
    const release = Promise.withResolvers<void>();
    let delayed: Promise<void> | undefined;
    const original = PlatformHost.prototype.remove;
    const timeout = spyOn(PlatformHost.prototype, "remove").mockImplementation(async function (this: PlatformHost, name, options) {
      if (name !== copy.object) return original.call(this, name, options);
      // The server accepted removal but the client timed out before it commits.
      delayed = release.promise.then(() => original.call(this, name, { backup: false }));
      throw new GridsDbError("Copy removal response timed out", "unavailable");
    });
    try {
      await runDestruction(selection.id, 1, context());
      expect(await loadDestruction(selection.id)).toMatchObject({ status: "failed", results: [{ state: "unknown" }] });
      for (const scope of [{ type: "base" as const }, { type: "table" as const, table: "entry", tableId: f.input.items[0]!.tableId }])
        expect(await createHold(f.id, { id: testUuid(), scope, reason: "Fictional preservation" }, caller)).toMatchObject({
          ok: false,
          error: { code: "PURGE_IN_PROGRESS" },
        });
      expect(await new PlatformHost(async () => 1_048_576).exists(copy.object)).toBe(true);
      release.resolve();
      await delayed;
      timeout.mockRestore();
      expect(await new PlatformHost(async () => 1_048_576).exists(copy.object)).toBe(false);
      expect(await reconcileCopyDestruction(f.id, copy, 0, caller, `account:${anna.id}`)).toMatchObject({ ok: true });
      expect((await createHold(f.id, { id: testUuid(), scope: { type: "base" }, reason: "Fictional preservation" }, caller)).ok).toBe(true);
    } finally {
      release.resolve();
      await delayed;
      timeout.mockRestore();
    }
  });

  jobTest("copy absence recovers when namespace deletion succeeds before placement cleanup fails", async () => {
    for (const reconcile of [false, true]) {
      const f = await fixture(1),
        copy = await copyTarget(f);
      setSystemTime(new Date("2026-12-12T12:00:00Z"));
      const selection = { ...f.input, items: [copy] };
      await createDestruction(f.id, selection, caller);
      for (let step = 0; step < 3; step++) await runDestruction(selection.id, 1, context());
      await sql`CREATE FUNCTION grids.refuse_placement_cleanup() RETURNS trigger LANGUAGE plpgsql AS
        'BEGIN RAISE EXCEPTION ''placement cleanup unavailable''; END'`;
      await sql`CREATE TRIGGER refuse_placement_cleanup BEFORE DELETE ON rsql.namespaces
        FOR EACH ROW EXECUTE FUNCTION grids.refuse_placement_cleanup()`.simple();
      try {
        await runDestruction(selection.id, 1, context());
      } finally {
        await sql`DROP TRIGGER refuse_placement_cleanup ON rsql.namespaces`.simple();
        await sql`DROP FUNCTION grids.refuse_placement_cleanup()`.simple();
      }
      expect(await loadDestruction(selection.id)).toMatchObject({ status: "failed", results: [{ state: "unknown" }] });
      const host = new PlatformHost(async () => 1_048_576);
      expect(await host.exists(copy.object)).toBe(true);
      expect(await host.absent(copy.object, AbortSignal.timeout(5000))).toBe(true);
      if (reconcile) {
        const path = `/bases/${f.id}/retention/jobs/${selection.id}/items/0/reconcile`;
        expect((await retentionApi(caller).request(path, { method: "POST" })).status).toBe(200);
      } else {
        expect((await retryDestruction(f.id, selection.id, caller)).ok).toBe(true);
        expect(await finishSteps(selection.id, 2)).toMatchObject({ status: "done", results: [{ state: "done" }] });
      }
      expect([...(await sql`SELECT state FROM grids.content_destructions WHERE base_id=${f.id}::uuid`)]).toMatchObject([
        { state: "destroyed" },
      ]);
      expect(await host.exists(copy.object)).toBe(false);
      expect(await reviewRetainedCopies(f.id, caller)).toMatchObject({ ok: true });
    }
  });

  jobTest("a superseded audit confirmation resolves an earlier uncertain worker item as failed", async () => {
    const f = await fixture(1),
      images = await imageTarget(f);
    const input = { ...images.selection, generation: 0 },
      selection = { ...f.input, items: [images] };
    expect(await prepareAuditDestruction(f.id, input, caller)).toMatchObject({ ok: true });
    expect(await beginAuditDestruction(f.id, input.jobId, caller)).toMatchObject({ ok: true });
    await applySchema(
      f.base,
      { id: `account:${anna.id}` },
      { version: 3, tables: f.base.schema.tables.map((t) => ({ ...t, label: "New label" })) },
      { expectVersion: 2, backupName: "label" },
    );
    await createDestruction(f.id, selection, caller);
    await sql`UPDATE grids.destruction_jobs SET results=jsonb_set(results,'{0,state}','"unknown"'::jsonb) WHERE id=${selection.id}::uuid`;
    expect(await finishSteps(selection.id)).toMatchObject({
      status: "failed",
      results: [{ state: "failed", error: { code: "DESTRUCTION_SUPERSEDED" } }],
    });
    const reconciled = await retentionApi(caller).request(`/bases/${f.id}/retention/jobs/${selection.id}/items/0/reconcile`, {
      method: "POST",
    });
    expect(reconciled.status).toBe(200);
    expect(await reconciled.json()).toMatchObject({
      status: "failed",
      items: [{ state: "failed", error: { code: "DESTRUCTION_SUPERSEDED" } }],
    });
    expect(await cancelDestruction(f.id, selection.id, caller)).toMatchObject({
      ok: true,
      data: { status: "cancelled", items: [{ state: "failed", error: { code: "DESTRUCTION_SUPERSEDED" } }] },
    });
  });

  jobTest("reusable working backups cannot be selected for delayed destruction and automatic cleanup removes them", async () => {
    const f = await fixture(1),
      storage = new PlatformHost(async () => 1_048_576);
    const working = await f.base.store.duplicate("v3");
    const reviewed = await reviewRetainedCopies(f.id, caller);
    if (!reviewed.ok) throw new Error(reviewed.error.message);
    const entry = reviewed.data.entries.find((e) => e.object === working.name)!;
    expect(entry.selectable).toBe(false);
    const selection = {
      ...f.input,
      items: [{ kind: "copy" as const, jobId: testUuid(), object: entry.object, createdAt: entry.createdAt! }],
    };
    await createDestruction(f.id, selection, caller);
    expect(await finishSteps(selection.id)).toMatchObject({ status: "failed", results: [{ state: "failed" }] });
    await cleanBaseBackups(f.id, undefined, caller);
    expect(await storage.exists(working.name)).toBe(false);
  });

  jobTest("unreadable audit metadata retains the copy with a recoverable conflict", async () => {
    const f = await fixture(1),
      copy = await copyTarget(f),
      storage = new PlatformHost(async () => 1_048_576);
    await (await storage.open(copy.object)).transaction([
      { sql: "INSERT INTO grids_audit(id,at,actor,table_name,row_id,op) VALUES(3,'undated','fixture','entry',3,'insert')" },
    ]);
    setSystemTime(new Date("2026-12-12T12:00:00Z"));
    const selection = { ...f.input, items: [copy] };
    await createDestruction(f.id, selection, caller);
    expect(await finishSteps(selection.id)).toMatchObject({ status: "failed", results: [{ state: "failed", error: { status: 409 } }] });
    expect(await storage.exists(copy.object)).toBe(true);
    await cancelDestruction(f.id, selection.id, caller);
    expect(await sql.begin((tx) => checkDestructionRestore(f.id, tx))).toMatchObject({ ok: true });
  });

  jobTest("audit storage completion can recover from receipts after a schema change without reapplying erasure", async () => {
    const f = await fixture(1),
      images = await imageTarget(f);
    const selection = { ...f.input, items: [images] };
    await createDestruction(f.id, selection, caller);
    const lost = spyOn(PlatformHost.prototype, "finishErasure").mockRejectedValueOnce(
      new GridsDbError("Storage completion lost", "unavailable"),
    );
    try {
      await runDestruction(selection.id, 1, context());
    } finally {
      lost.mockRestore();
    }
    expect(await loadDestruction(selection.id)).toMatchObject({ status: "failed", results: [{ state: "unknown" }] });
    await applySchema(
      f.base,
      { id: `account:${anna.id}` },
      { version: 3, tables: f.base.schema.tables.map((table) => ({ ...table, label: "Renamed entries" })) },
      { expectVersion: 2, backupName: "metadata-only" },
    );
    await retryDestruction(f.id, selection.id, caller);
    const unavailable = spyOn(PlatformHost.prototype, "finishErasure").mockRejectedValue(
      new GridsDbError("Storage is unavailable", "unavailable"),
    );
    try {
      expect(await finishSteps(selection.id, 2)).toMatchObject({ status: "failed", results: [{ state: "unknown" }] });
    } finally {
      unavailable.mockRestore();
    }
    expect([...(await sql`SELECT state FROM grids.content_destructions WHERE base_id=${f.id}::uuid`)]).toMatchObject([
      { state: "unknown" },
    ]);
    expect(await createHold(f.id, { id: testUuid(), scope: { type: "base" }, reason: "Fictional preservation" }, caller)).toMatchObject({
      ok: false,
      error: { code: "PURGE_IN_PROGRESS" },
    });
    await retryDestruction(f.id, selection.id, caller);
    expect(await finishSteps(selection.id, 3)).toMatchObject({ status: "done" });
    expect(await f.base.store.query("SELECT audit_id FROM grids_audit_erasures")).toHaveLength(2);
  });

  jobTest("another manager reconciles an audit-image job through the API only after receipt and storage completion", async () => {
    const f = await fixture(1),
      images = await imageTarget(f);
    const selection = { ...f.input, items: [images] };
    await createDestruction(f.id, selection, caller);
    const lost = spyOn(PlatformHost.prototype, "finishErasure").mockRejectedValueOnce(
      new GridsDbError("Storage completion lost", "unavailable"),
    );
    try {
      await runDestruction(selection.id, 1, context());
    } finally {
      lost.mockRestore();
    }
    expect(await loadDestruction(selection.id)).toMatchObject({ status: "failed", results: [{ state: "unknown" }] });
    const receipts = await f.base.store.query("SELECT * FROM grids_audit_erasures ORDER BY audit_id");
    expect(receipts).toHaveLength(2);
    await applySchema(
      f.base,
      { id: `account:${anna.id}` },
      { version: 3, tables: f.base.schema.tables.map((table) => ({ ...table, label: "Renamed entries" })) },
      { expectVersion: 2, backupName: "metadata-only" },
    );
    await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
    await sql`UPDATE auth.access SET permission='read' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
    try {
      const path = `/bases/${f.id}/retention/jobs/${selection.id}/items/0/reconcile`;
      expect((await retentionApi(caller).request(path, { method: "POST" })).status).toBe(403);
      expect((await retentionApi(other).request(`/bases/${f.id}/retention/jobs/${selection.id}/retry`, { method: "POST" })).status).toBe(
        403,
      );
      const unavailable = spyOn(PlatformHost.prototype, "finishErasure").mockRejectedValue(
        new GridsDbError("Storage is unavailable", "unavailable"),
      );
      try {
        const collision = { ...selection, id: testUuid() };
        expect((await createDestruction(f.id, collision, other)).ok).toBe(true);
        expect((await cancelDestruction(f.id, collision.id, other)).ok).toBe(true);
        expect(
          (await retentionApi(other).request(`/bases/${f.id}/retention/jobs/${collision.id}/items/0/reconcile`, { method: "POST" })).status,
        ).toBe(409);
        expect(unavailable).not.toHaveBeenCalled();
        expect((await retentionApi(other).request(path, { method: "POST" })).status).toBe(503);
        expect(unavailable).toHaveBeenCalledTimes(1);
      } finally {
        unavailable.mockRestore();
      }
      expect(await loadDestruction(selection.id)).toMatchObject({ status: "failed", results: [{ state: "unknown" }] });
      expect([...(await sql`SELECT state FROM grids.content_destructions WHERE base_id=${f.id}::uuid`)]).toMatchObject([
        { state: "unknown" },
      ]);
      expect(await createHold(f.id, { id: testUuid(), scope: { type: "base" }, reason: "Fictional preservation" }, other)).toMatchObject({
        ok: false,
        error: { code: "PURGE_IN_PROGRESS" },
      });
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          const response = await retentionApi(other).request(path, { method: "POST" });
          expect(response.status).toBe(200);
          expect(await response.json()).toMatchObject({ status: "done", items: [{ state: "done", error: null }] });
        });
        // Live access, exact confirmation, receipt completion and the final job update, including transactions.
        expect(statements).toHaveLength(38);
      } finally {
        await meter.close();
      }
      expect(await f.base.store.query("SELECT * FROM grids_audit_erasures ORDER BY audit_id")).toEqual(receipts);
      expect([...(await sql`SELECT state,resolved_by FROM grids.content_destructions WHERE base_id=${f.id}::uuid`)]).toMatchObject([
        { state: "destroyed", resolved_by: `account:${ben.id}` },
      ]);
      expect(await restoreBackup(f.id, { version: 2, before: 2 }, other)).toMatchObject({
        ok: false,
        error: { code: "RESTORE_CONTENT_DESTROYED" },
      });
      expect((await createHold(f.id, { id: testUuid(), scope: { type: "base" }, reason: "Fictional preservation" }, other)).ok).toBe(true);
    } finally {
      await sql`UPDATE auth.access SET permission='admin' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
    }
  });

  jobTest("copy admission refuses current, foreign and unattributed objects before external intent or deletion", async () => {
    for (const kind of ["current", "foreign", "partial"]) {
      const f = await fixture(1),
        copy = await copyTarget(f);
      if (kind === "partial")
        await (await new PlatformHost(async () => 1_048_576).open(copy.object)).transaction([
          { sql: "UPDATE grids_meta SET value='partial' WHERE key='table_lifetimes'" },
        ]);
      const target = { ...copy, object: kind === "current" ? f.id : kind === "foreign" ? `${testUuid()}:backup:fixture` : copy.object };
      const selection = { ...f.input, items: [target] };
      setSystemTime(new Date("2026-12-12T12:00:00Z"));
      await createDestruction(f.id, selection, caller);
      expect(await finishSteps(selection.id)).toMatchObject({ status: "failed" });
      expect(await new PlatformHost(async () => 1_048_576).exists(copy.object)).toBe(true);
      expect(await sql`SELECT job_id FROM grids.content_destructions WHERE base_id=${f.id}::uuid`).toHaveLength(0);
    }
  });

  jobTest("obsolete generations retain their complete audit identity outside the removed object", async () => {
    const f = await fixture(1);
    const tables = f.base.schema.tables;
    await applySchema(
      f.base,
      { id: `account:${anna.id}` },
      { version: 3, tables: [...tables, { name: "spare", label: "Spare", fields: [], rules: {} }] },
      { expectVersion: 2, backupName: "before-spare" },
    );
    await setRetentionPolicy(
      f.id,
      "spare",
      { tableId: await activeTableIdentity(f.base.store, "spare"), revision: 0, minimumDays: 1 },
      caller,
    );
    await applySchema(f.base, { id: `account:${anna.id}` }, { version: 4, tables }, { expectVersion: 3, backupName: "before-generation" });
    expect(await restoreBackup(f.id, { version: 4, before: 4 }, caller)).toMatchObject({ ok: true });
    expect(await restoreBackup(f.id, { version: 5, before: 5 }, caller)).toMatchObject({ ok: true });
    const review = await reviewRetainedCopies(f.id, caller);
    if (!review.ok) throw new Error(review.error.message);
    expect(review.data.generation).toBe(2);
    const old = review.data.entries.find((entry) => entry.object === f.id)!;
    expect(old.selectable).toBe(true);
    const selection: DestructionInput = {
      id: testUuid(),
      generation: 2,
      items: [{ kind: "copy", jobId: testUuid(), object: f.id, createdAt: old.createdAt! }],
    };
    // The restored copy carries the storage clock, not the frozen fixture clock: its retention elapses a day after it.
    setSystemTime(new Date(Date.parse(old.createdAt!) + 86_400_000));
    await createDestruction(f.id, selection, caller);
    expect(await finishSteps(selection.id)).toMatchObject({ status: "done" });
    expect(await new PlatformHost(async () => 1_048_576).exists(f.id)).toBe(false);
    expect(await sql`SELECT audit_id FROM grids.copy_audit_metadata WHERE base_id=${f.id}::uuid AND object=${f.id}`).toHaveLength(2);
    expect(await openBase(f.id, caller, "admin")).toMatchObject({ ok: true });
  });

  jobTest("content review is metadata-only and requires current Manage", async () => {
    const f = await fixture(1);
    const meter = await meterSql();
    let reviewed: Awaited<ReturnType<typeof reviewAuditImages>> | undefined;
    try {
      expect(
        await meter.during(async () => {
          reviewed = await reviewAuditImages(f.id, caller);
        }),
      ).toHaveLength(2);
    } finally {
      await meter.close();
    }
    expect(reviewed).toMatchObject({ ok: true, data: { generation: 0, schemaVersion: 2, complete: true } });
    expect(JSON.stringify(reviewed)).not.toContain("Fictional draft");
    expect(await reviewAuditImages(f.id, other)).toMatchObject({ ok: false, error: { status: 404 } });
    await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "read", caller });
    expect(await reviewRetainedCopies(f.id, other)).toMatchObject({ ok: false, error: { status: 403 } });
    expect(await reviewRetainedCopies(f.id, caller, "foreign-cursor")).toMatchObject({ ok: false, error: { status: 400 } });
    const storage = spyOn(PlatformHost.prototype, "contents").mockRejectedValueOnce(new GridsDbError("Storage offline", "unavailable"));
    try {
      expect(await reviewRetainedCopies(f.id, caller)).toMatchObject({ ok: false, error: { status: 503 } });
    } finally {
      storage.mockRestore();
    }
    const entered = Promise.withResolvers<void>(),
      finish = Promise.withResolvers<void>();
    const holding = sql.begin(async (tx) => {
      await tx`SELECT id FROM grids.bases WHERE id=${f.id}::uuid FOR UPDATE`;
      entered.resolve();
      await finish.promise;
    });
    try {
      await entered.promise;
      expect(await reviewAuditImages(f.id, caller)).toMatchObject({ ok: true });
    } finally {
      finish.resolve();
      await holding;
    }
  });

  jobTest("audit-image envelopes admitted before cancellation cannot pass the external job fence", async () => {
    const f = await fixture(1),
      images = await imageTarget(f);
    const selection = { ...f.input, items: [images] };
    await createDestruction(f.id, selection, caller);
    await advanceDestructionFence(f.base.store, { id: selection.id, fence: 1 });
    await cancelDestruction(f.id, selection.id, caller);
    await expect(
      auditErasureEngine.eraseAuditImages(f.base.store, images.selection, {
        actor: `account:${anna.id}`,
        now: new Date().toISOString(),
        authorize: async () => {},
        claim: { id: selection.id, fence: 1 },
      }),
    ).rejects.toBeInstanceOf(GridsDbError);
    expect(await f.base.store.query("SELECT audit_id FROM grids_audit_erasures")).toHaveLength(0);
    expect(await f.base.store.query("SELECT id FROM grids_audit WHERE before IS NOT NULL OR after IS NOT NULL")).toHaveLength(2);
  });

  jobTest("copy archival yields after one thousand metadata rows and never reports an incomplete target done", async () => {
    const f = await fixture(1);
    await f.base.store.transaction([
      {
        sql: `WITH RECURSIVE n(i) AS (SELECT 3 UNION ALL SELECT i+1 FROM n WHERE i<1003)
      INSERT INTO grids_audit(id,at,actor,table_name,row_id,op) SELECT i,?,?,'entry',i,'insert' FROM n`,
        params: [new Date().toISOString(), `account:${anna.id}`],
      },
    ]);
    const copy = await copyTarget(f);
    setSystemTime(new Date("2026-12-12T12:00:00Z"));
    const selection = { ...f.input, items: [copy] };
    await createDestruction(f.id, selection, caller);
    await runDestruction(selection.id, 1, context()); // intent
    await runDestruction(selection.id, 1, context()); // first page
    expect(await sql`SELECT audit_id FROM grids.copy_audit_metadata WHERE base_id=${f.id}::uuid`).toHaveLength(1000);
    expect(await loadDestruction(selection.id)).toMatchObject({ status: "queued", results: [{ state: "pending" }] });
    expect(await new PlatformHost(async () => 1_048_576).exists(copy.object)).toBe(true);
    expect(await finishSteps(selection.id)).toMatchObject({ status: "done" });
    expect(await sql`SELECT audit_id FROM grids.copy_audit_metadata WHERE base_id=${f.id}::uuid`).toHaveLength(1003);
  });

  jobTest("commits an immutable bounded intent and audit before queue submission, even when NATS is unavailable", async () => {
    const f = await fixture();
    const sync = getProcessSync();
    unbindProcessSync();
    try {
      const made = await createDestruction(f.id, f.input, caller);
      expect(made).toMatchObject({ ok: true, data: { status: "failed", error: "queue_unavailable" } });
      const row = await loadDestruction(f.input.id);
      expect(row?.results.map((item) => item.state)).toEqual(["pending", "pending"]);
      expect(Object.keys(row!.authority)).toEqual(["actor", "subject"]);
      const audit = await sql`SELECT id FROM audit.events WHERE action='grids.destruction.confirm' AND metadata->>'jobId'=${f.input.id}`;
      expect(audit).toHaveLength(1);
      expect(await createDestruction(f.id, f.input, caller)).toMatchObject({ ok: true, data: { id: f.input.id } });
      expect(await createDestruction(f.id, { ...f.input, items: f.input.items.slice(1) }, caller)).toMatchObject({
        ok: false,
        error: { status: 409 },
      });
      expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
    } finally {
      bindProcessSync(sync);
    }
    expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "queued", attempt: 2 } });
    await startV2Destructions();
    expect((await done(f.input.id)).results.every((item) => item.state === "done")).toBe(true);
  });

  jobTest("the durable consumer finishes exact per-item purges once and rejects oversized or duplicate selections", async () => {
    const f = await fixture();
    expect(DestructionInputSchema.safeParse({ ...f.input, items: [...f.input.items, ...f.input.items] }).success).toBe(false);
    expect(DestructionInputSchema.safeParse({ ...f.input, items: Array.from({ length: 21 }, () => f.input.items[0]) }).success).toBe(false);
    expect(await createDestruction(f.id, f.input, other)).toMatchObject({ ok: false, error: { status: 404 } });
    await createDestruction(f.id, f.input, caller);
    await startV2Destructions();
    const row = await done(f.input.id);
    expect(row.status).toBe("done");
    await runDestruction(row.id, row.attempt, context());
    expect(await f.base.getTrashed("entry", 1)).toBeNull();
    const purges = await sql<{ completed_at: Date | null }[]>`SELECT * FROM grids.record_purges WHERE base_id=${f.id}::uuid`;
    expect(purges).toHaveLength(2);
    expect(purges.every((purge) => purge.completed_at)).toBe(true);
    const read = await getDestruction(f.id, row.id, caller);
    if (!read.ok) throw new Error(read.error.message);
    expect(DestructionSchema.safeParse(read.data).success).toBe(true);
    expect(
      (await f.base.store.query("SELECT count(*) AS n FROM grids_audit WHERE before IS NOT NULL OR after IS NOT NULL"))[0]!.n,
    ).toBeGreaterThan(0);
  });

  jobTest("a Hold after the first success leaves a visible partial result; retry resumes only unfinished items", async () => {
    const f = await fixture(3);
    const holdId = testUuid();
    const original = records.purgeRecord;
    let calls = 0;
    const observed = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
      const result = await original(...args);
      if (++calls === 1)
        expect((await createHold(f.id, { id: holdId, scope: { type: "base" }, reason: "Preserve remaining drafts" }, caller)).ok).toBe(
          true,
        );
      return result;
    });
    try {
      await createDestruction(f.id, f.input, caller);
      await runDestruction(f.input.id, 1, context());
      const row = await loadDestruction(f.input.id);
      expect(row).toMatchObject({ status: "failed", error: "PURGE_HELD" });
      expect(row!.results.map((item) => item.state)).toEqual(["done", "failed", "pending"]);
      expect(calls).toBe(2);
      expect((await releaseHold(f.id, holdId, { reason: "Review completed" }, caller)).ok).toBe(true);
      await retryDestruction(f.id, f.input.id, caller);
      await runDestruction(f.input.id, 2, context());
      expect((await loadDestruction(f.input.id))!.status).toBe("done");
      expect(calls).toBe(4);
    } finally {
      observed.mockRestore();
    }
  });

  jobTest(
    "current standing and Manage are rechecked after confirmation, and another manager can cancel but cannot impersonate retry",
    async () => {
      const f = await fixture();
      await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
      await createDestruction(f.id, f.input, caller);
      await sql`UPDATE auth.access SET permission='read' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
      await runDestruction(f.input.id, 1, context());
      expect(await loadDestruction(f.input.id)).toMatchObject({ status: "failed", error: "FORBIDDEN" });
      expect(await getDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await cancelDestruction(f.id, f.input.id, other)).toMatchObject({ ok: true, data: { status: "cancelled" } });
      expect(await retryDestruction(f.id, f.input.id, other)).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
    },
  );

  jobTest("revoking Manage after one success stops later items and keeps the completed result visible", async () => {
    const f = await fixture(3);
    await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
    const original = records.purgeRecord;
    let calls = 0;
    const revoke = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
      const result = await original(...args);
      if (++calls === 1)
        await sql`UPDATE auth.access SET permission='read' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
      return result;
    });
    try {
      await createDestruction(f.id, f.input, caller);
      await runDestruction(f.input.id, 1, context());
      expect(calls).toBe(2);
      expect(await getDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await getDestruction(f.id, f.input.id, other)).toMatchObject({
        ok: true,
        data: { status: "failed", items: [{ state: "done" }, { state: "failed", error: { status: 403 } }, { state: "pending" }] },
      });
      expect(await f.base.getTrashed("entry", 1)).toBeNull();
      expect(await f.base.getTrashed("entry", 2)).not.toBeNull();
      expect(await f.base.getTrashed("entry", 3)).not.toBeNull();
    } finally {
      revoke.mockRestore();
    }
  });

  jobTest("cancellation fences queued deliveries and an old external envelope; a late older fence never lowers it", async () => {
    const f = await fixture();
    await createDestruction(f.id, f.input, caller);
    await advanceDestructionFence(f.base.store, { id: f.input.id, fence: 1 });
    // Simulate an already-admitted envelope at fence 1, then a later cancellation epoch.
    await sql`UPDATE grids.destruction_jobs SET fence=1 WHERE id=${f.input.id}::uuid`;
    expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "cancelled" } });
    await advanceDestructionFence(f.base.store, { id: f.input.id, fence: 1 });
    await expect(
      f.base.purge({ id: `account:${anna.id}` }, "entry", 1, {
        expectRevision: f.input.items[0]!.revision,
        destruction: { id: f.input.id, fence: 1 },
      }),
    ).rejects.toBeInstanceOf(GridsDbError);
    await runDestruction(f.input.id, 1, context());
    expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
    expect((await f.base.store.query("SELECT value FROM grids_meta WHERE key=?", [`destruction:${f.input.id}`]))[0]!.value).toBe("2");
    await retryDestruction(f.id, f.input.id, caller);
    await runDestruction(f.input.id, 1, context());
    expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
    await runDestruction(f.input.id, 2, context());
    expect((await loadDestruction(f.input.id))!.status).toBe("done");
  });

  jobTest("a crash after SQLite completion stays unknown and retries by the existing purge intent", async () => {
    const f = await fixture();
    const original = records.purgeRecord;
    const failed = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
      await original(...args);
      throw new Error("Lost worker completion");
    });
    try {
      await createDestruction(f.id, f.input, caller);
      await runDestruction(f.input.id, 1, context());
      expect(await loadDestruction(f.input.id)).toMatchObject({
        status: "failed",
        error: "step_unknown",
        results: [{ state: "unknown" }, { state: "pending" }],
      });
    } finally {
      failed.mockRestore();
    }
    expect(await f.base.getTrashed("entry", 1)).toBeNull();
    const sync = getProcessSync();
    unbindProcessSync();
    try {
      expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({
        ok: true,
        data: { status: "failed", error: "queue_unavailable", items: [{ state: "unknown" }, { state: "pending" }] },
      });
      expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({
        ok: true,
        data: { status: "cancelled", items: [{ state: "unknown" }, { state: "pending" }] },
      });
    } finally {
      bindProcessSync(sync);
    }
    await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
    await retryDestruction(f.id, f.input.id, caller);
    await sql`UPDATE auth.access SET permission='read' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
    await runDestruction(f.input.id, 3, context());
    expect(await getDestruction(f.id, f.input.id, other)).toMatchObject({
      ok: true,
      data: { status: "failed", items: [{ state: "unknown", error: { status: 403 } }, { state: "pending" }] },
    });
    expect(await cancelDestruction(f.id, f.input.id, other)).toMatchObject({
      ok: true,
      data: { status: "cancelled", items: [{ state: "unknown" }, { state: "pending" }] },
    });
    expect(await f.base.getTrashed("entry", 2)).not.toBeNull();
    await sql`UPDATE auth.access SET permission='admin' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
    await retryDestruction(f.id, f.input.id, caller);
    await runDestruction(f.input.id, 4, context());
    expect((await loadDestruction(f.input.id))!.status).toBe("done");
    expect(await sql`SELECT * FROM grids.record_purges WHERE base_id=${f.id}::uuid`).toHaveLength(2);
  });

  jobTest(
    "an exhausted worker preserves a committed removal when its failure checkpoint cannot be saved",
    async () => {
      const f = await fixture(3);
      const original = records.purgeRecord;
      let calls = 0;
      const broken = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
        const result = await original(...args);
        if (++calls === 1) return result;
        // The effect committed. Lose its worker checkpoint and reject later claim renewals, so NATS exhausts this delivery.
        await sql`UPDATE grids.destruction_jobs SET heartbeat_at=clock_timestamp()-${DESTRUCTION_LEASE_MS + 1}*interval '1 millisecond'
        WHERE id=${f.input.id}::uuid`;
        await sql`CREATE FUNCTION grids.reject_destruction_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'injected worker checkpoint failure'; END $$`.simple();
        await sql`CREATE TRIGGER reject_destruction_checkpoint BEFORE UPDATE ON grids.destruction_jobs FOR EACH ROW
        WHEN (NEW.error='step_unknown' OR NEW.status='running' AND NEW.heartbeat_at>OLD.heartbeat_at)
        EXECUTE FUNCTION grids.reject_destruction_checkpoint()`.simple();
        throw new Error("Lost storage completion and worker checkpoint");
      });
      try {
        await startV2Destructions();
        await createDestruction(f.id, f.input, caller);
        expect(await done(f.input.id)).toMatchObject({
          status: "failed",
          error: "worker_stopped",
          results: [{ state: "done" }, { state: "unknown" }, { state: "pending" }],
        });
        expect(calls).toBe(2);
        expect(await f.base.getTrashed("entry", 1)).toBeNull();
        expect(await f.base.getTrashed("entry", 2)).toBeNull();
        expect(await f.base.getTrashed("entry", 3)).not.toBeNull();
        const receipts = await sql<
          { completed_at: Date | null }[]
        >`SELECT completed_at FROM grids.record_purges WHERE base_id=${f.id}::uuid`;
        expect(receipts).toHaveLength(2);
        expect(receipts.every((receipt) => receipt.completed_at)).toBe(true);
      } finally {
        await stopV2Destructions();
        await sql`DROP TRIGGER IF EXISTS reject_destruction_checkpoint ON grids.destruction_jobs`.simple();
        await sql`DROP FUNCTION IF EXISTS grids.reject_destruction_checkpoint()`.simple();
        broken.mockRestore();
      }
      const sync = getProcessSync();
      unbindProcessSync();
      try {
        expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({
          ok: true,
          data: { status: "failed", error: "queue_unavailable", items: [{ state: "done" }, { state: "unknown" }, { state: "pending" }] },
        });
        expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({
          ok: true,
          data: { status: "cancelled", items: [{ state: "done" }, { state: "unknown" }, { state: "pending" }] },
        });
      } finally {
        bindProcessSync(sync);
      }
      await retryDestruction(f.id, f.input.id, caller);
      await runDestruction(f.input.id, 3, context());
      expect(await loadDestruction(f.input.id)).toMatchObject({ status: "done" });
    },
    30_000,
  );

  jobTest("retry conservatively normalizes an unfinished terminal checkpoint before queue failure or cancellation", async () => {
    const f = await fixture(1);
    await createDestruction(f.id, f.input, caller);
    await sql`UPDATE grids.destruction_jobs SET status='failed',error='worker_stopped',
      results=jsonb_set(results,'{0,state}','"running"'::jsonb) WHERE id=${f.input.id}::uuid`;
    const sync = getProcessSync();
    unbindProcessSync();
    try {
      expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({
        ok: true,
        data: { status: "failed", error: "queue_unavailable", items: [{ state: "unknown" }] },
      });
      expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({
        ok: true,
        data: { status: "cancelled", items: [{ state: "unknown" }] },
      });
    } finally {
      bindProcessSync(sync);
    }
  });

  jobTest("an unavailable queue conservatively terminates an orphaned in-flight checkpoint", async () => {
    const f = await fixture(1);
    await createDestruction(f.id, f.input, caller);
    await sql`UPDATE grids.destruction_jobs SET dispatched_at=NULL,
      results=jsonb_set(results,'{0,state}','"running"'::jsonb) WHERE id=${f.input.id}::uuid`;
    const sync = getProcessSync();
    unbindProcessSync();
    try {
      await submitDestruction(f.input.id);
      expect(await loadDestruction(f.input.id)).toMatchObject({
        status: "failed",
        error: "queue_unavailable",
        results: [{ state: "unknown" }],
      });
    } finally {
      bindProcessSync(sync);
    }
    expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({
      ok: true,
      data: { status: "cancelled", items: [{ state: "unknown" }] },
    });
  });

  jobTest("cancelling an older failed job returns a conflict while a queued or running job owns the base", async () => {
    for (const active of ["queued", "running"]) {
      const f = await fixture(1);
      const sync = getProcessSync();
      unbindProcessSync();
      try {
        expect(await createDestruction(f.id, f.input, caller)).toMatchObject({ ok: true, data: { status: "failed" } });
      } finally {
        bindProcessSync(sync);
      }
      const next = { ...f.input, id: testUuid() };
      await createDestruction(f.id, next, caller);
      let release = () => {};
      let entered = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const accepted = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const original = records.purgeRecord;
      const paused = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
        entered();
        await gate;
        return original(...args);
      });
      let running: Promise<void> | undefined;
      try {
        if (active === "running") {
          running = runDestruction(next.id, 1, context());
          await accepted;
        }
        expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: false, error: { status: 409 } });
        expect(await loadDestruction(next.id)).toMatchObject({ status: active });
        expect(await loadDestruction(f.input.id)).toMatchObject({ status: "failed", error: "queue_unavailable" });
        expect(
          await sql`SELECT id FROM audit.events WHERE action='grids.destruction.cancel' AND metadata->>'jobId'=${f.input.id}`,
        ).toHaveLength(0);
      } finally {
        release();
        await running;
        paused.mockRestore();
        await cancelDestruction(f.id, next.id, caller);
      }
      expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "cancelled" } });
    }
  });

  jobTest("taking over an unfinished stale step keeps its outcome unknown after a later refusal", async () => {
    const f = await fixture(1);
    await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
    await createDestruction(f.id, f.input, caller);
    await sql`UPDATE grids.destruction_jobs SET status='running',
      results=jsonb_set(results,'{0,state}','"running"'::jsonb),
      heartbeat_at=clock_timestamp()-${DESTRUCTION_LEASE_MS + 1}*interval '1 millisecond' WHERE id=${f.input.id}::uuid`;
    await sql`UPDATE auth.access SET permission='read' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
    await runDestruction(f.input.id, 1, context());
    expect(await getDestruction(f.id, f.input.id, other)).toMatchObject({
      ok: true,
      data: { status: "failed", items: [{ state: "unknown", error: { status: 403 } }] },
    });
    expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
  });

  jobTest("stale claims recover with a newer fence and recovery is bounded", async () => {
    const f = await fixture(1);
    await createDestruction(f.id, f.input, caller);
    await sql`UPDATE grids.destruction_jobs SET status='running',fence=1,results=jsonb_set(results,'{0,state}','"running"'::jsonb),heartbeat_at=clock_timestamp()-${DESTRUCTION_LEASE_MS + 1}*interval '1 millisecond' WHERE id=${f.input.id}::uuid`;
    await reconcileDestructions();
    const queued = await loadDestruction(f.input.id);
    expect(queued).toMatchObject({ status: "queued", recoveries: 1, results: [{ state: "unknown" }] });
    expect(Number(queued!.fence)).toBeGreaterThan(1);
    await runDestruction(f.input.id, 1, context());
    expect((await loadDestruction(f.input.id))!.status).toBe("done");
    const stalled = await fixture(1);
    await createDestruction(stalled.id, stalled.input, caller);
    await sql`UPDATE grids.destruction_jobs SET status='running',recoveries=2,results=jsonb_set(results,'{0,state}','"running"'::jsonb),heartbeat_at=clock_timestamp()-${DESTRUCTION_LEASE_MS + 1}*interval '1 millisecond'
      WHERE id=${stalled.input.id}::uuid`;
    await reconcileDestructions();
    expect(await loadDestruction(stalled.input.id)).toMatchObject({
      status: "failed",
      error: "claim_lost",
      recoveries: 3,
      results: [{ state: "unknown" }],
    });
    await runDestruction(stalled.input.id, 1, context());
    expect(await stalled.base.getTrashed("entry", 1)).not.toBeNull();
  });

  jobTest("credential ceilings, delegated actors and current service-account standing survive queueing", async () => {
    const f = await fixture(1);
    const account = await asCore(() => serviceAccounts.createUserDelegated({ name: "Fixture delegate", delegatedUserId: anna.id }));
    if (!account.ok) throw new Error(account.error.message);
    const delegated: BaseCaller = testCaller({
      actor: { kind: "service_account", serviceAccount: account.data, delegatedUser: anna, scopes: ["admin"] },
      accessSubject: { type: "user", userId: anna.id, delegatedByServiceAccountId: account.data.id },
    });
    expect((await createDestruction(f.id, f.input, delegated)).ok).toBe(true);
    await sql`UPDATE auth.service_accounts SET status='disabled' WHERE id=${account.data.id}::uuid`;
    await runDestruction(f.input.id, 1, context());
    expect(await loadDestruction(f.input.id)).toMatchObject({ status: "failed", error: "DESTRUCTION_CONFIRMER_GONE" });
    expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
    await sql`UPDATE auth.service_accounts SET status='active' WHERE id=${account.data.id}::uuid`;
    await retryDestruction(f.id, f.input.id, delegated);
    await runDestruction(f.input.id, 2, context());
    const [receipt] = await sql`SELECT started_by FROM grids.record_purges WHERE base_id=${f.id}::uuid`;
    expect(receipt!.started_by).toBe(`service_account:${account.data.id}`);
  });

  jobTest("a job stores who confirmed it, with the key and the limit of that sign-in, and runs as this account", async () => {
    const { account, key, program } = await annasProgram();
    const { actor, accessSubject } = program;
    if (actor.kind !== "service_account" || !actor.delegatedUser) throw new Error("The program acts for Anna");
    const stored = { type: "service_account" as const, id: account.id };
    const connected = { ...actor, delegatedUser: actor.delegatedUser, unscoped: undefined, credentialId: null, oauthClientId: "cloud-cli" };
    const cases: [BaseCaller, NonNullable<Awaited<ReturnType<typeof loadDestruction>>>["authority"]["actor"]][] = [
      [caller, { type: "user", id: anna.id }],
      [program, { ...stored, scopes: null, credentialId: key }],
      [
        testIdentity({ actor: { ...actor, unscoped: undefined, scopes: ["grids:admin"] }, accessSubject }),
        { ...stored, scopes: ["grids:admin"], credentialId: key },
      ],
      // The id of an OAuth client is no key, and a later step does not look for one.
      [
        baseCaller({ actor: { ...connected, scopes: ["admin"] }, accessSubject, credentialKind: "oauth", scopes: ["admin"] }),
        { ...stored, scopes: ["admin"], credentialId: null },
      ],
    ];
    for (const [by, authority] of cases) {
      const f = await fixture(1);
      expect(await createDestruction(f.id, f.input, by)).toMatchObject({ ok: true });
      const confirmer = `${authority.type === "user" ? "account" : authority.type}:${authority.id}`;
      const row = (await loadDestruction(f.input.id))!;
      expect({ actor: row.authority.actor, by: row.created_by }).toEqual({ actor: authority, by: confirmer });
      await runDestruction(f.input.id, 1, context());
      expect(await loadDestruction(f.input.id)).toMatchObject({ status: "done" });
      const [purged] = await sql`SELECT started_by FROM grids.record_purges WHERE base_id=${f.id}::uuid`;
      expect(purged!.started_by).toBe(confirmer);
    }
  });

  jobTest("a key without scopes keeps no limit in a queued job, and an empty list still allows nothing", async () => {
    const created = await serviceAccounts.createStandalone({ name: "Fixture agent", kind: "agent" });
    if (!created.ok) throw new Error(created.error.message);
    const agent = created.data;
    const credentialId = await keyOf(agent);
    const keyed = (limit: { scopes: string[]; unscoped?: true }): BaseCaller =>
      testCaller({
        actor: { kind: "service_account", serviceAccount: agent, delegatedUser: null, ...limit, credentialId },
        accessSubject: { type: "service_account", serviceAccountId: agent.id },
      });
    const unscoped = keyed({ scopes: [], unscoped: true });
    const f = await fixture(1);
    const granted = await grantBaseAccess({
      baseId: f.id,
      principal: { type: "service_account", serviceAccountId: agent.id },
      permission: "admin",
      caller,
    });
    if (!granted.ok) throw new Error(granted.error.message);
    expect((await createDestruction(f.id, f.input, keyed({ scopes: [] }))).ok).toBe(false);
    expect((await createDestruction(f.id, f.input, unscoped)).ok).toBe(true);
    expect((await loadDestruction(f.input.id))!.authority.actor).toMatchObject({ scopes: null });
    // A stored empty list is the one of a key from before.
    await sql`UPDATE grids.destruction_jobs SET authority=jsonb_set(authority,'{actor,scopes}','[]'::jsonb) WHERE id=${f.input.id}::uuid`;
    await runDestruction(f.input.id, 1, context());
    expect(await loadDestruction(f.input.id)).toMatchObject({ status: "failed" });
    expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
    // Starting it again stores the limit of the key that does so.
    expect((await retryDestruction(f.id, f.input.id, unscoped)).ok).toBe(true);
    await runDestruction(f.input.id, 2, context());
    expect(await loadDestruction(f.input.id)).toMatchObject({ status: "done" });
    expect(await f.base.getTrashed("entry", 1)).toBeNull();
  });

  const endings: [string, (at: { account: ServiceAccount; key: string }) => Promise<unknown>][] = [
    [
      "the key was revoked",
      ({ key }) => sql`UPDATE auth.service_account_credentials SET status='revoked',revoked_at=now() WHERE id=${key}::uuid`,
    ],
    [
      "the key expired",
      ({ key }) => sql`UPDATE auth.service_account_credentials SET expires_at=now()-interval '1 day' WHERE id=${key}::uuid`,
    ],
    [
      "the key may only read by now",
      ({ key }) => sql`UPDATE auth.service_account_credentials SET scopes=ARRAY['read'] WHERE id=${key}::uuid`,
    ],
    ["the key is gone", ({ key }) => sql`DELETE FROM auth.service_account_credentials WHERE id=${key}::uuid`],
    ["the account is switched off", ({ account }) => sql`UPDATE auth.service_accounts SET status='disabled' WHERE id=${account.id}::uuid`],
    ["the account was deleted", ({ account }) => sql`DELETE FROM auth.service_accounts WHERE id=${account.id}::uuid`],
  ];
  for (const [ending, end] of endings)
    jobTest(`between two items ${ending}: the removal stops, and only its person goes on with it`, async () => {
      const f = await fixture(2);
      await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
      const by = await annasProgram();
      expect(await createDestruction(f.id, f.input, by.program)).toMatchObject({ ok: true });
      const original = records.purgeRecord;
      const purge = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
        const purged = await original(...args);
        await end(by);
        return purged;
      });
      try {
        await runDestruction(f.input.id, 1, context());
        expect(purge).toHaveBeenCalledTimes(1);
      } finally {
        purge.mockRestore();
      }
      const stopped = await getDestruction(f.id, f.input.id, other);
      expect(stopped).toMatchObject({
        ok: true,
        data: {
          status: "failed",
          error: "DESTRUCTION_CONFIRMER_GONE",
          items: [{ state: "done" }, { state: "failed", error: { status: 403 } }],
        },
      });
      expect(stopped.ok && stopped.data.items[1]!.error!.message).toContain("can start it again");
      expect(await f.base.getTrashed("entry", 2)).not.toBeNull();
      // Another manager may not finish what Anna's program confirmed.
      expect(await retryDestruction(f.id, f.input.id, other)).toMatchObject({ ok: false, error: { status: 403 } });
      // Anna goes on in the browser with the same ID, and her sign-in counts from here on.
      expect(await createDestruction(f.id, f.input, caller)).toMatchObject({ ok: true, data: { status: "failed" } });
      expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true });
      await runDestruction(f.input.id, 2, context());
      expect(await loadDestruction(f.input.id)).toMatchObject({
        status: "done",
        created_by: `service_account:${by.account.id}`,
        authority: { actor: { type: "user", id: anna.id } },
      });
      expect(await f.base.getTrashed("entry", 2)).toBeNull();
    });

  const lostAnswer = () => new GridsDbError("The answer was lost", "unavailable");
  /** Where a removal of audit images or of a copy ends early, and what its confirmation says then. */
  const cuts: {
    at: string;
    kind: "audit_images" | "copy";
    steps?: number;
    left: string | null;
    schemaChanges?: true;
    cut: () => { mockRestore: () => void };
  }[] = [
    {
      at: "the images are confirmed and not begun",
      kind: "audit_images",
      left: "pending",
      cut: () => spyOn(destructionState, "beginAuditDestruction").mockRejectedValue(lostAnswer()),
    },
    {
      at: "the images are begun and nothing says how it went",
      kind: "audit_images",
      left: "unknown",
      cut: () => spyOn(auditErasure, "eraseConfirmedAuditImages").mockRejectedValue(lostAnswer()),
    },
    {
      at: "the images are cleared and the storage did not answer",
      kind: "audit_images",
      left: "unknown",
      cut: () => spyOn(PlatformHost.prototype, "finishErasure").mockRejectedValue(lostAnswer()),
    },
    {
      at: "the images are cleared, the storage did not answer, and the schema changes",
      kind: "audit_images",
      left: "unknown",
      schemaChanges: true,
      cut: () => spyOn(PlatformHost.prototype, "finishErasure").mockRejectedValue(lostAnswer()),
    },
    {
      at: "the copy is confirmed and not archived",
      kind: "copy",
      steps: 1,
      left: "pending",
      cut: () => spyOn(PlatformHost.prototype, "exists").mockRejectedValue(lostAnswer()),
    },
    {
      at: "the copy is archived and still there",
      kind: "copy",
      left: "unknown",
      cut: () => spyOn(PlatformHost.prototype, "remove").mockRejectedValue(lostAnswer()),
    },
    {
      at: "the copy is gone and the storage did not answer",
      kind: "copy",
      left: "unknown",
      cut: () => {
        const remove = PlatformHost.prototype.remove;
        return spyOn(PlatformHost.prototype, "remove").mockImplementation(async function (this: PlatformHost, ...args) {
          await remove.apply(this, args);
          throw lostAnswer();
        });
      },
    },
    ...(["audit_images", "copy"] as const).map((kind) => ({
      at: `nothing is confirmed yet for the ${kind === "copy" ? "copy" : "images"}`,
      kind,
      left: null,
      cut: () => spyOn(contentDestruction, "destroyContentTarget").mockRejectedValue(lostAnswer()),
    })),
    ...(["audit_images", "copy"] as const).map((kind) => ({
      at: `the ${kind === "copy" ? "copy is" : "images are"} removed and the job did not hear of it`,
      kind,
      left: "destroyed",
      cut: () => {
        const destroy = contentDestruction.destroyContentTarget;
        return spyOn(contentDestruction, "destroyContentTarget").mockImplementation(async (...args) => {
          const result = await destroy(...args);
          if (result.ok && result.data) throw lostAnswer();
          return result;
        });
      },
    })),
  ];
  for (const { at, kind, steps = 0, left, schemaChanges, cut } of cuts)
    for (const from of ["program", "browser"] as const)
      jobTest(`${at}: Anna began in the ${from} and finishes in the other place`, async () => {
        const f = await fixture(1);
        const target = kind === "copy" ? await copyTarget(f) : await imageTarget(f);
        const input = { ...f.input, items: [target] };
        setSystemTime(new Date("2026-12-12T12:00:00Z"));
        const { account, program } = await annasProgram();
        const [begins, finishes] = from === "program" ? [program, caller] : [caller, program];
        const confirmedBy = from === "program" ? `service_account:${account.id}` : `account:${anna.id}`;
        const confirmations = async () => [
          ...(await sql`SELECT state,created_by FROM grids.content_destructions WHERE base_id=${f.id}::uuid`),
        ];
        const hold = () => createHold(f.id, { id: testUuid(), scope: { type: "base" }, reason: "Fictional review" }, caller);
        expect(await createDestruction(f.id, input, begins)).toMatchObject({ ok: true });
        for (let step = 0; step < steps; step++) await runDestruction(input.id, 1, context());
        const lost = cut();
        try {
          expect(await finishSteps(input.id)).toMatchObject({ status: "failed" });
        } finally {
          lost.mockRestore();
        }
        expect(await confirmations()).toEqual(left ? [{ state: left, created_by: confirmedBy }] : []);
        if (left === "unknown") expect(await hold()).toMatchObject({ ok: false, error: { code: "PURGE_IN_PROGRESS" } });
        if (from === "program") await sql`DELETE FROM auth.service_accounts WHERE id=${account.id}::uuid`;
        // The old selection cannot run again after this. Only its receipts prove what was done.
        if (schemaChanges)
          await applySchema(
            f.base,
            { id: `account:${anna.id}` },
            { version: 3, tables: f.base.schema.tables.map((table) => ({ ...table, label: "Renamed entries" })) },
            { expectVersion: 2, backupName: "metadata-only" },
          );

        expect(await retryDestruction(f.id, input.id, finishes)).toMatchObject({ ok: true });
        expect(await finishSteps(input.id, 2)).toMatchObject({ status: "done", created_by: confirmedBy, results: [{ state: "done" }] });
        expect(await confirmations()).toEqual([{ state: "destroyed", created_by: confirmedBy }]);
        if (target.kind === "copy") expect(await new PlatformHost(async () => 1_048_576).exists(target.object)).toBe(false);
        else expect(await f.base.store.query("SELECT DISTINCT actor FROM grids_audit_erasures")).toEqual([{ actor: confirmedBy }]);
        // Nothing stays locked behind the finished removal.
        expect(await hold()).toMatchObject({ ok: true });
      });

  jobTest("a person loses Manage between two items, for the browser and for the program", async () => {
    for (const by of [caller, (await annasProgram()).program]) {
      const f = await fixture(2);
      await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
      expect(await createDestruction(f.id, f.input, by)).toMatchObject({ ok: true });
      const original = records.purgeRecord;
      const purge = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
        const purged = await original(...args);
        await sql`UPDATE auth.access SET permission='write' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid)
          AND user_id=${anna.id}::uuid`;
        return purged;
      });
      try {
        await runDestruction(f.input.id, 1, context());
      } finally {
        purge.mockRestore();
      }
      expect(await getDestruction(f.id, f.input.id, other)).toMatchObject({
        ok: true,
        data: { status: "failed", items: [{ state: "done" }, { state: "failed", error: { status: 403 } }] },
      });
      expect(await f.base.getTrashed("entry", 2)).not.toBeNull();
      expect(await retryDestruction(f.id, f.input.id, by)).toMatchObject({ ok: false });
      expect((await loadDestruction(f.input.id))!.attempt).toBe(1);
    }
  });

  jobTest("another manager cancels a removal that nobody can run any more and confirms a new one", async () => {
    const f = await fixture(1);
    await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
    const { account, program } = await annasProgram();
    expect(await createDestruction(f.id, f.input, program)).toMatchObject({ ok: true });
    // As a key from before the changeover stored it: an empty list, which stood for everything then.
    await sql`UPDATE grids.destruction_jobs SET authority=jsonb_set(authority,'{actor,scopes}','[]'::jsonb) WHERE id=${f.input.id}::uuid`;
    await sql`DELETE FROM auth.service_accounts WHERE id=${account.id}::uuid`;
    await runDestruction(f.input.id, 1, context());
    expect(await loadDestruction(f.input.id)).toMatchObject({ status: "failed", error: "DESTRUCTION_CONFIRMER_GONE" });
    expect(await cancelDestruction(f.id, f.input.id, other)).toMatchObject({ ok: true, data: { status: "cancelled" } });
    const again = { ...f.input, id: testUuid() };
    expect(await createDestruction(f.id, again, other)).toMatchObject({ ok: true });
    await runDestruction(again.id, 1, context());
    expect(await loadDestruction(again.id)).toMatchObject({ status: "done", created_by: `account:${ben.id}` });
    expect(await f.base.getTrashed("entry", 1)).toBeNull();
  });

  jobTest("a stored removal that does not say which key confirmed it fails until somebody starts it again", async () => {
    const f = await fixture(1);
    const { program } = await annasProgram();
    expect(await createDestruction(f.id, f.input, program)).toMatchObject({ ok: true });
    await sql`UPDATE grids.destruction_jobs SET authority=authority #- '{actor,credentialId}' WHERE id=${f.input.id}::uuid`;
    await runDestruction(f.input.id, 1, context());
    expect(await loadDestruction(f.input.id)).toMatchObject({ status: "failed", error: "DESTRUCTION_CONFIRMER_GONE" });
    expect(await retryDestruction(f.id, f.input.id, program)).toMatchObject({ ok: true });
    await runDestruction(f.input.id, 2, context());
    expect(await loadDestruction(f.input.id)).toMatchObject({ status: "done" });
  });

  jobTest("Anna starts again in two places while another manager cancels: the removal ends once", async () => {
    const f = await fixture(1);
    await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
    const { program } = await annasProgram();
    expect(await createDestruction(f.id, f.input, program)).toMatchObject({ ok: true });
    await sql`UPDATE grids.destruction_jobs SET status='failed',error='queue_unavailable' WHERE id=${f.input.id}::uuid`;
    const [browser, script, cancelled] = await Promise.all([
      retryDestruction(f.id, f.input.id, caller),
      retryDestruction(f.id, f.input.id, program),
      cancelDestruction(f.id, f.input.id, other),
    ]);
    expect(cancelled).toMatchObject({ ok: true });
    const row = (await loadDestruction(f.input.id))!;
    // Two retries that both came before the cancellation are one attempt. One that came after it starts one more.
    expect([browser, script].filter((result) => result.ok).length + 1).toBeGreaterThanOrEqual(row.attempt);
    for (let attempt = 1; attempt <= 3; attempt++) await runDestruction(f.input.id, attempt, context());
    const ended = (await loadDestruction(f.input.id))!;
    expect(ended.status).toBe(row.status === "cancelled" ? "cancelled" : "done");
    expect((await f.base.getTrashed("entry", 1)) === null).toBe(ended.status === "done");
  });

  jobTest("a removal that a program confirmed does not reach a base restored from an older state", async () => {
    const f = await fixture(1);
    const { program } = await annasProgram();
    expect(await createDestruction(f.id, f.input, program)).toMatchObject({ ok: true });
    await sql`UPDATE grids.bases SET generation=generation+1 WHERE id=${f.id}::uuid`;
    await runDestruction(f.input.id, 1, context());
    expect(await loadDestruction(f.input.id)).toMatchObject({ status: "failed" });
    expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: false, error: { status: 409 } });
    expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
  });

  jobTest("cancellation waits for an accepted step, then prevents later items and settles an external fence", async () => {
    const f = await fixture(2);
    await createDestruction(f.id, f.input, caller);
    const original = GridsBase.prototype.purge;
    let release = () => {};
    let entered = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const accepted = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const paused = spyOn(GridsBase.prototype, "purge").mockImplementation(async function (this: GridsBase, ...args) {
      entered();
      await gate;
      return original.apply(this, args);
    });
    const running = runDestruction(f.input.id, 1, context());
    let cancelling: ReturnType<typeof cancelDestruction> | undefined;
    try {
      await accepted;
      cancelling = cancelDestruction(f.id, f.input.id, caller);
      await Bun.sleep(30);
      release();
      const result = await cancelling;
      expect(result).toMatchObject({ ok: true, data: { status: "cancelled" } });
      await running;
      expect(await f.base.getTrashed("entry", 1)).toBeNull();
      expect(await f.base.getTrashed("entry", 2)).not.toBeNull();
      expect((await loadDestruction(f.input.id))!.results[1]!.state).not.toBe("done");
    } finally {
      release();
      await Promise.allSettled([running, ...(cancelling ? [cancelling] : [])]);
      paused.mockRestore();
    }
  });

  jobTest("an unavailable external cancellation remains visibly unresolved and can be repeated after base trash", async () => {
    const f = await fixture(1);
    await createDestruction(f.id, f.input, caller);
    const unavailable = spyOn(PlatformHost.prototype, "open").mockRejectedValue(new GridsDbError("Storage unavailable", "unavailable"));
    try {
      expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({
        ok: true,
        data: { status: "cancelling", error: "cancellation_unknown" },
      });
      expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: false, error: { status: 409 } });
    } finally {
      unavailable.mockRestore();
    }
    expect((await deleteBase(f.id, caller)).ok).toBe(true);
    expect(await getDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "cancelling" } });
    expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "cancelled" } });
  });

  jobTest("an orderly worker abort preserves completed items and resumes the same attempt", async () => {
    const f = await fixture(2);
    await createDestruction(f.id, f.input, caller);
    const stop = new AbortController();
    const original = records.purgeRecord;
    const abort = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
      const result = await original(...args);
      stop.abort(new Error("Worker draining"));
      return result;
    });
    try {
      await expect(runDestruction(f.input.id, 1, context(stop.signal))).rejects.toThrow("Worker draining");
      expect(await loadDestruction(f.input.id)).toMatchObject({ status: "queued", results: [{ state: "done" }, { state: "pending" }] });
    } finally {
      abort.mockRestore();
    }
    await runDestruction(f.input.id, 1, context());
    expect((await loadDestruction(f.input.id))!.status).toBe("done");
  });

  for (const kind of ["copy", "images"] as const)
    jobTest(`an orderly worker abort during ${kind} destruction preserves uncertainty and resumes the same attempt`, async () => {
      const f = await fixture(1);
      const target = kind === "copy" ? await copyTarget(f) : await imageTarget(f);
      const child = target.kind === "copy" ? target.jobId : target.selection.jobId;
      const selection = { ...f.input, items: [target] };
      setSystemTime(new Date("2026-12-12T12:00:00Z"));
      await createDestruction(f.id, selection, caller);
      // Copy admission and metadata paging finish before the delivery that sends removal.
      if (kind === "copy") for (let step = 0; step < 3; step++) await runDestruction(selection.id, 1, context());
      const stop = new AbortController();
      const interrupted = () => {
        stop.abort(new Error("Worker draining during storage"));
        // Transport layers can map an interrupted request to a storage refusal. It is still shutdown.
        throw new GridsDbError("Interrupted storage response", "unavailable");
      };
      const remove = PlatformHost.prototype.remove;
      const erase = auditErasureEngine.eraseAuditImages;
      const abort =
        kind === "copy"
          ? spyOn(PlatformHost.prototype, "remove").mockImplementation(async function (this: PlatformHost, ...args) {
              await remove.apply(this, args);
              return interrupted();
            })
          : spyOn(auditErasureEngine, "eraseAuditImages").mockImplementation(async (...args) => {
              await erase(...args);
              return interrupted();
            });
      try {
        await expect(runDestruction(selection.id, 1, context(stop.signal))).rejects.toThrow("Worker draining during storage");
        expect(await loadDestruction(selection.id)).toMatchObject({
          status: "queued",
          attempt: 1,
          error: "worker_stopped",
          dispatched_at: null,
          results: [{ state: "unknown" }],
        });
        expect([
          ...(await sql`SELECT state FROM grids.content_destructions WHERE base_id=${f.id}::uuid AND job_id=${child}::uuid`),
        ]).toMatchObject([{ state: "unknown" }]);
        expect(await sql.begin((tx) => checkDestructionRestore(f.id, tx))).toMatchObject({
          ok: false,
          error: { code: "RESTORE_DESTRUCTION_UNKNOWN" },
        });
      } finally {
        abort.mockRestore();
      }
      await reconcileDestructions();
      expect((await loadDestruction(selection.id))!.dispatched_at).not.toBeNull();
      // No manual retry or new attempt: recovery resubmits the interrupted attempt.
      expect(await finishSteps(selection.id)).toMatchObject({ status: "done", attempt: 1, results: [{ state: "done" }] });
    });

  jobTest("cancellation settles queued and failed jobs after restore, without fencing the new generation", async () => {
    for (const failed of [false, true]) {
      const f = await fixture(1);
      const tables = f.base.schema.tables;
      await applySchema(
        f.base,
        { id: `account:${anna.id}` },
        { version: 3, tables: [...tables, { name: "spare", label: "Spare", fields: [], rules: {} }] },
        { expectVersion: 2, backupName: "before-spare" },
      );
      await applySchema(
        f.base,
        { id: `account:${anna.id}` },
        { version: 4, tables },
        { expectVersion: 3, backupName: "before-job-restore" },
      );
      const sync = getProcessSync();
      if (failed) unbindProcessSync();
      try {
        expect(await createDestruction(f.id, f.input, caller)).toMatchObject({
          ok: true,
          data: { status: failed ? "failed" : "queued" },
        });
      } finally {
        if (failed) bindProcessSync(sync);
      }
      expect(await restoreBackup(f.id, { version: 4, before: 4 }, caller)).toMatchObject({ ok: true });
      const opening = spyOn(PlatformHost.prototype, "open");
      try {
        expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "cancelled" } });
        expect(opening).not.toHaveBeenCalled();
      } finally {
        opening.mockRestore();
      }
      // Retired generation rejects an envelope admitted before the directory switch.
      await expect(
        f.base.purge({ id: `account:${anna.id}` }, "entry", 1, {
          expectRevision: f.input.items[0]!.revision,
        }),
      ).rejects.toBeInstanceOf(GridsDbError);
      const next = { ...f.input, id: testUuid(), generation: 1 };
      expect(await createDestruction(f.id, next, caller)).toMatchObject({ ok: true, data: { status: "queued" } });
      await cancelDestruction(f.id, next.id, caller);
    }
  });

  jobTest("recovery settles cancellation after base removal and preserves uncertain items", async () => {
    const f = await fixture(1);
    await createDestruction(f.id, f.input, caller);
    await sql`UPDATE grids.destruction_jobs SET status='cancelling',
      results=jsonb_set(results,'{0,state}','"running"'::jsonb) WHERE id=${f.input.id}::uuid`;
    await sql`DELETE FROM grids.bases WHERE id=${f.id}::uuid`;
    await reconcileDestructions();
    expect(await loadDestruction(f.input.id)).toMatchObject({ status: "cancelled", results: [{ state: "unknown" }] });
  });

  jobTest("an orderly stop at the recovery limit fails visibly and can be retried", async () => {
    const f = await fixture(2);
    await createDestruction(f.id, f.input, caller);
    await sql`UPDATE grids.destruction_jobs SET status='running',recoveries=2,
      heartbeat_at=clock_timestamp()-${DESTRUCTION_LEASE_MS + 1}*interval '1 millisecond' WHERE id=${f.input.id}::uuid`;
    const stop = new AbortController();
    const original = records.purgeRecord;
    const abort = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
      const result = await original(...args);
      stop.abort(new Error("Worker draining at recovery limit"));
      return result;
    });
    try {
      await expect(runDestruction(f.input.id, 1, context(stop.signal))).rejects.toThrow("Worker draining at recovery limit");
      expect(await loadDestruction(f.input.id)).toMatchObject({
        status: "failed",
        error: "claim_lost",
        recoveries: 3,
        results: [{ state: "done" }, { state: "pending" }],
      });
    } finally {
      abort.mockRestore();
    }
    expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "queued", attempt: 2 } });
    await runDestruction(f.input.id, 2, context());
    expect(await loadDestruction(f.input.id)).toMatchObject({ status: "done" });
  });

  jobTest("recovery reads one indexed page independently of completed history", async () => {
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => reconcileDestructions());
      // Earlier jobs are terminal; cancellation and stale claims are covered by their own tests.
      expect(statements).toHaveLength(1);
      expect(statements[0]).toContain("SELECT * FROM grids.destruction_jobs");
    } finally {
      await meter.close();
    }
  });

  jobTest("an independent heartbeat renews PG and NATS while a storage step is waiting", async () => {
    const f = await fixture(1);
    await createDestruction(f.id, f.input, caller);
    const original = GridsBase.prototype.purge;
    let release = () => {};
    let entered = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const accepted = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const paused = spyOn(GridsBase.prototype, "purge").mockImplementation(async function (this: GridsBase, ...args) {
      entered();
      await gate;
      return original.apply(this, args);
    });
    let pulsed = () => {};
    const renewed = new Promise<void>((resolve) => {
      pulsed = resolve;
    });
    // Records the heartbeat's timer so the test can tick it, instead of waiting a third of the lease for it.
    const timers = spyOn(globalThis, "setInterval");
    const running = runDestruction(f.input.id, 1, { ...context(), heartbeat: async () => pulsed() });
    // One deadline for both waits: well past the 15 s for which rsql once stalled in CI (#7017), and early
    // enough for the cleanup below to run within the test's 30 s.
    const overdue = new Promise<void>((resolve) => AbortSignal.timeout(20_000).addEventListener("abort", () => resolve(), { once: true }));
    // Ends a wait with its reason, so that a broken run fails here and still reaches the cleanup.
    const reach = (step: Promise<void>, missing: string) =>
      Promise.race([
        step,
        Promise.race([running, overdue]).then(() => {
          throw new Error(missing);
        }),
      ]);
    try {
      await reach(accepted, "the storage step was not reached");
      const beats = timers.mock.calls.filter(([, ms]) => ms === DESTRUCTION_LEASE_MS / 3);
      expect(beats).toHaveLength(1);
      // Age the claim, so that only a renewal can make it current again.
      await sql`UPDATE grids.destruction_jobs SET heartbeat_at=heartbeat_at-interval '1 minute' WHERE id=${f.input.id}::uuid`;
      const before = (await loadDestruction(f.input.id))!.heartbeat_at;
      const tick = beats[0]![0];
      if (typeof tick !== "function") throw new Error("The heartbeat timer has no function");
      tick();
      await reach(renewed, "the tick did not renew PostgreSQL and NATS");
      const after = await loadDestruction(f.input.id);
      expect(after!.status).toBe("running");
      expect(after!.heartbeat_at.getTime()).toBeGreaterThan(before.getTime());
      release();
      await running;
      expect((await loadDestruction(f.input.id))!.status).toBe("done");
    } finally {
      release();
      timers.mockRestore();
      paused.mockRestore();
      await running;
    }
  });

  jobTest("status polling has two statements for either one or twenty items and routes keep the result schema", async () => {
    for (const count of [1, 20]) {
      const f = await fixture(count);
      await createDestruction(f.id, f.input, caller);
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => expect((await getDestruction(f.id, f.input.id, caller)).ok).toBe(true));
        expect(statements).toHaveLength(2);
      } finally {
        await meter.close();
      }
      const router = new Hono<AuthContext>()
        .use("*", async (c, next) => {
          c.set("actor", caller.actor);
          c.set("accessSubject", caller.accessSubject);
          c.set("credentialKind", caller.actor.kind === "user" ? "session" : "api_key");
          c.set("credentialScopes", caller.actor.kind === "service_account" ? caller.actor.scopes : []);
          await next();
        })
        .route("/bases/:id/retention", api);
      const response = await router.request(`/bases/${f.id}/retention/jobs/${f.input.id}`);
      expect(response.status).toBe(200);
      expect(DestructionSchema.safeParse(await response.json()).success).toBe(true);
      await cancelDestruction(f.id, f.input.id, caller);
    }
  });
});
