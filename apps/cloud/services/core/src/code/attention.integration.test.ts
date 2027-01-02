import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import * as cloudRuntime from "@k2b/cloud";
import { sql } from "@k2b/cloud";
import * as catalog from "@k2b/cloud/capabilities/server";
import type { User } from "@k2b/cloud/contracts";
import type { RequestAuthority } from "@k2b/cloud/server";
import { migrateApprovals } from "@k2b/cloud/services/approvals";
import { settleBackgroundIndexBuilds } from "@k2b/cloud/services/concurrent-index";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useFreshDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { codeVersionCardTransport } from "../../test/code-version-cards.transport.test-fixture";
import { migrate as migrateAppApproval } from "../migrate/core/app-approval";
import { migrate as migrateAppEvents } from "../migrate/core/app-events";
import { migrate as migrateAudit } from "../migrate/core/audit";
import { migrate as migrateAuth } from "../migrate/core/auth";
import { buildCodeRunIndexesInBackground, CODE_RUN_LATEST_INDEX, migrate as migrateCode } from "../migrate/core/code";
import { migrate as migrateActivation } from "../migrate/core/code-activation";
import { migrate as migratePolicy } from "../migrate/core/code-policy";
import { migrate as migrateScheduling } from "../migrate/core/code-scheduling";
import { migrate as migrateVersions } from "../migrate/core/code-versions";
import { migrate as migrateEvents } from "../migrate/core/events";
import { migrate as migrateSettings } from "../migrate/core/settings";
import * as access from "./access";
import { clearCodeAttentionCache, codeAttentionContracts, listCodeAttention, readCodeAttention, readCodeSummary } from "./attention";
import { listCodeAutomations } from "./automations";
import { listCodeRunsWithEvents } from "./events";
import { codeOwnerCatalogFixture } from "./owner-registration.fixture";
import { createCodeResourceContext } from "./permissions";
import { CODE_SETTINGS, codeSettings } from "./settings";
import { countCodeRunDays, countOwnCodeRuns, createCode, createCodeVersion, insertCodeRun, listCodeRuns, readCode } from "./store";
import { readCodeWorkload } from "./workload-reader";

