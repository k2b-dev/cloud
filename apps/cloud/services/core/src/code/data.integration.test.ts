import { afterAll, beforeAll, beforeEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import * as cloudRuntime from "@k2b/cloud";
import { sql } from "@k2b/cloud";
import { migrateCloudAgents, migrateCloudAi } from "@k2b/cloud/ai";
import * as catalog from "@k2b/cloud/capabilities/server";
import { CAPABILITY_MAX_RESULT_BYTES, type CapabilityExecutionContext, type User } from "@k2b/cloud/contracts";
import type { RequestAuthority } from "@k2b/cloud/server";
import { authorizedId, getEffectivePermission } from "@k2b/cloud/server";
import { canRepairAppAccess, coreSettings } from "@k2b/cloud/services";
import { migrateApprovals } from "@k2b/cloud/services/approvals";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useFreshDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { aiCapabilities } from "../capabilities";
import { migrate as migrateAppEvents } from "../migrate/core/app-events";
import { migrate as migrateAudit } from "../migrate/core/audit";
import { migrate as migrateAuth } from "../migrate/core/auth";
import { migrate as migrateCode } from "../migrate/core/code";
import { migrate as migrateActivation } from "../migrate/core/code-activation";
import { migrate as migratePolicy } from "../migrate/core/code-policy";
import { migrate as migrateScheduling } from "../migrate/core/code-scheduling";
import { migrate as migrateVersions } from "../migrate/core/code-versions";
import { migrate as migrateEvents } from "../migrate/core/events";
import { migrate as migrateSettings } from "../migrate/core/settings";
import * as access from "./access";
import { activateCodeVersion, cancelCodeActivation, previewCodeActivation, readCodeActivation } from "./activation";
import { readCodeAdminCode, readCodeAdminVersionSource } from "./admin";
import { clearCodeAttentionCache, readCodeAttention, readCodeSummary } from "./attention";
import { codeAuthoringServices } from "./authoring";
import { createCodeCheckRequest, loadCodeSdkCatalog, verifyCodeSubmission } from "./authoring-check";
import { listCodeAutomations } from "./automations";
import { getCodeChatBinding, reviewCodeChatBinding, setCodeChatBinding } from "./chat-binding";
import { chatPageManifest } from "./chat-pages.test-fixture";
import { readCodeChatSdk } from "./chat-sdk";
import { type Code, CodeCallRefusalKindSchema, codeQueryContracts } from "./contracts";
import { readCodeDetails } from "./database";
import { exportCodeDatabase } from "./database-export";
import { deleteUnusedCodeDatabase } from "./database-retention";
import { cancelCodeEventCatchup, readCodeEventCatchup, resumeCodeEventCatchup, startCodeEventCatchup } from "./event-catchup";
import { simulateCodeEvent } from "./event-preview";
import { listCodeRunsWithEvents, replayCodeEventDelivery } from "./events";
import { codeOwnerCatalogFixture } from "./owner-registration.fixture";
import { deriveStoredCodePages } from "./page-links";
import {
  type CodeResourceContext,
  codeActivation,
  codeDatabase,
  codeEdit,
  codePresentation,
  codeRun,
  codeView,
  createCodeResourceContext,
} from "./permissions";
import { loadCodeActivityReadModel, readCodeActivityData } from "./read-model/activity";
import { codeReadModelFixtureManifest } from "./read-model/fixtures";
import { loadCodeVersionReadModel } from "./read-model/load";
import { loadCodeRunReadModel } from "./read-model/run";
import { readCodeReview, waitCodeReview } from "./review";
import { cancelCodeReviewRevision } from "./review-chat";
import { countCodeRouteRuns, countCodeRunFailures } from "./run-counts";
import { startCodeRun } from "./scheduling";
import { checkCodeSecretBinding, deleteCodeSecret, listCodeSecrets, reviewCodeSecretDeletion, setCodeSecret } from "./secrets";
import { CODE_SETTINGS, codeSettings } from "./settings";
import { loadCodeSourceTab } from "./source-tab";
import {
  addCodeShare,
  appendCodeCall,
  codeBundleHash,
  codeSourceHash,
  countCodeRunDays,
  createCode,
  createCodeVersion,
  expireCodeRuns,
  finishCodeCall,
  insertCodeRun,
  listCodeRuns,
  listCodes,
  readCode,
  readCodeRun,
  readCodeRunEntries,
  readCodeVersion,
  removeCodeShare,
} from "./store";
import {
  decideCodeVersion,
  diffCodeVersion,
  listCodeVersions,
  readCodeVersionDiff,
  requestCodeVersionApprovalAgain,
  reviewCodeExecutionChange,
  reviewCodeVersionDecision,
  reviewCodeVersionSubmission,
  setCodePaused,
  submitCodeVersion,
  withdrawCodeVersion,
} from "./versions";
import { readCodeWorkload } from "./workload-reader";

// Frozen pre-migration oracle for the original admission/credential matrices. Production has no fallback.
const permissionBeforeMigration = async (
  code: Code,
  context: access.CodeContext,
  db: typeof sql = sql,
  ownerCheck: "read" | "edit" | "skip" = "read",
  readOwner: typeof access.readCodeOwner = access.readCodeOwner,
): Promise<"reader" | "editor" | null> => {
  const user = access.codePerson(context);
  if (code.owner.kind === "person" && code.owner.userId === user.id) return "editor";
  const entries = await db<{ access_id: string }[]>`SELECT access_id FROM code.shares WHERE code_id = ${code.id}`;
  const permission = await getEffectivePermission(
    {
      accessIds: entries.map((row) => row.access_id),
      subject: context.authority.accessSubject,
    },
    db,
  );
  return access.codePermissionFromGrant(code, context, permission, ownerCheck, readOwner);
};

const ids = {
  owner: "11111111-1111-4111-8111-111111111111",
  editor: "22222222-2222-4222-8222-222222222222",
  reader: "33333333-3333-4333-8333-333333333333",
  stranger: "44444444-4444-4444-8444-444444444444",
  admin: "55555555-5555-4555-8555-555555555555",
  creator: "66666666-6666-4666-8666-666666666666",
};
const actualReadCodeOwner = access.readCodeOwner;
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
const context = (id: string, admin = false): CapabilityExecutionContext => ({
  authority: authority(id, admin),
  actor: authority(id, admin).actor,
  accessSubject: { type: "user", userId: id },
  user: person(id, admin),
  locale: "en",
  requestId: "code-test",
  origin: "http",
  signal: new AbortController().signal,
});
const ctx = (id: string, admin = false): access.CodeContext => ({ authority: authority(id, admin), locale: "en" });

// Each database is private to this suite; integration runs only with explicit CLOUD_TEST_DATABASE_URL in CI.
databaseSuite()("Core Code data and Query authorization", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  let code: Code;
  let versionId: string;
  let runId: string;
  let settingsSpy: ReturnType<typeof spyOn<typeof codeSettings, "get">>;
  const ownerState = new Map<string, { title: string; admin: boolean }>();
  let ownerSpy: ReturnType<typeof spyOn<typeof access, "readCodeOwner">>;
  let catalogSpy: ReturnType<typeof spyOn<typeof catalog, "getCapabilityCatalogApp">>;
  const originalCatalog = catalog.getCapabilityCatalogApp;
  const ownerCatalog = codeOwnerCatalogFixture("example", "mailbox");
  const fixtureCatalog: typeof catalog.getCapabilityCatalogApp = async (appId, ...rest) =>
    appId === "example" ? { ok: true, data: ownerCatalog } : originalCatalog(appId, ...rest);
  beforeAll(async () => {
    setSystemTime(fixed);
    database = await useFreshDatabase("core_code");
    await migrateAuth();
    await migrateAudit();
    await migrateEvents();
    await migrateAppEvents();
    await migrateCode();
    await migrateActivation(); // Forward on an empty identity database.
    await migrateVersions();
    await migrateApprovals();
    await migratePolicy(); // Pause attribution reads the policy migration's reason columns.
    for (const [name, id] of Object.entries(ids))
      await sql`INSERT INTO auth.users(id,uid,provider,profile,admin) VALUES(${id}::uuid,${name},'local','user',${name === "admin"})`;
    // Forward migration over an already populated identity database.
    await migrateCode();
    // The public run list also reads event admission receipts from the scheduling schema.
    await migrateScheduling();
    // The Code read reports today's AI cost (`code.ai`): the installation time zone and the inference ledger.
    await migrateSettings();
    await migrateCloudAi();
    await migrateCloudAgents();
    settingsSpy = spyOn(codeSettings, "get").mockImplementation(async (key) => {
      const definition = Object.entries(CODE_SETTINGS).find(([name]) => name === key)?.[1];
      if (!definition) throw new Error(`Unexpected setting ${key}`);
      return definition.default;
    });
    ownerState.set(ids.admin, { title: "Mailbox today", admin: true });
    catalogSpy = spyOn(catalog, "getCapabilityCatalogApp").mockImplementation(fixtureCatalog);
    ownerSpy = spyOn(access, "readCodeOwner").mockImplementation(async (owner, context) => {
      if (owner.kind === "person")
        return owner.userId === (context.authority.accessSubject.type === "user" ? context.authority.accessSubject.userId : null)
          ? { title: "Person", admin: true }
          : null;
      const user = context.authority.accessSubject.type === "user" ? context.authority.accessSubject.userId : "";
      return ownerState.get(user) ?? { title: "Mailbox today", admin: false };
    });
    code = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Monday report" }, ctx(ids.owner));
    const version = await createCodeVersion(
      {
        codeId: code.id,
        sourceFiles: { "code.ts": "export default 'source';" },
        bundle: "export default 'bundle';",
        manifest: { phase: 1 },
        baseVersionId: null,
      },
      createCodeResourceContext(ctx(ids.owner)),
    );
    versionId = version.id;
    await addCodeShare(code.id, { type: "user", userId: ids.editor }, "editor", createCodeResourceContext(ctx(ids.owner)));
    await addCodeShare(code.id, { type: "user", userId: ids.reader }, "reader", createCodeResourceContext(ctx(ids.owner)));
    runId = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "weekly", input: { private: "run input" } });
    await sql`UPDATE code.runs SET state='running',started_at=${fixed} WHERE id=${runId}::uuid`;
    await sql.begin(async (tx) => {
      const first = await appendCodeCall(
        { runId, kind: "query", call: { capability: "example.item.read", target: null, refs: {}, input: { private: "call input" } } },
        tx,
      );
      await finishCodeCall({ runId, ordinal: first, state: "succeeded", result: { private: "call result" }, endedAt: fixed }, tx);
      const second = await appendCodeCall(
        {
          runId,
          kind: "action",
          call: { capability: "example.item.update", target: { type: "example.item", id: "item" }, refs: {}, input: {} },
        },
        tx,
      );
      await finishCodeCall({ runId, ordinal: second, state: "failed", result: { error: "refused" }, endedAt: fixed }, tx);
    });
  });
  beforeEach(() => {
    // One spy owns this export for the suite; temporary catalogs only replace its implementation.
    catalogSpy.mockImplementation(fixtureCatalog);
  });
  afterAll(async () => {
    ownerSpy?.mockRestore();
    catalogSpy?.mockRestore();
    settingsSpy?.mockRestore();
    await database?.drop();
    setSystemTime();
  });

  test("version insertion saves checked pages or an invalid marker with the immutable manifest", async () => {
    const automation = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Derived pages" }, ctx(ids.owner));
    let baseVersionId: string | null = null;
    for (const manifest of [chatPageManifest, {}, null]) {
      const version = await createCodeVersion(
        { codeId: automation.id, sourceFiles: { "code.ts": "fixture" }, bundle: "fixture", manifest, baseVersionId },
        createCodeResourceContext(ctx(ids.owner)),
      );
      baseVersionId = version.id;
      const [row] = await sql`SELECT checked_pages,checked_pages IS NULL AS pending FROM code.versions WHERE id=${version.id}::uuid`;
      expect(row!.pending).toBe(false);
      expect(row!.checked_pages).toEqual(deriveStoredCodePages(automation.id, manifest));
    }
    await sql`DELETE FROM code.codes WHERE id=${automation.id}`;
  });

  test("activation attribution and pause dates are transactional read/list data with directory visibility", async () => {
    const automation = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Dates" }, ctx(ids.owner));
    const version = await createCodeVersion(
      { codeId: automation.id, sourceFiles: { "code.ts": "export default 1" }, bundle: "1", manifest: {}, baseVersionId: null },
      createCodeResourceContext(ctx(ids.owner)),
    );
    await addCodeShare(automation.id, { type: "user", userId: ids.reader }, "reader", createCodeResourceContext(ctx(ids.owner)));
    const at = new Date("2026-10-30T09:00:00Z");
    await sql`UPDATE auth.users SET display_name='Visible activator' WHERE id=${ids.owner}::uuid`;
    await sql.begin(async (tx) => {
      await tx`UPDATE code.codes SET state='active',active_version_id=${version.id}::uuid WHERE id=${automation.id}`;
      await tx`INSERT INTO code.activations(id,code_id,version_id,activating_person,locale,cloud_admin,state,updated_at)
        VALUES(gen_random_uuid(),${automation.id},${version.id}::uuid,${ids.owner}::uuid,'en',false,'active',${at})`;
    });
    expect((await readCode(automation.id, createCodeResourceContext(ctx(ids.reader)))).code).toMatchObject({
      activatedAt: at.toISOString(),
      activatedBy: { name: "Visible activator" },
      pausedAt: null,
    });
    const guest = ctx(ids.reader);
    if (guest.authority.actor.kind === "user") guest.authority.actor.user.roles = [];
    expect((await readCode(automation.id, createCodeResourceContext(guest))).code.activatedBy).toBeNull();
    await sql`UPDATE code.codes SET state='paused' WHERE id=${automation.id}`;
    const paused = (await readCode(automation.id, createCodeResourceContext(ctx(ids.owner)))).code.pausedAt;
    expect((await readCode(automation.id, createCodeResourceContext(ctx(ids.reader)))).code.pausedBy).toBeNull();
    await sql`UPDATE code.codes SET pause_reason='manual' WHERE id=${automation.id}`;
    // Match the exact current transaction timestamp, including sub-millisecond database precision.
    await sql`INSERT INTO audit.events(action,outcome,actor_user_id,target_type,target_id,created_at)
      SELECT 'core.code.paused','allowed',${ids.owner}::uuid,'code',id,paused_at FROM code.codes WHERE id=${automation.id}`;
    expect((await readCode(automation.id, createCodeResourceContext(ctx(ids.reader)))).code.pausedBy).toEqual({
      name: "Visible activator",
      isYou: false,
    });
    expect((await readCode(automation.id, createCodeResourceContext(ctx(ids.owner)))).code.pausedBy).toEqual({
      name: "Visible activator",
      isYou: true,
    });
    expect((await readCode(automation.id, createCodeResourceContext(guest))).code.pausedBy).toBeNull();
    await sql`UPDATE code.codes SET pause_reason='policy_changed' WHERE id=${automation.id}`;
    expect((await readCode(automation.id, createCodeResourceContext(ctx(ids.reader)))).code.pausedBy).toBeNull();
    expect(paused).not.toBeNull();
    await sql`UPDATE code.codes SET title='Still paused' WHERE id=${automation.id}`;
    expect((await listCodes({ limit: 20 }, ctx(ids.owner))).items.find((item) => item.id === automation.id)?.pausedAt).toBe(paused);
    await sql`UPDATE code.codes SET state='active' WHERE id=${automation.id}`;
    expect((await readCode(automation.id, createCodeResourceContext(ctx(ids.owner)))).code.pausedAt).toBeNull();
    await sql`DELETE FROM code.codes WHERE id=${automation.id}`;
  });
  test("confirmed result evidence is stored with the call and reader names never leak through effects", async () => {
    const id = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "effect-words", input: null });
    await sql`UPDATE code.runs SET created_at=${fixed},started_at=${fixed} WHERE id=${id}::uuid`;
    const target = { type: "fictional.task", id: "private-task-id" };
    const effect = {
      forms: {
        de: { text: "{target} angelegt", kind: "Aufgabe", targetType: target.type, countText: "Aufgaben angelegt" },
        en: { text: "Created {target}", kind: "task", targetType: target.type, countText: "Tasks created" },
      },
      refs: [target],
    };
    const ordinal = await sql.begin((tx) =>
      appendCodeCall({ runId: id, kind: "action", call: { capability: "fictional.create", target: null, refs: {}, input: {} } }, tx),
    );
    await expect(
      sql.begin(async (tx) => {
        await finishCodeCall(
          { runId: id, ordinal, state: "succeeded", result: { ok: true, data: null }, confirmedEffect: true, effect, endedAt: fixed },
          tx,
        );
        throw new Error("rollback effect");
      }),
    ).rejects.toThrow("rollback effect");
    expect((await sql`SELECT effect FROM code.calls WHERE run_id=${id}::uuid`)[0]?.effect).toBeNull();
    await sql.begin((tx) =>
      finishCodeCall(
        { runId: id, ordinal, state: "succeeded", result: { ok: true, data: null }, confirmedEffect: true, effect, endedAt: fixed },
        tx,
      ),
    );
    await sql`UPDATE code.runs SET state='succeeded',ended_at=${fixed} WHERE id=${id}::uuid`;
    const timeZone = spyOn(coreSettings, "get").mockResolvedValue("UTC");
    catalogSpy.mockImplementation(async (app, ...rest) =>
      app === "fictional"
        ? {
            ok: true as const,
            data: {
              appId: app,
              appName: "Fictional",
              appIcon: "ti ti-list",
              appDescription: "Fixture",
              manifest: {
                protocolVersion: 2,
                appId: app,
                manifestHash: "a".repeat(64),
                types: [{ localId: "task", title: "Task", description: "Task", reader: "read" }],
                queries: [
                  {
                    localId: "read",
                    title: "Read task",
                    description: "Read task",
                    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
                    dataSchema: { type: "object" },
                    schemaHash: "a".repeat(64),
                    openWorld: false,
                  },
                ],
                actions: [
                  {
                    localId: "create",
                    title: "Create task",
                    description: "Create task",
                    inputSchema: { type: "object" },
                    dataSchema: { type: "object" },
                    schemaHash: "a".repeat(64),
                    openWorld: false,
                    destructive: false,
                    idempotency: "none",
                  },
                ],
                commands: [],
              },
            },
          }
        : fixtureCatalog(app, ...rest),
    );
    const reader = spyOn(catalog, "invokeCapabilityWithDataSchema").mockImplementation(async (_invocation, schema, caller) => {
      const subject = caller.authority?.accessSubject;
      if (subject?.type !== "user" || subject.userId !== ids.reader)
        return { ok: false as const, error: { code: "FORBIDDEN", message: "Hidden", status: 403 } };
      return {
        ok: true as const,
        data: {
          data: schema.parse({ view: { title: "Private delivery", permission: "read" } }),
          links: [{ rel: "open" as const, href: "/fictional/task" }],
        },
      };
    });
    try {
      const runWords = await loadCodeRunReadModel({ codeId: code.id, runId: id }, createCodeResourceContext(ctx(ids.reader)));
      expect(runWords.title).toBe("Created task “Private delivery”");
      expect(runWords.untilThen.items.map((item) => item.text)).toEqual(["Created task “Private delivery”"]);
      const named = await loadCodeActivityReadModel(
        { codeId: code.id, day: "2026-10-31", timeZone: "UTC" },
        createCodeResourceContext(ctx(ids.reader)),
      );
      expect(named.counters.items.find((item) => item.key === "fictional.create")).toMatchObject({ count: 1, text: "Tasks created" });
      expect(named.recent.find((item) => item.runId === id)).toMatchObject({
        text: "Created task",
        target: { ref: target, text: "Created task “{name}”" },
        app: "Fictional",
        at: fixed.toISOString(),
      });
      expect(JSON.stringify(named.recent)).not.toMatch(/Private delivery|fictional\/task/);
      const childReader = mock(async () => {
        throw new Error("Recent effects must not spend a child Query");
      });
      const deferred = await loadCodeActivityReadModel(
        { codeId: code.id, day: "2026-10-31", timeZone: "UTC" },
        createCodeResourceContext({
          ...ctx(ids.reader),
          authority: { ...ctx(ids.reader).authority, credentialKind: "invocation", scopes: ["core:read"] },
          query: childReader,
        }),
      );
      expect(deferred.recent.find((item) => item.runId === id)?.target).toEqual({ ref: target, text: "Created task “{name}”" });
      expect(childReader).not.toHaveBeenCalled();
      reader.mockImplementation(async () => ({ ok: false as const, error: { code: "FORBIDDEN", message: "Hidden", status: 403 } }));
      const hidden = await loadCodeRunReadModel({ codeId: code.id, runId: id }, createCodeResourceContext(ctx(ids.editor)));
      expect(hidden.title).toBe("Created task");
      expect(JSON.stringify(hidden)).not.toMatch(/Private delivery|private-task-id|fictional\/task/);
    } finally {
      timeZone.mockRestore();
      reader.mockRestore();
      catalogSpy.mockImplementation(fixtureCatalog);
      await sql`DELETE FROM code.runs WHERE id=${id}::uuid`;
    }
  });

  test("temporary effect catalogs retain the registered Code owner fixture", async () => {
    expect(await catalog.getCapabilityCatalogApp("example", "en", authority(ids.admin, true))).toEqual({ ok: true, data: ownerCatalog });
  });

  test("counter wording comes only from succeeded effects in the counted run week", async () => {
    const runs: string[] = [];
    const insert = async (at: Date, label: string, state: "succeeded" | "failed") => {
      const id = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "wording-guard", input: null });
      runs.push(id);
      await sql`UPDATE code.runs SET created_at=${fixed},started_at=${fixed} WHERE id=${id}::uuid`;
      const effect = {
        forms: { en: { text: "Created {target}", kind: "task", targetType: "fictional.task", countText: label } },
        refs: [],
      };
      const ordinal = await sql.begin((tx) =>
        appendCodeCall({ runId: id, kind: "action", call: { capability: "fictional.create", target: null, refs: {}, input: {} } }, tx),
      );
      await sql.begin((tx) =>
        finishCodeCall(
          { runId: id, ordinal, state, result: { ok: state === "succeeded", data: null }, confirmedEffect: true, effect, endedAt: at },
          tx,
        ),
      );
      // Even a malformed historical flag cannot make a failed call's prose into result evidence.
      if (state === "failed") await sql`UPDATE code.calls SET confirmed_effect=true WHERE run_id=${id}::uuid`;
      await sql`UPDATE code.runs SET state=${state},ended_at=${at} WHERE id=${id}::uuid`;
    };
    try {
      await insert(fixed, "Tasks created", "succeeded");
      await insert(new Date(+fixed + 7 * 86400000), "Next week's wording", "succeeded");
      await insert(new Date(+fixed + 60000), "Failed call wording", "failed");
      const data = await readCodeActivityData({ codeId: code.id, day: "2026-10-31", timeZone: "UTC" });
      expect(data.counters.find((item) => item.automationKey === "wording-guard")).toMatchObject({
        count: 1,
        evidence: { forms: { en: { countText: "Tasks created" } } },
      });
    } finally {
      for (const id of runs) await sql`DELETE FROM code.runs WHERE id=${id}::uuid`;
      await sql`DELETE FROM code.activity_weeks WHERE code_id=${code.id} AND entrypoint='wording-guard'`;
    }
  });

  test("large runs bound effect rows without misreporting sampled fallback counts", async () => {
    const id = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "many-effects", input: null });
    await sql`UPDATE code.runs SET created_at=${fixed},started_at=${fixed} WHERE id=${id}::uuid`;
    await sql.begin(async (tx) => {
      for (let index = 0; index < 120; index++) {
        const ordinal = await appendCodeCall(
          { runId: id, kind: "action", call: { capability: "fictional.unknown", target: null, refs: {}, input: {} } },
          tx,
        );
        await finishCodeCall(
          { runId: id, ordinal, state: "succeeded", result: { ok: true, data: null }, confirmedEffect: true, endedAt: fixed },
          tx,
        );
      }
    });
    await sql`UPDATE code.runs SET state='succeeded',ended_at=${fixed} WHERE id=${id}::uuid`;
    const timeZone = spyOn(coreSettings, "get").mockResolvedValue("UTC");
    try {
      const words = await loadCodeRunReadModel({ codeId: code.id, runId: id }, createCodeResourceContext(ctx(ids.reader)));
      expect(words.untilThen.items).toHaveLength(50);
      expect(words.untilThen.items.every((item) => item.text === "Unavailable action · 1 time")).toBe(true);
      expect(words.untilThen.more).toBe(70);
    } finally {
      timeZone.mockRestore();
      await sql`DELETE FROM code.runs WHERE id=${id}::uuid`;
    }
  });

  test("confirmed weekly effects settle atomically once per run, excluding replays and unknown results", async () => {
    const id = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "activity", input: null });
    await sql`UPDATE code.runs SET state='running',created_at=${fixed},started_at=${fixed} WHERE id=${id}::uuid`;
    await sql.begin(async (tx) => {
      for (const replayed of [false, true]) {
        const ordinal = await appendCodeCall(
          { runId: id, kind: "action", call: { capability: "example.item.update", target: null, refs: {}, input: { requested: 900 } } },
          tx,
        );
        await finishCodeCall(
          { runId: id, ordinal, state: "succeeded", result: { ok: true, data: null }, confirmedEffect: true, replayed, endedAt: fixed },
          tx,
        );
      }
      const ordinal = await appendCodeCall(
        { runId: id, kind: "query", call: { capability: "example.item.read", target: null, refs: {}, input: {} } },
        tx,
      );
      await finishCodeCall(
        { runId: id, ordinal, state: "succeeded", result: { ok: true, data: null }, confirmedEffect: true, endedAt: fixed },
        tx,
      );
    });
    // An aborted settlement must not leave a weekly counter behind.
    await expect(
      sql.begin(async (tx) => {
        await tx`UPDATE code.runs SET state='succeeded',ended_at=${fixed} WHERE id=${id}::uuid`;
        throw new Error("rollback settlement");
      }),
    ).rejects.toThrow("rollback settlement");
    expect(await sql`SELECT 1 FROM code.activity_weeks WHERE code_id=${code.id} AND entrypoint='activity'`).toHaveLength(0);
    await sql`UPDATE code.runs SET state='succeeded',ended_at=${fixed} WHERE id=${id}::uuid`;
    await sql`UPDATE code.runs SET outcome=NULL WHERE id=${id}::uuid`;
    const [counter] = await sql<
      { counts: Record<string, number> }[]
    >`SELECT counts FROM code.activity_weeks WHERE code_id=${code.id} AND entrypoint='activity'`;
    expect(counter?.counts).toEqual({ "example.item.update": 1 });
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        const data = await readCodeActivityData({ codeId: code.id, day: "2026-10-31", timeZone: "Europe/Berlin" });
        expect(data.recent.length).toBeLessThanOrEqual(6);
        expect(data.counters.find((row) => row.automationKey === "activity")?.count).toBe(1);
        expect(data.marks.length).toBeLessThanOrEqual(200);
      });
      expect(statements).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });

  test("activity skips legacy-invalid entrypoints while retaining valid planned marks", async () => {
    const automation = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Legacy schedule" }, ctx(ids.owner));
    const version = await createCodeVersion(
      {
        codeId: automation.id,
        sourceFiles: { "code.ts": "export default 1" },
        bundle: "1",
        baseVersionId: null,
        manifest: {
          ...codeReadModelFixtureManifest,
          entrypoints: [
            { kind: "schedule", entrypoint: "legacy", cron: "0 9 * * 5-1", timeZone: "UTC", file: "code.ts", line: 1 },
            { kind: "schedule", entrypoint: "valid", cron: "0 10 * * *", timeZone: "UTC", file: "code.ts", line: 2 },
          ],
        },
      },
      createCodeResourceContext(ctx(ids.owner)),
    );
    const timeZone = spyOn(coreSettings, "get").mockResolvedValue("UTC");
    try {
      await sql`UPDATE code.codes SET state='active',active_version_id=${version.id}::uuid WHERE id=${automation.id}`;
      const activity = await loadCodeActivityReadModel(
        { codeId: automation.id, day: "2026-11-01", timeZone: "UTC" },
        createCodeResourceContext(ctx(ids.owner)),
      );
      expect(activity.timeline.total).toBe(1);
      expect(activity.timeline.marks).toEqual([{ at: "2026-11-01T10:00:00.000Z", state: "planned", count: 1 }]);
    } finally {
      timeZone.mockRestore();
      await sql`DELETE FROM code.codes WHERE id=${automation.id}`;
    }
  });

  test("the complete Code activity entry has four statements for a personal Code, independent of run volume", async () => {
    const empty = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Meter fixture" }, ctx(ids.owner));
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () =>
        loadCodeActivityReadModel(
          { codeId: empty.id, day: "2026-11-16", timeZone: "Europe/Berlin" },
          createCodeResourceContext(ctx(ids.owner)),
        ),
      );
      expect(statements).toHaveLength(4);
      const monday = await readCodeActivityData({ codeId: empty.id, day: "2026-11-16", timeZone: "Europe/Berlin" });
      expect(monday.week.toISOString()).toBe("2026-11-16T00:00:00.000Z");
    } finally {
      await meter.close();
      await sql`DELETE FROM code.codes WHERE id=${empty.id}`;
    }
  });
  test("forward migration is idempotent on a filled DB and preserves pre-existing accounts", async () => {
    const before = await sql`SELECT * FROM code.codes ORDER BY id`;
    // Upgrade a database that already applied the earlier pre-release four-kind constraint.
    await sql`ALTER TABLE code.calls DROP CONSTRAINT calls_refusal_kind_check`;
    await sql`ALTER TABLE code.calls ADD CONSTRAINT calls_refusal_kind_check
      CHECK (refusal_kind IN ('target_refused','policy','app_not_allowed','bridge'))`;
    await migrateCode();
    await migrateCode();
    const [check] = await sql<{ rule: string }[]>`SELECT pg_get_constraintdef(oid) AS rule FROM pg_constraint
      WHERE conrelid='code.calls'::regclass AND conname='calls_refusal_kind_check'`;
    for (const kind of CodeCallRefusalKindSchema.options) expect(check?.rule).toContain(`'${kind}'`);
    expect(await sql`SELECT * FROM code.codes ORDER BY id`).toEqual(before);
    expect(await sql`SELECT id FROM auth.users`).toHaveLength(6);
    expect(await sql`SELECT * FROM code.versions WHERE id=${versionId}::uuid`).toHaveLength(1);
  });
  test("all five Query contracts enforce editor, reader, unrelated and Cloud-admin visibility", async () => {
    for (const [id, admin, allowed] of [
      [ids.owner, false, true],
      [ids.editor, false, true],
      [ids.reader, false, true],
      [ids.stranger, false, false],
      [ids.admin, true, true],
    ] as const) {
      const c = context(id, admin);
      const list = await aiCapabilities.queries["code.list"].run({ limit: 20 }, c);
      expect(list.ok).toBe(true);
      if (list.ok) expect(list.data.data.items.some((item) => item.id === code.id)).toBe(allowed);
      const read = await aiCapabilities.queries["code.read"].run({ codeId: code.id }, c);
      const version = await aiCapabilities.queries["code.version.read"].run(
        { codeId: code.id, versionId, offset: 0, length: 100, content: { kind: "source", path: "code.ts" } },
        c,
      );
      const runs = await aiCapabilities.queries["code.run.list"].run({ codeId: code.id, limit: 20 }, c);
      const run = await aiCapabilities.queries["code.run.read"].run({ codeId: code.id, runId, cursor: 0, offset: 0, length: 16384 }, c);
      const batch = await aiCapabilities.queries["code.run.read"].run(
        { codeId: code.id, runId, cursor: 0, limit: 20, offset: 0, length: 16384 },
        c,
      );
      for (const response of [read, runs, run, batch]) expect(response.ok).toBe(allowed);
      if (batch.ok) {
        if (id === ids.reader || id === ids.admin) expect(batch.data.data.contents).toBeNull();
        else expect(batch.data.data.contents?.calls.map((call) => call.ordinal)).toEqual([1, 2]);
      }
      expect(version.ok).toBe(id === ids.owner || id === ids.editor);
      if (run.ok) {
        expect(codeQueryContracts.runRead.data.safeParse(run.data.data).success).toBe(true);
        if (id === ids.reader || id === ids.admin) {
          expect(run.data.data.contents).toBeNull();
          expect(JSON.stringify(run)).not.toContain("private");
        } else {
          expect(run.data.data.contents?.input).toEqual({ private: "run input" });
          expect(run.data.data.contents?.calls[0]?.ordinal).toBe(1);
          expect(run.data.data.contents?.nextCursor).toBe(1);
        }
      }
      if (runs.ok) {
        expect(runs.data.data.eventDeliveries).toEqual([]);
        expect(JSON.stringify(runs)).not.toContain("private");
      }
      if (version.ok) expect(version.data.data.content?.text).toBe("export default 'source';");
    }
    const second = await aiCapabilities.queries["code.run.read"].run(
      { codeId: code.id, runId, cursor: 1, offset: 0, length: 16384 },
      context(ids.owner),
    );
    expect(second.ok && second.data.data.contents?.calls[0]?.ordinal).toBe(2);
  });
  test("source, bundles, diffs and CLI pulls require editorship; only the admin review source reader is exempt", async () => {
    for (const viewer of [ctx(ids.reader), ctx(ids.admin, true)]) {
      expect((await readCode(code.id, createCodeResourceContext(viewer))).permission).toBe("reader");
      for (const content of [{ kind: "source" as const, path: "code.ts" }, { kind: "bundle" as const }])
        await expect(
          (async () =>
            readCodeVersion({ codeId: code.id, versionId, content, offset: 0, length: 100 }, createCodeResourceContext(viewer)))(),
        ).rejects.toMatchObject({
          code: "NOT_FOUND",
        });
      await expect(
        (async () => diffCodeVersion({ codeId: code.id, versionId }, createCodeResourceContext(viewer)))(),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        (async () =>
          readCodeVersionDiff(
            { codeId: code.id, versionId, comparisonVersionId: null, offset: 0, length: 100 },
            createCodeResourceContext(viewer),
          ))(),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        (async () => codeAuthoringServices.pull({ codeId: code.id }, createCodeResourceContext(viewer)))(),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect((async () => loadCodeSourceTab({ codeId: code.id }, createCodeResourceContext(viewer)))()).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const show = await codeAuthoringServices.show({ codeId: code.id }, createCodeResourceContext(viewer));
      expect(JSON.stringify(show)).not.toContain("export default");
    }
    await expect(readCodeAdminVersionSource(code.id, versionId, ctx(ids.reader))).rejects.toThrow();
    expect((await readCodeAdminVersionSource(code.id, versionId, ctx(ids.admin, true))).files[0]?.lines[0]?.text).toContain(
      "export default",
    );
    const readScopedEditor = {
      ...ctx(ids.editor),
      authority: { ...ctx(ids.editor).authority, credentialKind: "oauth" as const, scopes: ["core:read"] },
    };
    expect(
      (
        await readCodeVersion(
          { codeId: code.id, versionId, content: { kind: "source", path: "code.ts" }, offset: 0, length: 100 },
          createCodeResourceContext(readScopedEditor),
        )
      ).content?.text,
    ).toContain("export default");
  });
  test("cached denials and insufficient credentials reject services before domain SQL", async () => {
    const input = { codeId: code.id, versionId };
    const runInput = { codeId: code.id, runId };
    const sourceFiles = { "code.ts": "export default 1;\n" };
    const bundle = "bundle";
    const submission = {
      codeId: code.id,
      sourceFiles,
      bundle,
      baseVersionId: null,
      manifest: {
        ...codeReadModelFixtureManifest,
        permissions: [],
        entrypoints: [],
        hashes: { ...codeReadModelFixtureManifest.hashes, source: codeSourceHash(sourceFiles, "code.ts"), bundle: codeBundleHash(bundle) },
      },
    };
    const binding = {
      ...input,
      codeId: "c_missing",
      sourceHash: "a".repeat(64),
      bundleHash: "b".repeat(64),
      manifestHash: "c".repeat(64),
      comparisonVersionId: null,
      comparisonSourceHash: null,
      comparisonBundleHash: null,
    };
    const event = {
      id: runId,
      type: "mail.message.received",
      version: 1,
      source: "mail",
      time: "2026-11-01T12:00:00Z",
      subject: { type: "mail.message", id: "Message123" },
      place: { type: "mail.mailbox", id: "Box123" },
      data: {},
    };
    const transactionalWrites: ((context: CodeResourceContext) => Promise<unknown>)[] = [
      (c) => addCodeShare(code.id, { type: "user", userId: ids.reader }, "reader", c),
      (c) => removeCodeShare(code.id, versionId, c),
      (c) => deleteUnusedCodeDatabase({ codeId: code.id, namespace: "code_denied", since: fixed.toISOString() }, c),
    ];
    const lifecycleWrites: ((context: CodeResourceContext) => Promise<unknown>)[] = [
      (c) => startCodeRun({ codeId: code.id, entrypoint: "weekly", idempotencyKey: "denial", input: {} }, c),
      (c) =>
        setCodeSecret(
          {
            codeId: code.id,
            name: "API",
            value: "value",
            binding_revision: null,
            binding: { origin: "https://example.test", pathPrefix: "/", headers: ["authorization"] },
          },
          c,
        ),
      (c) => reviewCodeSecretDeletion({ codeId: code.id, name: "API", binding_revision: versionId }, c),
      (c) => deleteCodeSecret({ codeId: code.id, name: "API", binding_revision: versionId }, c),
      (c) => previewCodeActivation(input, c),
      (c) => activateCodeVersion({ ...input, activationId: runId }, c),
      (c) => cancelCodeActivation({ codeId: code.id, activationId: runId }, c),
      (c) => cancelCodeReviewRevision(input, c),
      (c) => reviewCodeExecutionChange(code.id, true, c),
    ];
    const secretReads: ((context: CodeResourceContext) => Promise<unknown>)[] = [
      (c) => listCodeSecrets({ codeId: code.id, limit: 10 }, c),
      (c) =>
        checkCodeSecretBinding(
          { codeId: code.id, binding: { origin: "https://example.test", pathPrefix: "/", headers: ["authorization"] } },
          c,
        ),
    ];
    const lifecycleReads: ((context: CodeResourceContext) => Promise<unknown>)[] = [
      ...secretReads,
      (c) => readCodeActivation({ codeId: code.id, activationId: runId }, c),
      (c) => getCodeChatBinding({ codeId: code.id }, c),
      (c) => reviewCodeChatBinding({ codeId: code.id, chatId: "denied", revision: 1 }, c),
      (c) => setCodeChatBinding({ codeId: code.id, chatId: "denied", revision: 1 }, c),
    ];
    const reads: ((context: CodeResourceContext) => Promise<unknown>)[] = [
      ...lifecycleReads,
      ...lifecycleWrites,
      (c) => readCode(code.id, c),
      (c) => readCodeVersion({ ...input, offset: 0, length: 10 }, c),
      (c) => readCodeVersion({ ...input, offset: 0, length: 10, content: { kind: "source", path: "code.ts" } }, c),
      (c) => listCodeVersions({ codeId: code.id, limit: 10 }, c),
      (c) => listCodeRuns({ codeId: code.id, limit: 10 }, c),
      (c) => readCodeRunEntries(runInput, c),
      (c) => readCodeRun({ ...runInput, offset: 0, length: 10 }, c),
      (c) => countCodeRunDays({ codeId: code.id, days: 7, timeZone: "UTC" }, c),
      (c) => countCodeRunFailures({ codeId: code.id }, c),
      (c) => countCodeRouteRuns({ codeId: code.id }, c),
      (c) => listCodeAutomations({ codeId: code.id }, c),
      (c) => readCodeDetails(code.id, c),
      (c) => exportCodeDatabase(code.id, c),
      (c) => diffCodeVersion(input, c),
      (c) => readCodeVersionDiff({ ...input, comparisonVersionId: null, offset: 0, length: 10 }, c),
      (c) => loadCodeSourceTab({ codeId: code.id }, c),
      (c) => loadCodeActivityReadModel({ codeId: code.id, day: "2026-10-31", timeZone: "UTC" }, c),
      (c) => loadCodeRunReadModel(runInput, c),
      (c) => loadCodeVersionReadModel(input, c),
      (c) => loadCodeSdkCatalog(code.id, c),
      (c) => readCodeChatSdk({ codeId: code.id }, c),
      (c) => simulateCodeEvent({ codeId: code.id, versionId, event, mocks: [] }, c),
      (c) => verifyCodeSubmission(submission, c),
      (c) => reviewCodeVersionSubmission(submission, c),
      (c) => submitCodeVersion(submission, c),
      (c) => codeAuthoringServices.resubmit({ codeId: code.id, baseVersionId: versionId }, c),
      (c) => createCodeCheckRequest(code.id, { "code.ts": "source" }, "code.ts", c),
      (c) =>
        createCodeVersion(
          { codeId: code.id, sourceFiles: { "code.ts": "source" }, bundle: "bundle", manifest: null, baseVersionId: null },
          c,
        ),
      (c) => readCodeReview(input, c),
      (c) => waitCodeReview({ ...input, holdMs: 0 }, c),
      (c) => listCodeRunsWithEvents({ codeId: code.id, limit: 10 }, c),
      (c) => replayCodeEventDelivery(code.id, runId, c),
      (c) => readCodeEventCatchup(code.id, runId, c),
      (c) => startCodeEventCatchup(code.id, { operationId: runId, versionId, events: [event] }, c),
      (c) => cancelCodeEventCatchup(code.id, runId, c),
      (c) => resumeCodeEventCatchup(code.id, runId, versionId, c),
      (c) => withdrawCodeVersion(input, c),
      (c) => requestCodeVersionApprovalAgain(input, c),
      (c) => setCodePaused(code.id, true, c),
      (c) => setCodePaused(code.id, false, c),
      (c) => codeAuthoringServices.show({ codeId: code.id }, c),
      (c) => codeAuthoringServices.sdk({ codeId: code.id }, c),
      (c) => codeAuthoringServices.check({ codeId: code.id, entry: "code.ts", files: { "code.ts": "source" } }, c),
    ];
    const readOnly = createCodeResourceContext({ authority: { ...authority(ids.editor), credentialKind: "oauth", scopes: ["core:read"] } });
    const denied = createCodeResourceContext(ctx(ids.stranger));
    const unrelated = await createCode({ owner: { kind: "person", userId: ids.stranger }, title: "Another Code" }, ctx(ids.stranger));
    expect((await denied.permissions.require(codeEdit, unrelated.id, "write")).ok).toBe(true);
    expect((await denied.permissions.require(codeView, code.id, "read")).ok).toBe(false);
    expect((await readOnly.permissions.require(codeEdit, code.id, "read")).ok).toBe(true);
    const writes: ((context: CodeResourceContext) => Promise<unknown>)[] = [
      ...transactionalWrites,
      ...lifecycleWrites,
      (c) => replayCodeEventDelivery(code.id, runId, c),
      (c) => loadCodeSdkCatalog(code.id, c),
      (c) => createCodeCheckRequest(code.id, sourceFiles, "code.ts", c),
      (c) => verifyCodeSubmission(submission, c),
      (c) => reviewCodeVersionSubmission(submission, c),
      (c) => submitCodeVersion(submission, c),
      (c) => createCodeVersion(submission, c),
      (c) => requestCodeVersionApprovalAgain(input, c),
      (c) => withdrawCodeVersion(input, c),
      (c) => setCodePaused(code.id, true, c),
      (c) => setCodePaused(code.id, false, c),
      (c) => startCodeEventCatchup(code.id, { operationId: runId, versionId, events: [event] }, c),
      (c) => simulateCodeEvent({ codeId: code.id, versionId, event, mocks: [] }, c),
      (c) => codeAuthoringServices.resubmit({ codeId: code.id, baseVersionId: versionId }, c),
    ];
    const meter = await meterSql();
    try {
      const reader = createCodeResourceContext(ctx(ids.reader));
      expect((await reader.permissions.require(codeView, code.id, "read")).ok).toBe(true);
      for (const read of secretReads)
        expect(
          await meter.during(async () => {
            await expect(read(reader)).rejects.toMatchObject({
              code: "FORBIDDEN",
            });
          }),
        ).toEqual([]);
      for (const write of writes)
        expect(
          await meter.during(async () => {
            await expect(write(readOnly)).rejects.toMatchObject({
              code: "FORBIDDEN",
            });
          }),
        ).toEqual([]);
      for (const write of transactionalWrites) {
        const statements = await meter.during(async () => {
          await expect(write(denied)).rejects.toMatchObject({ code: "NOT_FOUND" });
        });
        expect(statements).toEqual(["BEGIN", expect.stringMatching(/^SELECT s\.position::int/), "ROLLBACK"]);
      }
      for (const read of reads) {
        expect(
          await meter.during(async () => {
            await expect(read(denied)).rejects.toMatchObject({ code: "NOT_FOUND" });
          }),
        ).toEqual([]);
      }
      const admin = createCodeResourceContext(ctx(ids.admin, true));
      expect((await admin.permissions.require(codeView, binding.codeId, "read")).ok).toBe(false);
      expect(
        await meter.during(async () => {
          await expect(readCodeAdminCode(binding.codeId, admin)).rejects.toMatchObject({ code: "NOT_FOUND" });
          await expect(decideCodeVersion(binding, { outcome: "approved" }, admin)).rejects.toMatchObject({ code: "NOT_FOUND" });
          await expect(reviewCodeVersionDecision(binding, "approved", admin)).rejects.toMatchObject({ code: "NOT_FOUND" });
          await expect(setCodePaused(binding.codeId, true, admin)).rejects.toMatchObject({ code: "NOT_FOUND" });
        }),
      ).toEqual([]);
      // The version identifies its Code. Only that lookup precedes the cached denial.
      expect(
        await meter.during(async () => {
          await expect(readCodeWorkload(versionId, denied)).rejects.toMatchObject({ code: "NOT_FOUND" });
        }),
      ).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });

  test("an execution administrator proof never authorizes source editing and owner facts are reused", async () => {
    const target = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Rule isolation" }, ctx(ids.owner));
    const { permissions: context } = createCodeResourceContext(ctx(ids.admin, true));
    const run = await context.require(codeRun, target.id, "write");
    expect(run.ok).toBe(true);
    expect((await context.require(codeEdit, target.id, "read")).ok).toBe(false);
    if (!run.ok) throw new Error("Missing execution proof");
    // @ts-expect-error An execution rule proof cannot authorize editing, even at the read tier.
    expect(() => authorizedId(run.data, codeEdit, "read")).toThrow("another rule");
    const ownerContext = createCodeResourceContext(ctx(ids.owner));
    const view = await ownerContext.permissions.require(codeView, target.id, "read");
    if (!view.ok) throw new Error("Missing view proof");
    const meter = await meterSql();
    try {
      expect(
        await meter.during(async () => {
          expect((await codePresentation(view.data, ownerContext)).editor).toBe(true);
        }),
      ).toHaveLength(0);
    } finally {
      await meter.close();
    }
  });

  test("inaccessible Code stays hidden before time zone validation", async () => {
    const viewer = createCodeResourceContext(ctx(ids.stranger));
    const input = { codeId: code.id, timeZone: "Invalid/Zone" };
    await expect(countCodeRunDays({ ...input, days: 7 }, viewer)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(loadCodeActivityReadModel({ ...input, day: "2026-10-31" }, viewer)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("execution can skip the provider without granting edit access or repeating grant SQL", async () => {
    const target = await createCode(
      { owner: { kind: "resource", ref: { type: "example.mailbox", id: "run-only" } }, title: "Run only" },
      ctx(ids.admin, true),
    );
    const provider = mock(async () => ({ title: "Mailbox", admin: false }));
    const { permissions } = createCodeResourceContext(ctx(ids.stranger, true), provider);
    expect((await permissions.require(codeRun, target.id, "write")).ok).toBe(true);
    expect(provider).not.toHaveBeenCalled();
    const meter = await meterSql();
    try {
      expect(
        await meter.during(async () => {
          expect((await permissions.require(codeEdit, target.id, "write")).ok).toBe(false);
          expect((await permissions.require(codeView, target.id, "read")).ok).toBe(true);
        }),
      ).toHaveLength(0);
      expect(provider).toHaveBeenCalledTimes(1);
    } finally {
      await meter.close();
    }
  });

  test("one grant statement covers a complete shared pull, independent of source chunks", async () => {
    const target = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Pull meter" }, ctx(ids.owner));
    const version = await createCodeVersion(
      {
        codeId: target.id,
        sourceFiles: { "code.ts": "x".repeat(40_000), "other.ts": "other" },
        bundle: "bundle",
        manifest: null,
        baseVersionId: null,
      },
      createCodeResourceContext(ctx(ids.owner)),
    );
    await addCodeShare(target.id, { type: "user", userId: ids.editor }, "editor", createCodeResourceContext(ctx(ids.owner)));
    const binding = {
      codeId: target.id,
      versionId: version.id,
      sourceHash: version.sourceHash,
      bundleHash: version.bundleHash,
      manifestHash: "a".repeat(64),
      comparisonVersionId: null,
      comparisonSourceHash: null,
      comparisonBundleHash: null,
    };
    await sql`INSERT INTO code.version_submissions (version_id,code_id,binding)
      VALUES (${version.id}::uuid,${target.id},${JSON.stringify(binding)}::text::jsonb)`;
    const meter = await meterSql();
    try {
      for (const id of [ids.owner, ids.editor]) {
        const statements = await meter.during(async () => {
          const project = await codeAuthoringServices.pull({ codeId: target.id }, createCodeResourceContext(ctx(id)));
          expect(project.files["code.ts"]).toHaveLength(40_000);
          expect(project.files["other.ts"]).toBe("other");
        });
        expect(statements).toHaveLength(13);
        expect(statements.filter((statement) => statement.startsWith("SELECT s.position::int"))).toHaveLength(1);
      }
    } finally {
      await meter.close();
    }
  });

  test("a transactional context sees an uncommitted grant change independently of the request", async () => {
    const editor = ctx(ids.editor);
    const outer = createCodeResourceContext(editor);
    expect((await outer.permissions.require(codeEdit, code.id, "write")).ok).toBe(true);
    await sql.begin(async (tx) => {
      await tx`UPDATE auth.access SET permission='read' WHERE user_id=${ids.editor}::uuid
        AND id IN (SELECT access_id FROM code.shares WHERE code_id=${code.id})`;
      const local = createCodeResourceContext(editor, undefined, { db: tx });
      expect((await local.permissions.require(codeEdit, code.id, "write")).ok).toBe(false);
      expect((await outer.permissions.require(codeEdit, code.id, "write")).ok).toBe(true);
      await tx`UPDATE auth.access SET permission='write' WHERE user_id=${ids.editor}::uuid
        AND id IN (SELECT access_id FROM code.shares WHERE code_id=${code.id})`;
    });
  });

  test("lifecycle sharing entries have a fixed statement budget", async () => {
    const meter = await meterSql();
    try {
      for (const id of [ids.owner, ids.editor]) {
        let accessId = "";
        const added = await meter.during(async () => {
          const result = await addCodeShare(code.id, { type: "user", userId: ids.stranger }, "reader", createCodeResourceContext(ctx(id)));
          accessId = result;
        });
        const removed = await meter.during(async () => removeCodeShare(code.id, accessId, createCodeResourceContext(ctx(id))));
        expect(added).toHaveLength(9);
        expect(removed).toHaveLength(6);
        for (const statements of [added, removed]) {
          expect(statements.filter((statement) => statement.startsWith("SELECT s.position::int"))).toHaveLength(1);
          expect(statements.slice(1, 4)).toEqual([
            "BEGIN",
            expect.stringMatching(/^SELECT s\.position::int/),
            expect.stringContaining("FOR UPDATE"),
          ]);
        }
      }
    } finally {
      await meter.close();
    }
  });

  test("lifecycle entries preserve administrator, editor and reader rights from main", async () => {
    const resource = await createCode(
      { owner: { kind: "resource", ref: { type: "example.mailbox", id: "lifecycle-parity" } }, title: "Lifecycle parity" },
      ctx(ids.admin, true),
    );
    const subjects = [
      ctx(ids.stranger, true),
      { authority: { ...authority(ids.stranger, true), credentialKind: "oauth" as const, scopes: ["core:write"] } },
      ctx(ids.editor),
      ctx(ids.reader),
    ];
    for (const [userId, permission] of [
      [ids.editor, "write"],
      [ids.reader, "read"],
    ] as const) {
      const [grant] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access(user_id,permission) VALUES(${userId}::uuid,${permission}) RETURNING id`;
      if (!grant) throw new Error("Missing fixture grant");
      await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${resource.id},${grant.id}::uuid)`;
    }
    for (const target of [code, resource])
      for (const subject of subjects)
        for (const operation of ["write", "activation", "execution", "database"] as const) {
          // Main admits capable administrators only for execution/database and non-personal activation.
          const admin = canRepairAppAccess(subject.authority);
          let before =
            admin &&
            (operation === "execution" || operation === "database" || (operation === "activation" && target.owner.kind !== "person"));
          if (!before) {
            try {
              if ((await permissionBeforeMigration(target, subject, sql, "edit")) !== "editor")
                throw new access.CodeDataError("NOT_FOUND", "Code not found.");
              access.codePerson(subject, true);
              before = true;
            } catch (error) {
              if (!(error instanceof access.CodeDataError)) throw error;
            }
          }
          let after = false;
          try {
            const resolved = createCodeResourceContext(subject);
            const rule = { write: codeEdit, activation: codeActivation, execution: codeRun, database: codeDatabase }[operation];
            after = (await resolved.permissions.require(rule, target.id, "write")).ok;
          } catch (error) {
            if (!(error instanceof access.CodeDataError)) throw error;
          }
          expect({ operation, personal: target.owner.kind === "person", subject: subject.authority, allowed: after }).toEqual({
            operation,
            personal: target.owner.kind === "person",
            subject: subject.authority,
            allowed: before,
          });
        }
  });

  test("entry source permissions reproduce the existing grant and credential semantics", async () => {
    const resource = await createCode(
      { owner: { kind: "resource", ref: { type: "example.mailbox", id: "source-parity" } }, title: "Source parity" },
      ctx(ids.admin, true),
    );
    await addCodeShare(resource.id, { type: "user", userId: ids.editor }, "editor", createCodeResourceContext(ctx(ids.admin, true)));
    await addCodeShare(resource.id, { type: "user", userId: ids.reader }, "reader", createCodeResourceContext(ctx(ids.admin, true)));
    for (const target of [code, resource])
      for (const id of [ids.owner, ids.editor, ids.reader, ids.stranger, ids.admin]) {
        for (const credential of [
          { credentialKind: "session", scopes: [] },
          { credentialKind: "oauth", scopes: ["core:read"] },
          { credentialKind: "oauth", scopes: ["core:write"] },
          { credentialKind: "api_key", scopes: ["read"] },
          { credentialKind: "api_key", scopes: [] },
        ] as const) {
          const viewer: access.CodeContext = {
            ...ctx(id, id === ids.admin),
            authority: { ...authority(id, id === ids.admin), ...credential, scopes: [...credential.scopes] },
          };
          // This is the pre-migration source guard on main: editor rights, with a Read credential.
          const before = await permissionBeforeMigration(target, viewer, sql, "edit").then(
            (permission) => permission === "editor",
            () => false,
          );
          const after = await createCodeResourceContext(viewer)
            .permissions.require(codeEdit, target.id, "read")
            .then(
              (entry) => entry.ok,
              () => false,
            );
          expect({ subject: id, credential, allowed: after }).toEqual({ subject: id, credential, allowed: before });
        }
      }
  });
  test("confirmed NUL results finish, late confirmations update the same weekly snapshot once", async () => {
    const id = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "late-effect", input: null });
    await sql`UPDATE code.runs SET state='running',created_at=${fixed},started_at=${fixed} WHERE id=${id}::uuid`;
    const ordinal = await sql.begin(async (tx) =>
      appendCodeCall({ runId: id, kind: "action", call: { capability: "example.item.update", target: null, refs: {}, input: {} } }, tx),
    );
    await sql`UPDATE code.calls SET state='uncertain',ended_at=${fixed} WHERE run_id=${id}::uuid`;
    await sql`UPDATE code.runs SET state='failed',ended_at=${fixed} WHERE id=${id}::uuid`;
    await finishCodeCall(
      {
        runId: id,
        ordinal,
        state: "succeeded",
        result: { ok: true, data: "\u0000" },
        confirmedEffect: true,
        effect: { forms: {}, refs: [{ type: "example.item", id: "\u0000" }] },
        endedAt: fixed,
      },
      sql,
    );
    await sql`UPDATE code.runs SET outcome='late' WHERE id=${id}::uuid`;
    const [row] = await sql<
      { counts: Record<string, number> }[]
    >`SELECT counts FROM code.activity_weeks WHERE code_id=${code.id} AND entrypoint='late-effect'`;
    expect(row?.counts).toEqual({ "example.item.update": 1 });
    const [call] = await sql`SELECT state,confirmed_effect FROM code.calls WHERE run_id=${id}::uuid`;
    expect(call).toEqual({ state: "succeeded", confirmed_effect: true });
  });
  test("real structured application failures distinguish refusal from unknown and hide both counts from readers", async () => {
    const id = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "failure-words", input: null });
    await sql`UPDATE code.runs SET state='running',created_at=${fixed},started_at=${fixed} WHERE id=${id}::uuid`;
    await sql.begin(async (tx) => {
      for (const error of [
        { code: "CONFLICT", status: 409 },
        { code: "code_result_unknown", status: 503 },
      ]) {
        const ordinal = await appendCodeCall(
          { runId: id, kind: "action", call: { capability: "example.item.update", target: null, refs: {}, input: {} } },
          tx,
        );
        await finishCodeCall({ runId: id, ordinal, state: "failed", result: { ok: false, error }, endedAt: fixed }, tx);
      }
    });
    await sql`UPDATE code.runs SET state='failed',ended_at=${fixed} WHERE id=${id}::uuid`;
    const timeZone = spyOn(coreSettings, "get").mockResolvedValue("Europe/Berlin");
    try {
      const editor = await loadCodeRunReadModel({ codeId: code.id, runId: id }, createCodeResourceContext(ctx(ids.owner)));
      expect(editor.untilThen.items.map((row) => row.text)).toEqual(["1 call refused", "1 call with an unknown outcome"]);
      const reader = await loadCodeRunReadModel({ codeId: code.id, runId: id }, createCodeResourceContext(ctx(ids.reader)));
      expect(JSON.stringify(reader.untilThen)).not.toContain("call refused");
      expect(JSON.stringify(reader.untilThen)).not.toContain("unknown outcome");
    } finally {
      timeZone.mockRestore();
    }
  });
  test("A3a commits the first target refusal with its call and restricts target coordinates to editors", async () => {
    const refusedRun = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "weekly", input: null });
    const target = { type: "example.item", id: "runtime-refused-target-id" };
    await sql.begin(async (tx) => {
      for (let n = 0; n < 4; n++)
        await appendCodeCall(
          {
            runId: refusedRun,
            kind: "action",
            call: { capability: "example.item.update", target, refs: {}, input: { large: "x".repeat(17000) } },
          },
          tx,
        );
    });
    await sql.begin(async (tx) => {
      await finishCodeCall(
        { runId: refusedRun, ordinal: 4, state: "failed", result: { ok: false }, refusalKind: "approval", endedAt: fixed },
        tx,
      );
      const [run] = await tx`SELECT first_refused_call_ordinal FROM code.runs WHERE id=${refusedRun}::uuid`;
      expect(run?.first_refused_call_ordinal).toBeNull();
    });
    const interrupted = new Error("crash before commit");
    await expect(
      sql.begin(async (tx) => {
        await finishCodeCall(
          { runId: refusedRun, ordinal: 2, state: "failed", result: { ok: false }, refusalKind: "target_refused", endedAt: fixed },
          tx,
        );
        // Both facts are visible inside the same transaction, before runner completion.
        const [run] = await tx`SELECT first_refused_call_ordinal FROM code.runs WHERE id=${refusedRun}::uuid`;
        expect(run?.first_refused_call_ordinal).toBe(2);
        throw interrupted;
      }),
    ).rejects.toBe(interrupted);
    const [rolledBack] =
      await sql`SELECT r.first_refused_call_ordinal,c.state,c.refusal_kind FROM code.runs r JOIN code.calls c ON c.run_id=r.id
      WHERE r.id=${refusedRun}::uuid AND c.ordinal=2`;
    expect(rolledBack).toMatchObject({ first_refused_call_ordinal: null, state: "running", refusal_kind: null });
    await sql.begin(async (tx) => {
      for (const ordinal of [3, 2])
        await finishCodeCall(
          {
            runId: refusedRun,
            ordinal,
            state: "failed",
            result: { ok: false },
            refusalKind: "target_refused",
            endedAt: fixed,
          },
          tx,
        );
      await finishCodeCall(
        { runId: refusedRun, ordinal: 1, state: "failed", result: { ok: false }, refusalKind: "policy", endedAt: fixed },
        tx,
      );
    });
    // No completion update is needed: a crashed/running run already carries the fact.
    for (const id of [ids.owner, ids.editor, ids.reader, ids.admin]) {
      const c = context(id, id === ids.admin);
      const response = await aiCapabilities.queries["code.run.read"].run(
        { codeId: code.id, runId: refusedRun, cursor: 0, offset: 0, length: 16384 },
        c,
      );
      if (!response.ok) throw new Error("run query failed");
      expect(codeQueryContracts.runRead.data.safeParse(response.data.data).success).toBe(true);
      expect(response.data.data.run.firstRefusedCallOrdinal).toBe(2);
      if (id === ids.reader || id === ids.admin) {
        expect(response.data.data.contents).toBeNull();
        expect(JSON.stringify(response)).not.toContain(target.id);
      } else {
        // The refused call is outside this call page and its full input is chunked.
        expect(response.data.data.contents?.calls[0]).toMatchObject({ ordinal: 1, refusalKind: "policy", call: null, callChunked: true });
        expect(response.data.data.contents?.firstRefusedCall).toEqual({
          ordinal: 2,
          kind: "action",
          capability: "example.item.update",
          target,
        });
      }
      const list = await aiCapabilities.queries["code.run.list"].run({ codeId: code.id, limit: 20 }, c);
      if (!list.ok) throw new Error("run list failed");
      expect(list.data.data.items.find((item) => item.id === refusedRun)?.firstRefusedCallOrdinal).toBe(2);
      expect(JSON.stringify(list)).not.toContain(target.id);
    }
  });

  test("a Code account itself sees none of the five Queries, even with an accidental direct grant", async () => {
    const resource = await createCode(
      { owner: { kind: "resource", ref: { type: "example.mailbox", id: "own-account" } }, title: "Resource" },
      ctx(ids.admin, true),
    );
    const [account] = await sql<
      { id: string; name: string; created_at: Date }[]
    >`SELECT id,name,created_at FROM auth.service_accounts WHERE id=${resource.serviceAccountId}::uuid`;
    if (!account) throw new Error("Missing account");
    const actor: RequestAuthority["actor"] = {
      kind: "service_account",
      serviceAccount: {
        id: account.id,
        name: account.name,
        kind: "code",
        status: "active",
        delegatedUserId: null,
        appId: null,
        resourceType: null,
        resourceId: null,
        createdBy: ids.admin,
        createdAt: account.created_at.toISOString(),
      },
      delegatedUser: null,
      scopes: [],
      credentialId: "test",
      credentialExpiresAt: null,
    };
    const codeContext: CapabilityExecutionContext = {
      ...context(ids.owner),
      authority: {
        actor,
        accessSubject: { type: "service_account", serviceAccountId: account.id },
        credentialKind: "invocation",
        scopes: [],
      },
      actor,
      accessSubject: { type: "service_account", serviceAccountId: account.id },
      user: null,
    };
    const [grant] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access(service_account_id,permission) VALUES(${account.id}::uuid,'write') RETURNING id`;
    await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${code.id},${grant!.id}::uuid)`;
    expect((await aiCapabilities.queries["code.list"].run({ limit: 20 }, codeContext)).ok).toBe(false);
    expect((await aiCapabilities.queries["code.read"].run({ codeId: code.id }, codeContext)).ok).toBe(false);
    expect(
      (await aiCapabilities.queries["code.version.read"].run({ codeId: code.id, versionId, offset: 0, length: 100 }, codeContext)).ok,
    ).toBe(false);
    expect((await aiCapabilities.queries["code.run.list"].run({ codeId: code.id, limit: 20 }, codeContext)).ok).toBe(false);
    expect(
      (await aiCapabilities.queries["code.run.read"].run({ codeId: code.id, runId, cursor: 0, offset: 0, length: 16384 }, codeContext)).ok,
    ).toBe(false);
    await sql`DELETE FROM code.codes WHERE id=${resource.id}`;
    expect(await sql`SELECT id FROM auth.service_accounts WHERE id=${account.id}::uuid`).toHaveLength(0);
  });
  test("live resource admins are default editors, removed admins lose access, ordinary owner readers get no Code rights", async () => {
    const resource = await createCode(
      { owner: { kind: "resource", ref: { type: "example.mailbox", id: "live-admin" } }, title: "Resource" },
      ctx(ids.admin, true),
    );
    expect(resource.serviceAccountHandle).toMatch(/^code-[0123456789abcdefghjkmnpqrstvwxyz]{10}$/);
    expect((await sql`SELECT handle,title FROM auth.service_accounts WHERE id=${resource.serviceAccountId}::uuid`)[0]).toEqual({
      handle: resource.serviceAccountHandle,
      title: "Mailbox today",
    });
    ownerState.set(ids.stranger, { title: "Renamed mailbox", admin: true });
    expect((await readCode(resource.id, createCodeResourceContext(ctx(ids.stranger)))).permission).toBe("editor");
    expect((await sql`SELECT title FROM auth.service_accounts WHERE id=${resource.serviceAccountId}::uuid`)[0]!.title).toBe(
      "Renamed mailbox",
    );
    expect(await access.codeAccountDisplayName(resource, { ...ctx(ids.stranger), locale: "de" })).not.toContain("Renamed mailbox");
    ownerState.set(ids.stranger, { title: "Renamed again", admin: false });
    expect(await access.codeAccountDisplayName(resource, { ...ctx(ids.stranger), locale: "DE-at" })).not.toContain("Renamed again");
    await expect((async () => readCode(resource.id, createCodeResourceContext(ctx(ids.stranger))))()).rejects.toThrow("Code not found");
    ownerState.delete(ids.stranger);
    expect(await sql<{ name: string }[]>`SELECT name FROM auth.service_accounts WHERE id=${resource.serviceAccountId}::uuid`).toEqual([
      { name: "code:example.mailbox:live-admin" },
    ]);
  });
  test("each resource/app has at most one Code; a person can have several, with isolated version/run identities", async () => {
    const input = { owner: { kind: "app" as const, appId: "example" }, title: "App Code" };
    const [a, b] = await Promise.allSettled([createCode(input, ctx(ids.admin, true)), createCode(input, ctx(ids.admin, true))]);
    expect([a, b].filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const personal = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Another" }, ctx(ids.owner));
    expect(personal.id).not.toBe(code.id);
    expect(personal.serviceAccountId).toBeNull();
    await expect(
      (async () =>
        readCodeVersion({ codeId: personal.id, versionId, offset: 0, length: 100 }, createCodeResourceContext(ctx(ids.owner))))(),
    ).rejects.toThrow("not found");
    await expect((async () => await sql`UPDATE code.codes SET id='c_changed' WHERE id=${personal.id}`)()).rejects.toThrow("immutable");
  });
  test("page projections stay authorized and pinned to the requested immutable version", async () => {
    const own = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Page links" }, ctx(ids.owner));
    const first = await createCodeVersion(
      {
        codeId: own.id,
        sourceFiles: { "code.ts": "export default 1" },
        bundle: "1",
        baseVersionId: null,
        manifest: {
          ...codeReadModelFixtureManifest,
          entrypoints: [
            {
              kind: "route",
              entrypoint: "home",
              file: "code.ts",
              line: 1,
              cron: null,
              route: { method: "GET", path: "/", public: false, page: true },
            },
          ],
        },
      },
      createCodeResourceContext(ctx(ids.owner)),
    );
    const second = await createCodeVersion(
      {
        codeId: own.id,
        sourceFiles: { "code.ts": "export default 2" },
        bundle: "2",
        baseVersionId: first.id,
        manifest: { ...codeReadModelFixtureManifest, entrypoints: [] },
      },
      createCodeResourceContext(ctx(ids.owner)),
    );
    const input = { codeId: own.id, versionId: first.id, offset: 0, length: 100, content: { kind: "manifest" as const } };
    const german = await readCodeVersion(input, createCodeResourceContext({ ...ctx(ids.owner), locale: "de-AT" }));
    expect(german.pages).toEqual({
      versionId: first.id,
      homeUrl: `/code/${own.id}/`,
      pages: [{ entrypoint: "home", title: null, path: "/", isRoot: true, href: `/code/${own.id}/` }],
    });
    expect((await readCodeVersion(input, createCodeResourceContext(ctx(ids.owner)))).pages).toEqual(german.pages);
    await addCodeShare(own.id, { type: "user", userId: ids.reader }, "reader", createCodeResourceContext(ctx(ids.owner)));
    expect((await readCodeVersion(input, createCodeResourceContext(ctx(ids.reader)))).pages).toEqual(german.pages);
    expect((await readCodeVersion({ ...input, versionId: second.id }, createCodeResourceContext(ctx(ids.owner)))).pages).toEqual({
      versionId: second.id,
      homeUrl: null,
      pages: [],
    });
    expect((await readCodeVersion({ ...input, content: undefined }, createCodeResourceContext(ctx(ids.owner)))).pages).toBeNull();
    await expect((async () => readCodeVersion(input, createCodeResourceContext(ctx(ids.stranger))))()).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      (async () => readCodeVersion({ ...input, codeId: code.id }, createCodeResourceContext(ctx(ids.owner))))(),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const query = await aiCapabilities.queries["code.version.read"].run(input, { ...context(ids.owner), locale: "de" });
    expect(query.ok).toBe(true);
    if (query.ok) expect(codeQueryContracts.versionRead.data.parse(query.data.data).pages).toEqual(german.pages);
  });
  test("versions preserve exact UTF-8 source/bundle and hashes, reject stale base and in-place changes", async () => {
    const version = await readCodeVersion(
      { codeId: code.id, versionId, offset: 0, length: 100, content: { kind: "bundle" } },
      createCodeResourceContext(ctx(ids.editor)),
    );
    expect(version.content?.text).toBe("export default 'bundle';");
    expect(version.version.sourceHash).toBe(codeSourceHash({ "code.ts": "export default 'source';" }));
    expect(version.version.bundleHash).toBe(codeBundleHash("export default 'bundle';"));
    await expect((async () => await sql`UPDATE code.versions SET bundle='changed' WHERE id=${versionId}::uuid`)()).rejects.toThrow(
      "immutable",
    );
    await expect((async () => await sql`UPDATE code.versions SET manifest='{}'::jsonb WHERE id=${versionId}::uuid`)()).rejects.toThrow(
      "immutable",
    );
    await expect(
      (async () =>
        createCodeVersion(
          { codeId: code.id, sourceFiles: { "code.ts": "new" }, bundle: "new", manifest: null, baseVersionId: null },
          createCodeResourceContext(ctx(ids.editor)),
        ))(),
    ).rejects.toThrow("newer");
    await expect(
      (async () =>
        createCodeVersion(
          { codeId: code.id, sourceFiles: { "code.ts": "x".repeat(1_048_577) }, bundle: "new", manifest: null, baseVersionId: versionId },
          createCodeResourceContext(ctx(ids.editor)),
        ))(),
    ).rejects.toThrow("storage limits");
  });
  test("sharing uses normal grant precedence and revocation; readers cannot share or save versions", async () => {
    const grant = await addCodeShare(code.id, { type: "user", userId: ids.stranger }, "editor", createCodeResourceContext(ctx(ids.editor)));
    expect((await readCode(code.id, createCodeResourceContext(ctx(ids.stranger)))).permission).toBe("editor");
    await removeCodeShare(code.id, grant, createCodeResourceContext(ctx(ids.owner)));
    await expect((async () => readCode(code.id, createCodeResourceContext(ctx(ids.stranger))))()).rejects.toThrow();
    await expect(
      (async () => addCodeShare(code.id, { type: "user", userId: ids.stranger }, "reader", createCodeResourceContext(ctx(ids.reader))))(),
    ).rejects.toThrow();
    await expect(
      (async () =>
        createCodeVersion(
          { codeId: code.id, sourceFiles: { "code.ts": "x" }, bundle: "x", manifest: null, baseVersionId: versionId },
          createCodeResourceContext(ctx(ids.reader)),
        ))(),
    ).rejects.toThrow();
  });
  test("creator deletion erases attribution without deleting resource Code, its account or immutable versions", async () => {
    ownerState.set(ids.creator, { title: "Survives", admin: true });
    const resource = await createCode(
      { owner: { kind: "resource", ref: { type: "example.mailbox", id: "creator-deletion" } }, title: "Survives" },
      ctx(ids.creator, true),
    );
    const version = await createCodeVersion(
      { codeId: resource.id, sourceFiles: { "code.ts": "x" }, bundle: "x", manifest: null, baseVersionId: null },
      createCodeResourceContext(ctx(ids.creator, true)),
    );
    ownerState.delete(ids.creator);
    await sql`DELETE FROM auth.users WHERE id=${ids.creator}::uuid`;
    expect(await sql<{ created_by: string | null }[]>`SELECT created_by FROM code.codes WHERE id=${resource.id}`).toEqual([
      { created_by: null },
    ]);
    expect(await sql<{ created_by: string | null }[]>`SELECT created_by FROM code.versions WHERE id=${version.id}::uuid`).toEqual([
      { created_by: null },
    ]);
    expect(
      await sql<{ created_by: string | null }[]>`SELECT created_by FROM auth.service_accounts WHERE id=${resource.serviceAccountId}::uuid`,
    ).toEqual([{ created_by: null }]);
  });
  test("run storage limits apply to calls and results; retention starts at end, cascades calls and preserves versions", async () => {
    const old = new Date("2026-09-01T00:00:00.000Z");
    await sql`UPDATE code.runs SET created_at=${old},started_at=${old},state='succeeded',ended_at=${new Date("2026-10-01T12:00:00.000Z")} WHERE id=${runId}::uuid`;
    const active = await insertCodeRun({ codeId: code.id, versionId, trigger: "schedule", entrypoint: "still-running", input: null });
    await sql`UPDATE code.runs SET created_at=${old},state='running' WHERE id=${active}::uuid`;
    await expect(
      sql.begin(async (tx) => {
        await appendCodeCall(
          {
            runId: active,
            kind: "query",
            call: { capability: "example.item.read", target: null, refs: {}, input: { large: "x".repeat(32768) } },
          },
          tx,
        );
      }),
    ).rejects.toThrow("storage limit");
    await sql`INSERT INTO code.ai_daily_budget(day,scope_kind,scope_key,reference_cost) VALUES
      ('2026-09-30','code',${code.id},1),('2026-10-01','code',${code.id},2),('2026-10-02','code',${code.id},3),
      ('2026-09-30','owner',${ids.owner},4)`;
    expect(await expireCodeRuns({ now: new Date("2026-10-31T11:59:59.000Z"), limit: 100 })).toBe(0);
    expect(
      await sql<{ day: string; cost: number }[]>`SELECT day::text AS day,reference_cost::int AS cost FROM code.ai_daily_budget
      WHERE scope_kind='code' AND scope_key=${code.id} ORDER BY day`,
    ).toEqual([
      { day: "2026-10-01", cost: 2 },
      { day: "2026-10-02", cost: 3 },
    ]);
    expect(await sql`SELECT scope_key FROM code.ai_daily_budget WHERE scope_kind='owner' AND scope_key=${ids.owner}`).toHaveLength(0);
    expect(await expireCodeRuns({ now: fixed, limit: 100 })).toBe(1);
    expect(await sql`SELECT * FROM code.calls WHERE run_id=${runId}::uuid`).toHaveLength(0);
    expect(await sql`SELECT * FROM code.runs WHERE id=${active}::uuid`).toHaveLength(1);
    expect(await sql`SELECT * FROM code.versions WHERE id=${versionId}::uuid`).toHaveLength(1);
  });
  test("personal creation stays with its person; non-person owners must exist even for administrators", async () => {
    await expect(
      createCode({ owner: { kind: "person", userId: ids.owner }, title: "Other person" }, ctx(ids.admin, true)),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    ownerSpy.mockResolvedValueOnce(null);
    await expect(
      createCode({ owner: { kind: "resource", ref: { type: "example.mailbox", id: "missing" } }, title: "Missing" }, ctx(ids.admin, true)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    ownerSpy.mockResolvedValueOnce(null);
    await expect(createCode({ owner: { kind: "app", appId: "missing" }, title: "Missing" }, ctx(ids.admin, true))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
  test("creation requires actual owner administration even for Cloud administrators", async () => {
    ownerSpy.mockResolvedValueOnce({ title: "Existing owner", admin: false });
    await expect(
      createCode({ owner: { kind: "resource", ref: { type: "example.mailbox", id: "not-admin" } }, title: "Denied" }, ctx(ids.admin, true)),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  test("shares upsert one principal and permission changes take effect", async () => {
    const first = await addCodeShare(code.id, { type: "user", userId: ids.editor }, "reader", createCodeResourceContext(ctx(ids.owner)));
    const second = await addCodeShare(code.id, { type: "user", userId: ids.editor }, "editor", createCodeResourceContext(ctx(ids.owner)));
    expect(second).toBe(first);
    expect(
      await sql`SELECT a.id FROM code.shares j JOIN auth.access a ON a.id=j.access_id WHERE j.code_id=${code.id} AND a.user_id=${ids.editor}::uuid`,
    ).toHaveLength(1);
    expect((await readCode(code.id, createCodeResourceContext(ctx(ids.editor)))).permission).toBe("editor");
  });
  test("Cloud administration gives reader visibility; writes and run contents require normal editor rights", async () => {
    const personal = await createCode({ owner: { kind: "person", userId: ids.owner }, title: "Own authority" }, ctx(ids.owner));
    expect((await readCode(personal.id, createCodeResourceContext(ctx(ids.admin, true)))).permission).toBe("reader");
    const version = { codeId: personal.id, sourceFiles: { "code.ts": "x" }, bundle: "x", manifest: null, baseVersionId: null };
    await expect((async () => createCodeVersion(version, createCodeResourceContext(ctx(ids.admin, true))))()).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      (async () =>
        addCodeShare(personal.id, { type: "user", userId: ids.stranger }, "editor", createCodeResourceContext(ctx(ids.admin, true))))(),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const grant = await addCodeShare(personal.id, { type: "user", userId: ids.admin }, "editor", createCodeResourceContext(ctx(ids.owner)));
    expect((await createCodeVersion(version, createCodeResourceContext(ctx(ids.admin, true)))).codeId).toBe(personal.id);
    await removeCodeShare(personal.id, grant, createCodeResourceContext(ctx(ids.owner)));
    expect((await readCode(personal.id, createCodeResourceContext(ctx(ids.admin, true)))).permission).toBe("reader");
  });
  test("a provider outage preserves explicit reader visibility", async () => {
    const resource = await createCode(
      { owner: { kind: "resource", ref: { type: "example.mailbox", id: "reader-outage" } }, title: "Readable" },
      ctx(ids.admin, true),
    );
    await addCodeShare(resource.id, { type: "user", userId: ids.reader }, "reader", createCodeResourceContext(ctx(ids.admin, true)));
    ownerSpy.mockRejectedValueOnce(new access.CodeOwnerUnavailableError("Provider offline"));
    expect((await readCode(resource.id, createCodeResourceContext(ctx(ids.reader)))).permission).toBe("reader");
    ownerSpy.mockRejectedValueOnce(new access.CodeOwnerUnavailableError("Provider offline"));
    await expect(
      (async () =>
        createCodeVersion(
          { codeId: resource.id, sourceFiles: { "code.ts": "x" }, bundle: "x", manifest: null, baseVersionId: null },
          createCodeResourceContext(ctx(ids.reader)),
        ))(),
    ).rejects.toBeInstanceOf(access.CodeOwnerUnavailableError);
  });
  test("the Code page names people through a real array query, and guests only themselves", async () => {
    const { loadPeople } = await import("@k2b/cloud/ssr/code-page/load");
    const member = await loadPeople([ids.owner, ids.reader], { id: ids.owner, directory: true });
    expect([...member.keys()].sort()).toEqual([ids.owner, ids.reader].sort());
    const guest = await loadPeople([ids.owner, ids.reader], { id: ids.reader, directory: false });
    expect([...guest.keys()]).toEqual([ids.reader]);
  });
  test("owner attention lists only readable Code and flags a failed newest run per entrypoint", async () => {
    clearCodeAttentionCache();
    const owner = { kind: "resource" as const, ref: { type: "example.mailbox", id: "attention" } };
    const resource = await createCode({ owner, title: "Attention" }, ctx(ids.admin, true));
    const version = await createCodeVersion(
      { codeId: resource.id, sourceFiles: { "code.ts": "x" }, bundle: "x", manifest: null, baseVersionId: null },
      createCodeResourceContext(ctx(ids.admin, true)),
    );
    await addCodeShare(resource.id, { type: "user", userId: ids.reader }, "reader", createCodeResourceContext(ctx(ids.admin, true)));
    for (const viewer of [ctx(ids.reader), ctx(ids.stranger), ctx(ids.admin, true)]) {
      const allowed = (await createCodeResourceContext(viewer).permissions.require(codeView, resource.id, "read")).ok;
      const expected = allowed ? [resource.id] : [];
      expect((await listCodes({ owner, limit: 1 }, viewer)).items.map((item) => item.id)).toEqual(expected);
      expect((await readCodeSummary({ owner }, viewer)).items.map((item) => item.codeId)).toEqual(expected);
    }
    const finish = async (entrypoint: string, state: "succeeded" | "failed", at: string) => {
      const id = await insertCodeRun({ codeId: resource.id, versionId: version.id, trigger: "schedule", entrypoint, input: null });
      await sql`UPDATE code.runs SET state=${state},created_at=${new Date(at)},started_at=${new Date(at)},ended_at=${new Date(at)} WHERE id=${id}::uuid`;
    };
    // "sort" failed before but succeeded since; "deliver" failed last.
    await finish("sort", "failed", "2026-10-31T08:00:00.000Z");
    await finish("sort", "succeeded", "2026-10-31T09:00:00.000Z");
    await finish("deliver", "succeeded", "2026-10-31T08:00:00.000Z");
    await finish("deliver", "failed", "2026-10-31T09:00:00.000Z");
    expect(await readCodeAttention({ owner }, ctx(ids.reader))).toEqual({ items: [{ codeId: resource.id, reasons: ["run_failed"] }] });
    expect(await readCodeAttention({ owner }, ctx(ids.stranger))).toEqual({ items: [] });
    // Core keeps the reasons briefly: a newer success shows after the cache, never as an error.
    await finish("deliver", "succeeded", "2026-10-31T10:00:00.000Z");
    expect((await readCodeAttention({ owner }, ctx(ids.reader))).items[0]?.reasons).toEqual(["run_failed"]);
    clearCodeAttentionCache();
    expect((await readCodeAttention({ owner }, ctx(ids.reader))).items[0]?.reasons).toEqual([]);
  });
  test("unfiltered lists avoid remote owner scans; exact owners check live administration", async () => {
    const resource = await createCode(
      { owner: { kind: "resource", ref: { type: "example.mailbox", id: "list-admin" } }, title: "Resource" },
      ctx(ids.admin, true),
    );
    ownerState.set(ids.stranger, { title: "Mailbox", admin: true });
    ownerSpy.mockClear();
    const meter = await meterSql();
    try {
      for (const limit of [1, 20]) expect(await meter.during(() => listCodes({ limit }, ctx(ids.stranger)))).toHaveLength(1);
    } finally {
      await meter.close();
    }
    const unfiltered = await listCodes({ limit: 20 }, ctx(ids.stranger));
    expect(unfiltered.items.some((item) => item.id === resource.id)).toBe(false);
    expect(ownerSpy).not.toHaveBeenCalled();
    const adminList = await listCodes({ limit: 20 }, ctx(ids.admin, true));
    expect(adminList.items.some((item) => item.id === resource.id)).toBe(true);
    expect(ownerSpy).not.toHaveBeenCalled();
    const filtered = await listCodes({ owner: resource.owner, limit: 20 }, ctx(ids.stranger));
    expect(filtered.items.some((item) => item.id === resource.id)).toBe(true);
    ownerState.delete(ids.stranger);
  });
  test("an intervening grant change takes effect after a delayed owner response", async () => {
    const target = await createCode(
      { owner: { kind: "resource", ref: { type: "example.mailbox", id: "owner-delay" } }, title: "Owner delay" },
      ctx(ids.admin, true),
    );
    const grant = await addCodeShare(
      target.id,
      { type: "user", userId: ids.editor },
      "editor",
      createCodeResourceContext(ctx(ids.admin, true)),
    );
    for (const allow of [false, true]) {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const { permissions } = createCodeResourceContext(ctx(ids.editor), async () => {
        entered.resolve();
        await release.promise;
        return null;
      });
      const decision = permissions.require(codeEdit, target.id, "write");
      await entered.promise;
      try {
        await sql`UPDATE auth.access SET permission=${allow ? "write" : "read"}::auth.permission_level WHERE id=${grant}::uuid`;
      } finally {
        release.resolve();
      }
      expect((await decision).ok).toBe(allow);
    }
  });

  test("JSON admission measures Postgres whitespace, rejects NUL and leaves no partial run", async () => {
    const input = Array.from({ length: 12000 }, () => 0); // 24001 compact bytes; 36000 jsonb bytes.
    await expect(insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "boundary", input })).rejects.toMatchObject({
      code: "BAD_INPUT",
    });
    const invalidInputs: Record<string, string>[] = [{ value: "bad\u0000" }, { ["bad\u0000"]: "key" }, { value: "\ud800" }];
    for (const input of invalidInputs)
      await expect(
        insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "invalid-text", input }),
      ).rejects.toMatchObject({ code: "BAD_INPUT" });
    for (const [sourceFiles, bundle] of [
      [{ "code.ts": "bad\u0000" }, "good"],
      [{ "code.ts": "good" }, "bad\u0000"],
    ] as const)
      await expect(
        (async () =>
          createCodeVersion(
            { codeId: code.id, sourceFiles, bundle, manifest: null, baseVersionId: versionId },
            createCodeResourceContext(ctx(ids.owner)),
          ))(),
      ).rejects.toMatchObject({ code: "BAD_INPUT" });
    expect(await sql`SELECT id FROM code.runs WHERE entrypoint IN ('boundary','invalid-text')`).toHaveLength(0);
  });
  test("a run page reads twenty calls with the same SQL as one and advances across byte-limited pages", async () => {
    const id = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "paged", input: null });
    await sql.begin(async (tx) => {
      for (let index = 0; index < 20; index++) {
        const ordinal = await appendCodeCall(
          { runId: id, kind: "query", call: { capability: "example.item.read", target: null, refs: {}, input: {} } },
          tx,
        );
        await finishCodeCall({ runId: id, ordinal, state: "succeeded", result: true, endedAt: fixed }, tx);
      }
    });
    const read = (limit: number, cursor = 0) =>
      readCodeRun({ codeId: code.id, runId: id, limit, cursor }, createCodeResourceContext(ctx(ids.owner)));
    const meter = await meterSql();
    try {
      const single = await meter.during(() => read(1));
      const batch = await meter.during(async () => {
        const page = await read(20);
        expect(page.contents?.calls).toHaveLength(20);
        expect(page.contents?.nextCursor).toBeNull();
      });
      expect(batch).toHaveLength(single.length);
      expect(batch.filter((query) => query.includes("FROM code.calls"))).toHaveLength(1);
    } finally {
      await meter.close();
    }
    await sql`UPDATE code.calls SET result=to_json(repeat('ä',8000)) WHERE run_id=${id}::uuid`;
    const first = await read(20);
    const cursor = first.contents?.nextCursor;
    if (!cursor) throw new Error("Expected a byte-limited page");
    expect(first.contents?.calls.at(-1)?.ordinal).toBe(cursor);
    const second = await read(20, cursor);
    for (const page of [first, second]) {
      expect(codeQueryContracts.runRead.data.safeParse(page).success).toBe(true);
      expect(Buffer.byteLength(JSON.stringify({ version: 1, data: { data: page } }))).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
    }
    expect(second.contents?.consoleOutput).toBeNull();
    expect(second.contents?.nextCursor).toBeNull();
    expect([first, second].flatMap((page) => page.contents?.calls.map((call) => call.ordinal))).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
  });
  test("valid large results finish and remain readable in full through bounded chunks", async () => {
    const largeRun = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "large-result", input: null });
    const result = {
      rows: "ä😀".repeat(20000),
      numbers: Array.from({ length: 1000 }, () => 1e100),
      escaped: "NUL\u0000",
      surrogate: "\ud800",
    };
    await sql.begin(async (tx) => {
      const ordinal = await appendCodeCall(
        { runId: largeRun, kind: "query", call: { capability: "example.item.read", target: null, refs: {}, input: {} } },
        tx,
      );
      await finishCodeCall({ runId: largeRun, ordinal, state: "succeeded", result, endedAt: fixed }, tx);
    });
    const [saved] = await sql<{ state: string; result: unknown }[]>`SELECT state,result FROM code.calls WHERE run_id=${largeRun}::uuid`;
    expect(saved).toEqual({ state: "succeeded", result });
    const page = await readCodeRun({ codeId: code.id, runId: largeRun }, createCodeResourceContext(ctx(ids.owner)));
    expect(page.contents?.calls[0]).toMatchObject({ result: null, resultChunked: true, state: "succeeded" });
    let offset: number | null = 0;
    let text = "";
    while (offset !== null) {
      const chunk = await readCodeRun(
        { codeId: code.id, runId: largeRun, content: { kind: "result", ordinal: 1 }, offset },
        createCodeResourceContext(ctx(ids.owner)),
      );
      expect(codeQueryContracts.runRead.data.safeParse(chunk).success).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(chunk))).toBeLessThan(262144);
      if (!chunk.contents?.content) throw new Error("Missing result chunk");
      text += chunk.contents.content.text;
      offset = chunk.contents.content.nextOffset;
    }
    expect(JSON.parse(text)).toEqual(result);
    expect(
      (
        await readCodeRun(
          { codeId: code.id, runId: largeRun, content: { kind: "result", ordinal: 1 } },
          createCodeResourceContext(ctx(ids.reader)),
        )
      ).contents,
    ).toBeNull();
  });
  test("out-of-contract results finish visibly instead of leaving calls running", async () => {
    const run = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "bad-result", input: null });
    for (const result of ["x".repeat(262145)]) {
      await sql.begin(async (tx) => {
        const ordinal = await appendCodeCall(
          { runId: run, kind: "query", call: { capability: "example.item.read", target: null, refs: {}, input: {} } },
          tx,
        );
        await finishCodeCall({ runId: run, ordinal, state: "succeeded", result, endedAt: fixed }, tx);
      });
    }
    const calls = await sql<
      { state: string; result: { code: string } }[]
    >`SELECT state,result FROM code.calls WHERE run_id=${run}::uuid ORDER BY ordinal`;
    expect(calls.map((call) => call.state)).toEqual(["succeeded"]);
    expect(calls.map((call) => call.result.code)).toEqual(["code_result_exceeds_capability_contract"]);
  });
  test("run keyset pages keep exact microseconds and ignore newer insertions", async () => {
    const a = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "keyset-a", input: null });
    const b = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "keyset-b", input: null });
    await sql`UPDATE code.runs SET created_at='2026-10-30T12:00:00.000002Z' WHERE code_id=${code.id}`;
    await sql`UPDATE code.runs SET created_at='2026-10-30T12:00:00.000003Z' WHERE id=${a}::uuid`;
    const first = await listCodeRuns({ codeId: code.id, limit: 1 }, createCodeResourceContext(ctx(ids.owner)));
    expect(first.items[0]?.id).toBe(a);
    expect(first.nextCursor).toContain("000003Z");
    const newer = await insertCodeRun({ codeId: code.id, versionId, trigger: "manual", entrypoint: "keyset-new", input: null });
    const second = await listCodeRuns({ codeId: code.id, limit: 50, cursor: first.nextCursor! }, createCodeResourceContext(ctx(ids.owner)));
    expect(second.items.some((item) => item.id === b)).toBe(true);
    expect(second.items.some((item) => item.id === a || item.id === newer)).toBe(false);
  });
  test("immutable versions reject individual deletion while owning Code still exists", async () => {
    await expect((async () => await sql`DELETE FROM code.versions WHERE id=${versionId}::uuid`)()).rejects.toThrow("immutable version");
  });
  test("an application administrator with a read-only credential can read its Code ownership", async () => {
    const registry = spyOn(cloudRuntime, "getApp").mockResolvedValue({
      id: "scope-app",
      name: "Scope App",
      icon: "ti ti-code",
      description: "Fixture",
      routes: ["/scope-app"],
      baseUrl: "http://scope-app.test",
      access: { kind: "grants" },
    });
    try {
      await sql`INSERT INTO auth.app_access_state(app_id) VALUES('scope-app')`;
      const [grant] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access(user_id,permission) VALUES(${ids.owner}::uuid,'admin') RETURNING id`;
      if (!grant) throw new Error("Missing admin grant");
      await sql`INSERT INTO auth.app_access(app_id,access_id) VALUES('scope-app',${grant.id}::uuid)`;
      const readOnly: access.CodeContext = { authority: { ...authority(ids.owner), credentialKind: "oauth", scopes: ["core:read"] } };
      expect(await actualReadCodeOwner({ kind: "app", appId: "scope-app" }, readOnly)).toEqual({ title: "Scope App", admin: true });
      ownerSpy.mockResolvedValueOnce({ title: "Scope App", admin: true });
      const appCode = await createCode({ owner: { kind: "app", appId: "scope-app" }, title: "Scope App" }, ctx(ids.owner));
      const target = await readCode(appCode.id, createCodeResourceContext(readOnly));
      for (const id of [ids.owner, ids.stranger, ids.admin])
        for (const scopes of [["core:read"], ["core:write"]]) {
          const viewer: access.CodeContext = { authority: { ...authority(id, id === ids.admin), credentialKind: "oauth", scopes } };
          const before = await permissionBeforeMigration(target.code, viewer, sql, "edit", actualReadCodeOwner).then(
            (level) => level === "editor",
            () => false,
          );
          const after = await createCodeResourceContext(viewer)
            .permissions.require(codeEdit, target.code.id, "read")
            .then(
              (entry) => entry.ok,
              () => false,
            );
          expect(after).toBe(before);
        }
      const meter = await meterSql();
      try {
        expect(
          (
            await meter.during(async () => {
              const entry = createCodeResourceContext(readOnly);
              expect((await entry.permissions.require(codeEdit, appCode.id, "read")).ok).toBe(true);
              expect((await entry.permissions.require(codeEdit, appCode.id, "write")).ok).toBe(false);
            })
          ).filter((statement) => statement.startsWith("SELECT s.position::int")),
        ).toHaveLength(1);
      } finally {
        await meter.close();
      }
      expect(() => access.codePerson(readOnly, true)).toThrow("Credential");
      await sql`UPDATE auth.access SET permission='read' WHERE id=${grant.id}::uuid`;
      expect(await actualReadCodeOwner({ kind: "app", appId: "scope-app" }, readOnly)).toEqual({ title: "Scope App", admin: false });
    } finally {
      registry.mockRestore();
    }
  });
  test("a new Code whose owner has ended since the application answered is not found", async () => {
    const ref = { type: "example.mailbox", id: "ended" };
    await sql`INSERT INTO auth.ended_resources (type, id) VALUES (${ref.type}, ${ref.id})`;
    await expect(createCode({ owner: { kind: "resource", ref }, title: "Late" }, ctx(ids.admin))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await sql`SELECT 1 FROM code.codes WHERE owner_id = ${ref.id}`).toHaveLength(0);
  });
  test("final Code deletion cascades versions, runs and access entries", async () => {
    const grants = await sql<{ access_id: string }[]>`SELECT access_id FROM code.shares WHERE code_id=${code.id}`;
    // Owner deletion enters the durable lifecycle; this storage suite covers its final owned-record deletion.
    await sql`DELETE FROM code.codes WHERE id=${code.id}`;
    expect(await sql`SELECT id FROM code.codes WHERE id=${code.id}`).toHaveLength(0);
    expect(await sql`SELECT id FROM code.versions WHERE code_id=${code.id}`).toHaveLength(0);
    expect(await sql`SELECT id FROM code.runs WHERE code_id=${code.id}`).toHaveLength(0);
    for (const grant of grants) expect(await sql`SELECT id FROM auth.access WHERE id=${grant.access_id}::uuid`).toHaveLength(0);
  });
});
