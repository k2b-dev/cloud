import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import * as cloud from "@k2b/cloud";
import { resourceEnded, sql } from "@k2b/cloud";
import { RunnerLeaseLostError } from "@k2b/cloud/code/runner";
import type { CapabilityExecutionContext, User } from "@k2b/cloud/contracts";
import { accounts } from "@k2b/cloud/services";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "@k2b/cloud/services/identity";
import * as rsqlConnection from "@k2b/cloud/services/rsql";
import { rsqlHandleFixture } from "@k2b/cloud/services/rsql.test-fixture";
import { z } from "zod";
import { giveOldCodeAccountName } from "../../../../../../scripts/fixtures/code-account";
import {
  compileCapabilities,
  createCodeOwnerRoutes,
  invokeCompiledCapability,
  codeOwnerProofs as proofs,
} from "../../../../../../scripts/fixtures/code-platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import type { MailRequestContext } from "../../../mail/src/service/auth";
import { migrate as migrateCode } from "../migrate/core/code";
import { migrate as migrateLifecycle } from "../migrate/core/code-lifecycle";
import type { CodeContext } from "./access";
import { codeDatabaseNamespace } from "./database";
import * as databaseClients from "./database-client";
import {
  codeDeletionOutbox,
  codeOwnerDeletedOutbox,
  listCodeCleanupJobs,
  processCodeCleanupJob,
  processCodeOwnerDeleted,
} from "./lifecycle";
import { openCodeOutput, receiveCodeOutput, replayCodeOutput } from "./output";
import { checkCodeOwnerBeforeRun } from "./owner-check";
import * as transport from "./owner-transport";
import { CODE_SETTINGS, codeSettings } from "./settings";
import { findCode } from "./store";

// Mail selects a private migrated database and Sync namespace before loading its domain modules.
await import("../../../mail/test/integration-preload");
const { mailCapabilities } = await import("../../../mail/src/capabilities");
const { createMailbox, deleteMailbox, restoreMailbox } = await import("../../../mail/src/service/mailboxes");

