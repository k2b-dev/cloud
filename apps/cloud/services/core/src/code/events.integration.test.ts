import { afterAll, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { bindProcessSync, sql, unbindProcessSync } from "@k2b/cloud";
import * as catalogProvider from "@k2b/cloud/capabilities/server";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import type { CodeRunTokenClaims } from "@k2b/cloud/code/run-token";
import { CloudResourceRefSchema, CodeCheckedVersionManifestSchema } from "@k2b/cloud/contracts";
import type { AppEventEnvelope } from "@k2b/cloud/contracts/app-events";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts/capabilities";
import type { CapabilityRegistryEntry } from "@k2b/cloud/contracts/registry";
import { appEventFixture } from "@k2b/cloud/events/testing";
import type { AccessSubject } from "@k2b/cloud/server";
import { AppAccessDeniedError } from "@k2b/cloud/server/middleware/app-access";
import { accounts } from "@k2b/cloud/services";
import { cancelResourceEventSubscriptions, createAppEventBroker, type ResourceEventBinding } from "@k2b/cloud/services/app-events";
import { nestedInvocationLeases } from "@k2b/cloud/services/identity";
import { resolveInvocationAuthority } from "@k2b/cloud/services/identity/invocation-actor";
import * as issuance from "@k2b/cloud/services/identity/issue-invocation";
import { createSync } from "@k2b/sync";
import { z } from "zod";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { connectTestNats, suiteFor, testSyncNamespace, useFreshDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { mailCapabilities } from "../../../mail/src/capabilities";
import { codeAuthoringFailure } from "../api/code-authoring";
import { aiCapabilities } from "../capabilities";
import { migrate as migrateAppApproval } from "../migrate/core/app-approval";
import { migrate as migrateAppEvents } from "../migrate/core/app-events";
import { migrate as migrateAudit } from "../migrate/core/audit";
import { migrate as migrateAuth } from "../migrate/core/auth";
import { migrate as migrateCode } from "../migrate/core/code";
import { migrate as migrateActivation } from "../migrate/core/code-activation";
import { migrate as migrateLifecycle } from "../migrate/core/code-lifecycle";
import { migrate as migratePolicy } from "../migrate/core/code-policy";
import { migrate as migrateScheduling } from "../migrate/core/code-scheduling";
import { migrate as migrateVersions } from "../migrate/core/code-versions";
import { migrate as migrateEvents } from "../migrate/core/events";
import { migrate as migrateRailPreferences } from "../migrate/core/rail-preferences";
import { migrate as migrateRailShortcuts } from "../migrate/core/rail-shortcuts";
import { migrate as migrateSettings } from "../migrate/core/settings";
import type { CodeContext } from "./access";
import { addAuthor, joinObject, LEAVINGS, leave, levelAtObject, switchedOnBy } from "./author-leaves.test-fixture";
import { codeEventPrincipal, requireCodeEventAccess } from "./event-access";
import {
  cancelCodeEventCatchup,
  codeEventCatchupPumpConfig,
  readCodeEventCatchup,
  resumeCodeEventCatchup,
  startCodeEventCatchup,
  startCodeEventCatchupRuntime,
} from "./event-catchup";
import { CODE_EVENT_CONSUMER, syncCodeEventSubscriptions } from "./event-subscriptions";
import { admitCodeEvent, codeEventTargetKey, listCodeRunsWithEvents, replayCodeEventDelivery, startCodeEventConsumer } from "./events";
import { processCodeOwnerDeleted } from "./lifecycle";
import * as ownerChecks from "./owner-check";
import { createCodeResourceContext } from "./permissions";
import { claimCodeRuns, codeRunnerLease, completeCodeRun, reconcileCodeRuns, startCodeRun } from "./scheduling";
import { CODE_SETTINGS, codeSettings } from "./settings";
import { codeBundleHash, codeSourceHash, findCode } from "./store";
import { setCodePaused } from "./versions";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = id(1),
  codeId = "c_event001",
  principal = id(2);
const place = { type: "fixture.collection", id: "collection-a" };
const declaration: CapabilityRegistryEntry = {
  appId: "fixture",
  appName: "Fixture",
  appDescription: "Fixture event app.",
  appIcon: "box",
  endpoint: "http://fixture",
  manifest: compileCapabilityManifest("fixture", {
    protocolVersion: 2,
    types: {
      item: { title: "Item", description: "Fixture item." },
      collection: { title: "Collection", description: "Fixture collection.", reader: "collection.read" },
    },
    queries: {
      "item.event": {
        title: "Resolve historical item",
        description: "Resolve an immutable fixture occurrence.",
        openWorld: false,
        input: z.strictObject({ id: CloudResourceRefSchema.shape.id.describe("Item ID.") }),
        data: z.object({}),
        run: async () => ({ ok: true, data: { data: {} } }),
      },
      "collection.read": {
        title: "Read collection",
        description: "Read fixture collection.",
        openWorld: false,
        input: z.strictObject({ id: CloudResourceRefSchema.shape.id.describe("Collection ID.") }),
        data: z.object({}),
        run: async () => ({ ok: true, data: { data: {} } }),
      },
    },
    events: {
      renamed: {
        version: 1,
        title: "Renamed",
        description: "An item was renamed.",
        subject: "item",
        place: "collection",
        schema: z.strictObject({ id: CloudResourceRefSchema.shape.id }),
      },
      changed: {
        version: 1,
        title: "Changed",
        description: "An item changed.",
        subject: "item",
        place: "collection",
        catchup: "item.event",
        schema: z.strictObject({ id: CloudResourceRefSchema.shape.id }),
      },
    },
  }),
};

suiteFor("database", "nats")("Code event delivery to durable run admission", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  let connection: Awaited<ReturnType<typeof connectTestNats>>;
  let sync: ReturnType<typeof createSync>;
  let broker: ReturnType<typeof createAppEventBroker>;
  let stopConsumer: (() => void) | undefined;
  let settings: ReturnType<typeof spyOn<typeof codeSettings, "get">>;
  let editor: CodeContext;
  let versionId: string, mandateId: string, subscriptionId: string, binding: ResourceEventBinding, time: string;
  let readable: boolean | ((subject: AccessSubject) => Promise<boolean>) = true,
    backlog = 100,
    sequence = 0,
    number = 0;
  const makeBroker = (loseAcknowledgement = false) =>
    createAppEventBroker({
      registry: async () => [declaration, { ...declaration, appId: "mail", manifest: compileCapabilityManifest("mail", mailCapabilities) }],
      // The fixture reader has ordinary live read permission. Resolve the production event-proof identity against SQL first.
      authorizeResource: async (appId, current, envelope) => {
        const code = (await findCode(codeId))!;
        const executing = codeEventPrincipal(code);
        const subjectId = executing.type === "user" ? executing.userId : executing.serviceAccountId;
        const authority = await resolveInvocationAuthority(
          {
            sub: subjectId,
            principal_type: executing.type,
            access_subject_type: executing.type,
            access_subject_id: subjectId,
            act: { sub: `app:${appId}` },
            credential_kind: "mandate",
            scopes: [],
            exp: 0,
            jti: id(999),
            mandate_id: current.mandateId,
            mandate_revision: current.mandateRevision,
            workload_type: "code.version",
            workload_id: versionId,
            workload_event: envelope.id,
          },
          sql,
        );
        return authority !== null && (typeof readable === "function" ? readable(authority.accessSubject) : readable);
      },
      ...(loseAcknowledgement
        ? {
            resourceConsumer:
              () =>
              async (...args: Parameters<typeof admitCodeEvent>) => {
                await admitCodeEvent(...args);
                throw new Error("fixture_crash_after_commit");
              },
          }
        : {}),
    });
  async function activate() {
    await sql.begin(async (db) => {
      await db`SELECT id FROM code.codes WHERE id=${codeId} FOR UPDATE`;
      const code = await findCode(codeId, db);
      if (!code) throw new Error("Missing Code fixture");
      await syncCodeEventSubscriptions(code, versionId, db);
      await db`UPDATE code.codes SET state='active',active_version_id=${versionId}::uuid WHERE id=${codeId}`;
    });
    const [row] = await sql<{ id: string; resource_binding: ResourceEventBinding; cutoff: string }[]>`
      SELECT id,resource_binding,to_char(first_seen_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cutoff
      FROM events.app_subscriptions WHERE state='active' AND resource_binding->>'key'=${codeId}
      ORDER BY first_seen_at DESC,id LIMIT 1`;
    if (!row) throw new Error("Missing subscription");
    subscriptionId = row.id;
    binding = row.resource_binding;
    // Occurrences follow activation of every handler, including the last subscription cutoff.
    time = row.cutoff;
  }
  async function version(eventType = "fixture.changed", eventPlace = place, ai = false, includeSecond = false, author = owner) {
    number++;
    const files = { "code.ts": `fixture ${number}` },
      bundle = "export default {};";
    const manifest = CodeCheckedVersionManifestSchema.parse({
      version: 1,
      entry: "code.ts",
      hashes: { source: codeSourceHash(files, "code.ts"), bundle: codeBundleHash(bundle), sdk: "a".repeat(64) },
      entrypoints: [eventType, ...(includeSecond ? ["fixture.renamed"] : [])].map((type) => ({
        kind: "event",
        entrypoint: `event:${type}@1`,
        cron: null,
        file: "code.ts",
        line: 1,
        event: { type, version: 1, place: eventPlace },
      })),
      permissions: [],
      ai,
      policyRows: ai ? ["ai", "read"] : ["read"],
    });
    const [row] = await sql<
      { id: string }[]
    >`INSERT INTO code.versions(code_id,number,source_files,bundle,source_hash,bundle_hash,manifest,source_bytes,bundle_bytes,created_by)
      VALUES(${codeId},${number},${JSON.stringify(files)}::text::jsonb,${bundle},${manifest.hashes.source},${manifest.hashes.bundle},${JSON.stringify(manifest)}::text::jsonb,16,18,${author}::uuid) RETURNING id`;
    versionId = row!.id;
    await sql`INSERT INTO code.version_submissions(version_id,code_id,binding) VALUES(${versionId}::uuid,${codeId},'{}'::jsonb)`;
    const executing = codeEventPrincipal((await findCode(codeId))!);
    const [mandate] = await sql<
      { id: string }[]
    >`INSERT INTO auth.mandates(subject_kind,subject_user_id,subject_service_account_id,owner_app_id,workload_type,workload_id,policy)
      VALUES(${executing.type},${executing.type === "user" ? executing.userId : null}::uuid,${executing.type === "service_account" ? executing.serviceAccountId : null}::uuid,'runner','code.version',${versionId},'{"version":1,"apps":[],"operations":[],"actions":"deny"}'::jsonb) RETURNING id`;
    mandateId = mandate!.id;
  }
  const event = (n: number, subject = "item-a"): AppEventEnvelope<{ id: string }> => ({
    id: id(n),
    type: "fixture.changed",
    version: 1,
    source: "fixture",
    time,
    subject: { type: "fixture.item", id: subject },
    place,
    data: { id: subject },
  });
  async function publish(n: number, subject?: string) {
    const envelope = event(n, subject);
    await broker.accept(envelope, ++sequence);
    return envelope;
  }
  async function runs() {
    return sql<{ id: string; version_id: string; input: unknown; state: string }[]>`SELECT * FROM code.runs ORDER BY event_sequence`;
  }
  const readyRetries = () => sql`UPDATE events.app_deliveries SET next_attempt_at='2000-01-01T00:00:00Z' WHERE state='retrying'`;
  beforeAll(async () => {
    database = await useFreshDatabase("code_resource_events");
    connection = await connectTestNats();
    sync = createSync({ connection, namespace: testSyncNamespace("code-event-catchup"), application: "core", defaults: { replicas: 1 } });
    await sync.ready();
    bindProcessSync(sync, connection);
    await migrateAuth();
    await migrateRailPreferences();
    await migrateRailShortcuts();
    await migrateAppApproval();
    await migrateAudit();
    await migrateSettings();
    await migrateEvents();
    await migrateAppEvents();
    await migrateCode();
    await migratePolicy();
    await migrateVersions();
    await migrateActivation();
    await migrateScheduling();
    await migrateLifecycle();
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${owner}::uuid,'event-owner','local','user')`;
    const user = await accounts.users.get({ id: owner });
    if (!user) throw new Error("Missing event editor fixture");
    editor = {
      authority: { actor: { kind: "user", user }, accessSubject: { type: "user", userId: owner }, credentialKind: "session", scopes: [] },
    };
    settings = spyOn(codeSettings, "get").mockImplementation(async (key) =>
      key === "core.code.event_backlog" ? backlog : CODE_SETTINGS[key].default,
    );
    setSystemTime(new Date("2026-11-06T12:00:00Z"));
  });
  async function createOwnedCode(ownerPlace = place, kind: "resource" | "person" = "resource") {
    if (kind === "person") {
      await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,state,created_by)
        VALUES(${codeId},'person',${owner}::uuid,'Events','draft',${owner}::uuid)`;
    } else {
      await sql`INSERT INTO auth.service_accounts(id,name,kind,created_by) VALUES(${principal}::uuid,${`code:${ownerPlace.type}:${ownerPlace.id}`},'code',${owner}::uuid)`;
      await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,service_account_id,title,state,created_by)
        VALUES(${codeId},'resource',${ownerPlace.type},${ownerPlace.id},${principal}::uuid,'Events','draft',${owner}::uuid)`;
    }
    await sql`INSERT INTO auth.access(id,user_id,permission) VALUES(${id(3)}::uuid,${owner}::uuid,'write')`;
    await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${codeId},${id(3)}::uuid)`;
  }
  async function resetCode(ownerPlace = place, kind: "resource" | "person" = "resource") {
    await cancelResourceEventSubscriptions(sql, CODE_EVENT_CONSUMER, codeId);
    await sql`DELETE FROM code.codes`;
    await sql`DELETE FROM auth.mandates`;
    await createOwnedCode(ownerPlace, kind);
    await version();
    await activate();
  }
  beforeEach(async () => {
    stopConsumer?.();
    stopConsumer = startCodeEventConsumer();
    await sql`TRUNCATE events.app_deliveries,events.app_subscriptions,events.app_events,events.app_declarations,events.app_manifests RESTART IDENTITY CASCADE`.simple();
    readable = true;
    backlog = 100;
    sequence = 0;
    number = 0;
    broker = makeBroker();
    await resetCode();
  });
  afterAll(async () => {
    stopConsumer?.();
    settings?.mockRestore();
    unbindProcessSync();
    await sync?.drain({ timeoutMs: 1000 });
    await connection?.drain();
    setSystemTime();
    await sql.close();
    await database?.drop();
  });

  test("duplicate delivery after admission committed but acknowledgement was lost reuses the receipt and run outbox", async () => {
    const envelope = await publish(10);
    await makeBroker(true).work();
    expect(await runs()).toHaveLength(1);
    expect(await sql`SELECT run_id FROM code.run_outbox`).toHaveLength(1);
    expect(await sql`SELECT run_id FROM code.run_requests WHERE request_key=${`event:${envelope.id}`}`).toHaveLength(1);
    await readyRetries();
    // Reconstructed broker models restart; no in-memory dedupe participates.
    broker = makeBroker();
    await broker.accept(envelope, ++sequence);
    await broker.work();
    expect(await runs()).toHaveLength(1);
    expect((await broker.deliveries()).items[0]).toMatchObject({ state: "done" });
    expect((await runs())[0]).toMatchObject({ version_id: versionId, input: envelope });
    // Receipts outlive detail retention and cannot recreate a deleted detail.
    await sql`DELETE FROM code.runs`;
    await admitCodeEvent(binding, envelope, { subscriptionId, eventId: envelope.id, attempt: 3, signal: new AbortController().signal });
    expect(await runs()).toHaveLength(0);
  });
  test("concurrent admission creates one receipt, one run and one wakeup", async () => {
    const envelope = await publish(24);
    await broker.claim();
    const context = { subscriptionId, eventId: envelope.id, attempt: 1, signal: new AbortController().signal };
    await Promise.all([admitCodeEvent(binding, envelope, context), admitCodeEvent(binding, envelope, context)]);
    expect(await runs()).toHaveLength(1);
    expect(await sql`SELECT run_id FROM code.run_outbox`).toHaveLength(1);
    expect(await sql`SELECT run_id FROM code.run_requests WHERE request_key LIKE 'event:%'`).toHaveLength(1);
  });
  test("a claimed event's nested reader dependency retains its proof and requires the matching parent lease", async () => {
    const envelope = await publish(29);
    await broker.claim();
    const proof = {
      sub: principal,
      principal_type: "service_account" as const,
      access_subject_type: "service_account" as const,
      access_subject_id: principal,
      act: { sub: "app:fixture" as const },
      credential_kind: "mandate" as const,
      scopes: [],
      exp: 0,
      jti: id(999),
      mandate_id: mandateId,
      mandate_revision: binding.mandateRevision,
      workload_type: "code.version",
      workload_id: versionId,
      workload_event: envelope.id,
      parent_invocation_id: id(998),
    };
    const lease = spyOn(nestedInvocationLeases, "read").mockResolvedValue({ appId: "fixture", deadline: 1, origin: "app" });
    try {
      expect(await resolveInvocationAuthority(proof, sql)).not.toBeNull();
      lease.mockResolvedValue(null);
      expect(await resolveInvocationAuthority(proof, sql)).toBeNull();
      lease.mockResolvedValue({ appId: "foreign", deadline: 1, origin: "app" });
      expect(await resolveInvocationAuthority(proof, sql)).toBeNull();
    } finally {
      lease.mockRestore();
    }
  });
  test.each(LEAVINGS)("an event that waits still starts Code of an object when its author %s", async (how) => {
    const author = await addAuthor();
    await version(undefined, undefined, undefined, undefined, author);
    await activate();
    await switchedOnBy({ codeId, versionId }, author);
    const account = { type: "service_account" as const, serviceAccountId: principal };
    await joinObject(place, { type: "user", userId: author });
    await joinObject(place, account);
    // The application of the place decides from its entries, for the account that Core names.
    readable = async (subject) => (await levelAtObject(place, subject)) !== "none";
    await publish(97);
    await leave(how, author);
    await broker.work();
    const started = await runs();
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ version_id: versionId, state: "queued" });
    expect(await levelAtObject(place, account)).toBe("write");
  });
  test("disabling the Code account after the read check still fences admission", async () => {
    const envelope = await publish(25);
    await broker.claim();
    await sql`UPDATE auth.service_accounts SET status='disabled' WHERE id=${principal}::uuid`;
    expect(
      await admitCodeEvent(binding, envelope, { subscriptionId, eventId: envelope.id, attempt: 1, signal: new AbortController().signal }),
    ).toEqual({ cancelled: true });
    expect(await runs()).toHaveLength(0);
  });
  test("foreign places and unavailable read permission never reach a Code run", async () => {
    await broker.accept({ ...event(11), place: { ...place, id: "other" } }, ++sequence);
    await publish(12);
    readable = false;
    await broker.work();
    expect(await runs()).toHaveLength(0);
    expect((await broker.deliveries()).items).toHaveLength(1);
    expect((await broker.deliveries()).items[0]).toMatchObject({ state: "cancelled", code: "resource_access_revoked" });
  });
  test("pause and version switch fence claimed deliveries; resume skips events from the pause", async () => {
    const before = await publish(13);
    const claims = await broker.claim();
    await sql.begin(async (db) => {
      await db`SELECT id FROM code.codes WHERE id=${codeId} FOR UPDATE`;
      await cancelResourceEventSubscriptions(db, CODE_EVENT_CONSUMER, codeId);
      await db`UPDATE code.codes SET state='paused',pause_reason='manual' WHERE id=${codeId}`;
    });
    for (const claim of claims) await broker.deliver(claim);
    const pauseTime = time;
    await activate();
    await broker.accept({ ...event(14), time: pauseTime }, ++sequence);
    await broker.work();
    expect(await runs()).toHaveLength(0);
    const old = await publish(15);
    const oldClaims = await broker.claim();
    const oldVersion = versionId;
    await version();
    await activate();
    for (const claim of oldClaims) await broker.deliver(claim);
    await publish(16);
    await broker.work();
    expect(await runs()).toHaveLength(1);
    expect((await runs())[0]?.version_id).not.toBe(oldVersion);
    expect(await sql`SELECT * FROM code.run_requests WHERE request_key IN (${`event:${before.id}`},${`event:${old.id}`})`).toHaveLength(0);
  });
  test("revocation after authorization still cancels admission", async () => {
    const envelope = await publish(17);
    const claims = await broker.claim();
    await sql`UPDATE auth.mandates SET state='revoked',revision=revision+1,
      revoked_at=clock_timestamp(),revoked_by_app_id='runner',revoke_reason='Fixture revocation'
      WHERE id=${mandateId}::uuid`;
    for (const claim of claims) await broker.deliver(claim);
    expect(await runs()).toHaveLength(0);
    expect(
      await admitCodeEvent(binding, envelope, { subscriptionId, eventId: envelope.id, attempt: 1, signal: new AbortController().signal }),
    ).toEqual({ cancelled: true });
  });
  test("manual pause cancels event subscriptions and resume subscribes only to future events", async () => {
    const resource = spyOn(catalogProvider, "readResourcePrincipals").mockImplementation(async ({ principals }) => ({
      state: "checked",
      readable: [...principals],
    }));
    try {
      const previousBinding = binding;
      await setCodePaused(codeId, true, createCodeResourceContext(editor));
      expect(await sql`SELECT id FROM events.app_subscriptions WHERE state='active' AND resource_binding->>'key'=${codeId}`).toHaveLength(
        0,
      );
      const duringPause = await publish(91);
      await broker.work();
      expect(await runs()).toHaveLength(0);
      resource.mockRejectedValueOnce(new Error("Resource reader check unavailable: APP_UNAVAILABLE"));
      const refused = await setCodePaused(codeId, false, createCodeResourceContext(editor)).catch((error: unknown) => error);
      expect(codeAuthoringFailure(refused)).toMatchObject({
        status: 409,
        body: { error: { code: "CONFLICT", message: expect.stringContaining("Try again when its app is available.") } },
      });
      expect((await findCode(codeId))?.state).toBe("paused");
      await setCodePaused(codeId, false, createCodeResourceContext(editor));
      const [subscription] = await sql<{ resource_binding: ResourceEventBinding }[]>`SELECT resource_binding FROM events.app_subscriptions
      WHERE state='active' AND resource_binding->>'key'=${codeId}`;
      expect(subscription!.resource_binding.revision).not.toBe(previousBinding.revision);
      await broker.accept(duringPause, ++sequence);
      await broker.work();
      expect(await runs()).toHaveLength(0);
      const [clock] = await sql<
        { cutoff: string }[]
      >`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cutoff`;
      time = clock!.cutoff;
      await publish(92);
      await broker.work();
      expect(await runs()).toHaveLength(1);
    } finally {
      resource.mockRestore();
    }
  });
  test("owner deletion cancels an already claimed event before any run is admitted", async () => {
    await publish(26);
    const claims = await broker.claim();
    await sql`SELECT events.enqueue(${id(27)}::uuid,'fixture','code_owner_deleted','collection-a',${JSON.stringify(place)}::text::jsonb)`;
    const [report] = await sql<Parameters<typeof processCodeOwnerDeleted>[0][]>`SELECT * FROM events.outbox WHERE id=${id(27)}::uuid`;
    await processCodeOwnerDeleted(report!);
    for (const claim of claims) await broker.deliver(claim);
    expect(await runs()).toHaveLength(0);
    expect(await findCode(codeId)).toMatchObject({ state: "deleting" });
    expect((await broker.deliveries()).items[0]).toMatchObject({ state: "cancelled" });
  });
  test("pause preserves admitted events and explicit recovery after version switch reuses the never-started run", async () => {
    await publish(28);
    await broker.work();
    const original = (await runs())[0]!;
    await sql.begin(async (db) => {
      await db`SELECT id FROM code.codes WHERE id=${codeId} FOR UPDATE`;
      await cancelResourceEventSubscriptions(db, CODE_EVENT_CONSUMER, codeId);
      await db`UPDATE code.codes SET state='paused' WHERE id=${codeId}`;
    });
    await reconcileCodeRuns();
    expect((await runs())[0]).toMatchObject({ id: original.id, state: "queued" });
    await version();
    await activate();
    await reconcileCodeRuns();
    expect((await runs())[0]).toMatchObject({ id: original.id, state: "failed" });
    const [recoverable] = (await listCodeRunsWithEvents({ codeId, limit: 20 }, createCodeResourceContext(editor))).eventDeliveries;
    expect(recoverable).toMatchObject({ eventId: id(28), state: "failed", code: "code_not_active" });
    await replayCodeEventDelivery(codeId, recoverable!.id, createCodeResourceContext(editor));
    await broker.work();
    expect(await runs()).toEqual([expect.objectContaining({ id: original.id, version_id: versionId, state: "queued" })]);
    expect(await sql`SELECT * FROM code.run_requests WHERE request_key LIKE 'event:%'`).toHaveLength(1);
    expect(await sql`SELECT * FROM code.run_outbox`).toHaveLength(1);
    // A started attempt is an effect boundary and must never be rebound by delivery replay.
    await sql`UPDATE code.runs SET generation=1,started_at=clock_timestamp(),state='failed',outcome='code_not_active',ended_at=clock_timestamp()`;
    const done = (await broker.deliveries()).items.find(
      (row: Record<string, unknown>) => row.state === "done" && row.code !== "workload_replayed",
    )!;
    await expect((async () => replayCodeEventDelivery(codeId, String(done.id), createCodeResourceContext(editor)))()).rejects.toMatchObject(
      { code: "CONFLICT" },
    );
  });
  test("backpressure stays failed and visible in the platform queue, then deliberate replay admits one run", async () => {
    backlog = 1;
    await publish(18, "one");
    await broker.work();
    await publish(19, "two");
    for (let i = 0; i < 8; i++) {
      await readyRetries();
      await broker.work();
    }
    const failed = (await broker.deliveries()).items.find((row: Record<string, unknown>) => row.eventId === id(19));
    expect(failed).toMatchObject({ state: "failed", attempts: 8 });
    expect(await runs()).toHaveLength(1);
    const list = await listCodeRunsWithEvents({ codeId, limit: 20 }, createCodeResourceContext(editor));
    expect(list.eventDeliveries).toEqual([
      expect.objectContaining({ id: failed!.id, eventId: id(19), state: "failed", code: "code_event_backlog_full" }),
    ]);
    expect(list.eventDeliveries[0]).not.toHaveProperty("data");
    await expect(
      (async () =>
        replayCodeEventDelivery(
          codeId,
          String(failed!.id),
          createCodeResourceContext({
            ...editor,
            authority: { ...editor.authority, credentialKind: "api_key", scopes: ["read"] },
          }),
        ))(),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect((async () => replayCodeEventDelivery(codeId, id(999), createCodeResourceContext(editor)))()).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await sql`UPDATE code.runs SET state='succeeded',ended_at=clock_timestamp()`;
    await version();
    await activate();
    expect((await listCodeRunsWithEvents({ codeId, limit: 20 }, createCodeResourceContext(editor))).eventDeliveries).toHaveLength(1);
    expect((await replayCodeEventDelivery(codeId, String(failed!.id), createCodeResourceContext(editor))).deliveryId).not.toBe(failed!.id);
    await broker.work();
    expect(await runs()).toHaveLength(2);
    expect((await listCodeRunsWithEvents({ codeId, limit: 20 }, createCodeResourceContext(editor))).eventDeliveries).toHaveLength(0);
    expect(await sql`SELECT * FROM code.run_requests WHERE request_key=${`event:${id(19)}`}`).toHaveLength(1);
  });
  const limits = { perCode: 3, perOwner: 10, wallMs: 30000, attempts: 3 };
  function claims(run: Awaited<ReturnType<typeof claimCodeRuns>>[number]): CodeRunTokenClaims {
    return {
      ver: 1,
      token_use: "code_run",
      iss: "https://cloud.test",
      aud: "cloud-code-bridge",
      iat: 0,
      nbf: 0,
      exp: Math.floor(run.deadline_at.getTime() / 1000) + 1,
      codeId: run.code_id,
      versionId: run.version_id,
      runId: run.id,
      entrypoint: run.entrypoint,
      generation: run.generation,
      mandateId: run.mandate_id,
      mandateRevision: run.mandate_revision,
      bundleHash: run.bundle_hash,
    };
  }
  test.each(["resource", "person"] as const)("%s Code receives foreign-place events with the executing identity", async (kind) => {
    await resetCode({ ...place, id: "other-owner" }, kind);
    await publish(90);
    await broker.work();
    expect(await runs()).toHaveLength(1);
    expect((await runs())[0]?.input).toEqual(event(90));
  });

  test("activation refuses a foreign place without read access and registration budgets use the existing event limit", async () => {
    await resetCode({ ...place, id: "other-owner" });
    const reader = spyOn(catalogProvider, "readResourcePrincipals").mockResolvedValue({ state: "checked", readable: [] });
    try {
      await expect(requireCodeEventAccess((await findCode(codeId))!, versionId)).rejects.toMatchObject({ code: "FORBIDDEN" });
      readable = false;
      await publish(91);
      await broker.work();
      expect(await runs()).toHaveLength(0);
      backlog = 0;
      await expect(activate()).rejects.toMatchObject({ code: "BAD_INPUT" });
    } finally {
      reader.mockRestore();
    }
  });

  test("read access is checked after admission on every attempt; a withdrawal is visible and no token is signed", async () => {
    await resetCode({ ...place, id: "other-owner" });
    await publish(92);
    await broker.work();
    const reader = spyOn(catalogProvider, "readResourcePrincipals").mockImplementation(async (input) => ({
      state: "checked",
      readable: readable ? [...input.principals] : [],
    }));
    const ownerCheck = spyOn(ownerChecks, "checkCodeOwnerBeforeRun").mockResolvedValue(true);
    let signed = 0;
    const sign = async () => {
      signed++;
      return "fixture-run-token";
    };
    try {
      const [first] = await claimCodeRuns(1, limits);
      expect(await codeRunnerLease(first!, sign)).not.toBeNull();
      expect(signed).toBe(1);
      await completeCodeRun(claims(first!), "failed");
      const [retry] = await claimCodeRuns(1, limits);
      readable = false;
      expect(await codeRunnerLease(retry!, sign)).toBeNull();
      expect(signed).toBe(1);
      expect(reader).toHaveBeenCalledTimes(2);
      expect((await listCodeRunsWithEvents({ codeId, limit: 20 }, createCodeResourceContext(editor))).items[0]).toMatchObject({
        state: "failed",
        outcome: "resource_access_revoked",
      });
    } finally {
      reader.mockRestore();
      ownerCheck.mockRestore();
    }
  });

  test("personal Code loses queued event access when its source app grant is withdrawn", async () => {
    await resetCode(place, "person");
    await publish(96);
    await broker.work();
    const [run] = await claimCodeRuns(1, limits);
    const ownerCheck = spyOn(ownerChecks, "checkCodeOwnerBeforeRun").mockResolvedValue(true);
    const authority = spyOn(issuance, "resolveIssuanceAuthority").mockResolvedValue(editor.authority);
    const gate = spyOn(issuance, "requireRegisteredAppAccess").mockRejectedValue(new AppAccessDeniedError({ id: "fixture" }));
    const reader = spyOn(catalogProvider, "readResourcePrincipals").mockImplementation(async (input) => ({
      state: "checked",
      readable: [...input.principals],
    }));
    let signed = false;
    try {
      expect(
        await codeRunnerLease(run!, async () => {
          signed = true;
          return "never";
        }),
      ).toBeNull();
      expect(signed).toBe(false);
      expect(reader).not.toHaveBeenCalled();
      expect((await runs())[0]).toMatchObject({ state: "failed", outcome: "resource_access_revoked" });
    } finally {
      gate.mockRestore();
      authority.mockRestore();
      reader.mockRestore();
      ownerCheck.mockRestore();
    }
  });

  test("Core refuses an undeclared event/place pair before signing even if a queued envelope was changed", async () => {
    await publish(93);
    await broker.work();
    const [run] = await claimCodeRuns(1, limits);
    const ownerCheck = spyOn(ownerChecks, "checkCodeOwnerBeforeRun").mockResolvedValue(true);
    const reader = spyOn(catalogProvider, "readResourcePrincipals").mockImplementation(async () => {
      throw new Error("Undeclared places must not reach the reader");
    });
    let signed = false;
    try {
      const forged = { ...run!, input: { ...event(93), place: { ...place, id: "undeclared" } } };
      expect(
        await codeRunnerLease(forged, async () => {
          signed = true;
          return "never";
        }),
      ).toBeNull();
      expect(signed).toBe(false);
      expect(reader).not.toHaveBeenCalled();
      expect((await runs())[0]).toMatchObject({ state: "failed", outcome: "code_event_undeclared" });
    } finally {
      ownerCheck.mockRestore();
      reader.mockRestore();
    }
  });

  test("different event types at one place share broker order and one running handler", async () => {
    await version("fixture.changed", place, false, true);
    await activate();
    const first = await publish(94);
    const second = { ...event(95, "other-subject"), type: "fixture.renamed" };
    await broker.accept(second, ++sequence);
    expect(await sql`SELECT event_id FROM events.app_deliveries WHERE state='pending'`).toHaveLength(2);
    const pending = await broker.claim();
    expect(pending).toHaveLength(1);
    for (const row of pending) await broker.deliver(row);
    const later = await broker.claim();
    expect(later).toHaveLength(1);
    for (const row of later) await broker.deliver(row);
    // Runs admitted before the rollout retain the previous event-qualified key.
    await sql`UPDATE code.runs SET event_subject_key=${`fixture.changed@1:${place.type}:${place.id}`} WHERE input->>'id'=${first.id}`;
    const [run] = await claimCodeRuns(3, limits);
    expect(run?.input).toEqual(first);
    expect(await claimCodeRuns(3, limits)).toEqual([]);
    await completeCodeRun(claims(run!), "succeeded");
    const [next] = await claimCodeRuns(3, limits);
    expect(next?.input).toEqual(second);
  });

  test("different messages of one resource run in receipt order even with raised concurrency", async () => {
    await publish(20);
    await publish(21, "another-message");
    await publish(22, "third-message");
    // Generic resource delivery serializes admission too, including across distinct message subjects.
    for (let n = 0; n < 3; n++) await broker.work();
    for (const expected of [event(20), event(21, "another-message"), event(22, "third-message")]) {
      const next = await claimCodeRuns(3, limits);
      expect(next).toHaveLength(1);
      expect(next[0]!.input).toEqual(expected);
      await completeCodeRun(claims(next[0]!), "succeeded");
    }
  });
  test("bounded retries hold receipt order, then visible failure releases later messages and deliberate replay preserves input", async () => {
    await publish(30);
    await broker.work();
    await publish(31, "later");
    await broker.work();
    let failedId = "";
    for (let n = 0; n < 3; n++) {
      const [run] = await claimCodeRuns(3, limits);
      expect(run?.input).toEqual(event(30));
      failedId = run!.id;
      await completeCodeRun(claims(run!), "failed");
    }
    expect((await runs()).find((run) => run.id === failedId)).toMatchObject({ state: "failed", outcome: "retry_exhausted" });
    const [later] = await claimCodeRuns(3, limits);
    expect(later?.input).toEqual(event(31, "later"));
    await completeCodeRun(claims(later!), "succeeded");
    await expect(
      (async () =>
        startCodeRun(
          { codeId, entrypoint: "event:fixture.changed@1", input: event(32), rerunOf: failedId, idempotencyKey: "changed-envelope" },
          createCodeResourceContext(editor),
        ))(),
    ).rejects.toMatchObject({ code: "BAD_INPUT" });
    const replay = await startCodeRun(
      { codeId, entrypoint: "event:fixture.changed@1", input: event(30), rerunOf: failedId, idempotencyKey: "deliberate-replay" },
      createCodeResourceContext(editor),
    );
    expect(replay.runId).not.toBe(failedId);
    const [again] = await claimCodeRuns(3, limits);
    expect(again?.input).toEqual(event(30));
    await sql`UPDATE code.runs SET effect_started=true WHERE id=${again!.id}::uuid`;
    await completeCodeRun(claims(again!), "failed");
    expect((await runs()).find((run) => run.id === again!.id)).toMatchObject({ state: "failed", generation: 1 });
    expect(await claimCodeRuns(3, limits)).toEqual([]);
  });
  test("an exhausted resource delivery remains visible without permanently blocking a later message", async () => {
    backlog = 1;
    await publish(40);
    await broker.work();
    await publish(41, "poison");
    await publish(42, "later");
    for (let n = 0; n < 8; n++) {
      await readyRetries();
      await broker.work();
    }
    expect((await broker.deliveries()).items.find((row: Record<string, unknown>) => row.eventId === id(41))).toMatchObject({
      state: "failed",
    });
    await sql`UPDATE code.runs SET state='succeeded',ended_at=clock_timestamp()`;
    await readyRetries();
    await broker.work();
    expect((await runs()).at(-1)?.input).toEqual(event(42, "later"));
  });
  test("the real Mail event reaches mailbox-owned Code through its generic app.on subscription exactly once", async () => {
    const mailbox = { type: "mail.mailbox", id: "Box123" };
    // Code identity is immutable: create this fixture with the real mailbox owner and matching account.
    await cancelResourceEventSubscriptions(sql, CODE_EVENT_CONSUMER, codeId);
    await sql`DELETE FROM code.codes WHERE id=${codeId}`;
    await createOwnedCode(mailbox);
    const mailboxType = compileCapabilityManifest("mail", mailCapabilities).types.find((type) => type.localId === "mailbox");
    expect(mailboxType?.reader).toBe("mailbox.read");
    await version("mail.message.received", mailbox);
    await activate();
    const [stored] = await sql`SELECT * FROM code.versions WHERE id=${versionId}::uuid`;
    expect(JSON.stringify(stored.manifest)).not.toContain("group");
    expect(binding.place).toEqual(mailbox);
    expect(await findCode(codeId)).toMatchObject({ owner: { kind: "resource", ref: mailbox }, serviceAccountId: principal });
    const envelope = appEventFixture(
      mailCapabilities,
      "message.received",
      { subject: "Msg123", place: mailbox.id, group: "Cnv123", data: { receiptId: id(51) } },
      { appId: "mail", id: id(50), time },
    );
    await broker.accept(envelope, ++sequence);
    const accepted = await sql<
      { state: string; code: string | null }[]
    >`SELECT state,code FROM events.app_events WHERE id=${envelope.id}::uuid`;
    expect(accepted).toEqual([{ state: "accepted", code: null }]);
    expect((await broker.deliveries()).items).toEqual([expect.objectContaining({ eventId: envelope.id, state: "pending", attempts: 0 })]);
    await broker.work();
    expect((await broker.deliveries()).items).toEqual([expect.objectContaining({ eventId: envelope.id, state: "done", attempts: 1 })]);
    await broker.accept(envelope, ++sequence);
    await broker.work();
    expect(await runs()).toEqual([
      expect.objectContaining({ input: envelope, entrypoint: "event:mail.message.received@1", version_id: versionId }),
    ]);
    // An event that Mail wrote before it named conversations arrives as it is, in the same stored version.
    const { group, ...earlier } = { ...envelope, id: id(52), subject: { type: "mail.message", id: "Msg122" } };
    expect(group).toEqual({ type: "mail.conversation", id: "Cnv123" });
    await broker.accept(earlier, ++sequence);
    await broker.work();
    expect((await runs()).map((run) => [run.input, run.version_id])).toEqual([
      [envelope, versionId],
      [earlier, versionId],
    ]);
    expect(Array.from(await sql`SELECT * FROM code.versions WHERE code_id=${codeId}`)).toEqual([stored]);
    expect(Array.from(await sql`SELECT state,active_version_id FROM code.codes WHERE id=${codeId}`)).toEqual([
      { state: "active", active_version_id: versionId },
    ]);
    expect((await claimCodeRuns(3, limits))[0]?.input).toEqual(z.json().parse(envelope));
  });
  test("a Code version from before the group runs unchanged when its event gets one, and when the event loses it again", async () => {
    // The stored version names event, version and place only. It is submitted and active before the application declares a group.
    const [before] = await sql`SELECT * FROM code.versions WHERE id = ${versionId}::uuid`;
    expect(JSON.stringify(before.manifest)).not.toContain("group");
    const waiting = await publish(70, "item-a");
    const { manifest } = declaration;
    const group = { type: "fixture.collection", id: "collection-b" };
    const grouped = { ...event(71, "item-b"), group };
    const late = { ...event(73, "item-d"), group };
    try {
      declaration.manifest = { ...manifest, eventGroups: { changed: "collection" } };
      await broker.work();
      await broker.accept(grouped, ++sequence);
      await broker.work();
      // Published before the update of the application, accepted after it.
      const ungrouped = await publish(72, "item-c");
      declaration.manifest = manifest;
      await broker.accept(late, ++sequence);
      await broker.work();
      expect((await runs()).map((run) => run.input)).toEqual([waiting, grouped, ungrouped, late]);
      expect((await runs()).map((run) => run.version_id)).toEqual(Array(4).fill(versionId));
    } finally {
      declaration.manifest = manifest;
    }
    expect(Array.from(await sql`SELECT * FROM code.versions WHERE code_id = ${codeId}`)).toEqual([before]);
    expect(Array.from(await sql`SELECT state, active_version_id FROM code.codes WHERE id = ${codeId}`)).toEqual([
      { state: "active", active_version_id: versionId },
    ]);
    expect((await broker.subscriptions()).items).toEqual([]);
    expect(Array.from(await sql`SELECT state FROM events.app_subscriptions WHERE id = ${subscriptionId}`)).toEqual([{ state: "active" }]);
    // The handler gets the group; the order of the runs still goes by the place alone.
    const [claimed] = await claimCodeRuns(1, limits);
    expect(claimed?.input).toEqual(z.json().parse(waiting));
    expect(Array.from(await sql`SELECT DISTINCT event_subject_key FROM code.runs`)).toEqual([
      { event_subject_key: `${place.type}:${place.id}` },
    ]);
  });
  test("Code never learns which account caused an event, and Core keeps it beside the event", async () => {
    const [account] = await sql<
      { id: string }[]
    >`INSERT INTO auth.service_accounts (name, kind) VALUES ('Robot', 'standalone') RETURNING id`;
    const caused = { ...event(90, "item-a"), cause: { requestId: "req-1" } };
    const reader = spyOn(catalogProvider, "readResourcePrincipals").mockImplementation(async ({ principals }) => ({
      state: "checked",
      readable: [...principals],
    }));
    const ownerCheck = spyOn(ownerChecks, "checkCodeOwnerBeforeRun").mockResolvedValue(true);
    try {
      await broker.accept({ ...caused, serviceAccountId: account!.id }, ++sequence);
      await broker.work();
      const kept = await sql<
        { service_account_id: string | null }[]
      >`SELECT service_account_id FROM events.app_events WHERE id = ${caused.id}::uuid`;
      expect(kept.map((row) => row.service_account_id)).toEqual([account!.id]);
      const [claimed] = await claimCodeRuns(1, limits);
      const lease = await codeRunnerLease(claimed!, async () => "fixture-run-token");
      expect(lease?.input).toEqual(caused);
      expect(JSON.stringify([await runs(), lease])).not.toContain(account!.id);
    } finally {
      reader.mockRestore();
      ownerCheck.mockRestore();
    }
  });
  test("an event with a group that an earlier Core failed for Code runs when it is delivered or started again", async () => {
    const group = { type: "fixture.collection", id: "collection-b" };
    const undelivered = { ...event(78, "item-a"), group };
    const admitted = { ...event(79, "item-b"), group };
    await broker.accept(undelivered, ++sequence);
    // The earlier Core refuses the field it does not know in each of its eight attempts.
    await sql`UPDATE events.app_deliveries SET state = 'failed', code = 'attempts_exhausted', attempts = 8,
      last_error = 'Unrecognized key: "group"'`;
    const [failed] = (await broker.deliveries({ state: "failed" })).items;
    await broker.redeliver(String(failed!.id), { uid: "operator" });
    await broker.work();
    expect((await runs()).map((run) => run.input)).toEqual([undelivered]);
    await sql`UPDATE code.runs SET state = 'succeeded', ended_at = clock_timestamp()`;
    // A run that was already waiting fails there before it starts.
    await broker.accept(admitted, ++sequence);
    await broker.work();
    const waiting = (await runs()).at(-1)!;
    await sql`UPDATE code.runs SET state = 'failed', outcome = 'code_event_undeclared', ended_at = clock_timestamp() WHERE id = ${waiting.id}::uuid`;
    await startCodeRun(
      { codeId, entrypoint: "event:fixture.changed@1", input: admitted, rerunOf: waiting.id, idempotencyKey: "after-the-update" },
      createCodeResourceContext(editor),
    );
    const [claimed] = await claimCodeRuns(1, limits);
    expect(claimed?.input).toEqual(z.json().parse(admitted));
  });
  test("catch-up takes the group from the source and refuses one of another application", async () => {
    const group = { type: "fixture.collection", id: "collection-b" };
    const catalog = spyOn(catalogProvider, "getCapabilityCatalogApp").mockResolvedValue({
      ok: true,
      data: { appId: "fixture", appName: "Fixture", appIcon: "box", appDescription: "Fixture", manifest: declaration.manifest },
    });
    const resource = spyOn(catalogProvider, "readResourcePrincipals").mockImplementation(async ({ principals }) => ({
      state: "checked",
      readable: [...principals],
    }));
    let stop: (() => Promise<void>) | undefined;
    let historical: AppEventEnvelope<{ id: string }> = { ...event(75), group };
    const source = spyOn(catalogProvider, "invokeCapabilityWithDataSchema").mockImplementation(async (invocation, schema) => ({
      ok: true,
      data: {
        data: schema.parse(
          invocation.capabilityId === "collection.read" ? { view: { title: "Fixture collection", permission: "admin" } } : historical,
        ),
      },
    }));
    try {
      const context = createCodeResourceContext(editor);
      const start = (n: number, sent: AppEventEnvelope<{ id: string }>) =>
        startCodeEventCatchup(codeId, { operationId: id(n), versionId, events: [sent] }, context);
      // The caller holds an event from before the group.
      expect(await start(76, event(75))).toMatchObject({ total: 1 });
      stop = await startCodeEventCatchupRuntime();
      while ((await runs()).length === 0) await Bun.sleep(50);
      expect((await runs()).map((run) => run.input)).toEqual([{ ...event(75), group }]);
      historical = { ...event(77), group: { type: "other.collection", id: "x" } };
      await expect((async () => start(78, event(77)))()).rejects.toMatchObject({
        code: "BAD_INPUT",
        message: "Historical source returned an incompatible occurrence.",
      });
    } finally {
      await stop?.();
      catalog.mockRestore();
      resource.mockRestore();
      source.mockRestore();
    }
  });
  test("manual pause refuses new catch-up and fences an already saved catch-up before admission", async () => {
    const catalog = spyOn(catalogProvider, "getCapabilityCatalogApp").mockResolvedValue({
      ok: true,
      data: { appId: "fixture", appName: "Fixture", appIcon: "box", appDescription: "Fixture", manifest: declaration.manifest },
    });
    const resource = spyOn(catalogProvider, "readResourcePrincipals").mockImplementation(async ({ principals }) => ({
      state: "checked",
      readable: [...principals],
    }));
    const source = spyOn(catalogProvider, "invokeCapabilityWithDataSchema").mockImplementation(async (invocation, schema) => ({
      ok: true,
      data: {
        data: schema.parse(
          invocation.capabilityId === "collection.read" ? { view: { title: "Fixture collection", permission: "admin" } } : event(990),
        ),
      },
    }));
    const observed = Promise.withResolvers<void>();
    const dispatch = codeEventCatchupPumpConfig.dispatch;
    const pausedDispatch = spyOn(codeEventCatchupPumpConfig, "dispatch").mockImplementation(async (request) => {
      // The worker has claimed the saved operation, but the Code pauses before admission.
      await sql`UPDATE code.codes SET state='paused',pause_reason='manual' WHERE id=${codeId}`;
      try {
        await expect(dispatch(request)).rejects.toMatchObject({
          code: "CONFLICT",
          message: "Catch-up version is no longer active. Start a new operation for the new version.",
        });
        observed.resolve();
      } catch (error) {
        observed.reject(error);
      }
      throw new Error("fixture_paused_before_catchup_admission");
    });
    let stop: (() => Promise<void>) | undefined;
    const input = { operationId: id(990), versionId, events: [event(990)] };
    try {
      await sql`UPDATE code.codes SET state='paused',pause_reason='manual' WHERE id=${codeId}`;
      await expect((async () => startCodeEventCatchup(codeId, input, createCodeResourceContext(editor)))()).rejects.toMatchObject({
        code: "CONFLICT",
        message: "Catch-up requires the active Code version.",
      });
      await sql`UPDATE code.codes SET state='active',pause_reason=NULL WHERE id=${codeId}`;
      await startCodeEventCatchup(codeId, input, createCodeResourceContext(editor));
      stop = await startCodeEventCatchupRuntime();
      await observed.promise;
      expect(await runs()).toHaveLength(0);
    } finally {
      await cancelCodeEventCatchup(codeId, input.operationId, createCodeResourceContext(editor));
      await stop?.();
      pausedDispatch.mockRestore();
      catalog.mockRestore();
      resource.mockRestore();
      source.mockRestore();
    }
  });
  test("run, catch-up and redelivery reviews are read-only and resolve one invocation owner query", async () => {
    const catalog = spyOn(catalogProvider, "getCapabilityCatalogApp").mockResolvedValue({
      ok: true,
      data: { appId: "fixture", appName: "Fixture", appIcon: "box", appDescription: "Fixture", manifest: declaration.manifest },
    });
    const resource = spyOn(catalogProvider, "readResourcePrincipals").mockImplementation(async ({ principals }) => ({
      state: "checked",
      readable: [...principals],
    }));
    let ownerQueries = 0;
    let permission: "read" | "admin" = "admin";
    const source = spyOn(catalogProvider, "invokeCapabilityWithDataSchema").mockImplementation(async (invocation, schema) => {
      if (invocation.capabilityId === "collection.read") {
        ownerQueries++;
        return { ok: true, data: { data: schema.parse({ view: { title: "Fixture collection", permission } }) } };
      }
      return { ok: true, data: { data: schema.parse(event(980)) } };
    });
    const input = { operationId: id(980), versionId, events: [event(980)] };
    const meter = await meterSql();
    try {
      await startCodeEventCatchup(codeId, input, createCodeResourceContext(editor));
      await cancelCodeEventCatchup(codeId, input.operationId, createCodeResourceContext(editor));
      const user = await accounts.users.get({ id: owner });
      if (!user) throw new Error("Missing event editor fixture");
      for (const access of ["shared", "owner"] as const) {
        permission = access === "shared" ? "read" : "admin";
        if (access === "owner") await sql`DELETE FROM code.shares WHERE code_id=${codeId}`;
        for (const credentialKind of ["session", "invocation"] as const) {
          const query: NonNullable<CapabilityExecutionContext["query"]> = async (invocation, schema) => {
            ownerQueries++;
            // An invocation permits exactly one child query.
            if (ownerQueries > 1) throw new Error("Child query allowance exhausted");
            expect(invocation.capabilityId).toBe("collection.read");
            return { ok: true, data: { data: schema.parse({ view: { title: "Fixture collection", permission } }) } };
          };
          const authority = { ...editor.authority, credentialKind, scopes: ["core:write"] };
          const context: CapabilityExecutionContext = {
            authority,
            actor: authority.actor,
            accessSubject: authority.accessSubject,
            user,
            target: { type: "core.code", id: codeId },
            query,
            locale: "en",
            requestId: "catchup-review",
            origin: "app",
            signal: AbortSignal.timeout(5000),
          };
          const reviewInput = { operationId: input.operationId, newOperationId: id(981) };
          for (const [budget, review] of [
            [3, () => aiCapabilities.actions["code.run"].review({ entrypoint: "fixture", input: null }, context)],
            [3, () => aiCapabilities.actions["code.event.catchup"].review(input, context)],
            [3, () => aiCapabilities.actions["code.event.redeliver"].review({ deliveryId: id(982) }, context)],
            [4, () => aiCapabilities.actions["code.event.catchup.resume"].review(reviewInput, context)],
            [4, () => aiCapabilities.actions["code.event.catchup.cancel"].review(reviewInput, context)],
          ] as const) {
            await sql`UPDATE auth.service_accounts SET title=${"Previous place title"} WHERE id=${principal}::uuid`;
            const before = await sql`SELECT * FROM auth.service_accounts WHERE id=${principal}::uuid`;
            ownerQueries = 0;
            const statements = await meter.during(async () => {
              const result = await review();
              expect(result).toMatchObject({ ok: true, data: { scope: codeId, slots: { code: { value: "Events" } }, ask: "app_asks" } });
            });
            expect(statements).toHaveLength(budget);
            expect(statements.filter((statement) => statement.startsWith("SELECT s.position::int"))).toHaveLength(1);
            expect(statements.some((statement) => /\b(INSERT|UPDATE|DELETE|MERGE)\b/i.test(statement))).toBe(false);
            expect(await sql`SELECT * FROM auth.service_accounts WHERE id=${principal}::uuid`).toEqual(before);
            expect(ownerQueries).toBe(1);
          }
        }
      }
    } finally {
      await meter.close();
      catalog.mockRestore();
      resource.mockRestore();
      source.mockRestore();
    }
  });
  test("catch-up cancels, resumes a pinned snapshot and recovers a dispatch committed before checkpoint without broadcast", async () => {
    const catalog = spyOn(catalogProvider, "getCapabilityCatalogApp").mockResolvedValue({
      ok: true,
      data: { appId: "fixture", appName: "Fixture", appIcon: "box", appDescription: "Fixture", manifest: declaration.manifest },
    });
    const resource = spyOn(catalogProvider, "readResourcePrincipals").mockImplementation(async ({ principals }) => {
      // A reader may wait on a remote app. Policy edits and pause must remain
      // available throughout that wait; NOWAIT fails if admission holds either lock.
      await sql.begin(async (db) => {
        await db`SELECT singleton FROM code.policy WHERE singleton FOR UPDATE NOWAIT`;
        await db`SELECT id FROM code.codes WHERE id=${codeId} FOR UPDATE NOWAIT`;
      });
      return { state: "checked", readable: readable ? [...principals] : [] };
    });
    let refuseHistorical = false;
    const source = spyOn(catalogProvider, "invokeCapabilityWithDataSchema").mockImplementation(async (invocation, schema) => {
      if (invocation.capabilityId === "collection.read")
        return { ok: true, data: { data: schema.parse({ view: { title: "Fixture collection", permission: "admin" } }) } };
      if (refuseHistorical) {
        refuseHistorical = false;
        return { ok: false, error: { code: "FORBIDDEN", message: "unavailable", status: 403 } };
      }
      const subject = z.object({ id: z.string() }).parse(invocation.input).id;
      const index = Number(subject.replace("message-", ""));
      return { ok: true, data: { data: schema.parse(event(100 + index, subject)) } };
    });
    let stop: (() => Promise<void>) | undefined;
    const input = { operationId: id(60), versionId, events: Array.from({ length: 45 }, (_, n) => event(100 + n, `message-${n}`)) };
    const dispatch = codeEventCatchupPumpConfig.dispatch;
    let lost = false,
      checkedSnapshot = false;
    const crash = spyOn(codeEventCatchupPumpConfig, "dispatch").mockImplementation(async (request) => {
      if (!checkedSnapshot) {
        await expect(dispatch({ ...request, item: { key: "forged", event: event(998) } })).rejects.toMatchObject({
          code: "CONFLICT",
          message: "Catch-up occurrence is not in the saved operation.",
        });
        await expect(dispatch({ ...request, input: { ...request.input, requestDigest: "substituted" } })).rejects.toMatchObject({
          code: "CONFLICT",
          message: "Catch-up occurrence is not in the saved operation.",
        });
        checkedSnapshot = true;
      }
      await dispatch(request);
      if (!lost) {
        lost = true;
        throw new Error("fixture_crash_after_run_commit");
      }
    });
    try {
      expect(await startCodeEventCatchup(codeId, input, createCodeResourceContext(editor))).toMatchObject({
        total: 45,
        dispatched: 0,
      });
      expect(await cancelCodeEventCatchup(codeId, input.operationId, createCodeResourceContext(editor))).toMatchObject({
        status: "canceled",
        dispatched: 0,
      });
      expect(await runs()).toHaveLength(0);
      await resumeCodeEventCatchup(codeId, input.operationId, id(61), createCodeResourceContext(editor));
      stop = await startCodeEventCatchupRuntime();
      let state = (await readCodeEventCatchup(codeId, id(61), createCodeResourceContext(editor))).operation;
      for (let n = 0; n < 150 && state.status !== "completed"; n++) {
        await Bun.sleep(50);
        state = (await readCodeEventCatchup(codeId, id(61), createCodeResourceContext(editor))).operation;
      }
      expect(state).toMatchObject({ status: "completed", total: 45, dispatched: 45 });
      expect(lost).toBe(true);
      expect(checkedSnapshot).toBe(true);
      expect(await runs()).toHaveLength(45);
      expect(await sql`SELECT * FROM code.run_requests WHERE request_key LIKE 'catchup:%'`).toHaveLength(45);
      expect(await sql`SELECT * FROM events.app_events`).toHaveLength(0);
      expect(await sql`SELECT * FROM events.app_deliveries`).toHaveLength(0);
      // Lost responses use the exact operation receipt; a fresh operation still skips every admitted message.
      expect(await startCodeEventCatchup(codeId, { ...input, operationId: id(61) }, createCodeResourceContext(editor))).toMatchObject({
        status: "completed",
        dispatched: 45,
      });
      const readerCalls = resource.mock.calls.length;
      await startCodeEventCatchup(codeId, { ...input, operationId: id(62) }, createCodeResourceContext(editor));
      for (let n = 0; n < 100; n++) {
        if ((await readCodeEventCatchup(codeId, id(62), createCodeResourceContext(editor))).operation.status === "completed") break;
        await Bun.sleep(30);
      }
      expect((await readCodeEventCatchup(codeId, id(62), createCodeResourceContext(editor))).operation.status).toBe("completed");
      expect(resource.mock.calls).toHaveLength(readerCalls);
      expect(await runs()).toHaveLength(45);
      // Catch-up first, then delayed generic delivery: one run and one live receipt.
      const delayed = input.events[0]!;
      const [historicalReceipt] = await sql`SELECT run_id FROM code.run_requests
        WHERE code_id=${codeId} AND request_key=${`historical:${codeEventTargetKey(versionId, delayed)}`}`;
      expect(historicalReceipt).toEqual({ run_id: expect.any(String) });
      await broker.accept(delayed, ++sequence);
      await broker.work();
      expect(await runs()).toHaveLength(45);
      expect(await sql`SELECT * FROM code.run_requests WHERE request_key=${`event:${delayed.id}`}`).toHaveLength(1);
      expect(source.mock.calls.find(([call]) => call.capabilityId === "item.event")?.[2]?.authority).toBe(editor.authority);
      refuseHistorical = true;
      await expect(
        (async () => startCodeEventCatchup(codeId, { ...input, operationId: id(63) }, createCodeResourceContext(editor)))(),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await sql`UPDATE code.runs SET state='succeeded',ended_at=clock_timestamp()`;
      backlog = 2;
      const limited = { ...input, operationId: id(65), events: [event(400, "message-300"), event(401, "message-301")] };
      await startCodeEventCatchup(codeId, limited, createCodeResourceContext(editor));
      for (let n = 0; n < 100; n++) {
        if ((await readCodeEventCatchup(codeId, id(65), createCodeResourceContext(editor))).operation.dispatched === 1) break;
        await Bun.sleep(30);
      }
      expect((await readCodeEventCatchup(codeId, id(65), createCodeResourceContext(editor))).operation).toMatchObject({
        status: "waiting",
        dispatched: 1,
        failureCount: 0,
      });
      await publish(402, "live-with-reserved-capacity");
      await broker.work();
      expect(await sql`SELECT * FROM code.run_requests WHERE request_key=${`event:${id(402)}`}`).toHaveLength(1);
      expect(await cancelCodeEventCatchup(codeId, id(65), createCodeResourceContext(editor))).toMatchObject({
        status: "canceled",
        dispatched: 1,
        total: 2,
      });
      await stop();
      stop = undefined;
      await sql`UPDATE code.runs SET state='succeeded',ended_at=clock_timestamp()`;
      const [historical] = await sql<{ id: string; input: AppEventEnvelope }[]>`SELECT id,input FROM code.runs
        WHERE code_id=${codeId} AND input->'subject'->>'id'='message-0'`;
      await sql`UPDATE code.runs SET state='failed',effect_started=true WHERE id=${historical!.id}::uuid`;
      const replay = await startCodeRun(
        {
          codeId,
          entrypoint: "event:fixture.changed@1",
          input: z.json().parse(historical!.input),
          rerunOf: historical!.id,
          idempotencyKey: "historical-deliberate-replay",
        },
        createCodeResourceContext(editor),
      );
      expect(
        await sql`SELECT * FROM code.run_requests WHERE run_id=${replay.runId}::uuid AND request_key LIKE 'historical:%'`,
      ).toHaveLength(1);
      await sql`UPDATE code.runs SET state='failed',ended_at=clock_timestamp() WHERE id=${replay.runId}::uuid`;
      // Versions are immutable too: activate a new AI version instead of editing the historical one.
      await version("fixture.changed", place, true);
      await activate();
      await expect(
        (async () =>
          startCodeRun(
            {
              codeId,
              entrypoint: "event:fixture.changed@1",
              input: z.json().parse(historical!.input),
              rerunOf: replay.runId,
              idempotencyKey: "historical-ai-replay",
            },
            createCodeResourceContext(editor),
          ))(),
      ).rejects.toMatchObject({ code: "BAD_INPUT" });
      // Isolate the account fence from AI approval and the original canceled operation.
      await version();
      await activate();
      const pending = { ...input, operationId: id(66), versionId, events: [event(999, "message-899")] };
      await startCodeEventCatchup(codeId, pending, createCodeResourceContext(editor));
      await sql`UPDATE auth.service_accounts SET status='disabled' WHERE id=${principal}::uuid`;
      stop = await startCodeEventCatchupRuntime();
      for (let n = 0; n < 100; n++) {
        if ((await readCodeEventCatchup(codeId, pending.operationId, createCodeResourceContext(editor))).operation.failureCount > 0) break;
        await Bun.sleep(30);
      }
      expect((await readCodeEventCatchup(codeId, pending.operationId, createCodeResourceContext(editor))).operation).toMatchObject({
        dispatched: 0,
        lastError: "The handler's active execution binding changed.",
      });
      expect(
        (await readCodeEventCatchup(codeId, pending.operationId, createCodeResourceContext(editor))).operation.failureCount,
      ).toBeGreaterThan(0);
      expect(
        await sql`SELECT * FROM code.run_requests WHERE request_key=${codeEventTargetKey(versionId, pending.events[0]!)}`,
      ).toHaveLength(0);
      await stop();
      stop = undefined;
      await sync.pump(codeEventCatchupPumpConfig).cancel({ key: `${codeId}:${pending.operationId}` });
    } finally {
      await stop?.();
      crash.mockRestore();
      catalog.mockRestore();
      source.mockRestore();
      resource.mockRestore();
    }
  }, 20000);
});
