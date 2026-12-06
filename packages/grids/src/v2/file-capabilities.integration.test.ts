import { afterAll, beforeAll, describe, expect, spyOn } from "bun:test";
import { sql } from "@k2b/cloud";
import { assertCapabilityReview, compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { type CapabilityExecutionContext, ServiceAccountSchema, type User } from "@k2b/cloud/contracts";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { bindProcessApplicationId, clearProcessApplicationId, initializeTestPlatform } from "../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { gridsCapabilities } from "../capabilities";
import { applySchema } from "../engine/schema-change";
import { testUuid } from "../integration-test-utils";
import { startGridsTestSync } from "../sync-test-utils";
import { grantBaseAccess, revokeBaseAccess, updateBaseAccess } from "./access";
import { createBase, deleteBase, openEngine } from "./bases";
import { sweepFileUploads, v2FileActions } from "./file-capabilities";
import * as fileService from "./files";
import { readFile } from "./files";
import { actorIdOf } from "./people";
import { createRecord } from "./records";

const fileTest = testFor("database", "valkey", "rsql", "nats");
const action = v2FileActions["v2.file.upload"];
const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const userOf = (name: string): User => ({
  id: testUuid(),
  uid: `file-capability-${name}`,
  roles: ["user"],
  provider: "local",
  profile: "user",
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
const callerOf = (user: User) => ({ actor: { kind: "user" as const, user }, accessSubject: { type: "user" as const, userId: user.id } });
const contextOf = (user: User, id: string): CapabilityExecutionContext => ({
  ...callerOf(user),
  user,
  locale: "de",
  requestId: testUuid(),
  idempotencyKey: testUuid(),
  origin: "app",
  signal: new AbortController().signal,
  target: { type: "grids.v2_base", id },
});
const metadata = (size = 3) =>
  action.input.parse({
    table: "belege",
    field: "scan",
    file: { name: "scan.pdf", mediaType: "application/pdf", size },
  });
const bodyOf = (size = 3) => new Response(Uint8Array.from({ length: size }, (_, i) => i % 251)).body!;
const pausedBody = () => {
  let release!: () => void;
  let pulled!: () => void;
  const ready = new Promise<void>((resolve) => {
    pulled = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        pulled();
        await gate;
        controller.enqueue(new Uint8Array([0, 1, 2]));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { body, ready, release };
};

describe("Grids v2 file capability", () => {
  const anna = userOf("Anna");
  const ben = userOf("Ben");
  const outsider = userOf("Lia");
  const created: string[] = [];
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  let stopSync: (() => Promise<void>) | undefined;
  const base = async () => {
    const made = must(await createBase({ name: "Belege" }, callerOf(anna)));
    created.push(made.id);
    const engine = must(await openEngine(made.id));
    await applySchema(
      engine,
      { id: `account:${anna.id}` },
      {
        version: 1,
        tables: [{ name: "belege", label: "Belege", fields: [{ name: "scan", type: "file" }], rules: {} }],
      },
      { expectVersion: engine.schema.version, backupName: "before-files" },
    );
    return { id: made.id, engine, context: contextOf(anna, made.id) };
  };
  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql || !testInfra.nats) return;
    database = await useMigratedDatabase("grids_v2_file_capability");
    await initializeTestPlatform("grids");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    stopSync = await startGridsTestSync();
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await writeKey("grids.v2_preview", true);
    await writeKey("grids.max_file_size_mb", 10);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets", "grids.v2_preview", "grids.max_file_size_mb"]);
    for (const user of [anna, ben, outsider])
      await sql`INSERT INTO auth.users
      (id,uid,provider,profile,display_name,given_name,sn) VALUES
      (${user.id}::uuid,${user.uid},'local','user',${user.displayName},${user.givenname},${user.sn})`;
  }, 120_000);
  afterAll(async () => {
    if (!database) return;
    for (const id of created) await deleteBase(id, callerOf(anna)).catch(() => undefined);
    await stopSync?.();
    clearProcessApplicationId();
    await database.drop();
  });

  fileTest("FileRef metadata prepares a stream; publication, lost-reply retry and normal record claims agree", async () => {
    const manifest = compileCapabilityManifest("grids", gridsCapabilities);
    const exposed = manifest.actions.find((entry) => entry.localId === "v2.file.upload");
    expect(exposed).toMatchObject({ target: "v2_base", stream: { direction: "write" } });
    expect(exposed?.inputSchema.properties).toHaveProperty("file");
    const { id, context } = await base();
    const size = 2.5 * 1024 * 1024;
    const input = metadata(size);
    assertCapabilityReview(must(await action.review(input, context)));
    const prepared = must(await action.run(input, context));
    expect(prepared.data.file).toBeNull();
    expect(must(await action.run(input, context)).stream).toEqual(prepared.stream);
    expect(await action.stream.status(prepared.stream, context)).toEqual({ state: "open" });
    const meter = await meterSql();
    let written: Awaited<ReturnType<typeof action.stream.write>> | undefined;
    try {
      const statements = await meter.during(async () => {
        written = await action.stream.write(prepared.stream, bodyOf(size), context);
      });
      expect(statements).toHaveLength(16); // admission, placement and receipt turns; no SQL per body/chunk
    } finally {
      await meter.close();
    }
    if (!written?.data.file) throw new Error("Missing file receipt");
    expect(action.data.parse(written.data).file).toMatchObject({ name: "scan.pdf", type: "application/pdf", size });
    expect(await action.stream.status(prepared.stream, context)).toEqual({ state: "completed", result: written });
    await action.stream.abort(prepared.stream, context);
    let read = false;
    const duplicate = new ReadableStream<Uint8Array>(
      {
        pull() {
          read = true;
        },
      },
      { highWaterMark: 0 },
    );
    expect(await action.stream.write(prepared.stream, duplicate, context)).toEqual(written);
    expect(read).toBe(false);
    const record = must(await createRecord(id, "belege", { scan: written.data.file.ref }, callerOf(anna))).record;
    const download = must(await readFile(id, { table: "belege", record: String(record.id), field: "scan" }, callerOf(anna)));
    expect(new Uint8Array(await new Response(download.stream()).arrayBuffer())).toEqual(
      new Uint8Array(await new Response(bodyOf(size)).arrayBuffer()),
    );
  });

  fileTest("a new idempotency key renews a lost claim while completed retries keep their receipt", async () => {
    const { id, context, engine } = await base();
    const prepared = must(await action.run(metadata(), context));
    const saved = await action.stream.write(prepared.stream, bodyOf(), context);
    const ref = saved.data.file!.ref;
    const claims = must(
      await fileService.checkFileRefs(
        engine,
        engine.schema.tables[0]!,
        { scan: ref },
        {
          baseId: id,
          actor: actorIdOf(context.actor),
        },
      ),
    );
    await fileService.redeemFileClaims(claims);
    expect(await action.stream.status(prepared.stream, context)).toEqual({ state: "completed", result: saved });
    expect(await action.stream.write(prepared.stream, bodyOf(), context)).toEqual(saved);
    expect(await createRecord(id, "belege", { scan: ref }, callerOf(anna))).toMatchObject({
      ok: false,
      error: { code: "FILE_UNCLAIMED" },
    });
    const renewed = must(await action.run(metadata(), { ...context, idempotencyKey: testUuid() }));
    expect((await action.stream.write(renewed.stream, bodyOf(), context)).data.file?.ref).toBe(ref);
    expect(must(await createRecord(id, "belege", { scan: ref }, callerOf(anna))).record.id).toBeGreaterThan(0);
    expect(await engine.store.query("SELECT count(*) AS n FROM grids_files")).toEqual([{ n: 1 }]);
  });

  fileTest("file byte storage leaves the base row lock available", async () => {
    const { id, context, engine } = await base();
    const prepared = must(await action.run(metadata(), context));
    let entered!: () => void;
    let release!: () => void;
    const storing = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const store = fileService.storeUploadedFile;
    const pause = spyOn(fileService, "storeUploadedFile").mockImplementation(async (...args) => {
      const actual = args[1].stageFileChunk.bind(args[1]);
      const stage = spyOn(args[1], "stageFileChunk").mockImplementation(async (...chunk) => {
        await actual(...chunk);
        entered();
        await gate;
      });
      try {
        return await store(...args);
      } finally {
        stage.mockRestore();
      }
    });
    const writing = action.stream.write(prepared.stream, bodyOf(), context);
    const caught = writing.catch((error: unknown) => error);
    await storing;
    try {
      await sql.begin(async (tx) => {
        expect(await tx`SELECT id FROM grids.v2_bases WHERE id=${id}::uuid FOR UPDATE NOWAIT`).toHaveLength(1);
      });
      await action.stream.abort(prepared.stream, context);
    } finally {
      release();
      await caught;
      pause.mockRestore();
    }
    expect(await caught).toMatchObject({ code: "CONFLICT" });
    expect(await action.stream.status(prepared.stream, context)).toEqual({ state: "aborted" });
    // Bytes stored before the final refusal are unreferenced and follow the existing file sweep.
    expect(await engine.store.query("SELECT count(*) AS n FROM grids_files")).toEqual([{ n: 1 }]);
  });

  fileTest("the declared length stops receiving at the first excess chunk", async () => {
    const { context, engine } = await base();
    const prepared = must(await action.run(metadata(3), context));
    let pulls = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (++pulls > 8) controller.close();
          else controller.enqueue(new Uint8Array([0, 1]));
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    await expect(action.stream.write(prepared.stream, body, context)).rejects.toMatchObject({ code: "BAD_INPUT" });
    expect(pulls).toBe(2);
    expect(cancelled).toBe(true);
    expect(await engine.store.query("SELECT sha256 FROM grids_files")).toEqual([]);
    const empty = must(await action.run(metadata(0), { ...context, idempotencyKey: testUuid() }));
    expect((await action.stream.write(empty.stream, bodyOf(0), context)).data.file?.size).toBe(0);
  });

  fileTest("access, generation, schema and the size limit are rechecked after storage before recording a receipt", async () => {
    for (const change of ["permission", "generation", "schema", "limit"] as const) {
      const { id, engine } = await base();
      const grant = must(
        await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.id }, permission: "write", caller: callerOf(anna) }),
      );
      const writer = contextOf(ben, id);
      const prepared = must(await action.run(metadata(), writer));
      const store = fileService.storeUploadedFile;
      const changedAfterStorage = spyOn(fileService, "storeUploadedFile").mockImplementation(async (...args) => {
        const saved = await store(...args);
        if (change === "permission") must(await revokeBaseAccess({ baseId: id, accessId: grant.id, caller: callerOf(anna) }));
        else if (change === "generation") await sql`UPDATE grids.v2_bases SET generation=generation+1 WHERE id=${id}::uuid`;
        else if (change === "limit") {
          await writeKey("grids.max_file_size_mb", 1 / 1024 / 1024);
          await invalidateSettingsCache(["grids.max_file_size_mb"]);
        } else
          await sql.begin(async (tx) => {
            await tx`SELECT id FROM grids.v2_bases WHERE id=${id}::uuid FOR UPDATE`;
            await applySchema(
              engine,
              { id: `account:${anna.id}` },
              {
                ...engine.schema,
                tables: engine.schema.tables.map((table) => ({
                  ...table,
                  fields: [...table.fields, { name: "note", type: "text" as const }],
                })),
              },
              { expectVersion: engine.schema.version, backupName: "before-late-note" },
            );
          });
        return saved;
      });
      try {
        await expect(action.stream.write(prepared.stream, bodyOf(), writer)).rejects.toMatchObject(
          change === "permission" ? { status: 404 } : { code: change === "limit" ? "FILE_TOO_LARGE" : "FILE_UPLOAD_CHANGED" },
        );
      } finally {
        changedAfterStorage.mockRestore();
        if (change === "limit") {
          await writeKey("grids.max_file_size_mb", 10);
          await invalidateSettingsCache(["grids.max_file_size_mb"]);
        }
      }
      const [upload] = await sql<{ file: unknown }[]>`SELECT file FROM grids.v2_file_uploads WHERE id=${prepared.data.uploadId}::uuid`;
      expect(upload?.file).toBeNull();
      expect(await engine.store.query("SELECT count(*) AS n FROM grids_files")).toEqual([{ n: 1 }]);
    }
  });

  fileTest("current grants cover review, prepare and every stream verb; revocation during receive prevents publication", async () => {
    const { id, context, engine } = await base();
    const denied = contextOf(outsider, id);
    expect(await action.run(metadata(), denied)).toMatchObject({ ok: false, error: { status: 404 } });
    const grant = must(
      await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.id }, permission: "write", caller: callerOf(anna) }),
    );
    const writer = contextOf(ben, id);
    const prepared = must(await action.run(metadata(), writer));
    const pending = pausedBody();
    const writing = action.stream.write(prepared.stream, pending.body, writer);
    await pending.ready;
    try {
      must(await revokeBaseAccess({ baseId: id, accessId: grant.id, caller: callerOf(anna) }));
    } finally {
      pending.release();
    }
    await expect(writing).rejects.toMatchObject({ status: 404 });
    expect(await engine.store.query("SELECT sha256 FROM grids_files")).toEqual([]);
    expect(await action.review(metadata(), writer)).toMatchObject({ ok: false, error: { status: 404 } });
    await expect(action.stream.status(prepared.stream, writer)).rejects.toMatchObject({ status: 404 });
    await expect(action.stream.abort(prepared.stream, writer)).rejects.toMatchObject({ status: 404 });
    const readGrant = must(
      await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.id }, permission: "read", caller: callerOf(anna) }),
    );
    expect(await action.run(metadata(), writer)).toMatchObject({ ok: false, error: { status: 403 } });
    await expect(action.stream.write(prepared.stream, bodyOf(), writer)).rejects.toMatchObject({ status: 403 });
    await expect(action.stream.status(prepared.stream, context)).rejects.toMatchObject({ status: 404 }); // another actor cannot take the reservation
    must(await revokeBaseAccess({ baseId: id, accessId: readGrant.id, caller: callerOf(anna) }));
  });

  fileTest("metadata conflicts, wrong size and interrupted bodies never publish; the current setting applies again at write", async () => {
    const { context, engine } = await base();
    expect(await action.run(metadata(10 * 1024 * 1024 + 1), context)).toMatchObject({ ok: false, error: { code: "FILE_TOO_LARGE" } });
    const prepared = must(await action.run(metadata(), context));
    expect(await action.run(metadata(4), context)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    await expect(action.stream.write(prepared.stream, bodyOf(2), context)).rejects.toMatchObject({ code: "BAD_INPUT" });
    await expect(action.stream.write(prepared.stream, bodyOf(4), context)).rejects.toMatchObject({ code: "BAD_INPUT" });
    await expect(
      action.stream.write(
        prepared.stream,
        new ReadableStream({
          start(c) {
            c.error(new Error("broken"));
          },
        }),
        context,
      ),
    ).rejects.toMatchObject({ code: "UPLOAD_ABORTED" });
    expect(await engine.store.query("SELECT sha256 FROM grids_files")).toEqual([]);
    await writeKey("grids.max_file_size_mb", 1 / 1024 / 1024);
    await invalidateSettingsCache(["grids.max_file_size_mb"]);
    try {
      await expect(action.stream.write(prepared.stream, bodyOf(), context)).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });
    } finally {
      await writeKey("grids.max_file_size_mb", 10);
      await invalidateSettingsCache(["grids.max_file_size_mb"]);
    }
    expect(await action.stream.status(prepared.stream, context)).toEqual({ state: "open" });
    expect((await action.stream.write(prepared.stream, bodyOf(), context)).data.file?.size).toBe(3);
  });

  fileTest("Code uploads need an explicit direct Write grant, and revocation also covers the receipt", async () => {
    const { id, context } = await base();
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,handle,title)
      VALUES(${`code:grids.v2_base:${id}`},'code','code-8k2q9m4xwt','File capability') RETURNING id`;
    const serviceAccount = ServiceAccountSchema.parse({
      id: account!.id,
      name: `code:grids.v2_base:${id}`,
      kind: "code",
      status: "active",
      delegatedUserId: null,
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-12-04T12:00:00.000Z",
    });
    const code: CapabilityExecutionContext = {
      ...context,
      actor: { kind: "service_account", serviceAccount, delegatedUser: null, scopes: ["read", "write"] },
      accessSubject: { type: "service_account", serviceAccountId: serviceAccount.id },
      user: null,
    };
    try {
      expect(await action.run(metadata(), code)).toMatchObject({ ok: false, error: { status: 404 } });
      const grant = must(
        await grantBaseAccess({
          baseId: id,
          principal: { type: "service_account", serviceAccountId: serviceAccount.id },
          permission: "read",
          caller: callerOf(anna),
        }),
      );
      expect(await action.run(metadata(), code)).toMatchObject({ ok: false, error: { status: 403 } });
      must(await updateBaseAccess({ baseId: id, accessId: grant.id, permission: "write", caller: callerOf(anna) }));
      const prepared = must(await action.run(metadata(), code));
      const result = await action.stream.write(prepared.stream, bodyOf(), code);
      expect(result.data.file?.size).toBe(3);
      expect(
        must(
          await createRecord(
            id,
            "belege",
            { scan: result.data.file!.ref },
            {
              actor: code.actor,
              accessSubject: code.accessSubject,
            },
          ),
        ).record,
      ).toBeDefined();
      must(await revokeBaseAccess({ baseId: id, accessId: grant.id, caller: callerOf(anna) }));
      await expect(action.stream.status(prepared.stream, code)).rejects.toMatchObject({ status: 404 });
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id=${serviceAccount.id}::uuid`;
    }
  });

  fileTest("concurrent writes serialize the receipt; abort during receive wins without publishing", async () => {
    const { context, engine } = await base();
    const prepared = must(await action.run(metadata(), context));
    const both = await Promise.all([
      action.stream.write(prepared.stream, bodyOf(), context),
      action.stream.write(prepared.stream, bodyOf(), context),
    ]);
    expect(both[0]).toEqual(both[1]);
    expect(await engine.store.query("SELECT count(*) AS n FROM grids_files")).toEqual([{ n: 1 }]);
    const next = must(await action.run(metadata(), { ...context, idempotencyKey: testUuid() }));
    const pending = pausedBody();
    const writing = action.stream.write(next.stream, pending.body, context);
    await pending.ready;
    try {
      await action.stream.abort(next.stream, context);
    } finally {
      pending.release();
    }
    await expect(writing).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await action.stream.status(next.stream, context)).toEqual({ state: "aborted" });
  });

  fileTest("a failure after byte publication but before receipt commit is recoverable by the same reservation", async () => {
    const { context, engine } = await base();
    const prepared = must(await action.run(metadata(), context));
    const store = fileService.storeUploadedFile;
    const fault = spyOn(fileService, "storeUploadedFile").mockImplementation(async (...args) => {
      const saved = await store(...args);
      if (!saved.ok) throw saved.error;
      throw { code: "UNAVAILABLE", message: "Lost receipt transaction", status: 503 };
    });
    try {
      await expect(action.stream.write(prepared.stream, bodyOf(), context)).rejects.toMatchObject({ status: 503 });
    } finally {
      fault.mockRestore();
    }
    expect(await action.stream.status(prepared.stream, context)).toEqual({ state: "open" });
    const saved = await action.stream.write(prepared.stream, bodyOf(), context);
    expect(saved.data.file?.size).toBe(3);
    expect(await engine.store.query("SELECT count(*) AS n FROM grids_files")).toEqual([{ n: 1 }]);
    expect(await action.stream.status(prepared.stream, context)).toEqual({ state: "completed", result: saved });
  });

  fileTest(
    "cancellation, schema change and generation switch during receive leave an open reservation without a published file",
    async () => {
      for (const change of ["cancel", "schema", "generation"] as const) {
        const { id, context, engine } = await base();
        const prepared = must(await action.run(metadata(), context));
        const pending = pausedBody();
        const controller = new AbortController();
        const writing = action.stream.write(prepared.stream, pending.body, { ...context, signal: controller.signal });
        // Attach rejection handling before deliberately aborting an in-flight read.
        const caught = writing.catch((error: unknown) => error);
        await pending.ready;
        try {
          if (change === "cancel") controller.abort();
          else if (change === "generation") await sql`UPDATE grids.v2_bases SET generation=generation+1 WHERE id=${id}::uuid`;
          else
            await applySchema(
              engine,
              { id: `account:${anna.id}` },
              {
                ...engine.schema,
                tables: engine.schema.tables.map((table) => ({
                  ...table,
                  fields: [...table.fields, { name: "note", type: "text" as const }],
                })),
              },
              { expectVersion: engine.schema.version, backupName: "before-note" },
            );
        } finally {
          pending.release();
        }
        if (change === "cancel") expect(await caught).toBeInstanceOf(Error);
        else expect(await caught).toMatchObject({ code: "FILE_UPLOAD_CHANGED" });
        expect(await engine.store.query("SELECT sha256 FROM grids_files")).toEqual([]);
      }
    },
  );

  fileTest("expired reservations refuse all verbs and the scheduled sweep deletes only its bounded page", async () => {
    const { context } = await base();
    const old = must(await action.run(metadata(), context));
    const kept = must(await action.run(metadata(), { ...context, idempotencyKey: testUuid() }));
    await sql`UPDATE grids.v2_file_uploads SET expires_at='2000-01-01' WHERE id=${old.data.uploadId}::uuid`;
    for (const run of [
      () => action.stream.status(old.stream, context),
      () => action.stream.abort(old.stream, context),
      () => action.stream.write(old.stream, bodyOf(), context),
    ])
      await expect(run()).rejects.toMatchObject({ code: "FILE_UPLOAD_EXPIRED" });
    expect(await sweepFileUploads(new Date("2001-01-01T00:00:00Z"))).toBe(1);
    await sql`INSERT INTO grids.v2_file_uploads
      (base_id,operation_key,request_hash,actor_id,subject,generation,schema_version,table_name,field_name,name,media_type,size_bytes,expires_at)
      SELECT ${context.target!.id}::uuid, gen_random_uuid()::text, 'fixture', 'fixture', '{}'::jsonb, 0, 2,
        'belege', 'scan', 'expired', 'application/octet-stream', 0, '2000-01-01'::timestamptz FROM generate_series(1,1001)`;
    expect(await sweepFileUploads(new Date("2001-01-01T00:00:00Z"))).toBe(1000);
    expect(await sweepFileUploads(new Date("2001-01-01T00:00:00Z"))).toBe(1);
    expect(await action.stream.status(kept.stream, context)).toEqual({ state: "open" });
    await writeKey("grids.v2_preview", false);
    await invalidateSettingsCache(["grids.v2_preview"]);
    try {
      expect(await action.run(metadata(), context)).toMatchObject({ ok: false, error: { status: 404 } });
      await expect(action.stream.status(kept.stream, context)).rejects.toMatchObject({ status: 404 });
    } finally {
      await writeKey("grids.v2_preview", true);
      await invalidateSettingsCache(["grids.v2_preview"]);
    }
  });
});