const fixed = new Date("2026-11-01T12:00:00.000Z");
const context = (user: User): CodeContext & MailRequestContext => ({
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId: user.id },
  authority: { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id }, credentialKind: "session", scopes: [] },
  locale: "de",
});
const capabilityContext = (user: User): CapabilityExecutionContext => {
  const actor = {
    kind: "user" as const,
    user,
    delegation: {
      kind: "invocation" as const,
      callingAppId: "core",
      credentialKind: "session" as const,
      invocationId: "c10-integration",
    },
  };
  return {
    ...context(user),
    authority: { actor, accessSubject: { type: "user", userId: user.id }, credentialKind: "invocation", scopes: [] },
    actor,
    user,
    accessSubject: { type: "user", userId: user.id },
    requestId: "c10-integration",
    origin: "app",
    locale: "de",
    signal: new AbortController().signal,
  };
};
let ordinal = 0;
async function person() {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name,admin)
    VALUES(${`c10-person-${++ordinal}`},'local','user','Lifecycle fixture',TRUE) RETURNING id`;
  const user = await accounts.users.get({ id: row!.id });
  if (!user) throw new Error("Fixture person missing");
  return user;
}
async function fixture(user: User, personal = false) {
  const n = ++ordinal,
    id = `c_c10${String(n).padStart(5, "0")}`;
  const mailbox = await createMailbox(context(user), { name: `Lifecycle ${n}` });
  if (!mailbox.ok) throw new Error(mailbox.error.message);
  const [owner] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id=${mailbox.data.id}::uuid`;
  const ref = { type: "mail.mailbox", id: owner!.short_id };
  let principal: string | null = null;
  if (!personal) {
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,created_by)
      VALUES(${`code:${ref.type}:${ref.id}`},'code',${user.id}::uuid) RETURNING id`;
    principal = account!.id;
  }
  await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,owner_type,owner_id,title,service_account_id,created_by,state)
    VALUES(${id},${personal ? "person" : "resource"},${personal ? user.id : null}::uuid,
      ${personal ? null : ref.type},${personal ? null : ref.id},'Lifecycle fixture',${principal}::uuid,${user.id}::uuid,'active')`;
  const [version] = await sql<
    { id: string }[]
  >`INSERT INTO code.versions(code_id,number,source_files,bundle,source_hash,bundle_hash,manifest,source_bytes,bundle_bytes,created_by)
    VALUES(${id},1,'{"code.ts":"export {}"}','export {}',${"a".repeat(64)},${"b".repeat(64)},NULL,20,9,${user.id}::uuid) RETURNING id`;
  await sql`UPDATE code.codes SET active_version_id=${version!.id}::uuid WHERE id=${id}`;
  const [run] = await sql<{ id: string }[]>`INSERT INTO code.runs(code_id,version_id,trigger,entrypoint,payload_bytes,calls_limit)
    VALUES(${id},${version!.id}::uuid,'manual','main',32768,100) RETURNING id`;
  const [mandate] = await sql<{ id: string }[]>`INSERT INTO auth.mandates(subject_kind,subject_user_id,subject_service_account_id,
      owner_app_id,workload_type,workload_id,policy,created_by_user_id)
    VALUES(${personal ? "user" : "service_account"},${personal ? user.id : null}::uuid,${principal}::uuid,
      'core','code.version',${version!.id},'{"version":1}',${user.id}::uuid) RETURNING id`;
  const [activation] = await sql<
    { id: string }[]
  >`INSERT INTO code.activations(id,code_id,version_id,activating_person,locale,cloud_admin,state)
    VALUES(gen_random_uuid(),${id},${version!.id}::uuid,${user.id}::uuid,'de',FALSE,'active') RETURNING id`;
  await sql`INSERT INTO code.databases(code_id,namespace,server_url,connected) VALUES(${id},${codeDatabaseNamespace(id)},'http://rsql.test',TRUE)`;
  return {
    id,
    principal,
    ref,
    mailboxId: mailbox.data.id,
    versionId: version!.id,
    runId: run!.id,
    mandateId: mandate!.id,
    activationId: activation!.id,
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function grant(f: Fixture, _user: User) {
  const shortId = String(++ordinal).padStart(6, "0"),
    grantId = crypto.randomUUID();
  const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces(name,short_id) VALUES('Lifecycle target',${shortId}) RETURNING id`;
  await sql`INSERT INTO auth.access(id,service_account_id,permission) VALUES(${grantId}::uuid,${f.principal}::uuid,'write')`;
  await sql`INSERT INTO spaces.space_access(space_id,access_id) VALUES(${space!.id}::uuid,${grantId}::uuid)`;
  return { grantId, spaceId: space!.id, target: { type: "spaces.space", id: shortId } };
}
async function deliver() {
  const rows = await codeOwnerDeletedOutbox.claim();
  for (const row of rows) await codeOwnerDeletedOutbox.dispatch(row);
  return rows;
}
async function drainDeletion() {
  for (const row of await codeDeletionOutbox.claim()) await codeDeletionOutbox.dispatch(row);
}

suiteFor(
  "database",
  "nats",
  "valkey",
)("Code owner lifecycle across Mail, Core and Spaces", () => {
  let settingsSpy: ReturnType<typeof spyOn<typeof codeSettings, "get">>;
  const removed: string[] = [];
  let removeFails = false;
  let dbSettingsSpy: ReturnType<typeof spyOn<typeof rsqlConnection, "connectRsql">>;
  let clientSpy: ReturnType<typeof spyOn<typeof databaseClients, "createCodeDatabaseClient">>;
  const dbValues = {
    "rsql.url": "http://rsql.test",
    "rsql.api_token": "fixture-rsql-token",
    "rsql.allowed_targets": ["rsql.test"],
  };
  beforeAll(async () => {
    dbSettingsSpy = spyOn(rsqlConnection, "connectRsql").mockReturnValue(rsqlHandleFixture(dbValues["rsql.url"]));
    clientSpy = spyOn(databaseClients, "createCodeDatabaseClient").mockReturnValue({
      create: async () => {},
      configure: async () => {},
      execute: async () => [],
      size: async () => 4096,
      export: async () => new Response(new Uint8Array(4096)),
      remove: async (namespace) => {
        if (removeFails) throw new Error("offline");
        removed.push(namespace);
      },
    });
    settingsSpy = spyOn(codeSettings, "get").mockImplementation(async (key) => {
      const definition = Object.entries(CODE_SETTINGS).find(([name]) => name === key)?.[1];
      if (!definition) throw new Error(`Unexpected setting ${key}`);
      return definition.default;
    });
    setSystemTime(fixed);
    await migrateCode();
    await migrateLifecycle();
    await migrateLifecycle();
  });
  afterAll(() => {
    settingsSpy?.mockRestore();
    dbSettingsSpy?.mockRestore();
    clientSpy?.mockRestore();
    setSystemTime();
  });

  test("mailbox deletion locks and revokes before network cleanup, then erases all owned data", async () => {
    const user = await person(),
      f = await fixture(user),
      g = await grant(f, user);
    expect((await deleteMailbox(context(user), f.mailboxId)).ok).toBe(true);
    // The account stops with the mailbox itself. Core only has to end the Code.
    expect(await sql`SELECT id FROM auth.service_accounts WHERE id=${f.principal}::uuid AND status='disabled'`).toHaveLength(1);
    expect(await sql`SELECT id FROM auth.access WHERE id=${g.grantId}::uuid`).toHaveLength(0);
    expect((await findCode(f.id))?.state).toBe("active");
    const reports = await deliver();
    expect(reports).toHaveLength(1);
    expect(await findCode(f.id)).toMatchObject({ state: "deleting" });
    expect(await sql`SELECT id FROM auth.mandates WHERE id=${f.mandateId}::uuid AND state='revoked'`).toHaveLength(1);
    expect(await sql`SELECT id FROM auth.service_accounts WHERE id=${f.principal}::uuid AND status='disabled'`).toHaveLength(1);
    expect(await sql`SELECT id FROM code.runs WHERE id=${f.runId}::uuid AND state='cancelled' AND generation=1`).toHaveLength(1);
    // Acknowledged or duplicated owner deliveries cannot create another cleanup batch.
    await processCodeOwnerDeleted(reports[0]!);
    expect((await listCodeCleanupJobs({ codeId: f.id }, context(user))).items).toHaveLength(1);
    await drainDeletion();
    for (const table of ["codes", "versions", "runs", "activations", "cleanup_jobs", "databases"])
      expect(await sql.unsafe(`SELECT 1 FROM code.${table} WHERE ${table === "codes" ? "id" : "code_id"}=$1`, [f.id])).toHaveLength(0);
    expect(await sql`SELECT id FROM auth.service_accounts WHERE id=${f.principal}::uuid`).toHaveLength(0);
    expect(await sql`SELECT id FROM auth.access WHERE id=${g.grantId}::uuid`).toHaveLength(0);
    expect((await restoreMailbox(context(user), f.mailboxId)).ok).toBe(true);
    expect(await findCode(f.id)).toBeNull();
    expect(removed).toContain(codeDatabaseNamespace(f.id));
  });

  test("harden owner deletion with the attempt fence and retained output snapshot", async () => {
    const user = await person(),
      f = await fixture(user);
    await sql`UPDATE code.runs SET state='running',generation=1,lease_expires_at='2030-01-02T00:00:00Z',deadline_at='2030-01-02T00:00:00Z' WHERE id=${f.runId}::uuid`;
    const proof = { runId: f.runId, generation: 1, token: "fixture-lifecycle-proof" };
    const deadlineAt = Date.UTC(2030, 0, 2);
    await openCodeOutput({ ...proof, codeId: f.id, deadlineAt, leaseExpiresAt: deadlineAt }, 32768);
    await receiveCodeOutput(proof, {
      seq: 1,
      entries: [{ kind: "log", at: new Date().toISOString(), level: "log", text: "before owner deletion" }],
      droppedLines: 0,
      droppedBytes: 0,
    });
    expect((await deleteMailbox(context(user), f.mailboxId)).ok).toBe(true);
    const meter = await meterSql();
    try {
      const statements = await meter.during(() => deliver());
      expect(statements.filter((statement) => statement.includes("UPDATE code.runs SET console_output="))).toHaveLength(1);
    } finally {
      await meter.close();
    }
    const [run] = await sql<
      { state: string; console_output: unknown }[]
    >`SELECT state,console_output FROM code.runs WHERE id=${f.runId}::uuid`;
    expect(run!.state).toBe("cancelled");
    expect(run!.console_output).toEqual(await replayCodeOutput(f.runId));
    expect(run!.console_output).not.toBeNull();
    await expect(receiveCodeOutput(proof, { seq: 2, entries: [], droppedLines: 0, droppedBytes: 0 })).rejects.toBeInstanceOf(
      RunnerLeaseLostError,
    );
    await drainDeletion();
    expect(await sql`SELECT id FROM code.runs WHERE id=${f.runId}::uuid`).toHaveLength(0);
  });
  test("direct Code deletion retries remote DB cleanup before dropping its mapping", async () => {
    const user = await person(),
      f = await fixture(user);
    await sql`UPDATE code.codes SET state='deleting' WHERE id=${f.id}`;
    await sql`INSERT INTO code.cleanup_jobs(code_id,kind) VALUES(${f.id},'code.delete')`;
    const row = (await codeDeletionOutbox.claim()).find((row) => row.code_id === f.id);
    expect(row).toBeDefined();
    if (!row) return;
    removeFails = true;
    try {
      await expect(processCodeCleanupJob(row)).rejects.toThrow("code_cleanup_failed");
      expect(await sql`SELECT code_id FROM code.databases WHERE code_id=${f.id}`).toHaveLength(1);
      expect(await findCode(f.id)).not.toBeNull();
    } finally {
      removeFails = false;
    }
    await processCodeCleanupJob(row);
    expect(removed).toContain(codeDatabaseNamespace(f.id));
    expect(await sql`SELECT code_id FROM code.databases WHERE code_id=${f.id}`).toHaveLength(0);
    expect(await findCode(f.id)).toBeNull();
  });

  test("missing owners pause without deletion; outages refuse admission; queued work is skipped", async () => {
    const user = await person(),
      f = await fixture(user);
    const registry = spyOn(cloud, "getApp").mockImplementation(async () => ({
      id: "mail",
      name: "Mail",
      icon: "ti ti-mail",
      description: "Fixture",
      routes: ["/mail"],
      baseUrl: "http://mail.test",
      invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
      access: { kind: "grants" },
    }));
    const title = spyOn(transport, "readCodeResourceOwnerTitle").mockResolvedValue(null);
    try {
      expect(await checkCodeOwnerBeforeRun((await findCode(f.id))!)).toBe(false);
      expect(await findCode(f.id)).toMatchObject({ state: "paused", pauseReason: "owner_not_found" });
      expect(await sql`SELECT id FROM code.runs WHERE code_id=${f.id} AND state='skipped' AND outcome='owner_not_found'`).toHaveLength(1);
      expect(await sql`SELECT id FROM code.cleanup_jobs WHERE code_id=${f.id}`).toHaveLength(0);
      title.mockRejectedValue(new Error("offline"));
      await expect(checkCodeOwnerBeforeRun((await findCode(f.id))!)).rejects.toThrow("owner reader unavailable");
      registry.mockResolvedValue(null);
      await expect(checkCodeOwnerBeforeRun((await findCode(f.id))!)).rejects.toThrow("owner reader unavailable");
      await sql`INSERT INTO core.known_apps(id,name,hidden_at) VALUES('mail','Mail',now())
        ON CONFLICT(id) DO UPDATE SET hidden_at=now()`;
      expect(await checkCodeOwnerBeforeRun((await findCode(f.id))!)).toBe(false);
      await sql`UPDATE core.known_apps SET hidden_at=NULL WHERE id='mail'`;
    } finally {
      title.mockRestore();
      registry.mockRestore();
    }
  });

  test("old reports preserve newer Code, and a living person cannot be reported as deleted", async () => {
    const user = await person(),
      f = await fixture(user),
      personal = await fixture(user, true);
    await sql.begin((tx) => resourceEnded(tx, f.ref));
    // Preserve PostgreSQL microseconds when comparing a creation after the report.
    await sql`UPDATE code.codes SET created_at=(SELECT created_at+interval '1 microsecond' FROM events.outbox
      WHERE kind='code_owner_deleted' ORDER BY seq DESC LIMIT 1) WHERE id=${f.id}`;
    await deliver();
    expect((await findCode(f.id))?.state).toBe("active");
    await sql`SELECT events.enqueue(gen_random_uuid(),'core','code_owner_deleted','fixture-person',
      ${JSON.stringify({ type: "core.user", id: user.id })}::text::jsonb)`;
    await deliver();
    expect((await findCode(personal.id))?.state).toBe("active");
  });

  test("remembered app owners retry while offline and pause after explicit removal", async () => {
    const user = await person(),
      f = await fixture(user);
    const code = (await findCode(f.id))!;
    const registry = spyOn(cloud, "getApp").mockResolvedValue(null);
    await sql`INSERT INTO core.known_apps(id,name) VALUES('example','Example') ON CONFLICT(id) DO UPDATE SET hidden_at=NULL`;
    try {
      const appCode = { ...code, owner: { kind: "app" as const, appId: "example" } };
      await expect(checkCodeOwnerBeforeRun(appCode)).rejects.toThrow("owner reader unavailable");
      expect((await findCode(f.id))?.state).toBe("active");
      await sql`UPDATE core.known_apps SET hidden_at=now() WHERE id='example'`;
      expect(await checkCodeOwnerBeforeRun(appCode)).toBe(false);
      expect((await findCode(f.id))?.pauseReason).toBe("owner_not_found");
    } finally {
      registry.mockRestore();
    }
  });

  test("person deletion deletes personal Code, while their activated resource Code and mandate keep running", async () => {
    const user = await person(),
      personal = await fixture(user, true),
      resource = await fixture(user);
    await sql`DELETE FROM auth.users WHERE id=${user.id}::uuid`;
    await deliver();
    await drainDeletion();
    expect(await findCode(personal.id)).toBeNull();
    expect(removed).toContain(codeDatabaseNamespace(personal.id));
    expect(removed).not.toContain(codeDatabaseNamespace(resource.id));
    expect(await findCode(resource.id)).toMatchObject({ state: "active", createdBy: null });
    expect(await sql`SELECT id FROM auth.mandates WHERE id=${resource.mandateId}::uuid AND state='active'`).toHaveLength(1);
    await expect(
      sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title)
      VALUES('c_orphan','person',${user.id}::uuid,'Orphan')`.execute(),
    ).rejects.toMatchObject({ errno: "23503" });
  });

  test("legacy cleanup schema retires remote-removal jobs and keeps account deletion retryable", async () => {
    const user = await person(),
      f = await fixture(user),
      g = await grant(f, user);
    await sql`ALTER TABLE code.cleanup_jobs ADD COLUMN grant_id UUID UNIQUE, ADD COLUMN target JSONB`;
    await sql`ALTER TABLE code.cleanup_jobs DROP CONSTRAINT cleanup_jobs_kind_check`;
    await sql`ALTER TABLE code.cleanup_jobs ADD CONSTRAINT cleanup_jobs_kind_check CHECK(kind IN ('code.access.rm','code.delete'))`;
    await sql`ALTER TABLE code.cleanup_jobs ADD CONSTRAINT a4_legacy_cleanup_binding CHECK((kind='code.access.rm')=(grant_id IS NOT NULL AND target IS NOT NULL))`;
    await sql`INSERT INTO code.cleanup_jobs(code_id,kind,grant_id,target) VALUES(${f.id},'code.access.rm',${g.grantId}::uuid,${JSON.stringify(g.target)}::text::jsonb)`;
    const [deletion] = await sql`INSERT INTO code.cleanup_jobs(code_id,kind) VALUES(${f.id},'code.delete') RETURNING id`;
    try {
      await migrateLifecycle();
      await migrateLifecycle();
      const remaining = await sql`SELECT id,kind FROM code.cleanup_jobs WHERE code_id=${f.id}`;
      expect([...remaining]).toEqual([{ id: deletion!.id, kind: "code.delete" }]);
      expect(await sql`SELECT id FROM auth.access WHERE id=${g.grantId}::uuid`).toHaveLength(1);
      expect(
        await sql`SELECT column_name FROM information_schema.columns WHERE table_schema='code' AND table_name='cleanup_jobs' AND column_name IN ('grant_id','target')`,
      ).toHaveLength(0);
      const rejected = async () => {
        await sql`INSERT INTO code.cleanup_jobs(code_id,kind) VALUES(${f.id},'code.access.rm')`;
      };
      await expect(rejected()).rejects.toThrow();
    } finally {
      await sql`DELETE FROM code.cleanup_jobs WHERE code_id=${f.id}`;
    }
  });

  test("owner title projection is account-bound, read-only and contains no reader contents", async () => {
    const user = await person(),
      f = await fixture(user),
      other = await fixture(user);
    const verify = spyOn(proofs, "verifyCodeOwnerRead").mockResolvedValue({
      ver: 1,
      iss: "https://cloud.example",
      aud: "app:mail",
      iat: 1,
      nbf: 1,
      exp: 31,
      token_use: "code_owner_read",
      principal: f.principal!,
    });
    const router = createCodeOwnerRoutes("mail", mailCapabilities);
    const read = (ref: { type: string; id: string }) =>
      router.request("/queries/code.owner.title", {
        method: "POST",
        headers: { authorization: "Bearer fixture", "content-type": "application/json" },
        body: JSON.stringify(ref),
      });
    try {
      expect(await (await read(f.ref)).json()).toEqual({ data: { title: expect.stringContaining("Lifecycle") } });
      await giveOldCodeAccountName(f.principal!);
      expect(await (await read(f.ref)).json()).toEqual({ data: { title: expect.stringContaining("Lifecycle") } });
      expect((await read(other.ref)).status).toBe(403);
      expect((await read({ type: "spaces.space", id: "123456" })).status).toBe(403);
      await sql`UPDATE mail.mailboxes SET deleted_at=now() WHERE id=${f.mailboxId}::uuid`;
      expect(await (await read(f.ref)).json()).toEqual({ data: { title: null } });
      verify.mockResolvedValue(null);
      expect((await read(f.ref)).status).toBe(403);
    } finally {
      verify.mockRestore();
    }
  });
  test("Code calls identify a deleted normalized target before the handler; ordinary refusals keep their meaning", async () => {
    const user = await person(),
      f = await fixture(user);
    let exists = false,
      calls = 0;
    const compiled = compileCapabilities("example", {
      protocolVersion: 3,
      types: { item: { title: "Item", description: "Fixture item.", reader: "read", access: { readable: () => [] } } },
      queries: {
        read: {
          title: "Read",
          description: "Read fixture.",
          openWorld: false,
          input: z.object({ id: z.string().describe("Resource ID.") }).strict(),
          data: z.object({}),
          codeResourceTitle: async (tx) => {
            const [mode] = await tx<{ read_only: string }[]>`SELECT current_setting('transaction_read_only') AS read_only`;
            expect(mode?.read_only).toBe("on");
            return exists ? "Item" : null;
          },
          run: () => ({ ok: true, data: { data: {} } }),
        },
      },
      actions: {
        change: {
          title: "Change",
          description: "Change fixture.",
          target: "item",
          openWorld: false,
          input: z.object({}).strict(),
          data: z.object({}),
          destructive: false,
          idempotency: "none",
          policy: { silent: "shared" },
          review: () => ({
            ok: true as const,
            data: {
              locale: "en",
              sentence: { action: "Change", running: "Changing", done: "Changed", confirm: "Change", decline: "Cancel" },
              slots: {},
              scope: "item:a",
            },
          }),
          run: () => {
            calls++;
            return { ok: false, error: { code: "FORBIDDEN", message: "Access removed", status: 403 } };
          },
        },
      },
    });
    const base = capabilityContext(user),
      actor = {
        kind: "service_account" as const,
        serviceAccount: {
          id: f.principal!,
          name: "Code",
          owner: { kind: "organization" as const },
          access: "own" as const,
          managedBy: { appId: "core", for: { type: "core.code", id: "code" } },
          status: "active" as const,
          appId: null,
          resourceType: null,
          resourceId: null,
          createdBy: user.id,
          createdAt: fixed.toISOString(),
        },
        delegatedUser: null,
        scopes: [],
        delegation: {
          kind: "invocation" as const,
          callingAppId: "core",
          credentialKind: "mandate" as const,
          invocationId: "c10-code-run",
          workloadType: "code.version",
        },
      };
    const invoke = () =>
      invokeCompiledCapability({
        compiled,
        kind: "action",
        localId: "change",
        input: {},
        target: { type: "example.item", id: "123456" },
        expectedSchemaHash: compiled.actions.get("change")!.manifest.schemaHash,
        context: {
          ...base,
          actor,
          user: null,
          accessSubject: { type: "service_account", serviceAccountId: f.principal! },
          authority: {
            actor,
            accessSubject: { type: "service_account", serviceAccountId: f.principal! },
            credentialKind: "invocation",
            scopes: [],
          },
        },
      });
    expect(await invoke()).toMatchObject({ ok: false, error: { code: "CODE_TARGET_DELETED", message: "Ziel gelöscht", status: 404 } });
    expect(calls).toBe(0);
    exists = true;
    expect(await invoke()).toMatchObject({ ok: false, error: { code: "FORBIDDEN", message: "Access removed" } });
    expect(calls).toBe(1);
    exists = false;
    const personalResult = await invokeCompiledCapability({
      compiled,
      kind: "action",
      localId: "change",
      input: {},
      target: { type: "example.item", id: "123456" },
      expectedSchemaHash: compiled.actions.get("change")!.manifest.schemaHash,
      context: { ...base, actor: { ...base.actor, delegation: actor.delegation } },
    });
    expect(personalResult).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(calls).toBe(2);
  });
});
