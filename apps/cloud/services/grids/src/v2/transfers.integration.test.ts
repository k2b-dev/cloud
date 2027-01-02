import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, spyOn } from "bun:test";
import * as scratchFs from "node:fs/promises";
import * as os from "node:os";
import { join, resolve } from "node:path";
import { bindProcessSync, getProcessSync, sql, unbindProcessSync } from "@k2b/cloud";
import { ServiceAccountSchema, type User } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { connectRsql } from "@k2b/cloud/services/rsql";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { asCore, bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import v2TransfersApi from "../api/v2-transfers";
import { gridsCapabilities } from "../capabilities";
import { GridsBase } from "../engine/base";
import { frozenClock } from "../engine/engine.test-fixture";
import type { BaseSchema } from "../engine/model";
import { applySchema } from "../engine/schema-change";
import { GridsDbError } from "../engine/store";
import { testUuid } from "../integration-test-utils";
import { startGridsTestSync } from "../sync-test-utils";
import { type BaseCaller, grantBaseAccess, revokeBaseAccess } from "./access";
import { testCaller, testIdentity } from "./access.test-fixture";
import { createBase, deleteBase, openBase } from "./bases";
import { clearTestObjects, configureTestObjects } from "./file-objects.test-fixture";
import { attemptObject, GRIDS_RSQL_BUDGETS, PlatformHost } from "./platform-store";
import { TRANSFER_CHUNK_BYTES, TRANSFER_MAX_RECOVERIES, TransferSchema } from "./transfer-contracts";
import { checkTransferFile } from "./transfer-file";
import { reconcileTransfers, runTransfer, startV2Transfers, stopV2Transfers, submitTransfer } from "./transfer-jobs";
import * as rebuild from "./transfer-rebuild";
import * as scratch from "./transfer-scratch";
import {
  cancelTransfer,
  createTransfer,
  downloadTransfer,
  finishTransferUpload,
  getTransfer,
  listTransfers,
  loadTransfer,
  publishImportedBase,
  retryTransfer,
  uploadTransferChunk,
} from "./transfers";

const transferTest = testFor("database", "valkey", "rsql", "nats");
const attachmentTest = testFor("s3", "database", "valkey", "rsql", "nats");
const router = new Hono().route("/api/grids/transfers", v2TransfersApi);
const actor = (user: User): BaseCaller => testIdentity({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } });
const person = (id: string, name: string): User => ({
  id,
  uid: `transfer-${id}`,
  provider: "local",
  profile: "user",
  roles: ["user"],
  givenname: name,
  sn: "Test",
  displayName: `${name} Test`,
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
const schema: BaseSchema = {
  version: 2,
  tables: [
    {
      name: "sale",
      label: "Sales",
      fields: [
        { name: "title", type: "text" },
        { name: "lines", type: "list", maxItems: 100, fields: [{ name: "amount", type: "money", currency: "EUR" }] },
        { name: "total", type: "sum", list: "lines", of: "amount", currency: "EUR" },
      ],
      rules: { search: ["title"] },
    },
  ],
};

describe("Grids v2 transfers", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  let stopSync: (() => Promise<void>) | undefined;
  const anna = person(testUuid(), "Anna");
  const ben = person(testUuid(), "Ben");
  const caller = actor(anna);
  const created: string[] = [];
  const previousAppDir = process.env.APP_DIR;
  let scratchDir: string | undefined;
  let restoreTemp: (() => void) | undefined;

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql || !testInfra.valkey || !testInfra.nats) return;
    database = await useMigratedDatabase("grids_v2_transfers");
    scratchDir = await scratchFs.mkdtemp(join(os.tmpdir(), "transfer-suite-"));
    const temp = spyOn(os, "tmpdir").mockReturnValue(scratchDir);
    restoreTemp = () => temp.mockRestore();
    process.env.APP_DIR = resolve(import.meta.dir, "../..");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    await configureTestObjects();
    createAppEventTestHarness("grids", gridsCapabilities);
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    stopSync = await startGridsTestSync();
    for (const user of [anna, ben])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,display_name) VALUES(${user.id}::uuid,${user.uid},'local','user',${user.displayName})`;
  }, 120_000);
  afterEach(async () => {
    await stopV2Transfers();
    if (!database) return;
    await sql`DELETE FROM grids.transfer_chunks`;
    await sql`UPDATE grids.transfers SET status='expired',reserved_bytes=0,dispatched_at=NULL`;
  });
  afterAll(async () => {
    await stopV2Transfers();
    restoreTemp?.();
    if (scratchDir) await scratchFs.rm(scratchDir, { recursive: true, force: true });
    if (database) for (const id of created) await deleteBase(id, caller).catch(() => undefined);
    await stopSync?.();
    if (database) await clearTestObjects(created);
    clearProcessApplicationId();
    if (previousAppDir === undefined) delete process.env.APP_DIR;
    else process.env.APP_DIR = previousAppDir;
    await database?.drop();
  });

  const fixture = async () => {
    const made = await createBase({ name: "Transfer fixture" }, caller);
    if (!made.ok) throw new Error(made.error.message);
    created.push(made.data.id);
    const opened = await openBase(made.data.id, caller, "write");
    if (!opened.ok) throw new Error(opened.error.message);
    const base = new GridsBase(opened.data.store, opened.data.schema, frozenClock());
    await applySchema(base, { id: `account:${anna.id}` }, schema, { expectVersion: 1, backupName: "fixture" });
    await base.insert({ id: `account:${anna.id}` }, "sale", { title: "A sound base", lines: [{ amount: 1250 }, { amount: 300 }] });
    return { id: made.data.id, base };
  };
  const context = (heartbeat: () => Promise<void> = async () => {}) => ({ signal: new AbortController().signal, heartbeat });
  const beginImport = async (file: Uint8Array) => {
    const made = await createTransfer(
      { kind: "import", key: testUuid(), name: "Imported", fileName: "fixture.sqlite", bytes: file.byteLength },
      caller,
    );
    if (!made.ok) throw new Error(made.error.message);
    for (let offset = 0, part = 0; offset < file.byteLength; offset += TRANSFER_CHUNK_BYTES, part++) {
      const upload = await uploadTransferChunk(made.data.id, part, file.subarray(offset, offset + TRANSFER_CHUNK_BYTES), caller);
      if (!upload.ok) throw new Error(upload.error.message);
    }
    const finished = await finishTransferUpload(made.data.id, caller);
    if (!finished.ok) throw new Error(finished.error.message);
    return finished.data;
  };

  transferTest("create and list transfers use the access subject as owner for users and service actors", async () => {
    const accountId = testUuid();
    await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES(${accountId}::uuid,'Transfer owner fixture','standalone')`;
    const account = ServiceAccountSchema.parse({
      id: accountId,
      name: "Transfer owner fixture",
      owner: { kind: "organization" },
      access: "own",
      managedBy: null,
      status: "active",
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-12-03T12:00:00Z",
    });
    const machine: BaseCaller = testCaller({
      actor: { kind: "service_account", serviceAccount: account, delegatedUser: null, scopes: ["grids:write"] },
      accessSubject: { type: "service_account", serviceAccountId: accountId },
    });
    try {
      for (const owner of [caller, machine]) {
        const made = await createTransfer({ kind: "import", key: testUuid(), name: "Owner", fileName: "base.sqlite", bytes: 1 }, owner);
        if (!made.ok) throw new Error(made.error.message);
        expect((await loadTransfer(made.data.id))?.owner).toBe(owner === caller ? `account:${anna.id}` : `service_account:${accountId}`);
        const listed = await listTransfers(owner);
        expect(listed.ok && listed.data.some((transfer) => transfer.id === made.data.id)).toBe(true);
        expect((await getTransfer(made.data.id, owner)).ok).toBe(true);
        expect(await getTransfer(made.data.id, actor(ben))).toMatchObject({ ok: false, error: { status: 404 } });
      }
    } finally {
      await sql`DELETE FROM grids.transfers WHERE owner=${`service_account:${accountId}`}`;
      await sql`DELETE FROM auth.service_accounts WHERE id=${accountId}::uuid`;
    }
  });

  transferTest("publication uses SQL expiry even when the caller snapshot still has time left", async () => {
    const id = testUuid();
    const target = testUuid();
    const token = testUuid();
    const candidate = `${target}:g0.${id}`;
    const host = new PlatformHost(async () => 1_048_576);
    await GridsBase.create(host, candidate, { version: 1, tables: [] }, frozenClock());
    await sql`INSERT INTO grids.transfers
      (id, owner, subject, actor_id, actor_user_id, request_key, kind, target_base_id, name, file_name,
       max_bytes, reserved_bytes, status, candidate, run_token, expires_at)
      VALUES (${id}::uuid, ${"account:" + anna.id}, ${JSON.stringify(caller.accessSubject)}::text::jsonb,
        ${"account:" + anna.id}, ${anna.id}::uuid, ${testUuid()}::uuid, 'import', ${target}::uuid, 'Expired', 'fixture.sqlite',
        1048576, 1048576, 'running', ${candidate}, ${token}::uuid, now() + interval '1 hour')`;
    const row = (await loadTransfer(id))!;
    const [{ n: before }] = await sql`SELECT count(*)::int AS n FROM auth.access WHERE user_id = ${anna.id}::uuid`;
    try {
      await sql`UPDATE grids.transfers SET expires_at = now() - interval '1 second' WHERE id = ${id}::uuid`;
      // A slow application clock must not admit a transfer already expired in Postgres.
      setSystemTime(new Date("2020-01-01T00:00:00Z"));
      await expect(publishImportedBase(row, token)).rejects.toThrow("transfer_stopped");
      setSystemTime();
      expect(await sql`SELECT id FROM grids.bases WHERE id = ${target}::uuid`).toHaveLength(0);
      expect(await sql`SELECT base_id FROM grids.base_access WHERE base_id = ${target}::uuid`).toHaveLength(0);
      expect((await sql`SELECT count(*)::int AS n FROM auth.access WHERE user_id = ${anna.id}::uuid`)[0]!.n).toBe(before);
      expect((await loadTransfer(id))!.status).toBe("running");
      await sql`UPDATE grids.transfers SET expires_at = now() + interval '1 hour' WHERE id = ${id}::uuid`;
      await publishImportedBase(row, token);
      expect((await loadTransfer(id))!.status).toBe("ready");
      expect((await sql`SELECT object FROM grids.bases WHERE id = ${target}::uuid`)[0]!.object).toBe(candidate);
      expect((await openBase(target, caller, "admin")).ok).toBe(true);
    } finally {
      setSystemTime();
      await deleteBase(target, caller);
      await host.remove(candidate, { backup: false });
      await sql`DELETE FROM grids.transfers WHERE id = ${id}::uuid`;
    }
  });

  transferTest("an import that an account without this right stands behind never becomes a base", async () => {
    const own = await asCore(() => serviceAccounts.createOwnOfPerson({ name: "Import script", userId: anna.id }));
    if (!own.ok) throw new Error(own.error.message);
    const id = testUuid();
    const target = testUuid();
    const token = testUuid();
    const candidate = `${target}:g0.${id}`;
    const host = new PlatformHost(async () => 1_048_576);
    await GridsBase.create(host, candidate, { version: 1, tables: [] }, frozenClock());
    await sql`INSERT INTO grids.transfers
      (id, owner, subject, actor_id, request_key, kind, target_base_id, name, file_name,
       max_bytes, reserved_bytes, status, candidate, run_token, expires_at)
      VALUES (${id}::uuid, ${`service_account:${own.data.id}`}, ${JSON.stringify({ type: "service_account", serviceAccountId: own.data.id })}::text::jsonb,
        ${`service_account:${own.data.id}`}, ${testUuid()}::uuid, 'import', ${target}::uuid, 'Not theirs', 'fixture.sqlite',
        1048576, 1048576, 'running', ${candidate}, ${token}::uuid, now() + interval '1 hour')`;
    try {
      await expect(publishImportedBase((await loadTransfer(id))!, token)).rejects.toThrow("import_authority_revoked");
      expect(await sql`SELECT id FROM grids.bases WHERE id = ${target}::uuid`).toHaveLength(0);
      const account: BaseCaller = testCaller({
        actor: {
          kind: "service_account",
          serviceAccount: own.data,
          delegatedUser: null,
          scopes: [],
          unscoped: true,
          credentialId: testUuid(),
        },
        accessSubject: { type: "service_account", serviceAccountId: own.data.id },
      });
      expect(await getTransfer(id, account)).toMatchObject({ ok: false, error: { status: 404 } });
      expect(await listTransfers(account)).toEqual({ ok: true, data: [] });
    } finally {
      await host.remove(candidate, { backup: false });
      await sql`DELETE FROM grids.transfers WHERE id = ${id}::uuid`;
    }
  });

  transferTest("a person finishes in the browser an import that their program began, after the program is gone", async () => {
    const source = await fixture();
    const file = await source.base.store.exportFile();
    const script = await asCore(() => serviceAccounts.createUserDelegated({ name: "Night import", delegatedUserId: ben.id }));
    if (!script.ok) throw new Error(script.error.message);
    const program: BaseCaller = testCaller({
      actor: {
        kind: "service_account",
        serviceAccount: script.data,
        delegatedUser: ben,
        scopes: [],
        unscoped: true,
        credentialId: testUuid(),
      },
      accessSubject: { type: "user", userId: ben.id, delegatedByServiceAccountId: script.data.id },
    });
    const made = await createTransfer(
      { kind: "import", key: testUuid(), name: "Begun", fileName: "base.sqlite", bytes: file.byteLength },
      program,
    );
    if (!made.ok) throw new Error(made.error.message);
    await asCore(() => serviceAccounts.setStatus({ id: script.data.id, status: "disabled" }));
    for (let offset = 0, part = 0; offset < file.byteLength; offset += TRANSFER_CHUNK_BYTES, part++)
      expect((await uploadTransferChunk(made.data.id, part, file.subarray(offset, offset + TRANSFER_CHUNK_BYTES), actor(ben))).ok).toBe(
        true,
      );
    expect((await finishTransferUpload(made.data.id, actor(ben))).ok).toBe(true);
    await runTransfer(made.data.id, 1, context());
    const ready = await getTransfer(made.data.id, actor(ben));
    if (!ready.ok || !ready.data.baseId) throw new Error("The import did not become a base");
    expect((await loadTransfer(made.data.id))!.actor_id).toBe(`service_account:${script.data.id}`);
    expect((await openBase(ready.data.baseId, actor(ben), "admin")).ok).toBe(true);
    expect((await deleteBase(ready.data.baseId, actor(ben))).ok).toBe(true);
  });

  attachmentTest(
    "exports and imports a real rsql snapshot once, with sums, history and search intact",
    async () => {
      const source = await fixture();
      const attachment = new Uint8Array([1, 2, 3]);
      const sha256 = new Bun.CryptoHasher("sha256").update(attachment).digest("hex");
      const fileActor = { id: `account:${anna.id}` };
      await source.base.stageFile(fileActor, { sha256, bytes: attachment, maxBytes: attachment.byteLength });
      await source.base.publishFile(fileActor, {
        uploadId: (await source.base.readFileUpload(sha256))!.uploadId,
        sha256,
        type: "application/pdf",
        size: attachment.byteLength,
        chunks: 1,
      });
      // A real snapshot from an existing base still carries its original append-only audit guard.
      await source.base.store.transaction([
        { sql: "DROP TRIGGER grids_audit_no_update" },
        {
          sql: "CREATE TRIGGER grids_audit_no_update BEFORE UPDATE ON grids_audit BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END",
        },
        { sql: "DROP TRIGGER grids_audit_event_insert" },
        { sql: "DROP TRIGGER grids_audit_event_update" },
        { sql: "DROP TRIGGER grids_audit_event_delete" },
        { sql: "DROP TABLE grids_audit_erasures" },
      ]);
      const key = testUuid();
      const [first, duplicate] = await Promise.all([
        createTransfer({ kind: "export", key, baseId: source.id }, caller),
        createTransfer({ kind: "export", key, baseId: source.id }, caller),
      ]);
      if (!first.ok || !duplicate.ok) throw new Error("No export");
      expect((await loadTransfer(first.data.id))?.subject).toEqual(caller.accessSubject);
      expect(duplicate.data.id).toBe(first.data.id);
      expect(first.data.fileName).toBe(`transfer-fixture-${first.data.createdAt.slice(0, 10)}.sqlite`);
      expect(duplicate.data.fileName).toBe(first.data.fileName);
      await runTransfer(first.data.id, 1, context());
      await runTransfer(first.data.id, 1, context());
      const download = await downloadTransfer(first.data.id, caller, new AbortController().signal);
      if (!download.ok) throw new Error(download.error.message);
      expect(download.data.fileName).toBe(first.data.fileName);
      const bytes = new Uint8Array(await new Response(download.data.body).arrayBuffer());
      expect(bytes.byteLength).toBe(download.data.bytes);
      expect(() => checkTransferFile(bytes)).not.toThrow();
      const imported = await beginImport(bytes);
      await runTransfer(imported.id, 1, context());
      const result = await getTransfer(imported.id, caller);
      if (!result.ok || !result.data.baseId) throw new Error(JSON.stringify(result));
      expect(result.data.status).toBe("ready");
      expect(result.data.checks).toContainEqual({ code: "readable", state: "done", tables: 1, records: 1 });
      expect(result.data.checks).toContainEqual({ code: "search", state: "done", done: 1, total: 1 });
      expect(TransferSchema.safeParse(result.data).success).toBe(true);
      const [input] = await sql<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM grids.transfer_chunks WHERE transfer_id=${imported.id}::uuid AND side='input'`;
      expect(input?.n).toBe(0);
      expect(Number((await loadTransfer(imported.id))?.reserved_bytes)).toBe(0);
      created.push(result.data.baseId);
      const opened = await openBase(result.data.baseId, caller, "read");
      if (!opened.ok) throw new Error(opened.error.message);
      expect((await opened.data.get("sale", 1))?.total).toBe(1550);
      expect(await opened.data.store.query("SELECT size FROM grids_files WHERE sha256 = ?", [sha256])).toEqual([{ size: 3 }]);
      expect(await opened.data.store.query("SELECT name FROM sqlite_schema WHERE name='grids_file_chunks'")).toEqual([]);
      expect(await opened.data.readFileChunk(sha256, 0)).toEqual(attachment);
      const oldId = (await source.base.readFile(sha256))!.objectId;
      expect(oldId).toBeString();
      expect((await opened.data.readFile(sha256))!.objectId).not.toBe(oldId);
      expect(await opened.data.store.query("SELECT count(*) AS n FROM grids_audit")).toEqual([{ n: 1 }]);
      expect(await opened.data.store.query("SELECT count(*) AS n FROM sale_search WHERE sale_search MATCH ?", ["sound"])).toEqual([
        { n: 1 },
      ]);
      await runTransfer(imported.id, 1, context());
      const [count] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM grids.bases WHERE id=${result.data.baseId}::uuid`;
      expect(count?.n).toBe(1);
      await sql`DELETE FROM grids.transfer_chunks WHERE transfer_id=${first.data.id}::uuid`;
      const lost = await downloadTransfer(first.data.id, caller, new AbortController().signal);
      if (!lost.ok) throw new Error(lost.error.message);
      await expect(new Response(lost.data.body).arrayBuffer()).rejects.toThrow("transfer_artifact_missing");
      expect((await loadTransfer(first.data.id))?.status).toBe("failed");
      expect((await retryTransfer(first.data.id, caller)).ok).toBe(true);
      await runTransfer(first.data.id, 2, context());
      expect((await loadTransfer(first.data.id))?.status).toBe("ready");
    },
    60_000,
  );

  transferTest("readable counts empty user tables but excludes trash and audit rows from the record count", async () => {
    const source = await fixture();
    const author = { id: `account:${anna.id}` };
    await applySchema(
      source.base,
      author,
      {
        ...source.base.schema,
        tables: [...source.base.schema.tables, { name: "empty", label: "Empty", fields: [], rules: {} }],
      },
      { expectVersion: source.base.schema.version, backupName: "empty_table" },
    );
    const removed = await source.base.insert(author, "sale", { title: "Removed", lines: [] });
    await source.base.delete(author, "sale", removed, { expectRevision: 0 });
    const imported = await beginImport(await source.base.store.exportFile());
    await runTransfer(imported.id, 1, context());
    const result = await getTransfer(imported.id, caller);
    if (!result.ok || !result.data.baseId) throw new Error(JSON.stringify(result));
    created.push(result.data.baseId);
    expect(result.data.status).toBe("ready");
    expect(result.data.checks).toContainEqual({ code: "readable", state: "done", tables: 2, records: 1 });
    expect(result.data.checks).toContainEqual({ code: "search", state: "done", done: 1, total: 1 });
    expect(TransferSchema.safeParse(result.data).success).toBe(true);
  });

  transferTest("an empty base reports zero checked tables and records", async () => {
    const made = await createBase({ name: "Empty import source" }, caller);
    if (!made.ok) throw new Error(made.error.message);
    created.push(made.data.id);
    const source = await openBase(made.data.id, caller, "read");
    if (!source.ok) throw new Error(source.error.message);
    const imported = await beginImport(await source.data.store.exportFile());
    await runTransfer(imported.id, 1, context());
    const result = await getTransfer(imported.id, caller);
    if (!result.ok || !result.data.baseId) throw new Error(JSON.stringify(result));
    created.push(result.data.baseId);
    expect(result.data.checks).toContainEqual({ code: "readable", state: "done", tables: 0, records: 0 });
    expect(result.data.checks).toContainEqual({ code: "search", state: "done", done: 0, total: 0 });
  });

  transferTest("an interrupted upload resumes only at the next part and retries identical bytes safely", async () => {
    const source = await fixture();
    const snapshot = await source.base.store.exportFile();
    const file = new Uint8Array(TRANSFER_CHUNK_BYTES + snapshot.byteLength);
    file.set(snapshot);
    const made = await createTransfer(
      { kind: "import", key: testUuid(), name: "Resumed", fileName: "resume.sqlite", bytes: file.byteLength },
      caller,
    );
    if (!made.ok) throw new Error("No transfer");
    const split = TRANSFER_CHUNK_BYTES;
    const half = file.subarray(0, split);
    expect((await uploadTransferChunk(made.data.id, 1, half, caller)).ok).toBe(false);
    const first = await uploadTransferChunk(made.data.id, 0, half, caller);
    const repeat = await uploadTransferChunk(made.data.id, 0, half, caller);
    expect(first.ok && first.data.nextPart).toBe(1);
    expect(repeat.ok && repeat.data.bytes).toBe(split);
    expect((await uploadTransferChunk(made.data.id, 0, new Uint8Array(half.length), caller)).ok).toBe(false);
    expect((await finishTransferUpload(made.data.id, caller)).ok).toBe(false);
    expect((await uploadTransferChunk(made.data.id, 1, file.subarray(split), actor(ben))).ok).toBe(false);
    expect((await uploadTransferChunk(made.data.id, 1, file.subarray(split), caller)).ok).toBe(true);
    expect((await finishTransferUpload(made.data.id, caller)).ok).toBe(true);
    expect((await finishTransferUpload(made.data.id, caller)).ok).toBe(true);
    expect((await cancelTransfer(made.data.id, caller)).ok).toBe(true);
    await runTransfer(made.data.id, 1, context());
    expect((await loadTransfer(made.data.id))?.status).toBe("cancelled");
  });

  transferTest("a delegated transfer belongs to the access subject and audits its actor", async () => {
    const source = await fixture();
    const accountId = testUuid();
    await sql`INSERT INTO auth.service_accounts(id,name,kind,delegated_user_id)
      VALUES(${accountId}::uuid,'Delegated transfer fixture','user_delegated',${ben.id}::uuid)`;
    const account = ServiceAccountSchema.parse({
      id: accountId,
      name: "Delegated transfer fixture",
      owner: { kind: "person", userId: ben.id },
      access: "owner",
      managedBy: null,
      status: "active",
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-12-03T12:00:00Z",
    });
    const delegated: BaseCaller = testCaller({
      actor: { kind: "service_account", serviceAccount: account, delegatedUser: ben, scopes: ["grids:write"] },
      accessSubject: actor(ben).accessSubject,
    });
    const imported = await createTransfer(
      {
        kind: "import",
        key: testUuid(),
        name: "Delegated",
        fileName: "base.sqlite",
        bytes: (await source.base.store.exportFile()).byteLength,
      },
      delegated,
    );
    if (!imported.ok) throw new Error(imported.error.message);
    const row = await loadTransfer(imported.data.id);
    expect(row?.owner).toBe(`account:${ben.id}`);
    expect(row?.actor_id).toBe(`service_account:${accountId}`);
    expect(row?.actor_user_id).toBe(ben.id);
    expect((await getTransfer(imported.data.id, caller)).ok).toBe(false);
    expect((await getTransfer(imported.data.id, actor(ben))).ok).toBe(true);
    const file = await source.base.store.exportFile();
    for (let offset = 0, part = 0; offset < file.byteLength; offset += TRANSFER_CHUNK_BYTES, part++)
      expect((await uploadTransferChunk(imported.data.id, part, file.subarray(offset, offset + TRANSFER_CHUNK_BYTES), delegated)).ok).toBe(
        true,
      );
    expect((await finishTransferUpload(imported.data.id, delegated)).ok).toBe(true);
    await runTransfer(imported.data.id, 1, context());
    const ready = await getTransfer(imported.data.id, actor(ben));
    if (!ready.ok || !ready.data.baseId) throw new Error("Delegated import did not publish");
    expect((await openBase(ready.data.baseId, caller, "read")).ok).toBe(false);
    expect((await openBase(ready.data.baseId, actor(ben), "write")).ok).toBe(true);
    const [audit] = await sql<{ actor_uid: string; actor_user_id: string }[]>`SELECT actor_uid,actor_user_id FROM audit.events
      WHERE action='grids.base.import' AND target_id=${ready.data.baseId}`;
    expect(audit?.actor_uid).toBe(`service_account:${accountId}`);
    expect(audit?.actor_user_id).toBe(ben.id);
    expect((await deleteBase(ready.data.baseId, actor(ben))).ok).toBe(true);
    await sql`DELETE FROM auth.service_accounts WHERE id=${accountId}::uuid`;
  });

  transferTest("expired files are cleaned atomically with a frozen cutoff, while a promoted base stays readable", async () => {
    const source = await fixture();
    const exported = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller);
    if (!exported.ok) throw new Error(exported.error.message);
    await runTransfer(exported.data.id, 1, context());
    expect((await loadTransfer(exported.data.id))?.output_chunks).toBeGreaterThan(0);
    const imported = await beginImport(await source.base.store.exportFile());
    await runTransfer(imported.id, 1, context());
    const ready = await getTransfer(imported.id, caller);
    if (!ready.ok || !ready.data.baseId) throw new Error("Import did not publish");
    created.push(ready.data.baseId);
    const expires = new Date("2020-06-01T10:00:00.000Z");
    await sql`UPDATE grids.transfers SET expires_at=${expires} WHERE id IN (${imported.id}::uuid,${exported.data.id}::uuid)`;
    await reconcileTransfers(new AbortController().signal, new Date("2020-06-01T10:00:00.001Z"));
    const expired = await getTransfer(imported.id, caller);
    expect(expired.ok && expired.data.status).toBe("expired");
    expect(expired.ok && expired.data.baseId).toBe(ready.data.baseId);
    const [chunks] = await sql<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM grids.transfer_chunks WHERE transfer_id IN (${imported.id}::uuid,${exported.data.id}::uuid)`;
    expect(chunks?.n).toBe(0);
    expect((await loadTransfer(exported.data.id))?.status).toBe("expired");
    expect(Number((await loadTransfer(exported.data.id))?.reserved_bytes)).toBe(0);
    expect((await retryTransfer(imported.id, caller)).ok).toBe(false);
    expect((await openBase(ready.data.baseId, caller, "read")).ok).toBe(true);
  });

  for (const change of ["published", "extended"] as const)
    transferTest(`expiry recovery preserves an import ${change} after its candidate read`, async () => {
      const source = await fixture();
      const imported = await beginImport(await source.base.store.exportFile());
      const cutoff = new Date("2020-06-01T10:00:00.000Z");
      await sql`UPDATE grids.transfers SET status='running',expires_at=${cutoff} WHERE id=${imported.id}::uuid`;
      let recovery: Promise<void> | undefined;
      try {
        await sql.begin(async (tx) => {
          const [lock] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid FROM grids.transfers
            WHERE id=${imported.id}::uuid FOR UPDATE`;
          if (!lock) throw new Error("Missing expiry race fixture");
          recovery = reconcileTransfers(new AbortController().signal, cutoff);
          // Wait for the real expiry UPDATE to reach our lock, then commit the concurrent state change.
          let blocked = false;
          for (let turn = 0; turn < 150; turn++) {
            const [waiting] = await sql<{ blocked: boolean }[]>`SELECT EXISTS(
              SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query LIKE '%UPDATE grids.transfers%'
            ) AS blocked`;
            if (waiting?.blocked) {
              blocked = true;
              break;
            }
            await Bun.sleep(20);
          }
          expect(blocked).toBe(true);
          if (change === "published") await tx`UPDATE grids.transfers SET status='ready',stage='done' WHERE id=${imported.id}::uuid`;
          else await tx`UPDATE grids.transfers SET expires_at=${new Date("2100-06-01T10:00:00.000Z")} WHERE id=${imported.id}::uuid`;
        });
      } finally {
        await recovery;
      }
      const row = await loadTransfer(imported.id);
      expect(row?.status).toBe(change === "published" ? "ready" : "running");
      expect(row?.error).toBeNull();
      const [chunks] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM grids.transfer_chunks
        WHERE transfer_id=${imported.id}::uuid`;
      expect(chunks?.n).toBeGreaterThan(0);
    });

  transferTest(
    "a stale claim recovers into uniform export chunks, and revocation also stops an open download",
    async () => {
      const source = await fixture();
      for (let n = 0; n < 16; n++)
        await source.base.insert({ id: `account:${anna.id}` }, "sale", { title: `Large row ${n} ${"word ".repeat(12_000)}`, lines: [] });
      const grant = await grantBaseAccess({ baseId: source.id, principal: { type: "user", userId: ben.id }, permission: "read", caller });
      if (!grant.ok) throw new Error(grant.error.message);
      const made = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, actor(ben));
      if (!made.ok) throw new Error(made.error.message);
      await sql`UPDATE grids.transfers SET status='running',run_token=${testUuid()}::uuid,updated_at='2000-01-01T00:00:00Z' WHERE id=${made.data.id}::uuid`;
      await runTransfer(made.data.id, 1, context());
      const row = await loadTransfer(made.data.id);
      expect(row?.status).toBe("ready");
      expect(row?.output_chunks).toBe(Math.ceil(Number(row?.bytes) / TRANSFER_CHUNK_BYTES));
      expect(row?.output_chunks).toBeGreaterThan(1);
      const download = await downloadTransfer(made.data.id, actor(ben), new AbortController().signal);
      if (!download.ok) throw new Error(download.error.message);
      const reader = download.data.body.getReader();
      try {
        expect((await reader.read()).value?.byteLength).toBe(TRANSFER_CHUNK_BYTES);
        await revokeBaseAccess({ baseId: source.id, accessId: grant.data.id, caller });
        // Every demand-driven pull checks current grants.
        await expect(async () => {
          while (!(await reader.read()).done) {}
        }).toThrow("transfer_artifact_missing");
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    },
    60_000,
  );

  transferTest("metadata views are rejected before their SQL is read and oversized chunks never change progress", async () => {
    const source = await fixture();
    const file = await source.base.store.exportFile();
    const changed = Database.deserialize(file);
    try {
      changed.run("ALTER TABLE grids_meta RENAME TO original_meta");
      changed.run("CREATE VIEW grids_meta AS SELECT * FROM original_meta");
      expect(() => checkTransferFile(new Uint8Array(changed.serialize()))).toThrow("ordinary table");
    } finally {
      changed.close();
    }
    const made = await createTransfer(
      { kind: "import", key: testUuid(), name: "Bounded", fileName: "bounded.sqlite", bytes: file.byteLength },
      caller,
    );
    if (!made.ok) throw new Error(made.error.message);
    expect((await uploadTransferChunk(made.data.id, 0, new Uint8Array(TRANSFER_CHUNK_BYTES + 1), caller)).ok).toBe(false);
    expect((await uploadTransferChunk(made.data.id, 0, file.subarray(0, 1), caller)).ok).toBe(false);
    expect(Number((await loadTransfer(made.data.id))?.bytes)).toBe(0);
    await cancelTransfer(made.data.id, caller);
  });

  transferTest("a broken sum and foreign executable trigger leave visible failures and publish no base", async () => {
    const source = await fixture();
    const file = await source.base.store.exportFile();
    for (const kind of ["sum", "trigger"] as const) {
      const tampered = Database.deserialize(file);
      let bytes: Uint8Array;
      try {
        if (kind === "trigger") tampered.run("CREATE TRIGGER foreign_trigger AFTER INSERT ON sale BEGIN SELECT 1; END");
        else {
          for (const { name } of tampered.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type='trigger'").all())
            tampered.run(`DROP TRIGGER "${name.replaceAll('"', '""')}"`);
          tampered.run("UPDATE sale SET total=999");
        }
        bytes = new Uint8Array(tampered.serialize());
      } finally {
        tampered.close();
      }
      const imported = await beginImport(bytes);
      await runTransfer(imported.id, 1, context());
      const row = await loadTransfer(imported.id);
      expect(row?.status).toBe("failed");
      expect(row?.error).toBe(kind === "trigger" ? "foreign_triggers" : "sum_mismatch");
      if (kind === "sum") {
        expect(row?.checks).toContainEqual({ code: "readable", state: "done", tables: 1, records: 1 });
        expect(row?.checks).toContainEqual({ code: "sum-mismatch", state: "failed", record: "sale/1", field: "total", list: "lines" });
      }
      const [exists] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM grids.bases WHERE id=${row!.target_base_id}::uuid`;
      expect(exists?.n).toBe(0);
    }
  });

  transferTest(
    "search progress uses existing ranges and a bounded Postgres checkpoint budget, never per-row updates",
    async () => {
      const source = await fixture();
      const file = Database.deserialize(await source.base.store.exportFile());
      let bytes: Uint8Array;
      try {
        for (const { name } of file.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type='trigger'").all())
          file.run(`DROP TRIGGER "${name.replaceAll('"', '""')}"`);
        file.run(`WITH RECURSIVE n(i) AS (VALUES(2) UNION ALL SELECT i+1 FROM n WHERE i<2001)
        INSERT INTO sale(id,created_at,created_by,updated_at,updated_by,title,lines,total)
        SELECT i,'2026-12-03T12:00:00Z','account:fixture','2026-12-03T12:00:00Z','account:fixture','Indexed record','[]',0 FROM n`);
        bytes = new Uint8Array(file.serialize());
      } finally {
        file.close();
      }
      expect(bytes.byteLength).toBeLessThan(TRANSFER_CHUNK_BYTES);
      const imported = await beginImport(bytes);
      let now = 0;
      const clock = spyOn(performance, "now").mockImplementation(() => now);
      const open = PlatformHost.prototype.open;
      const observe = spyOn(PlatformHost.prototype, "open").mockImplementation(async function (this: PlatformHost, name, signal) {
        const store = await open.call(this, name, signal);
        const transaction = store.transaction.bind(store);
        store.transaction = async (statements) => {
          if (statements.some((s) => s.sql.startsWith('INSERT INTO "sale_search"(rowid, body) SELECT'))) now += 1500;
          return transaction(statements);
        };
        return store;
      });
      const seen: unknown[] = [];
      const meter = await meterSql();
      try {
        const statements = await meter.during(() =>
          runTransfer(
            imported.id,
            1,
            context(async () => {
              const row = await loadTransfer(imported.id);
              const search = row?.checks.find((check) => check.code === "search");
              if (search) seen.push(search);
            }),
          ),
        );
        // Four fixed checkpoints (validation, chunk, install, publication), plus two percentage updates.
        expect(statements.filter((s) => s.startsWith("UPDATE grids.transfers SET updated_at=now(),stage=coalesce"))).toHaveLength(6);
        // Full path: 36 worker/publication statements plus six observer reads from this heartbeat fixture.
        expect(statements).toHaveLength(42);
        expect(seen).toEqual([
          { code: "search", state: "running", done: 0, total: 2001 },
          { code: "search", state: "running", done: 1000, total: 2001 },
          { code: "search", state: "running", done: 2000, total: 2001 },
          { code: "search", state: "done", done: 2001, total: 2001 },
        ]);
        const result = await getTransfer(imported.id, caller);
        if (!result.ok || !result.data.baseId) throw new Error(JSON.stringify(result));
        created.push(result.data.baseId);
        expect(result.data.status).toBe("ready");
        expect(result.data.checks).toContainEqual({ code: "readable", state: "done", tables: 1, records: 2001 });
      } finally {
        observe.mockRestore();
        clock.mockRestore();
        await meter.close();
      }
    },
    30_000,
  );

  transferTest("incomplete chunks and unknown internal failures expose only stable transfer error codes", async () => {
    const source = await fixture();
    const bytes = await source.base.store.exportFile();
    const incomplete = await beginImport(bytes);
    await sql`DELETE FROM grids.transfer_chunks WHERE transfer_id=${incomplete.id}::uuid`;
    await runTransfer(incomplete.id, 1, context());
    expect(await getTransfer(incomplete.id, caller)).toMatchObject({ ok: true, data: { status: "failed", error: "upload_incomplete" } });
    const unknown = await beginImport(bytes);
    const failRebuild = spyOn(rebuild, "rebuildTransferFile").mockRejectedValue(new GridsDbError("private diagnostic", "storage_private"));
    const warning = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await runTransfer(unknown.id, 1, context());
      const result = await getTransfer(unknown.id, caller);
      expect(result).toMatchObject({ ok: true, data: { status: "failed", error: "transfer_failed" } });
      expect(JSON.stringify(result)).not.toContain("private");
      expect(warning).toHaveBeenCalledWith("[grids:v2-transfers]", "Transfer failed; its visible result offers retry", {
        id: unknown.id,
        code: "transfer_failed",
        cause: "storage_private",
        error: "private diagnostic",
      });
      await sql`UPDATE grids.transfers SET error='Incomplete upload.' WHERE id=${unknown.id}::uuid`;
      expect(await getTransfer(unknown.id, caller)).toMatchObject({ ok: true, data: { error: "transfer_failed" } });
      await sql`UPDATE grids.transfers SET error='source_deleted' WHERE id=${unknown.id}::uuid`;
      expect(await getTransfer(unknown.id, caller)).toMatchObject({ ok: true, data: { error: "source_deleted" } });
    } finally {
      warning.mockRestore();
      failRebuild.mockRestore();
    }
  });

  transferTest("an interrupted search range stays private and retry rebuilds every range", async () => {
    const source = await fixture();
    for (let n = 0; n < 5; n++)
      await source.base.insert({ id: `account:${anna.id}` }, "sale", { title: `range${n} ${"token ".repeat(100_000)}`, lines: [] });
    const imported = await beginImport(await source.base.store.exportFile());
    const open = PlatformHost.prototype.open;
    let refills = 0;
    let abandoned: string | null = null;
    const observe = spyOn(PlatformHost.prototype, "open").mockImplementation(async function (this: PlatformHost, name, signal) {
      const store = await open.call(this, name, signal);
      const transaction = store.transaction.bind(store);
      store.transaction = async (statements) => {
        if (statements.some((s) => s.sql.startsWith('INSERT INTO "sale_search"(rowid, body) SELECT'))) {
          expect(statements).toHaveLength(1);
          if (++refills === 2) throw new GridsDbError("Interrupted between search ranges", "import");
        }
        return transaction(statements);
      };
      return store;
    });
    const completion = spyOn(PlatformHost.prototype, "finishErasure");
    try {
      await runTransfer(imported.id, 1, context());
      expect(refills).toBe(2); // First range committed; the second never started.
      expect(completion).not.toHaveBeenCalled();
      const row = await loadTransfer(imported.id);
      expect(row).toMatchObject({ status: "failed", error: "import", stage: "install" });
      abandoned = row!.candidate;
      expect(abandoned?.startsWith(`${row!.target_base_id}:g0.`)).toBe(true);
      expect(await sql`SELECT id FROM grids.bases WHERE id = ${row!.target_base_id}::uuid`).toHaveLength(0);
      expect((await retryTransfer(imported.id, caller)).ok).toBe(true);
    } finally {
      observe.mockRestore();
      completion.mockRestore();
    }
    await runTransfer(imported.id, 2, context());
    const ready = await getTransfer(imported.id, caller);
    if (!ready.ok || !ready.data.baseId) throw new Error(JSON.stringify(ready));
    created.push(ready.data.baseId);
    expect(ready.data.status).toBe("ready");
    const copies = await connectRsql(GRIDS_RSQL_BUDGETS).objects(`${ready.data.baseId}:g0.`);
    expect(copies).toHaveLength(1);
    expect(copies).not.toContain(abandoned);
    const copy = await openBase(ready.data.baseId, caller, "read");
    if (!copy.ok) throw new Error(copy.error.message);
    expect(await copy.data.store.query("SELECT rowid FROM sale_search WHERE sale_search MATCH 'token' ORDER BY rowid")).toEqual(
      [2, 3, 4, 5, 6].map((rowid) => ({ rowid })),
    );
    expect(await copy.data.store.query("SELECT rowid FROM sale_search WHERE sale_search MATCH 'sound'")).toEqual([{ rowid: 1 }]);
  });

  transferTest("storage completion refusal keeps an imported candidate private and retry rebuilds it", async () => {
    const source = await fixture();
    const imported = await beginImport(await source.base.store.exportFile());
    const completion = spyOn(PlatformHost.prototype, "finishErasure").mockRejectedValue(
      new GridsDbError("Storage completion refused", "fts_residue"),
    );
    try {
      await runTransfer(imported.id, 1, context());
      expect(completion).toHaveBeenCalledTimes(1);
      const row = await loadTransfer(imported.id);
      expect(row).toMatchObject({ status: "failed", error: "fts_residue", stage: "install" });
      expect(await sql`SELECT id FROM grids.bases WHERE id = ${row!.target_base_id}::uuid`).toHaveLength(0);
      expect((await getTransfer(imported.id, caller)).ok).toBe(true);
      expect((await retryTransfer(imported.id, caller)).ok).toBe(true);
    } finally {
      completion.mockRestore();
    }
    await runTransfer(imported.id, 2, context());
    const ready = await getTransfer(imported.id, caller);
    if (!ready.ok || !ready.data.baseId) throw new Error(JSON.stringify(ready));
    created.push(ready.data.baseId);
    expect(ready.data.status).toBe("ready");
    const copy = await openBase(ready.data.baseId, caller, "read");
    if (!copy.ok) throw new Error(copy.error.message);
    expect(await copy.data.store.query("SELECT rowid FROM sale_search WHERE sale_search MATCH ?", ["sound"])).toEqual([{ rowid: 1 }]);
  });

  transferTest("cancellation at the publication checkpoint fences the import; retry publishes once", async () => {
    const source = await fixture();
    const imported = await beginImport(await source.base.store.exportFile());
    let cancelled = false;
    await runTransfer(
      imported.id,
      1,
      context(async () => {
        const row = await loadTransfer(imported.id);
        if (row?.stage === "publish" && !cancelled) {
          cancelled = true;
          await cancelTransfer(imported.id, caller);
        }
      }),
    );
    expect((await loadTransfer(imported.id))?.status).toBe("cancelled");
    const retried = await retryTransfer(imported.id, caller);
    if (!retried.ok) throw new Error(retried.error.message);
    expect(retried.data.attempt).toBe(2);
    await runTransfer(imported.id, 1, context());
    expect((await loadTransfer(imported.id))?.status).toBe("queued");
    const completion = spyOn(PlatformHost.prototype, "finishErasure");
    const timeouts = spyOn(AbortSignal, "timeout");
    const cancellation = new AbortController();
    try {
      await runTransfer(imported.id, 2, { ...context(), signal: cancellation.signal });
      expect(completion).toHaveBeenCalledTimes(1);
      expect(timeouts.mock.calls.map(([ms]) => ms)).toContain(GRIDS_RSQL_BUDGETS.exportMs);
      cancellation.abort();
      expect(completion.mock.calls[0]![1].aborted).toBe(true);
    } finally {
      completion.mockRestore();
      timeouts.mockRestore();
    }
    const ready = await getTransfer(imported.id, caller);
    expect(ready.ok && ready.data.status).toBe("ready");
    if (ready.ok && ready.data.baseId) created.push(ready.data.baseId);
  });

  transferTest("a broken publication candidate resets to validation and retry rebuilds the retained upload", async () => {
    const source = await fixture();
    const imported = await beginImport(await source.base.store.exportFile());
    await runTransfer(
      imported.id,
      1,
      context(async () => {
        if ((await loadTransfer(imported.id))?.stage === "publish") await cancelTransfer(imported.id, caller);
      }),
    );
    const cancelled = await loadTransfer(imported.id);
    if (!cancelled?.candidate) throw new Error("No private candidate");
    // Break the candidate after a stopped publication; the original upload remains sound.
    const host = new PlatformHost(async () => Number(cancelled.max_bytes));
    await (await host.open(cancelled.candidate)).transaction([{ sql: "DELETE FROM grids_meta WHERE key='schema'" }]);
    expect((await retryTransfer(imported.id, caller)).ok).toBe(true);
    await runTransfer(imported.id, 2, context());
    const failed = await loadTransfer(imported.id);
    expect(failed?.status).toBe("failed");
    expect(failed?.stage).toBe("validate");
    expect(failed?.candidate).toBeNull();
    expect((await retryTransfer(imported.id, caller)).ok).toBe(true);
    await runTransfer(imported.id, 3, context());
    const ready = await getTransfer(imported.id, caller);
    expect(ready.ok && ready.data.status).toBe("ready");
    expect(await host.copies(cancelled.target_base_id!)).toHaveLength(1);
    if (ready.ok && ready.data.baseId) created.push(ready.data.baseId);
  });

  transferTest("source revocation blocks export processing and downloads, while listing stays one SQL statement", async () => {
    const source = await fixture();
    const grant = await grantBaseAccess({ baseId: source.id, principal: { type: "user", userId: ben.id }, permission: "read", caller });
    if (!grant.ok) throw new Error(grant.error.message);
    const transfer = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, actor(ben));
    if (!transfer.ok) throw new Error(transfer.error.message);
    await revokeBaseAccess({ baseId: source.id, accessId: grant.data.id, caller });
    await runTransfer(transfer.data.id, 1, context());
    expect((await loadTransfer(transfer.data.id))?.error).toBe("access_revoked");
    expect((await downloadTransfer(transfer.data.id, actor(ben), new AbortController().signal)).ok).toBe(false);
    const meter = await meterSql();
    try {
      expect(
        (
          await meter.during(async () => {
            const result = await listTransfers(actor(ben));
            expect(result.ok && result.data.some((item) => item.id === transfer.data.id)).toBe(false);
          })
        ).length,
      ).toBe(1);
    } finally {
      await meter.close();
    }
  });

  transferTest("export creation, replay and retry have bounded admission costs", async () => {
    const source = await fixture();
    const input = { kind: "export" as const, key: testUuid(), baseId: source.id };
    const meter = await meterSql();
    try {
      let id = "";
      const created = await meter.during(async () => {
        const result = await createTransfer(input, testCaller(caller));
        if (!result.ok) throw new Error(result.error.message);
        id = result.data.id;
      });
      const replay = await meter.during(async () => {
        expect(await createTransfer(input, testCaller(caller))).toMatchObject({ ok: true, data: { id } });
      });
      await sql`UPDATE grids.transfers SET status='failed' WHERE id=${id}::uuid`;
      const retry = await meter.during(async () => {
        expect((await retryTransfer(id, testCaller(caller))).ok).toBe(true);
      });
      expect([created.length, replay.length, retry.length]).toEqual([11, 2, 9]);
    } finally {
      await meter.close();
    }
  });

  transferTest("polling, upload chunks and demand-driven download pulls have pinned SQL costs", async () => {
    const source = await fixture();
    const file = await source.base.store.exportFile();
    const upload = await createTransfer(
      { kind: "import", key: testUuid(), name: "Meter", fileName: "meter.sqlite", bytes: file.byteLength },
      caller,
    );
    const exported = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller);
    if (!upload.ok || !exported.ok) throw new Error("No metered transfers");
    await runTransfer(exported.data.id, 1, context());
    const meter = await meterSql();
    try {
      expect(
        (
          await meter.during(async () => {
            expect((await getTransfer(exported.data.id, caller)).ok).toBe(true);
          })
        ).length,
      ).toBe(2);
      expect(
        (
          await meter.during(async () => {
            expect((await uploadTransferChunk(upload.data.id, 0, file, caller)).ok).toBe(true);
          })
        ).length,
      ).toBe(6);
      const download = await downloadTransfer(exported.data.id, caller, new AbortController().signal);
      if (!download.ok) throw new Error(download.error.message);
      const reader = download.data.body.getReader();
      try {
        expect(
          (
            await meter.during(async () => {
              expect((await reader.read()).done).toBe(false);
            })
          ).length,
        ).toBe(1);
      } finally {
        await reader.cancel();
        reader.releaseLock();
      }
    } finally {
      await meter.close();
    }
  });

  for (const code of ["rebuild_timeout", "rebuild_killed"] as const)
    transferTest(`${code} leaves retry available without falsely failing base validation`, async () => {
      const source = await fixture();
      const imported = await beginImport(await source.base.store.exportFile());
      const failedRebuild = spyOn(rebuild, "rebuildTransferFile").mockRejectedValue(
        new rebuild.TransferRebuildError(code, { exitCode: 137, signalCode: "SIGKILL", stderr: "process diagnostic" }),
      );
      try {
        await runTransfer(imported.id, 1, context());
        const failed = await getTransfer(imported.id, caller);
        expect(failed.ok && failed.data).toMatchObject({ status: "failed", error: code, baseId: null, checks: [] });
        expect((await loadTransfer(imported.id))?.candidate).toBeNull();
        expect(
          (await sql`SELECT part FROM grids.transfer_chunks WHERE transfer_id=${imported.id}::uuid AND side='input'`).length,
        ).toBeGreaterThan(0);
        expect((await retryTransfer(imported.id, caller)).ok).toBe(true);
      } finally {
        failedRebuild.mockRestore();
      }
      await runTransfer(imported.id, 2, context());
      const retried = await getTransfer(imported.id, caller);
      if (!retried.ok || !retried.data.baseId) throw new Error(JSON.stringify(retried));
      created.push(retried.data.baseId);
      expect(retried.data.status).toBe("ready");
    });

  transferTest("a recovery tick removes crash leftovers after a quick restart", async () => {
    const path = join(os.tmpdir(), `grids-transfer-${testUuid()}-input.sqlite`);
    await scratchFs.writeFile(path, "orphan", { mode: 0o600 });
    const old = new Date("2000-01-01T00:00:00Z");
    await scratchFs.utimes(path, old, old);
    try {
      await reconcileTransfers();
      expect(await Bun.file(path).exists()).toBe(false);
    } finally {
      await scratchFs.unlink(path).catch(() => undefined);
    }
  });

  for (const code of ["ENOSPC", "EDQUOT"])
    transferTest(`${code} writing input leaves a retryable queued transfer`, async () => {
      const source = await fixture();
      const imported = await beginImport(await source.base.store.exportFile());
      const open = scratchFs.open;
      const writes = spyOn(scratchFs, "open").mockImplementation(async (path, flags, mode) => {
        const handle = await open(path, flags, mode);
        if (flags === "r+") spyOn(handle, "writeFile").mockRejectedValue(Object.assign(new Error("Scratch is full"), { code }));
        return handle;
      });
      try {
        await expect(runTransfer(imported.id, 1, context())).rejects.toBeInstanceOf(GridsDbError);
        expect(await loadTransfer(imported.id)).toMatchObject({ status: "queued", error: "unavailable" });
      } finally {
        writes.mockRestore();
      }
    });

  transferTest(
    "three ENOSPC deliveries fail visibly and retain the storage error",
    async () => {
      const source = await fixture();
      const imported = await beginImport(await source.base.store.exportFile());
      const open = scratchFs.open;
      let deliveries = 0;
      const writes = spyOn(scratchFs, "open").mockImplementation(async (path, flags, mode) => {
        const handle = await open(path, flags, mode);
        if (flags === "r+")
          spyOn(handle, "writeFile").mockImplementation(async () => {
            deliveries++;
            throw Object.assign(new Error("Scratch is full"), { code: "ENOSPC" });
          });
        return handle;
      });
      try {
        await startV2Transfers();
        const deadline = AbortSignal.timeout(30_000);
        while ((await loadTransfer(imported.id))?.status !== "failed") {
          deadline.throwIfAborted();
          await Bun.sleep(20);
        }
        expect(deliveries).toBe(3);
        expect(await loadTransfer(imported.id)).toMatchObject({ status: "failed", error: "unavailable", attempt: 1 });
      } finally {
        await stopV2Transfers();
        writes.mockRestore();
      }
    },
    60_000,
  );

  transferTest("scratch sweep failure does not block worker startup", async () => {
    const sweep = spyOn(scratch, "sweepTransferFiles").mockRejectedValue(new Error("Scratch unavailable"));
    try {
      await startV2Transfers();
      expect(sweep.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      await stopV2Transfers();
      sweep.mockRestore();
    }
  });

  transferTest("orderly drain releases the claim without consuming a stale recovery", async () => {
    const source = await fixture();
    const made = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller);
    if (!made.ok) throw new Error(made.error.message);
    const stopped = new AbortController();
    await expect(
      runTransfer(made.data.id, 1, {
        signal: stopped.signal,
        heartbeat: async () => {
          stopped.abort(new Error("drain"));
        },
      }),
    ).rejects.toThrow();
    expect(await loadTransfer(made.data.id)).toMatchObject({ status: "queued", recoveries: 0, run_token: null, dispatched_at: null });
    await runTransfer(made.data.id, 1, context());
    expect(await loadTransfer(made.data.id)).toMatchObject({ status: "ready", recoveries: 0 });
  });

  transferTest("export key replay works while RSQL is unavailable", async () => {
    const source = await fixture();
    const input = { kind: "export" as const, key: testUuid(), baseId: source.id };
    const made = await createTransfer(input, caller);
    if (!made.ok) throw new Error(made.error.message);
    // An invalid connection setting also fails any accidental database()/overview request.
    await writeKey("rsql.url", "https://unavailable.example");
    await invalidateSettingsCache(["rsql.url"]);
    try {
      expect(await createTransfer(input, caller)).toMatchObject({ ok: true, data: { id: made.data.id } });
    } finally {
      await writeKey("rsql.url", requireInfraUrl("rsql").replace(/\/+$/, ""));
      await invalidateSettingsCache(["rsql.url"]);
    }
  });

  transferTest("retry reserves the full export bound again and refuses an exhausted owner budget", async () => {
    const source = await fixture();
    const made = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller);
    if (!made.ok) throw new Error(made.error.message);
    await runTransfer(made.data.id, 1, context());
    await sql`UPDATE grids.transfers SET status='failed' WHERE id=${made.data.id}::uuid`;
    const bytes = 2 * 1024 ** 3 - TRANSFER_CHUNK_BYTES;
    const other = await createTransfer(
      { kind: "import", key: testUuid(), name: "Budget", fileName: "budget.sqlite", bytes: 1024 ** 3 },
      caller,
    );
    if (!other.ok) throw new Error(other.error.message);
    await sql`UPDATE grids.transfers SET reserved_bytes=${bytes} WHERE id=${other.data.id}::uuid`;
    const denied = await retryTransfer(made.data.id, caller);
    expect(!denied.ok && denied.error).toMatchObject({ code: "TRANSFER_BUSY", status: 429 });
    expect((await loadTransfer(made.data.id))?.status).toBe("failed");
    await sql`UPDATE grids.transfers SET status='expired',reserved_bytes=0 WHERE id=${other.data.id}::uuid`;
    expect((await retryTransfer(made.data.id, caller)).ok).toBe(true);
    const retried = await loadTransfer(made.data.id);
    expect(Number(retried?.reserved_bytes)).toBe(Math.max(TRANSFER_CHUNK_BYTES, Number(retried?.max_bytes)));
  });

  transferTest("retry returns 413 when a lowered budget cannot fit its reservation", async () => {
    const source = await fixture();
    const made = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller);
    if (!made.ok) throw new Error(made.error.message);
    await runTransfer(made.data.id, 1, context());
    await sql`UPDATE grids.transfers SET status='failed' WHERE id=${made.data.id}::uuid`;
    const before = await loadTransfer(made.data.id);
    await writeKey("grids.base_bytes", TRANSFER_CHUNK_BYTES);
    await invalidateSettingsCache(["grids.base_bytes"]);
    try {
      const denied = await retryTransfer(made.data.id, caller);
      expect(!denied.ok && denied.error).toMatchObject({ code: "TOO_LARGE", status: 413 });
      expect(await loadTransfer(made.data.id)).toMatchObject({
        status: "failed",
        reserved_bytes: before?.reserved_bytes,
        attempt: before?.attempt,
      });
    } finally {
      await writeKey("grids.base_bytes", 1024 ** 3);
      await invalidateSettingsCache(["grids.base_bytes"]);
    }
  });

  transferTest("an oversized rebuilt search index leaves a visible failure with retained input and retry", async () => {
    const source = await fixture();
    await source.base.insert({ id: `account:${anna.id}` }, "sale", {
      title: Array.from({ length: 10_000 }, (_, i) => `word${i}`).join(" "),
      lines: [],
    });
    const compact = Database.deserialize(await source.base.store.exportFile());
    let file: Uint8Array;
    try {
      compact.run("DROP TABLE sale_search");
      compact.run("VACUUM");
      file = compact.serialize();
    } finally {
      compact.close();
    }
    const imported = await beginImport(file);
    await sql`UPDATE grids.transfers SET max_bytes=${file.byteLength + 32 * 1024 + 17} WHERE id=${imported.id}::uuid`;
    await runTransfer(imported.id, 1, context());
    const failed = await getTransfer(imported.id, caller);
    expect(failed.ok && failed.data).toMatchObject({ status: "failed", error: "import_too_large", baseId: null });
    expect((await loadTransfer(imported.id))?.candidate).toBeNull();
    expect(
      (await sql`SELECT part FROM grids.transfer_chunks WHERE transfer_id=${imported.id}::uuid AND side='input'`).length,
    ).toBeGreaterThan(0);
    expect((await retryTransfer(imported.id, caller)).ok).toBe(true);
  });

  describe("import storage reclamation", () => {
    const start = (owner = caller, bytes = TRANSFER_CHUNK_BYTES) =>
      createTransfer({ kind: "import", key: testUuid(), name: "Reclamation", fileName: "base.sqlite", bytes }, owner);
    const retained = async (owner = caller) => {
      const made = await start(owner);
      if (!made.ok) throw new Error(made.error.message);
      expect((await uploadTransferChunk(made.data.id, 0, new Uint8Array(TRANSFER_CHUNK_BYTES), owner)).ok).toBe(true);
      expect((await cancelTransfer(made.data.id, owner)).ok).toBe(true);
      return made.data.id;
    };
    const parts = (id: string) => sql`SELECT part FROM grids.transfer_chunks WHERE transfer_id=${id}::uuid`;
    const budget = async (bytes: number) => {
      await writeKey("grids.base_bytes", bytes);
      await invalidateSettingsCache(["grids.base_bytes"]);
    };

    beforeEach(async () => {
      setSystemTime(new Date("2020-01-03T00:00:00Z"));
      if (database) await budget(TRANSFER_CHUNK_BYTES);
    });
    afterEach(async () => {
      setSystemTime();
      if (database) await budget(1024 ** 3);
    });

    transferTest("a new import expires only the oldest cancelled file needed and deletes its parts", async () => {
      const oldest = await retained();
      const newer = await retained();
      await sql`UPDATE grids.transfers SET created_at='2020-01-01T00:00:00Z' WHERE id=${oldest}::uuid`;
      await sql`UPDATE grids.transfers SET created_at='2020-01-02T00:00:00Z' WHERE id=${newer}::uuid`;
      expect((await start()).ok).toBe(true);
      expect(await loadTransfer(oldest)).toMatchObject({ status: "expired", error: "artifact_expired" });
      expect(Number((await loadTransfer(oldest))?.reserved_bytes)).toBe(0);
      expect(await parts(oldest)).toHaveLength(0);
      expect((await sql`SELECT expires_at<=now() AS expired FROM grids.transfers WHERE id=${oldest}::uuid`)[0]!.expired).toBe(true);
      expect((await retryTransfer(oldest, caller)).ok).toBe(false);
      expect((await loadTransfer(newer))?.status).toBe("cancelled");
      expect(await parts(newer)).toHaveLength(1);
      expect((await retryTransfer(newer, caller)).ok).toBe(true);
    });

    for (const count of [1, 8])
      transferTest(`reclaiming ${count} files has the same fixed SQL cost`, async () => {
        await budget(count * TRANSFER_CHUNK_BYTES);
        const files: string[] = [];
        for (let n = 0; n < 2 * count; n++) files.push(await retained());
        const meter = await meterSql();
        try {
          const statements = await meter.during(async () => {
            expect((await start(caller, count * TRANSFER_CHUNK_BYTES)).ok).toBe(true);
          });
          expect(statements).toHaveLength(20);
          expect(statements.filter((statement) => statement.startsWith("UPDATE grids.transfers"))).toHaveLength(1);
          expect(statements.filter((statement) => statement.startsWith("DELETE FROM grids.transfer_chunks"))).toHaveLength(1);
          for (const id of files.slice(0, count)) {
            expect((await loadTransfer(id))?.status).toBe("expired");
            expect(await parts(id)).toHaveLength(0);
          }
          for (const id of files.slice(count)) {
            expect((await loadTransfer(id))?.status).toBe("cancelled");
            expect(await parts(id)).toHaveLength(1);
          }
        } finally {
          await meter.close();
        }
      });

    transferTest("reclamation does not lock a newer file outside the needed prefix", async () => {
      const oldest = await retained();
      const newer = await retained();
      await sql`UPDATE grids.transfers SET created_at='2020-01-01T00:00:00Z' WHERE id=${oldest}::uuid`;
      await sql`UPDATE grids.transfers SET created_at='2020-01-02T00:00:00Z' WHERE id=${newer}::uuid`;
      let creation: ReturnType<typeof start> | undefined;
      try {
        await sql.begin(async (tx) => {
          const [lock] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid FROM grids.transfers
            WHERE id=${newer}::uuid FOR UPDATE`;
          if (!lock) throw new Error("Missing prefix lock fixture");
          let settled = false;
          creation = start().finally(() => {
            settled = true;
          });
          const deadline = AbortSignal.timeout(10_000);
          while (!settled) {
            deadline.throwIfAborted();
            const [waiting] = await sql<{ blocked: boolean }[]>`SELECT EXISTS(
              SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query LIKE '%FOR UPDATE%'
            ) AS blocked`;
            expect(waiting?.blocked).toBe(false);
            if (!settled) await Bun.sleep(20);
          }
          expect((await creation).ok).toBe(true);
        });
      } finally {
        await creation;
      }
      expect((await loadTransfer(oldest))?.status).toBe("expired");
      expect((await loadTransfer(newer))?.status).toBe("cancelled");
      expect(await parts(newer)).toHaveLength(1);
    });

    transferTest("a new export returns 429 without reclaiming cancelled files", async () => {
      const source = await fixture();
      const files = [await retained(), await retained()];
      const before = await Promise.all(files.map((id) => loadTransfer(id)));
      expect(await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller)).toMatchObject({
        ok: false,
        error: { code: "TRANSFER_BUSY", status: 429 },
      });
      expect(await Promise.all(files.map((id) => loadTransfer(id)))).toEqual(before);
      for (const id of files) expect(await parts(id)).toHaveLength(1);
    });

    transferTest("a failed file expires while a running job and another person's cancelled file stay intact", async () => {
      const failed = await retained();
      expect((await retryTransfer(failed, caller)).ok).toBe(true);
      // The all-zero upload is not a SQLite base and fails through the real worker path.
      await runTransfer(failed, 2, context());
      expect((await loadTransfer(failed))?.status).toBe("failed");
      const running = await start();
      if (!running.ok) throw new Error(running.error.message);
      await sql`UPDATE grids.transfers SET status='running' WHERE id=${running.data.id}::uuid`;
      const other = await retained(actor(ben));
      const beforeRunning = await loadTransfer(running.data.id);
      const beforeOther = await loadTransfer(other);
      expect((await start()).ok).toBe(true);
      expect(await loadTransfer(failed)).toMatchObject({ status: "expired", error: "artifact_expired" });
      expect(Number((await loadTransfer(failed))?.reserved_bytes)).toBe(0);
      expect(await parts(failed)).toHaveLength(0);
      expect(await loadTransfer(running.data.id)).toEqual(beforeRunning);
      expect(await loadTransfer(other)).toEqual(beforeOther);
      expect(await parts(other)).toHaveLength(1);
    });

    transferTest("insufficient reclaimable space returns the same error and preserves every retryable part", async () => {
      await budget(2 * TRANSFER_CHUNK_BYTES);
      const active = await start(caller, 1.5 * TRANSFER_CHUNK_BYTES);
      if (!active.ok) throw new Error(active.error.message);
      const cancelled = await retained();
      const before = await loadTransfer(cancelled);
      await budget(TRANSFER_CHUNK_BYTES);
      expect(await start()).toMatchObject({
        ok: false,
        error: {
          code: "TRANSFER_BUSY",
          status: 429,
          message: "Your transfer storage or open-job budget is full. Finish or retry an existing transfer first.",
        },
      });
      expect(await loadTransfer(cancelled)).toEqual(before);
      expect(await parts(cancelled)).toHaveLength(1);
      expect((await loadTransfer(active.data.id))?.status).toBe("uploading");
    });

    transferTest("concurrent starts respect storage even while an open slot remains", async () => {
      await budget(2 * TRANSFER_CHUNK_BYTES);
      const source = await fixture();
      const exported = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller);
      if (!exported.ok) throw new Error(exported.error.message);
      await runTransfer(exported.data.id, 1, context());
      expect((await loadTransfer(exported.data.id))?.status).toBe("ready");
      expect(Number((await loadTransfer(exported.data.id))?.reserved_bytes)).toBe(TRANSFER_CHUNK_BYTES);
      const old = [await retained(), await retained(), await retained()];
      const starts = await Promise.all([start(caller, 2 * TRANSFER_CHUNK_BYTES), start(caller, 2 * TRANSFER_CHUNK_BYTES)]);
      expect(starts.filter((result) => result.ok)).toHaveLength(1);
      expect(starts.find((result) => !result.ok)).toMatchObject({ ok: false, error: { code: "TRANSFER_BUSY", status: 429 } });
      for (const id of old.slice(0, 2)) {
        expect((await loadTransfer(id))?.status).toBe("expired");
        expect(Number((await loadTransfer(id))?.reserved_bytes)).toBe(0);
        expect(await parts(id)).toHaveLength(0);
      }
      expect((await loadTransfer(old[2]!))?.status).toBe("cancelled");
      expect(await parts(old[2]!)).toHaveLength(1);
      const [usage] = await sql`SELECT sum(reserved_bytes)::int AS bytes,
        count(*) FILTER(WHERE status IN ('uploading','queued','running'))::int AS open
        FROM grids.transfers WHERE owner=${`account:${anna.id}`} AND status<>'expired'`;
      expect(usage).toEqual({ bytes: 4 * TRANSFER_CHUNK_BYTES, open: 1 });
    });
  });

  transferTest("an owner has two open slots and a two-base artifact budget; other owners keep their slots", async () => {
    const create = (user: BaseCaller, bytes = 512) =>
      createTransfer({ kind: "import", key: testUuid(), name: "Budget", fileName: "budget.sqlite", bytes }, user);
    const results = await Promise.all([create(caller), create(caller), create(caller)]);
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(results.find((r) => !r.ok)?.error?.code).toBe("TRANSFER_BUSY");
    const full = [await create(actor(ben), 1024 ** 3), await create(actor(ben), 1024 ** 3)];
    expect(full.every((r) => r.ok)).toBe(true);
    for (const result of results) if (result.ok) await cancelTransfer(result.data.id, caller);
    for (const result of full) if (result.ok) await cancelTransfer(result.data.id, actor(ben));
    // A new import can atomically replace a cancelled file when it needs the retained space.
    expect((await create(actor(ben))).ok).toBe(true);
  });

  transferTest("dispatch serves another owner before the first owner's second job", async () => {
    const source = await fixture();
    const grant = await grantBaseAccess({ baseId: source.id, principal: { type: "user", userId: ben.id }, permission: "read", caller });
    if (!grant.ok) throw new Error(grant.error.message);
    const a = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller);
    const b = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller);
    const other = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, actor(ben));
    if (!a.ok || !b.ok || !other.ok) throw new Error("No fair queue fixture");
    // Both owners start this test with the same scheduler position.
    await sql`UPDATE grids.transfer_owners SET last_served_at='epoch'`;
    await submitTransfer(a.data.id);
    await submitTransfer(b.data.id);
    expect((await loadTransfer(a.data.id))?.dispatched_at).not.toBeNull();
    expect((await loadTransfer(b.data.id))?.dispatched_at).toBeNull();
    await runTransfer(a.data.id, 1, context());
    await submitTransfer(undefined, true);
    expect((await loadTransfer(other.data.id))?.dispatched_at).not.toBeNull();
    expect((await loadTransfer(b.data.id))?.dispatched_at).toBeNull();
  });

  transferTest("small completed exports retain only their actual bytes and leave room for an import", async () => {
    const source = await fixture();
    for (let n = 0; n < 2; n++) {
      const made = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller);
      if (!made.ok) throw new Error(made.error.message);
      await runTransfer(made.data.id, 1, context());
      const ready = await loadTransfer(made.data.id);
      expect(ready?.status).toBe("ready");
      expect(Number(ready?.reserved_bytes)).toBe(Math.max(TRANSFER_CHUNK_BYTES, Number(ready?.bytes)));
    }
    expect((await beginImport(await source.base.store.exportFile())).status).toBe("queued");
  });

  transferTest("a source quota above the entire owner budget is a size refusal rather than temporary overload", async () => {
    const source = await fixture();
    const key = testUuid();
    const existing = await createTransfer({ kind: "export", key, baseId: source.id }, caller);
    if (!existing.ok) throw new Error(existing.error.message);
    const db = await connectRsql(GRIDS_RSQL_BUDGETS).database(source.id);
    expect((await db.configure(2 * 1024 ** 3 + 1, GRIDS_RSQL_BUDGETS.statementMs, { ftsSecureDelete: true })).ok).toBe(true);
    const replay = await createTransfer({ kind: "export", key, baseId: source.id }, caller);
    expect(replay.ok && replay.data.id).toBe(existing.data.id);
    const made = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller);
    expect(!made.ok && made.error).toMatchObject({ status: 413, code: "TOO_LARGE" });
  });

  for (const extra of [0, 1])
    transferTest(`import cleanup handles a full page with ${extra} further candidate`, async () => {
      const source = await fixture();
      const imported = await beginImport(await source.base.store.exportFile());
      const row = await loadTransfer(imported.id);
      if (!row?.target_base_id) throw new Error("Missing import target");
      const host = new PlatformHost(async () => Number(row.max_bytes));
      for (let n = 0; n < TRANSFER_MAX_RECOVERIES + 1 + extra; n++) await host.create(attemptObject(row.target_base_id, 0, testUuid()));
      await runTransfer(imported.id, 1, context());
      if (extra) {
        expect((await loadTransfer(imported.id))?.error).toBe("import_cleanup_pending");
        expect((await retryTransfer(imported.id, caller)).ok).toBe(true);
        await runTransfer(imported.id, 2, context());
      }
      const ready = await getTransfer(imported.id, caller);
      expect(ready.ok && ready.data.status).toBe("ready");
      expect(await host.copies(row.target_base_id)).toHaveLength(1);
      if (ready.ok && ready.data.baseId) created.push(ready.data.baseId);
    });

  transferTest(
    "the lease stays alive throughout a slow install, and repeated stale takeovers stop visibly",
    async () => {
      const source = await fixture();
      const imported = await beginImport(await source.base.store.exportFile());
      const original = PlatformHost.prototype.importFile;
      let begin: () => void = () => undefined;
      const installing = new Promise<void>((resolve) => {
        begin = resolve;
      });
      const install = spyOn(PlatformHost.prototype, "importFile").mockImplementation(async function (
        this: PlatformHost,
        id,
        file,
        onSearchRows,
      ) {
        expect(file).toBeInstanceOf(ReadableStream);
        begin();
        await Bun.sleep(400);
        return original.call(this, id, file, onSearchRows);
      });
      let beats = 0;
      const running = runTransfer(
        imported.id,
        1,
        context(async () => {
          beats++;
        }),
        90,
      );
      try {
        await installing;
        await Bun.sleep(180);
        await reconcileTransfers(new AbortController().signal, new Date(), 90);
        const alive = await loadTransfer(imported.id);
        expect(alive?.status).toBe("running");
        expect(alive?.recoveries).toBe(0);
        await running;
        expect((await loadTransfer(imported.id))?.status).toBe("ready");
        expect(beats).toBeGreaterThan(5);
      } finally {
        install.mockRestore();
        await running;
      }
      const stalled = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller);
      if (!stalled.ok) throw new Error(stalled.error.message);
      for (let n = 0; n < 3; n++) {
        await sql`UPDATE grids.transfers SET status='running',updated_at='2000-01-01',dispatched_at=NULL WHERE id=${stalled.data.id}::uuid`;
        await reconcileTransfers();
      }
      expect((await loadTransfer(stalled.data.id))?.status).toBe("failed");
      expect((await loadTransfer(stalled.data.id))?.error).toBe("stalled");
    },
    30_000,
  );

  transferTest("background NATS failure stays queued until its deadline; explicit submission fails visibly", async () => {
    const source = await fixture();
    const made = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller);
    if (!made.ok) throw new Error(made.error.message);
    const sync = getProcessSync();
    unbindProcessSync();
    try {
      await submitTransfer(undefined, true);
      expect((await loadTransfer(made.data.id))?.status).toBe("queued");
      await sql`UPDATE grids.transfers SET queue_failed_at='2000-01-01' WHERE id=${made.data.id}::uuid`;
      await submitTransfer(undefined, true);
      expect((await loadTransfer(made.data.id))?.status).toBe("failed");
      const retried = await retryTransfer(made.data.id, caller);
      expect(retried.ok).toBe(true);
      await submitTransfer(made.data.id);
      expect((await loadTransfer(made.data.id))?.error).toBe("queue_unavailable");
      expect((await loadTransfer(made.data.id))?.status).toBe("failed");
    } finally {
      bindProcessSync(sync);
    }
  });

  transferTest(
    "authenticated transfers enforce scope, bound uploads and name the streamed export",
    async () => {
      const accountId = crypto.randomUUID();
      await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES(${accountId}::uuid,'Transfer API fixture','standalone')`;
      try {
        const request = async (scopes: string[], path: string, method: string, body?: string | Uint8Array) => {
          const token = await serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: "Transfer fixture", scopes });
          if (!token.ok) throw new Error(token.error.message);
          return router.request(`/api/grids/transfers${path}`, {
            method,
            body: body === undefined ? undefined : typeof body === "string" ? body : new Uint8Array(body),
            headers: {
              authorization: `Bearer ${token.data.token}`,
              "content-type": typeof body === "string" ? "application/json" : "application/octet-stream",
              "x-forwarded-for": uniqueCallerAddress(),
            },
          });
        };
        const input = JSON.stringify({ kind: "import", key: testUuid(), name: "API import", fileName: "base.sqlite", bytes: 512 });
        expect((await request(["grids:read"], "", "POST", input)).status).toBe(403);
        const made = await request(["grids:write"], "", "POST", input);
        expect(made.status).toBe(200);
        const { id } = (await made.json()) as { id: string };
        expect((await request(["grids:read"], `/${id}/chunks/0`, "PUT", new Uint8Array(512))).status).toBe(403);
        for (const action of ["finish", "retry", "cancel"])
          expect((await request(["grids:read"], `/${id}/${action}`, "POST", "{}")).status).toBe(403);
        expect((await request(["grids:write"], `/${id}/chunks/0`, "PUT", new Uint8Array(TRANSFER_CHUNK_BYTES + 1))).status).toBe(413);
        expect(Number((await loadTransfer(id))?.bytes)).toBe(0);
        expect((await request(["grids:write"], `/${id}/cancel`, "POST", "{}")).status).toBe(200);
        const source = await fixture();
        const grant = await grantBaseAccess({
          baseId: source.id,
          principal: { type: "service_account", serviceAccountId: accountId },
          permission: "read",
          caller,
        });
        if (!grant.ok) throw new Error(grant.error.message);
        const exported = await request(["grids:write"], "", "POST", JSON.stringify({ kind: "export", key: testUuid(), baseId: source.id }));
        expect(exported.status).toBe(200);
        const transfer = TransferSchema.parse(await exported.json());
        const filename = `transfer-fixture-${transfer.createdAt.slice(0, 10)}.sqlite`;
        expect(transfer.fileName).toBe(filename);
        await runTransfer(transfer.id, 1, context());
        const downloaded = await request(["grids:read"], `/${transfer.id}/download`, "GET");
        expect(downloaded.status).toBe(200);
        expect(downloaded.headers.get("content-disposition")).toBe(`attachment; filename="${filename}"; filename*=UTF-8''${filename}`);
        expect((await downloaded.arrayBuffer()).byteLength).toBeGreaterThan(0);
      } finally {
        await sql`DELETE FROM auth.service_accounts WHERE id=${accountId}::uuid`;
      }
    },
    30_000,
  );

  transferTest(
    "the NATS worker consumes a durable intent and duplicate submissions settle once",
    async () => {
      const source = await fixture();
      const made = await createTransfer({ kind: "export", key: testUuid(), baseId: source.id }, caller);
      if (!made.ok) throw new Error(made.error.message);
      await startV2Transfers();
      try {
        await submitTransfer(made.data.id);
        await submitTransfer(made.data.id);
        const deadline = AbortSignal.timeout(30_000);
        while (true) {
          deadline.throwIfAborted();
          const row = await loadTransfer(made.data.id);
          if (row?.status === "ready") break;
          if (row?.status === "failed") throw new Error(row.error ?? "failed");
          await Bun.sleep(20);
        }
        expect((await loadTransfer(made.data.id))?.output_chunks).toBeGreaterThan(0);
      } finally {
        await stopV2Transfers();
      }
    },
    60_000,
  );
});
