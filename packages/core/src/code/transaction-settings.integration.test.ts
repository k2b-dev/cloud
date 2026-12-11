import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { readAiSettingsState } from "@k2b/cloud/ai";
import type { CodeRunTokenClaims } from "@k2b/cloud/code/run-token";
import type { User } from "@k2b/cloud/contracts";
import { coreSettings, registerSettings } from "@k2b/cloud/services";
import * as rsql from "@k2b/cloud/services/rsql";
import { rsqlHandleFixture } from "@k2b/cloud/services/rsql.test-fixture";
import { invalidateSettingsCache } from "@k2b/cloud/services/settings";
import { measureSingleConnectionSql } from "../../../../scripts/fixtures/single-connection-sql";
import { suiteFor, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import type { CodeContext } from "./access";
import { createCodeBridgeHost } from "./bridge";
import { dispatchCodeDatabase } from "./database";
import { syncCodeEventSubscriptions } from "./event-subscriptions";
import { resolveCodePermissions } from "./permissions";
import { processCurrentCodeScheduleTick, reconcileCodeRuns, startCodeRun } from "./scheduling";
import { listCodeSecrets } from "./secrets";
import { CODE_SETTINGS, codeSettings } from "./settings";
import { codeBundleHash, codeSourceHash, findCode } from "./store";

const owner = "5b000000-0000-4000-8000-000000000001";
const versionId = "5b000000-0000-4000-8000-000000000002";
const mandateId = "5b000000-0000-4000-8000-000000000003";
const codeId = "c_settings";
const fixed = new Date("2030-01-02T12:00:00Z");
const receiptKeys = ["core.code.wall_clock_ms", "core.code.calls_per_run", "core.code.payload_bytes"] as const;
const budgetKeys = ["core.code.ai_budget_usd", "core.code.ai_daily_budget_usd", "core.code.ai_owner_daily_budget_usd"] as const;
const otherKeys = [
  "core.code.event_backlog",
  "core.code.runner_poll_ms",
  "core.code.concurrency_per_code",
  "core.code.concurrency_per_owner",
  "core.code.automatic_attempts",
  "core.code.database_bytes",
  "core.code.database_owner_bytes",
] as const;
const keys = [...receiptKeys, ...budgetKeys, ...otherKeys, "app.timezone"];
const user: User = {
  id: owner,
  uid: "bridge-settings-owner",
  roles: [],
  provider: "local",
  profile: "user",
  givenname: "Settings",
  sn: "Fixture",
  displayName: "Settings Fixture",
  mail: null,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};
const context: CodeContext = {
  authority: { actor: { kind: "user", user }, accessSubject: { type: "user", userId: owner }, credentialKind: "session", scopes: [] },
};
const claimsFor = (runId: string): CodeRunTokenClaims => {
  const seconds = fixed.getTime() / 1000;
  return {
    ver: 1,
    token_use: "code_run",
    iss: "https://cloud.example",
    aud: "cloud-code-bridge",
    iat: seconds,
    nbf: seconds,
    exp: seconds + 300,
    codeId,
    versionId,
    runId,
    generation: 1,
    entrypoint: "fixture",
    mandateId,
    mandateRevision: 1,
    bundleHash: codeBundleHash(""),
  };
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("Code bridge transaction settings", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    setSystemTime(fixed);
    database = await useMigratedDatabase("code_bridge_settings");
    registerSettings(
      [...receiptKeys, ...budgetKeys, ...otherKeys].map((key) => ({
        ...CODE_SETTINGS[key],
        presentation: { ...CODE_SETTINGS[key].presentation, baseLocale: "en" },
        key,
        group: "core.code",
      })),
    );
    await coreSettings.set("app.timezone", "UTC");
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${owner}::uuid,'bridge-settings-owner','local','user')`;
    await sql`UPDATE code.policy_rules SET value='automatic' WHERE group_id IS NULL AND row='ai'`;
    const hashes = { source: codeSourceHash({}, "code.ts"), bundle: codeBundleHash(""), sdk: "c".repeat(64) };
    const manifest = {
      version: 1,
      entry: "code.ts",
      hashes,
      ai: true,
      database: true,
      policyRows: ["ai"],
      entrypoints: [{ kind: "schedule", entrypoint: "fixture", cron: "0 0 * * *", file: "code.ts", line: 1 }],
      permissions: [{ operation: "core.ai.generate", target: null, file: "code.ts", line: 1 }],
    };
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,state,created_by)
      VALUES(${codeId},'person',${owner}::uuid,'Settings fixture','active',${owner}::uuid)`;
    await sql`INSERT INTO code.versions(id,code_id,number,source_files,bundle,source_hash,bundle_hash,manifest,source_bytes,bundle_bytes,created_by)
      VALUES(${versionId}::uuid,${codeId},1,'{}','',${hashes.source},${hashes.bundle},${JSON.stringify(manifest)}::text::jsonb,0,0,${owner}::uuid)`;
    await sql`UPDATE code.codes SET active_version_id=${versionId}::uuid WHERE id=${codeId}`;
    const binding = { codeId, versionId, sourceHash: hashes.source, bundleHash: hashes.bundle };
    await sql`INSERT INTO code.version_submissions(version_id,code_id,binding,evidence)
      VALUES(${versionId}::uuid,${codeId},${JSON.stringify(binding)}::text::jsonb,'{"database":true}')`;
    await sql`INSERT INTO auth.mandates(id,subject_kind,subject_user_id,owner_app_id,workload_type,workload_id,policy,confirmed_at)
      VALUES(${mandateId}::uuid,'user',${owner}::uuid,'core','code.version',${versionId},'{"version":1}',clock_timestamp())`;
  }, 120_000);
  afterAll(async () => {
    setSystemTime();
    await invalidateSettingsCache(keys);
    await database?.drop();
  });

  for (const cold of ["all", "budget", "warm"] as const) {
    test(`${cold} settings cache completes a real AI reservation on one connection`, async () => {
      await invalidateSettingsCache(keys);
      if (cold !== "all") for (const key of receiptKeys) await codeSettings.get(key);
      if (cold === "warm") {
        for (const key of budgetKeys) await codeSettings.get(key);
        await coreSettings.get("app.timezone");
      }
      await readAiSettingsState();
      await sql`DELETE FROM code.ai_daily_budget`;
      const [run] = await sql<
        { id: string }[]
      >`INSERT INTO code.runs(code_id,version_id,trigger,entrypoint,state,started_at,lease_expires_at,generation,payload_bytes,calls_limit)
        VALUES(${codeId},${versionId}::uuid,'manual','fixture','running',clock_timestamp(),clock_timestamp()+interval '10 minutes',1,32768,200) RETURNING id`;
      const claims = claimsFor(run!.id);
      let issued = false;
      const statements = await measureSingleConnectionSql(async () => {
        const response = await createCodeBridgeHost({ checkRate: async () => ({ limited: false }) }).withCall(
          { claims, kind: "query", call: { capability: "core.ai.generate", target: null, refs: {}, input: {} } },
          async () => {
            // Observe the actual reservation, without invoking an external model.
            const [reserved] = await sql<
              { reserved: string }[]
            >`SELECT ai_reserved_cost::text AS reserved FROM code.runs WHERE id=${claims.runId}::uuid`;
            expect(Number(reserved!.reserved)).toBeGreaterThan(0);
            issued = true;
            return Response.json({ ok: false, error: { code: "decision_not_configured" } });
          },
        );
        expect(await response.json()).toMatchObject({ ok: false, error: { code: "decision_not_configured" } });
      });
      expect(issued).toBe(true);
      const settingsReads = statements.filter((statement) => statement.includes("FROM settings.entries"));
      expect(settingsReads).toHaveLength(cold === "all" ? 8 : cold === "budget" ? 4 : 0);
      // Pin the complete bridge path, including BEGIN/COMMIT and budget settlement.
      expect(statements).toHaveLength(cold === "all" ? 40 : cold === "budget" ? 36 : 32);
      const [settled] = await sql<
        { ai_budget_call: number | null; cost: string }[]
      >`SELECT ai_budget_call,ai_reference_cost::text AS cost FROM code.runs WHERE id=${claims.runId}::uuid`;
      expect(settled).toEqual({ ai_budget_call: null, cost: "0" });
    });
  }

  test("secret metadata and schedule admission read cold settings on one connection", async () => {
    await invalidateSettingsCache(keys);
    const secrets = await measureSingleConnectionSql(async () => {
      expect(await listCodeSecrets({ codeId }, await resolveCodePermissions(codeId, context, "read"))).toEqual({
        items: [],
        nextCursor: null,
      });
    });
    expect(secrets.filter((statement) => statement.includes("FROM settings.entries"))).toHaveLength(1);
    expect(secrets).toHaveLength(7);
    const [clock] = await sql<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const schedule = await measureSingleConnectionSql(async () => {
      // A stale definition still reaches the timezone read before declining admission.
      expect(await processCurrentCodeScheduleTick({ codeId, entrypoint: "fixture", cron: "1 0 * * *", slot: clock!.now })).toBeNull();
    });
    expect(schedule.filter((statement) => statement.includes("FROM settings.entries"))).toHaveLength(1);
    expect(schedule).toHaveLength(9);
  });

  test("a matching schedule admits a run with cold payload and call limits on one connection", async () => {
    await invalidateSettingsCache(keys);
    const [clock] = await sql<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const statements = await measureSingleConnectionSql(async () => {
      const admitted = await processCurrentCodeScheduleTick({ codeId, entrypoint: "fixture", cron: "0 0 * * *", slot: clock!.now });
      expect(admitted).toMatchObject({ duplicate: false });
      if (!admitted) throw new Error("Matching schedule did not admit its run");
      const [run] = await sql<
        { state: string; payload_bytes: number; calls_limit: number }[]
      >`SELECT state,payload_bytes,calls_limit FROM code.runs WHERE id=${admitted.runId}::uuid`;
      expect(run).toEqual({
        state: "queued",
        payload_bytes: CODE_SETTINGS["core.code.payload_bytes"].default,
        calls_limit: CODE_SETTINGS["core.code.calls_per_run"].default,
      });
    });
    expect(statements.filter((statement) => statement.includes("FROM settings.entries"))).toHaveLength(3);
    expect(statements).toHaveLength(23);
  });

  test("reconciliation reads the runner poll setting before opening its transaction", async () => {
    await invalidateSettingsCache(keys);
    const statements = await measureSingleConnectionSql(reconcileCodeRuns);
    expect(statements.filter((statement) => statement.includes("FROM settings.entries"))).toHaveLength(5);
    expect(statements).toHaveLength(14);
  });

  test("database dispatch reads the wall clock setting before holding a connection", async () => {
    await invalidateSettingsCache(keys);
    const [run] = await sql<
      { id: string }[]
    >`INSERT INTO code.runs(code_id,version_id,trigger,entrypoint,state,started_at,lease_expires_at,generation,payload_bytes,calls_limit)
      VALUES(${codeId},${versionId}::uuid,'manual','fixture','running',clock_timestamp(),clock_timestamp()+interval '10 minutes',1,32768,200) RETURNING id`;
    const config = spyOn(rsql, "connectRsql").mockReturnValue(rsqlHandleFixture("http://rsql.test"));
    try {
      const statements = await measureSingleConnectionSql(async () => {
        const response = await dispatchCodeDatabase(
          { claims: claimsFor(run!.id), request: { operation: "db.exec", sql: "SELECT 1", params: [] }, signal: AbortSignal.timeout(2000) },
          () => ({
            create: async () => {},
            configure: async () => {},
            execute: async () => ({ changes: 1 }),
            size: async () => 0,
            remove: async () => {},
            export: async () => new Response(),
          }),
        );
        expect(await response.json()).toEqual({ ok: true, data: { changes: 1 } });
      });
      expect(statements.filter((statement) => statement.includes("FROM settings.entries"))).toHaveLength(3);
      expect(statements).toHaveLength(29);
    } finally {
      config.mockRestore();
    }
  });

  test("event registration and rerun enforce a cold backlog setting on one connection", async () => {
    await coreSettings.set("core.code.event_backlog", 1);
    const event = { type: "fixture.renamed", version: 1, place: { type: "fixture.collection", id: "collection-a" } };
    const entrypoints = ["fixture.renamed", "fixture.changed"].map((type) => ({
      kind: "event",
      entrypoint: `event:${type}@1`,
      event: { ...event, type },
      file: "code.ts",
      line: 1,
      cron: null,
    }));
    const eventVersion = "5b000000-0000-4000-8000-000000000005";
    await sql`INSERT INTO code.versions(id,code_id,number,source_files,bundle,source_hash,bundle_hash,manifest,source_bytes,bundle_bytes,created_by)
      SELECT ${eventVersion}::uuid,code_id,2,source_files,bundle,source_hash,bundle_hash,jsonb_set(manifest,'{entrypoints}',${JSON.stringify(entrypoints)}::text::jsonb),source_bytes,bundle_bytes,created_by FROM code.versions WHERE id=${versionId}::uuid`;
    await sql`UPDATE code.codes SET active_version_id=${eventVersion}::uuid WHERE id=${codeId}`;
    const code = await findCode(codeId);
    if (!code) throw new Error("Missing fixture Code");
    const registration = await measureSingleConnectionSql(async () => {
      await expect(sql.begin((tx) => syncCodeEventSubscriptions(code, eventVersion, tx))).rejects.toMatchObject({
        code: "BAD_INPUT",
        message: "Event registrations exceed the event backlog budget.",
      });
    });
    expect(registration.filter((statement) => statement.includes("FROM settings.entries"))).toHaveLength(1);
    expect(registration).toHaveLength(6);
    const envelope = {
      id: "5b000000-0000-4000-8000-000000000004",
      ...event,
      subject: { type: "fixture.item", id: "item-a" },
      source: "fixture",
      time: "2026-12-07T12:00:00Z",
      data: {},
    };
    const [original] = await sql<
      { id: string }[]
    >`INSERT INTO code.runs(code_id,version_id,trigger,entrypoint,state,input,payload_bytes,calls_limit,ended_at)
      VALUES(${codeId},${eventVersion}::uuid,'event','event:fixture.renamed@1','failed',${JSON.stringify(envelope)}::text::jsonb,32768,200,clock_timestamp()) RETURNING id`;
    await sql`INSERT INTO code.runs(code_id,version_id,trigger,entrypoint,state,payload_bytes,calls_limit) VALUES(${codeId},${eventVersion}::uuid,'event','event:fixture.renamed@1','queued',32768,200)`;
    await invalidateSettingsCache(keys);
    const rerun = await measureSingleConnectionSql(async () => {
      await expect(
        (async () =>
          startCodeRun(
            { codeId, entrypoint: "event:fixture.renamed@1", idempotencyKey: "backlog-fixture", rerunOf: original!.id, input: envelope },
            await resolveCodePermissions(codeId, context, "write"),
          ))(),
      ).rejects.toMatchObject({ code: "CONFLICT", message: "Event run backlog is full. Wait for runs to finish before replaying." });
    });
    expect(rerun.filter((statement) => statement.includes("FROM settings.entries"))).toHaveLength(2);
    expect(rerun).toHaveLength(12);
  });
});
