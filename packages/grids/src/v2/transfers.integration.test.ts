import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setSystemTime } from "bun:test";
import { sql } from "@k2b/cloud";
import { ServiceAccountSchema, type User } from "@k2b/cloud/contracts";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../scripts/fixtures/caller-address";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import v2TransfersApi from "../api/v2-transfers";
import { GridsBase } from "../engine/base";
import { frozenClock } from "../engine/engine.test-fixture";
import type { BaseSchema } from "../engine/model";
import { applySchema } from "../engine/schema-change";
import { testUuid } from "../integration-test-utils";
import { startGridsTestSync } from "../sync-test-utils";
import { type BaseCaller, grantBaseAccess, revokeBaseAccess } from "./access";
import { createBase, deleteBase, openBase } from "./bases";
import { PlatformHost } from "./platform-store";
import { TRANSFER_CHUNK_BYTES } from "./transfer-contracts";
import { checkTransferFile } from "./transfer-file";
import { reconcileTransfers, runTransfer, startV2Transfers, stopV2Transfers, submitTransfer } from "./transfer-jobs";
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
const router = new Hono().route("/api/grids/v2/transfers", v2TransfersApi);
const actor = (user: User): BaseCaller => ({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } });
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

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql || !testInfra.valkey || !testInfra.nats) return;
    database = await useMigratedDatabase("grids_v2_transfers");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    stopSync = await startGridsTestSync();
    for (const user of [anna, ben])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,display_name) VALUES(${user.id}::uuid,${user.uid},'local','user',${user.displayName})`;
  }, 120_000);
  afterAll(async () => {
    await stopV2Transfers();
    if (database) for (const id of created) await deleteBase(id, caller).catch(() => undefined);
    await stopSync?.();
    clearProcessApplicationId();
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
      kind: "standalone",
      status: "active",
      delegatedUserId: null,
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-12-03T12:00:00Z",
    });
    const machine: BaseCaller = {
      actor: { kind: "service_account", serviceAccount: account, delegatedUser: null, scopes: ["grids:write"] },
      accessSubject: { type: "service_account", serviceAccountId: accountId },
    };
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
      await sql`DELETE FROM grids.v2_transfers WHERE owner=${`service_account:${accountId}`}`;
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
    await sql`INSERT INTO grids.v2_transfers
      (id, owner, subject, actor_user_id, request_key, kind, target_base_id, name, file_name,
       max_bytes, status, candidate, run_token, expires_at)
      VALUES (${id}::uuid, ${"account:" + anna.id}, ${JSON.stringify(caller.accessSubject)}::text::jsonb,
        ${anna.id}::uuid, ${testUuid()}::uuid, 'import', ${target}::uuid, 'Expired', 'fixture.sqlite',
        1048576, 'running', ${candidate}, ${token}::uuid, now() + interval '1 hour')`;
    const row = (await loadTransfer(id))!;
    const [{ n: before }] = await sql`SELECT count(*)::int AS n FROM auth.access WHERE user_id = ${anna.id}::uuid`;
    try {
      await sql`UPDATE grids.v2_transfers SET expires_at = now() - interval '1 second' WHERE id = ${id}::uuid`;
      // A slow application clock must not admit a transfer already expired in Postgres.
      setSystemTime(new Date("2020-01-01T00:00:00Z"));
      await expect(publishImportedBase(row, token)).rejects.toThrow("transfer_stopped");
      setSystemTime();
      expect(await sql`SELECT id FROM grids.v2_bases WHERE id = ${target}::uuid`).toHaveLength(0);
      expect(await sql`SELECT base_id FROM grids.v2_base_access WHERE base_id = ${target}::uuid`).toHaveLength(0);
      expect((await sql`SELECT count(*)::int AS n FROM auth.access WHERE user_id = ${anna.id}::uuid`)[0]!.n).toBe(before);
      expect((await loadTransfer(id))!.status).toBe("running");
      await sql`UPDATE grids.v2_transfers SET expires_at = now() + interval '1 hour' WHERE id = ${id}::uuid`;
      await publishImportedBase(row, token);
      expect((await loadTransfer(id))!.status).toBe("ready");
      expect((await sql`SELECT object FROM grids.v2_bases WHERE id = ${target}::uuid`)[0]!.object).toBe(candidate);
      expect((await openBase(target, caller, "admin")).ok).toBe(true);
    } finally {
      setSystemTime();
      await deleteBase(target, caller);
      await host.remove(candidate, { backup: false });
      await sql`DELETE FROM grids.v2_transfers WHERE id = ${id}::uuid`;
    }
  });

  transferTest(
    "exports and imports a real rsql snapshot once, with sums, history and search intact",
    async () => {
      const source = await fixture();
      const key = testUuid();
      const [first, duplicate] = await Promise.all([
        createTransfer({ kind: "export", key, baseId: source.id }, caller),
        createTransfer({ kind: "export", key, baseId: source.id }, caller),
      ]);
      if (!first.ok || !duplicate.ok) throw new Error("No export");
      expect((await loadTransfer(first.data.id))?.subject).toEqual(caller.accessSubject);
      expect(duplicate.data.id).toBe(first.data.id);
      await runTransfer(first.data.id, 1, context());
      await runTransfer(first.data.id, 1, context());
      const download = await downloadTransfer(first.data.id, caller, new AbortController().signal);
      if (!download.ok) throw new Error(download.error.message);
      const bytes = new Uint8Array(await new Response(download.data.body).arrayBuffer());
      expect(bytes.byteLength).toBe(download.data.bytes);
      expect(() => checkTransferFile(bytes)).not.toThrow();
      const imported = await beginImport(bytes);
      await runTransfer(imported.id, 1, context());
      const result = await getTransfer(imported.id, caller);
      if (!result.ok || !result.data.baseId) throw new Error(JSON.stringify(result));
      expect(result.data.status).toBe("ready");
      created.push(result.data.baseId);
      const opened = await openBase(result.data.baseId, caller, "read");
      if (!opened.ok) throw new Error(opened.error.message);
      expect((await opened.data.get("sale", 1))?.total).toBe(1550);
      expect(await opened.data.store.query("SELECT count(*) AS n FROM grids_audit")).toEqual([{ n: 1 }]);
      expect(await opened.data.store.query("SELECT count(*) AS n FROM sale_search WHERE sale_search MATCH ?", ["sound"])).toEqual([
        { n: 1 },
      ]);
      await runTransfer(imported.id, 1, context());
      const [count] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM grids.v2_bases WHERE id=${result.data.baseId}::uuid`;
      expect(count?.n).toBe(1);
      await sql`DELETE FROM grids.v2_transfer_chunks WHERE transfer_id=${first.data.id}::uuid`;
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

  transferTest("expired files are cleaned atomically with a frozen cutoff, while a promoted base stays readable", async () => {
    const source = await fixture();
    const imported = await beginImport(await source.base.store.exportFile());
    await runTransfer(imported.id, 1, context());
    const ready = await getTransfer(imported.id, caller);
    if (!ready.ok || !ready.data.baseId) throw new Error("Import did not publish");
    created.push(ready.data.baseId);
    const expires = new Date("2020-06-01T10:00:00.000Z");
    await sql`UPDATE grids.v2_transfers SET expires_at=${expires} WHERE id=${imported.id}::uuid`;
    await reconcileTransfers(new AbortController().signal, new Date("2020-06-01T10:00:00.001Z"));
    const expired = await getTransfer(imported.id, caller);
    expect(expired.ok && expired.data.status).toBe("expired");
    expect(expired.ok && expired.data.baseId).toBe(ready.data.baseId);
    const [chunks] = await sql<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM grids.v2_transfer_chunks WHERE transfer_id=${imported.id}::uuid`;
    expect(chunks?.n).toBe(0);
    expect((await retryTransfer(imported.id, caller)).ok).toBe(false);
    expect((await openBase(ready.data.baseId, caller, "read")).ok).toBe(true);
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
      await sql`UPDATE grids.v2_transfers SET status='running',run_token=${testUuid()}::uuid,updated_at='2000-01-01T00:00:00Z' WHERE id=${made.data.id}::uuid`;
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
        // One prefetched chunk may already be buffered; subsequent pulls must check current grants.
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
      expect(row?.error).toBe(kind === "trigger" ? "foreign_triggers" : "import");
      const [exists] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM grids.v2_bases WHERE id=${row!.target_base_id}::uuid`;
      expect(exists?.n).toBe(0);
    }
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
    await runTransfer(imported.id, 2, context());
    const ready = await getTransfer(imported.id, caller);
    expect(ready.ok && ready.data.status).toBe("ready");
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
            expect(result.ok && result.data).toEqual([]);
          })
        ).length,
      ).toBe(1);
    } finally {
      await meter.close();
    }
  });

  transferTest(
    "authenticated API imports enforce credential scope and reject an oversized streamed request",
    async () => {
      const accountId = crypto.randomUUID();
      await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES(${accountId}::uuid,'Transfer API fixture','standalone')`;
      await writeKey("grids.v2_preview", true);
      await invalidateSettingsCache(["grids.v2_preview"]);
      try {
        const request = async (scopes: string[], path: string, method: string, body: string | Uint8Array) => {
          const token = await serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: "Transfer fixture", scopes });
          if (!token.ok) throw new Error(token.error.message);
          return router.request(`/api/grids/v2/transfers${path}`, {
            method,
            body: typeof body === "string" ? body : new Uint8Array(body),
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
      } finally {
        await writeKey("grids.v2_preview", false);
        await invalidateSettingsCache(["grids.v2_preview"]);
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