const ids = {
  manager: "11111111-1111-4111-8111-111111111111",
  other: "22222222-2222-4222-8222-222222222222",
  admin: "33333333-3333-4333-8333-333333333333",
};
const fixed = new Date("2026-10-31T12:00:00.000Z");
const person = (id: string, admin = false): User => ({
  id,
  uid: id,
  roles: admin ? ["admin"] : ["user"],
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
const authority = (id: string, admin = false): RequestAuthority => ({
  actor: { kind: "user", user: person(id, admin) },
  accessSubject: { type: "user", userId: id },
  credentialKind: "session",
  scopes: [],
});
const ctx = (id: string, admin = false): access.CodeContext => ({ authority: authority(id, admin), locale: "en" });
const subjectOf = (context: access.CodeContext) =>
  context.authority.accessSubject.type === "user" ? context.authority.accessSubject.userId : null;

// Integration runs only with explicit CLOUD_TEST_DATABASE_URL in CI.
databaseSuite()("Core Code that needs its administrators, and own run counts", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  const spies: Array<{ mockRestore(): void }> = [];
  /** Mailbox ids the manager administers; an unavailable owner throws like a provider outage. */
  const managed = new Set(["box-failed", "box-removed", "box-paused", "box-fine", "box-down"]);
  const mailboxIds = new Map<string, string>();
  const finishedRun = async (codeId: string, versionId: string, state: "succeeded" | "failed", at: Date) => {
    const runId = await insertCodeRun({ codeId, versionId, trigger: "schedule", entrypoint: "sort", input: null });
    await sql`UPDATE code.runs SET state=${state},created_at=${at},started_at=${at},ended_at=${at} WHERE id=${runId}::uuid`;
    return runId;
  };
  const mailboxCode = async (id: string) => {
    const code = await createCode(
      { owner: { kind: "resource", ref: { type: "mail.mailbox", id } }, title: `Code ${id}` },
      ctx(ids.manager),
    );
    mailboxIds.set(id, code.id);
    const version = await createCodeVersion(
      { codeId: code.id, sourceFiles: { "code.ts": "export {};" }, bundle: "export {};", manifest: {}, baseVersionId: null },
      createCodeResourceContext(ctx(ids.manager)),
    );
    return { code, versionId: version.id };
  };

  beforeAll(async () => {
    setSystemTime(fixed);
    database = await useFreshDatabase("core_code_attention");
    await migrateAuth();
    await migrateAppApproval();
    await migrateSettings();
    await migrateAudit();
    // `code.run.list` also reads the Code's event deliveries and their admission receipts.
    await migrateEvents();
    await migrateAppEvents();
    await migrateCode();
    await migrateScheduling();
    await migratePolicy();
    await migrateApprovals();
    await migrateVersions();
    await migrateActivation();
    await migrateScheduling();
    for (const [name, id] of Object.entries(ids))
      await sql`INSERT INTO auth.users(id,uid,provider,profile,admin) VALUES(${id}::uuid,${name},'local','user',${name === "admin"})`;
    const originalCatalog = catalog.getCapabilityCatalogApp;
    const originalReadOwner = access.readCodeOwner;
    const ownerCatalog = codeOwnerCatalogFixture("mail", "mailbox");
    spies.push(
      spyOn(catalog, "getCapabilityCatalogApp").mockImplementation(async (appId, ...rest) =>
        appId === "mail" ? { ok: true, data: ownerCatalog } : originalCatalog(appId, ...rest),
      ),
      spyOn(codeSettings, "get").mockImplementation(async (key) => {
        const definition = Object.entries(CODE_SETTINGS).find(([name]) => name === key)?.[1];
        if (!definition) throw new Error(`Unexpected setting ${key}`);
        return definition.default;
      }),
      spyOn(access, "readCodeOwner").mockImplementation(async (owner, context) => {
        if (owner.kind === "person") return owner.userId === subjectOf(context) ? { title: "Person", admin: true } : null;
        if (owner.kind !== "resource") return originalReadOwner(owner, context);
        if (owner.ref.id === "box-down" && subjectOf(context) === ids.manager && managed.has("down-now"))
          throw new access.CodeOwnerUnavailableError("Code owner reader unavailable");
        return { title: owner.ref.id, admin: subjectOf(context) === ids.manager && managed.has(owner.ref.id) };
      }),
    );

    const failed = await mailboxCode("box-failed");
    await finishedRun(failed.code.id, failed.versionId, "succeeded", new Date("2026-10-30T08:00:00.000Z"));
    await finishedRun(failed.code.id, failed.versionId, "failed", new Date("2026-10-31T09:41:00.000Z"));
    // A failure followed by success needs nobody.
    const fine = await mailboxCode("box-fine");
    await finishedRun(fine.code.id, fine.versionId, "failed", new Date("2026-10-30T08:00:00.000Z"));
    await finishedRun(fine.code.id, fine.versionId, "succeeded", new Date("2026-10-31T08:00:00.000Z"));
    const paused = await mailboxCode("box-paused");
    await sql`UPDATE code.codes SET state='paused' WHERE id=${paused.code.id}`;
    // Switched on with access at a Space, which the Space's administrator later removed; then a run failed.
    const removed = await mailboxCode("box-removed");
    await sql`UPDATE code.codes SET state='active',active_version_id=${removed.versionId}::uuid WHERE id=${removed.code.id}`;
    const refusedRun = await finishedRun(removed.code.id, removed.versionId, "failed", new Date("2026-10-31T09:50:00.000Z"));
    await sql`INSERT INTO code.calls(run_id,ordinal,kind,call,state,refusal_kind,ended_at) VALUES(${refusedRun}::uuid,1,'action',${JSON.stringify({ capability: "spaces.task.create", target: { type: "spaces.space", id: "sp_2lg8" } })}::text::jsonb,'failed','target_refused',now())`;
    await sql`UPDATE code.runs SET first_refused_call_ordinal=1 WHERE id=${refusedRun}::uuid`;
    const down = await mailboxCode("box-down");
    await sql`UPDATE code.codes SET state='paused' WHERE id=${down.code.id}`;

    // Personal Code: two runs today, one of them failed, and one yesterday.
    const own = await createCode({ owner: { kind: "person", userId: ids.manager }, title: "Weekly report" }, ctx(ids.manager));
    const ownVersion = await createCodeVersion(
      { codeId: own.id, sourceFiles: { "code.ts": "export {};" }, bundle: "export {};", manifest: {}, baseVersionId: null },
      createCodeResourceContext(ctx(ids.manager)),
    );
    await finishedRun(own.id, ownVersion.id, "succeeded", new Date("2026-10-31T07:00:00.000Z"));
    await finishedRun(own.id, ownVersion.id, "failed", new Date("2026-10-31T09:00:00.000Z"));
    await finishedRun(own.id, ownVersion.id, "succeeded", new Date("2026-10-30T07:00:00.000Z"));
  });
  afterAll(async () => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    setSystemTime();
    await database?.drop();
  });

  test("automations report the refused target only on the failed entrypoint and clear it after a successful run", async () => {
    managed.add("box-autos");
    const entry = (entrypoint: string, cron: string | null) => ({
      kind: cron ? ("schedule" as const) : ("manual" as const),
      entrypoint,
      cron,
      file: "code.ts",
      line: 1,
    });
    const manifest = {
      version: 1,
      entry: "code.ts",
      policyRows: [],
      ai: false,
      permissions: [],
      hashes: { source: "a".repeat(64), sdk: "b".repeat(64), bundle: "c".repeat(64) },
      entrypoints: [entry("sort", "0 7 * * 1"), entry("deliver", "*/15 * * * *"), entry("byHand", null)],
    };
    const code = await createCode(
      { owner: { kind: "resource", ref: { type: "mail.mailbox", id: "box-autos" } }, title: "Code box-autos" },
      ctx(ids.manager),
    );
    const version = await createCodeVersion(
      { codeId: code.id, sourceFiles: { "code.ts": "export {};" }, bundle: "export {};", manifest, baseVersionId: null },
      createCodeResourceContext(ctx(ids.manager)),
    );
    await sql`UPDATE code.codes SET state='active',active_version_id=${version.id}::uuid WHERE id=${code.id}`;
    const run = async (entrypoint: string, state: string, at: string) => {
      const runId = await insertCodeRun({ codeId: code.id, versionId: version.id, trigger: "schedule", entrypoint, input: null });
      await sql`UPDATE code.runs SET state=${state},created_at=${new Date(at)},started_at=${new Date(at)},ended_at=${new Date(at)} WHERE id=${runId}::uuid`;
      return runId;
    };
    await run("sort", "succeeded", "2026-10-31T08:00:00.000Z");
    // A skipped tick is no result.
    await run("sort", "skipped", "2026-10-31T09:00:00.000Z");
    const failedRun = await run("deliver", "failed", "2026-10-31T09:50:00.000Z");
    await sql`INSERT INTO code.calls(run_id,ordinal,kind,call,state,refusal_kind,ended_at)
      VALUES(${failedRun}::uuid,1,'action',${JSON.stringify({ capability: "spaces.task.create", target: { type: "spaces.space", id: "sp_2lg8" } })}::text::jsonb,'failed','target_refused',now())`;
    await sql`UPDATE code.runs SET first_refused_call_ordinal=1,outcome='code_retry_exhausted' WHERE id=${failedRun}::uuid`;
    const nextRun = async (_codeId: string, entrypoint: string) => (entrypoint === "sort" ? "2026-11-02T06:00:00.000Z" : null);
    clearCodeAttentionCache();
    const listed = await listCodeAutomations({ codeId: code.id }, createCodeResourceContext(ctx(ids.manager)), nextRun);
    expect(listed.items.map((item) => item.nextRunState)).toEqual(["planned", "unavailable", "none"]);
    expect(listed.removedTargets).toEqual([{ type: "spaces.space", id: "sp_2lg8", title: null, typeTitle: null }]);
    expect(
      listed.items.map((item) => [
        item.entrypoint,
        item.kind,
        item.nextRunAt,
        item.lastRun?.state ?? null,
        item.missingTargets.map((target) => target.id),
      ]),
    ).toEqual([
      ["sort", "schedule", "2026-11-02T06:00:00.000Z", "succeeded", []],
      ["deliver", "schedule", null, "failed", ["sp_2lg8"]],
      ["byHand", "manual", null, null, []],
    ]);
    // Each automation's newest run comes with its id and, when it failed, why: the page explains it without reading the run.
    expect(listed.items.find((item) => item.entrypoint === "deliver")?.lastRun).toMatchObject({
      id: failedRun,
      state: "failed",
      reason: "Automatic retry limit reached",
    });
    expect(listed.items.find((item) => item.entrypoint === "sort")?.lastRun).toMatchObject({ state: "succeeded", reason: null });
    // A later successful run clears the historical refusal, without asking the target.
    await run("deliver", "succeeded", "2026-10-31T10:00:00.000Z");
    const recovered = await listCodeAutomations({ codeId: code.id }, createCodeResourceContext(ctx(ids.manager)), nextRun);
    expect(recovered.removedTargets).toEqual([]);
    expect(recovered.items.find((item) => item.entrypoint === "deliver")?.missingTargets).toEqual([]);
    // A paused Code has no next run, whatever the scheduler still holds.
    await sql`UPDATE code.codes SET state='paused' WHERE id=${code.id}`;
    const paused = await listCodeAutomations({ codeId: code.id }, createCodeResourceContext(ctx(ids.manager)), nextRun);
    expect(paused.items[0]!.nextRunAt).toBeNull();
    expect(paused.items[0]!.nextRunState).toBe("none");
    // Someone who may not read this Code gets no answer.
    await expect(
      (async () => listCodeAutomations({ codeId: code.id }, createCodeResourceContext(ctx(ids.other)), nextRun))(),
    ).rejects.toThrow();
    await sql`UPDATE code.codes SET state='deleting' WHERE id=${code.id}`;
    expect(await listCodeAutomations({ codeId: code.id }, createCodeResourceContext(ctx(ids.manager)), nextRun)).toEqual({
      codeId: code.id,
      items: [],
      removedTargets: [],
    });
  });

  test("the newest-run index is built after the migrations, never by one, and a second start keeps it", async () => {
    const index = async () =>
      sql<
        { count: number; valid: boolean }[]
      >`SELECT count(*)::int AS count, coalesce(bool_and(i.indisvalid AND i.indisready), false) AS valid
        FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid
        WHERE c.relname=${CODE_RUN_LATEST_INDEX.name} AND i.indrelid='code.runs'::regclass`;
    await settleBackgroundIndexBuilds(30_000);
    await sql`DROP INDEX IF EXISTS code.runs_entrypoint_latest`;
    // A migration never starts the build: later steps change code.runs under table locks, and a build beside them
    // deadlocks (CI, #5747). Core starts it after its last step.
    await migrateCode();
    expect(await settleBackgroundIndexBuilds(30_000)).toBe(true);
    expect(await index()).toEqual([{ count: 0, valid: false }]);
    void buildCodeRunIndexesInBackground();
    expect(await settleBackgroundIndexBuilds(30_000)).toBe(true);
    expect(await index()).toEqual([{ count: 1, valid: true }]);
    // A second start finds the valid index and keeps it: no second index, no rebuild.
    await migrateCode();
    void buildCodeRunIndexesInBackground();
    expect(await settleBackgroundIndexBuilds(30_000)).toBe(true);
    expect(await index()).toEqual([{ count: 1, valid: true }]);
  });

  test("lists automations with their newest result in a fixed number of statements, whatever their count", async () => {
    const codeWith = async (box: string, count: number) => {
      managed.add(box);
      const entrypoints = Array.from({ length: count }, (_, index) => ({
        kind: index % 3 === 2 ? ("manual" as const) : ("schedule" as const),
        entrypoint: `auto${index}`,
        cron: index % 3 === 0 ? "*/15 * * * *" : null,
        ...(index % 3 === 1 ? { at: "2026-11-20T08:00:00.000Z" } : {}),
        file: "code.ts",
        line: 1,
      }));
      const manifest = {
        version: 1,
        entry: "code.ts",
        policyRows: [],
        ai: false,
        permissions: [],
        hashes: { source: "a".repeat(64), sdk: "b".repeat(64), bundle: "c".repeat(64) },
        entrypoints,
      };
      const code = await createCode(
        { owner: { kind: "resource", ref: { type: "mail.mailbox", id: box } }, title: `Code ${box}` },
        ctx(ids.manager),
      );
      const version = await createCodeVersion(
        { codeId: code.id, sourceFiles: { "code.ts": "export {};" }, bundle: "export {};", manifest, baseVersionId: null },
        createCodeResourceContext(ctx(ids.manager)),
      );
      await sql`UPDATE code.codes SET state='active',active_version_id=${version.id}::uuid WHERE id=${code.id}`;
      for (const entry of entrypoints)
        for (const state of ["failed", "succeeded", "skipped"]) {
          const runId = await insertCodeRun({
            codeId: code.id,
            versionId: version.id,
            trigger: "schedule",
            entrypoint: entry.entrypoint,
            input: null,
          });
          await sql`UPDATE code.runs SET state=${state},ended_at=now() WHERE id=${runId}::uuid`;
        }
      return { code };
    };
    const nextRun = async () => "2026-11-02T06:00:00.000Z";
    const few = await codeWith("box-few", 3);
    const many = await codeWith("box-many", 12);
    // Warm what is cached per process (settings), so the windows hold only the list's own statements.
    await listCodeAutomations({ codeId: few.code.id }, createCodeResourceContext(ctx(ids.manager)), nextRun);
    // Each automation's newest result: the succeeded run after the failed one; a skipped tick after it is none.
    const listed = await listCodeAutomations({ codeId: many.code.id }, createCodeResourceContext(ctx(ids.manager)), nextRun);
    expect(listed.items).toHaveLength(12);
    expect(listed.items.every((item) => item.lastRun?.state === "succeeded")).toBe(true);
    const meter = await meterSql();
    try {
      const counts: number[] = [];
      for (const { code } of [few, many]) {
        const read = await meter.during(async () => readCode(code.id, createCodeResourceContext(ctx(ids.manager))));
        const statements = await meter.during(async () =>
          listCodeAutomations({ codeId: code.id }, createCodeResourceContext(ctx(ids.manager)), nextRun),
        );
        counts.push(statements.length - read.length);
      }
      // Reading the running version, the newest run per automation, the refused targets of failed ones (editors), and
      // which one-shot schedules already ran: one statement each beyond reading the Code, for 3 automations as for 12.
      expect(counts).toEqual([4, 4]);
    } finally {
      await meter.close();
    }
  });

  test("lists only Code the caller administers that is paused or failed, naming access a target removed", async () => {
    const result = await listCodeAttention({}, ctx(ids.manager));
    expect(result.nextCursor).toBeNull();
    expect(result.items.map((item) => [item.code.owner.kind === "resource" ? item.code.owner.ref.id : null, item.reasons]).sort()).toEqual([
      ["box-down", ["paused"]],
      ["box-failed", ["run_failed"]],
      ["box-paused", ["paused"]],
      ["box-removed", ["run_failed", "access_missing"]],
    ]);
    expect(result.items.find((item) => item.code.title === "Code box-failed")?.lastRunAt).toBe("2026-10-31T09:41:00.000Z");
    // Someone who administers none of the owners sees nothing, also as a Cloud admin.
    expect((await listCodeAttention({}, ctx(ids.other))).items).toEqual([]);
    expect((await listCodeAttention({}, ctx(ids.admin, true))).items).toEqual([]);
  });

  test("a run that wrote into the chat of a shared agent has a reason of its own, and no access is missing", async () => {
    managed.add("box-shared-chat");
    const { code, versionId } = await mailboxCode("box-shared-chat");
    const reasons = async () => {
      clearCodeAttentionCache();
      const one = await readCodeAttention({ owner: code.owner }, ctx(ids.manager));
      const list = await listCodeAttention({}, ctx(ids.manager));
      return [one.items.find((item) => item.codeId === code.id)?.reasons, list.items.find((item) => item.code.id === code.id)?.reasons];
    };
    const runId = await finishedRun(code.id, versionId, "failed", new Date("2026-10-31T10:00:00.000Z"));
    const call = { capability: "core.ai.chat.send", target: { type: "core.ai.chat", id: "Example234" } };
    await sql`INSERT INTO code.calls(run_id,ordinal,kind,call,state,refusal_kind,ended_at)
      VALUES(${runId}::uuid,1,'action',${JSON.stringify(call)}::text::jsonb,'failed','chat_of_shared_agent',now())`;
    const expected = ["run_failed", "chat_of_shared_agent"] as const;
    expect(await reasons()).toEqual([[...expected], [...expected]]);
    // The next run that succeeds clears both.
    await finishedRun(code.id, versionId, "succeeded", new Date("2026-10-31T10:05:00.000Z"));
    expect(await reasons()).toEqual([[], undefined]);
  });

  test("an owner that cannot answer skips its Code instead of failing the list", async () => {
    managed.add("down-now");
    try {
      const result = await listCodeAttention({}, ctx(ids.manager));
      expect(result.items.map((item) => item.code.title).sort()).toEqual(["Code box-failed", "Code box-paused", "Code box-removed"]);
    } finally {
      managed.delete("down-now");
    }
  });

  test("pages the candidate window in Code ID order and continues after a page without the caller's Code", async () => {
    const all = (await listCodeAttention({}, ctx(ids.manager))).items.map((item) => item.code.id).sort();
    const first = all[0]!;
    const rest = await listCodeAttention({ cursor: first }, ctx(ids.manager));
    expect(rest.items.map((item) => item.code.id).sort()).toEqual(all.slice(1));
    // Someone else's page is empty but still says where to continue when more candidates exist.
    expect((await listCodeAttention({ cursor: all.at(-1) }, ctx(ids.other))).nextCursor).toBeNull();
  });

  test("counts the caller's own runs since the start of their day, and only theirs", async () => {
    expect(await countOwnCodeRuns({ since: "2026-10-31T00:00:00.000Z" }, ctx(ids.manager))).toEqual({ runs: 2, failed: 1 });
    expect(await countOwnCodeRuns({ since: "2026-10-30T00:00:00.000Z" }, ctx(ids.manager))).toEqual({ runs: 3, failed: 1 });
    expect(await countOwnCodeRuns({ since: "2026-10-31T00:00:00.000Z" }, ctx(ids.other))).toEqual({ runs: 0, failed: 0 });
    await expect(countOwnCodeRuns({ since: "2026-10-20T00:00:00.000Z" }, ctx(ids.manager))).rejects.toThrow("7 days");
  });
  test("HTTP attention admission keeps owner administration, Cloud-admin and explicit-grant semantics", async () => {
    const managerIds = ["box-down", "box-failed", "box-paused", "box-removed"].map((id) => mailboxIds.get(id)!).sort();
    for (const [subject, expected] of [
      [ctx(ids.manager), managerIds],
      [ctx(ids.other), []],
      [ctx(ids.admin, true), []],
    ] as const) {
      const transport = await codeVersionCardTransport(subject.authority);
      try {
        const answer = await transport.invoke(
          { appId: "core", capabilityId: "code.attention.list", kind: "query", input: {} },
          codeAttentionContracts.list.data,
        );
        expect(answer.ok).toBe(true);
        if (!answer.ok) throw new Error(JSON.stringify(answer.error));
        expect(answer.data.data.items.map((item) => item.code.id)).toEqual([...expected]);
      } finally {
        transport.dispose();
      }
    }
  });

  test("HTTP attention keeps exact Write-share and app-admin IDs for Read credentials and after revocation", async () => {
    const refs = ["c_httpread", "c_httpwrite", "c_httprevoked"];
    const original = cloudRuntime.getApp;
    const appId = "attention-http";
    const registry = spyOn(cloudRuntime, "getApp").mockImplementation(async (id) =>
      id === appId
        ? {
            id,
            name: "Attention",
            icon: "ti ti-code",
            description: "Fixture",
            routes: ["/attention"],
            baseUrl: "http://attention.test",
            access: { kind: "grants" },
          }
        : original(id),
    );
    const grants: string[] = [];
    const invoke = async (viewer: RequestAuthority, expected: string[]) => {
      const transport = await codeVersionCardTransport(viewer);
      try {
        const answer = await transport.invoke(
          { appId: "core", capabilityId: "code.attention.list", kind: "query", input: {} },
          codeAttentionContracts.list.data,
        );
        if (!answer.ok) throw new Error(JSON.stringify(answer.error));
        expect(answer.data.data.items.map((item) => item.code.id)).toEqual([...expected].sort());
        expect(answer.data.data.nextCursor).toBeNull();
      } finally {
        transport.dispose();
      }
    };
    try {
      for (const [index, id] of refs.entries()) {
        const [account] = await sql<
          { id: string }[]
        >`INSERT INTO auth.service_accounts(name,kind) VALUES(${`code:mail.mailbox:${id}`},'code') RETURNING id`;
        if (!account) throw new Error("Missing fixture account");
        await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,title,state,service_account_id)
          VALUES(${id},'resource','mail.mailbox',${id},'Attention','paused',${account.id}::uuid)`;
        const [grant] = await sql<
          { id: string }[]
        >`INSERT INTO auth.access(user_id,permission) VALUES(${ids.other}::uuid,${index === 0 ? "read" : "write"}) RETURNING id`;
        if (!grant) throw new Error("Missing fixture grant");
        grants.push(grant.id);
        await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${id},${grant.id}::uuid)`;
      }
      await invoke(authority(ids.other), ["c_httpwrite", "c_httprevoked"]);
      await sql`DELETE FROM code.shares WHERE code_id='c_httprevoked'`;
      await invoke(authority(ids.other), ["c_httpwrite"]);
      const readOnly: RequestAuthority = {
        ...authority(ids.other),
        credentialKind: "oauth",
        scopes: ["read"],
        credentialProof: { kind: "oauth", payload: { sub: ids.other, exp: Math.floor(fixed.getTime() / 1000) + 3600 } },
      };
      await invoke(readOnly, ["c_httpwrite"]);
      await invoke(authority(ids.admin, true), []);
      const [account] = await sql<
        { id: string }[]
      >`INSERT INTO auth.service_accounts(name,kind) VALUES(${`code:app:${appId}`},'code') RETURNING id`;
      if (!account) throw new Error("Missing fixture account");
      await sql`INSERT INTO code.codes(id,owner_kind,owner_app_id,title,state,service_account_id)
        VALUES('c_httpapp','app',${appId},'App attention','paused',${account.id}::uuid)`;
      await sql`INSERT INTO auth.app_access_state(app_id) VALUES(${appId})`;
      const [admin] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access(user_id,permission) VALUES(${ids.other}::uuid,'admin') RETURNING id`;
      if (!admin) throw new Error("Missing fixture grant");
      grants.push(admin.id);
      await sql`INSERT INTO auth.app_access(app_id,access_id) VALUES(${appId},${admin.id}::uuid)`;
      await invoke(authority(ids.other), ["c_httpapp", "c_httpwrite"]);
      await invoke(readOnly, ["c_httpapp", "c_httpwrite"]);
      await sql`UPDATE auth.access SET permission='read' WHERE id=${admin.id}::uuid`;
      await invoke(authority(ids.other), ["c_httpwrite"]);
    } finally {
      await sql`DELETE FROM code.codes WHERE id=ANY(${sql.array([...refs, "c_httpapp"], "text")}::text[])`;
      await sql`DELETE FROM auth.app_access WHERE app_id=${appId}`;
      await sql`DELETE FROM auth.access WHERE id=ANY(${sql.array(grants, "uuid")}::uuid[])`;
      registry.mockRestore();
    }
  });

  test("HTTP attention continues an empty candidate window at its exact last inspected ID", async () => {
    const created = Array.from({ length: 51 }, (_, n) => `c_zzhttp${String(n).padStart(3, "0")}`);
    await sql`WITH accounts AS (
      INSERT INTO auth.service_accounts(name,kind) SELECT 'code:mail.mailbox:'||id,'code'
      FROM unnest(${sql.array(created, "text")}::text[]) id RETURNING id,name
    ) INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,title,state,service_account_id)
      SELECT split_part(name,':',3),'resource','mail.mailbox',split_part(name,':',3),'Unshared attention','paused',id FROM accounts`;
    const transport = await codeVersionCardTransport(authority(ids.other));
    try {
      for (const [cursor, nextCursor] of [
        ["c_zzhttp", "c_zzhttp049"],
        ["c_zzhttp049", null],
      ] as const) {
        const answer = await transport.invoke(
          { appId: "core", capabilityId: "code.attention.list", kind: "query", input: { cursor } },
          codeAttentionContracts.list.data,
        );
        if (!answer.ok) throw new Error(JSON.stringify(answer.error));
        expect(answer.data.data.items.map((item) => item.code.id)).toEqual([]);
        expect(answer.data.data.nextCursor).toBe(nextCursor);
      }
    } finally {
      transport.dispose();
      await sql`DELETE FROM code.codes WHERE id=ANY(${sql.array(created, "text")}::text[])`;
    }
  });

  test("attention projects 1, 10 and 50 candidates with a constant statement budget", async () => {
    const meter = await meterSql();
    const created: string[] = [];
    try {
      for (const count of [1, 10, 50]) {
        for (let n = created.length; n < count; n++) {
          const id = `c_zzbudget${String(n).padStart(3, "0")}`;
          created.push(id);
          const [account] = await sql<
            { id: string }[]
          >`INSERT INTO auth.service_accounts(name,kind) VALUES(${`code:mail.mailbox:budget-${n}`},'code') RETURNING id`;
          if (!account) throw new Error("Missing fixture account");
          await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,title,state,service_account_id) VALUES(${id},'resource','mail.mailbox',${`budget-${n}`},'Budget','paused',${account.id}::uuid)`;
          const [grant] = await sql<
            { id: string }[]
          >`INSERT INTO auth.access(user_id,permission) VALUES(${ids.other}::uuid,'write') RETURNING id`;
          if (!grant) throw new Error("Missing fixture grant");
          await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${id},${grant.id}::uuid)`;
        }
        clearCodeAttentionCache();
        const statements = await meter.during(async () => {
          const result = await listCodeAttention({ cursor: "c_zzbudget" }, ctx(ids.other));
          expect(result.items).toHaveLength(count);
          expect(result.items.every((item) => item.reasons.join() === "paused")).toBe(true);
        });
        expect(statements).toHaveLength(3);
        expect(statements.filter((query) => query.startsWith("SELECT c.id,c.owner_kind"))).toHaveLength(1);
      }
    } finally {
      await sql`DELETE FROM code.codes WHERE id=ANY(${sql.array(created, "text")}::text[])`;
      await meter.close();
    }
  });

  test("counts one Code's runs per local day for its chart, in one statement, and only for its readers", async () => {
    managed.add("box-days");
    const { code, versionId } = await mailboxCode("box-days");
    // Berlin is UTC+1 after the clock change of 25.10.: 23:30 UTC on 29.10. is already the 30th there.
    await finishedRun(code.id, versionId, "succeeded", new Date("2026-10-29T23:30:00.000Z"));
    await finishedRun(code.id, versionId, "succeeded", new Date("2026-10-30T10:00:00.000Z"));
    await finishedRun(code.id, versionId, "failed", new Date("2026-10-31T09:00:00.000Z"));
    const cancelled = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "sort", input: null });
    const at = new Date("2026-10-31T10:00:00.000Z");
    await sql`UPDATE code.runs SET state='cancelled',created_at=${at},started_at=${at},ended_at=${at} WHERE id=${cancelled}::uuid`;
    // A run that has not ended is no result yet.
    const running = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "sort", input: null });
    const now = new Date("2026-10-31T11:00:00.000Z");
    await sql`UPDATE code.runs SET state='running',created_at=${now},started_at=${now} WHERE id=${running}::uuid`;

    const input = { codeId: code.id, days: 3, timeZone: "Europe/Berlin" };
    expect(await countCodeRunDays(input, createCodeResourceContext(ctx(ids.manager)))).toEqual({
      days: [
        { day: "2026-10-29", succeeded: 0, failed: 0 },
        { day: "2026-10-30", succeeded: 2, failed: 0 },
        { day: "2026-10-31", succeeded: 0, failed: 2 },
      ],
    });
    // In UTC the first run belongs to the 29th.
    expect((await countCodeRunDays({ ...input, timeZone: "UTC" }, createCodeResourceContext(ctx(ids.manager)))).days[0]).toEqual({
      day: "2026-10-29",
      succeeded: 1,
      failed: 0,
    });
    // Every day of the window stands, at most 30.
    expect((await countCodeRunDays({ ...input, days: 30 }, createCodeResourceContext(ctx(ids.manager)))).days).toHaveLength(30);
    await expect(
      (async () => countCodeRunDays({ ...input, timeZone: "Mars/Olympus" }, createCodeResourceContext(ctx(ids.manager))))(),
    ).rejects.toThrow("time zone");
    // Someone who may not read the Code learns nothing about its runs.
    await expect((async () => countCodeRunDays(input, createCodeResourceContext(ctx(ids.other))))()).rejects.toThrow();

    // The count is one grouped statement beyond reading the Code, whatever the number of runs or days.
    const meter = await meterSql();
    try {
      const read = await meter.during(async () => readCode(code.id, createCodeResourceContext(ctx(ids.manager))));
      const counted = await meter.during(async () => countCodeRunDays({ ...input, days: 30 }, createCodeResourceContext(ctx(ids.manager))));
      expect(counted.length - read.length).toBe(1);
      expect(counted.filter((statement) => statement.includes("generate_series"))).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });

  test("code.run.list lists one Code's runs in pages of 50 with a cursor, each page two statements beyond reading the Code", async () => {
    managed.add("box-pages");
    const { code, versionId } = await mailboxCode("box-pages");
    const first = await finishedRun(code.id, versionId, "succeeded", new Date("2026-10-31T11:00:00.000Z"));
    // 120 runs a minute apart, newest first, copied from the first in one statement.
    await sql`INSERT INTO code.runs (code_id,version_id,trigger,entrypoint,input,payload_bytes,calls_limit,state,created_at,started_at,ended_at)
      SELECT code_id,version_id,trigger,entrypoint,input,payload_bytes,calls_limit,state,created_at - n * interval '1 minute',started_at - n * interval '1 minute',ended_at - n * interval '1 minute'
      FROM code.runs, generate_series(1,119) n WHERE id=${first}::uuid`;
    const meter = await meterSql();
    try {
      const read = await meter.during(async () => readCode(code.id, createCodeResourceContext(ctx(ids.manager))));
      const pages: Awaited<ReturnType<typeof listCodeRunsWithEvents>>[] = [];
      let cursor: string | undefined;
      do {
        // The query service behind `code.run.list`: the page of runs, then the Code's open event deliveries (at most 20).
        const statements = await meter.during(async () => {
          pages.push(
            await listCodeRunsWithEvents(
              { codeId: code.id, limit: 50, ...(cursor ? { cursor } : {}) },
              createCodeResourceContext(ctx(ids.manager)),
            ),
          );
        });
        expect(statements.length - read.length).toBe(2);
        expect(statements.filter((statement) => statement.startsWith("SELECT delivery.id,"))).toHaveLength(1);
        cursor = pages.at(-1)!.nextCursor ?? undefined;
      } while (cursor);
      expect(pages.map((page) => page.items.length)).toEqual([50, 50, 20]);
      const listed = pages.flatMap((page) => page.items);
      expect(new Set(listed.map((run) => run.id)).size).toBe(120);
      expect(listed.map((run) => run.createdAt)).toEqual([...listed.map((run) => run.createdAt)].sort().reverse());
    } finally {
      await meter.close();
    }
    await expect((async () => listCodeRuns({ codeId: code.id, limit: 50 }, createCodeResourceContext(ctx(ids.other))))()).rejects.toThrow();
  });

  test("the Code behind a change links its page and run only for those who may read its owner", async () => {
    const reader = spyOn(access, "codeAccountDisplayName");
    spies.push(reader);
    managed.add("box-origin");
    const { code, versionId } = await mailboxCode("box-origin");
    const runId = await insertCodeRun({ codeId: code.id, versionId, trigger: "schedule", entrypoint: "sort", input: null });
    reader.mockResolvedValue("Code of box-origin");
    const allowed = await readCodeWorkload(`${versionId}~${runId}`, createCodeResourceContext(ctx(ids.manager)));
    expect(allowed.view).toMatchObject({ title: "Code of box-origin", context: "sort" });
    expect(allowed.links.map((link) => link.rel)).toEqual(["open", "status"]);
    expect(allowed.links[1]?.href).toContain(`tab=runs&run=${runId}`);
    reader.mockResolvedValue(null);
    expect((await readCodeWorkload(`${versionId}~${runId}`, createCodeResourceContext(ctx(ids.manager)))).links).toEqual([]);
    managed.delete("box-origin");
  });

  test("summarizes an owner's Code in numbers, and only for those who may read it", async () => {
    managed.add("box-summary");
    const ref = { type: "mail.mailbox", id: "box-summary" };
    const code = await createCode({ owner: { kind: "resource", ref }, title: "Code box-summary" }, ctx(ids.manager));
    const entrypoints = [
      { kind: "schedule", entrypoint: "sort", cron: "0 7 * * 1", file: "code.ts", line: 1 },
      { kind: "manual", entrypoint: "again", cron: null, file: "code.ts", line: 2 },
    ];
    await createCodeVersion(
      { codeId: code.id, sourceFiles: { "code.ts": "export {};" }, bundle: "export {};", manifest: { entrypoints }, baseVersionId: null },
      createCodeResourceContext(ctx(ids.manager)),
    );
    const summary = await readCodeSummary({ owner: { kind: "resource", ref } }, ctx(ids.manager));
    expect(summary.items).toEqual([{ codeId: code.id, automations: 2, access: [] }]);
    managed.delete("box-summary");
    expect(
      (await readCodeSummary({ owner: { kind: "resource", ref: { type: "mail.mailbox", id: "box-none" } } }, ctx(ids.manager))).items,
    ).toEqual([]);
  });
});
