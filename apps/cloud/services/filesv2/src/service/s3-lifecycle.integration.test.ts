import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { type ProcessSync, sql, startProcessSync, storage } from "@k2b/cloud";
import { resolveDisplayNames } from "@k2b/cloud/server";
import { accountIdentities, secrets } from "@k2b/cloud/services";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { bindProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { migrateGroupLabels } from "../../../core/src/migrate/core/group-labels";
import { migratePosix } from "../../../core/src/migrate/core/posix";
import { testActor, testCall } from "../../test/files-call";
import { assertPrivateDatabase } from "../../test/private-database";
import { ConfigurationSchema } from "../contracts";
import { bindings, type NewBinding } from "../data/bases";
import { operations, prepareFilesLocks, withRootLock } from "../data/operations";
import { migrate } from "../migrate";
import { connectFilegate } from "./filegate-facade";
import { createFilesService } from "./index";
import { createDirectoryLifecycle } from "./lifecycle";
import { S3_ROOT, S3RootClient, storageLocationKey } from "./s3-root";

const suite = suiteFor("s3", "database", "valkey", "nats");
suite("S3 storage lifecycle through the Files administrator service", () => {
  if (testActor.kind !== "user") throw new Error("Expected a person");
  const owner = testActor;
  const administrator: typeof owner = {
    ...owner,
    user: { ...owner.user, id: "10000000-0000-4000-8000-000000000002", uid: "bob", roles: ["user", "admin"] },
  };
  const call = () => ({ ...testCall(administrator), requestId: "s3-lifecycle-request" });
  const config = {
    ...ConfigurationSchema.parse({
      url: "http://filegate.example.test",
      cloud: { enabled: true, root: "cloud", prefix: "", homes: "users", groups: "groups", archive: "archive", autoArchive: false },
      freeipa: { enabled: false, root: "freeipa", prefix: "", homes: "users", groups: "groups", archive: "archive" },
    }),
    token: "test-token",
    tokenConfigured: true,
    unreadable: false,
  };
  let processSync: ProcessSync | undefined;
  let lifecycle: ReturnType<typeof createDirectoryLifecycle>;
  let service: ReturnType<typeof createFilesService>;
  let caseId = 0;
  const root = new S3RootClient(S3_ROOT);
  const home = () => `${config.cloud.prefix}/users/alice`;
  const target = { area: "cloud" as const, kind: "users" as const, name: "alice" };
  /** The whole storage as the inventory shows it, confirmed for deletion. */
  const removeHome = async () => {
    const locationKey = storageLocationKey(config, S3_ROOT, home(), (await bindings.path(S3_ROOT, home()))?.id);
    return lifecycle.deleteDirectory(call(), { ...target, locationKey, confirmPath: home() });
  };
  const filegateCalls: string[] = [];
  const noFilegate: typeof fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      filegateCalls.push(String(input));
      throw new Error("S3 lifecycle must not contact Filegate");
    },
    { preconnect: fetch.preconnect },
  );
  const base = (): NewBinding => ({
    area: "cloud",
    kind: "users",
    identity_id: owner.user.id,
    identity_name: "alice",
    root: S3_ROOT,
    path: home(),
    uid_number: null,
    gid_number: null,
  });
  const provision = () => lifecycle.provisionCandidate(config, base(), administrator.user.id, administrator.user.uid, call());
  const pending = async () => {
    const [row] = await sql<{ id: string }[]>`SELECT id FROM filesv2.operations WHERE state='pending' ORDER BY created_at DESC LIMIT 1`;
    if (!row) throw new Error("Expected pending operation");
    return row.id;
  };
  const fail = async (kind: "receipt" | "audit", active = true) => {
    if (active) await sql`INSERT INTO filesv2.s3_lifecycle_failures VALUES(${kind}) ON CONFLICT DO NOTHING`;
    else await sql`DELETE FROM filesv2.s3_lifecycle_failures WHERE kind=${kind}`;
  };
  const assertDone = async (id: string) => {
    expect(await operations.get(id)).toMatchObject({ state: "complete", error_code: null });
    const rows = await sql<
      { state: string; request_id: string }[]
    >`SELECT state,request_id FROM filesv2.activity WHERE operation_id=${id}::uuid`;
    expect(rows).toEqual([{ state: "done", request_id: "s3-lifecycle-request" }]);
    expect(await sql`SELECT 1 FROM audit.events WHERE target_id=${id} AND target_type='filesv2.directory'`).toHaveLength(1);
    expect(filegateCalls).toEqual([]);
  };

  beforeAll(async () => {
    await assertPrivateDatabase();
    bindProcessApplicationId("filesv2");
    processSync = await startProcessSync({ application: "filesv2" });
    await prepareFilesLocks();
    await sql`CREATE SCHEMA auth`.simple();
    await sql`CREATE SCHEMA settings`.simple();
    await sql`CREATE TABLE auth.users(id uuid PRIMARY KEY,uid text,provider text,profile text,status text NOT NULL DEFAULT 'active',is_admin boolean,account_expires timestamptz,display_name text,avatar_hash text)`.simple();
    await sql`CREATE TYPE auth.permission_level AS ENUM ('none','read','write','admin')`.simple();
    await sql`CREATE TABLE auth.access(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,group_id uuid,service_account_id uuid,authenticated_only boolean DEFAULT false,permission auth.permission_level,created_at timestamptz DEFAULT now())`.simple();
    await sql`CREATE TABLE auth.groups(id uuid PRIMARY KEY,name text,provider text,gid_number integer)`.simple();
    await migrateGroupLabels();
    await migratePosix();
    await sql`CREATE TABLE settings.entries(key text PRIMARY KEY,value text,updated_at timestamptz NOT NULL DEFAULT now(),updated_by uuid)`.simple();
    await sql`INSERT INTO settings.entries(key,value) VALUES ('linux.identity_config',${await secrets.encrypt(JSON.stringify({ enabled: true, rangeStart: 200000, rangeEnd: 200100, homeTemplate: "/home/{username}", loginShell: "/bin/bash" }))})`;
    await migrate();
    const deps = {
      identities: { ...accountIdentities, groups: async () => ({ items: [], nextCursor: null }) },
      bindings,
      readConfiguration: async () => config,
      writeConfiguration: async () => {},
      resetConfiguration: async () => {},
      displayNames: resolveDisplayNames,
      publicOrigin: async () => "https://cloud.example.test",
      userById: async () => null,
      transfer: noFilegate,
      connect: (configuration: typeof config) => connectFilegate(configuration, noFilegate),
    };
    lifecycle = createDirectoryLifecycle(deps);
    service = createFilesService(deps);
    await sql`CREATE TABLE filesv2.s3_lifecycle_failures(kind text PRIMARY KEY)`.simple();
    await sql`CREATE FUNCTION filesv2.reject_s3_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.receipt IS NOT NULL AND OLD.receipt IS NULL AND EXISTS(SELECT 1 FROM filesv2.s3_lifecycle_failures WHERE kind='receipt')
        THEN RAISE EXCEPTION 'injected receipt failure'; END IF; RETURN NEW; END $$`.simple();
    await sql`CREATE TRIGGER reject_s3_receipt BEFORE UPDATE ON filesv2.operations FOR EACH ROW EXECUTE FUNCTION filesv2.reject_s3_receipt()`.simple();
    await sql`CREATE FUNCTION audit.reject_s3_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.target_type='filesv2.directory' AND EXISTS(SELECT 1 FROM filesv2.s3_lifecycle_failures WHERE kind='audit')
        THEN RAISE EXCEPTION 'injected audit failure'; END IF; RETURN NEW; END $$`.simple();
    await sql`CREATE TRIGGER reject_s3_audit BEFORE INSERT ON audit.events FOR EACH ROW EXECUTE FUNCTION audit.reject_s3_audit()`.simple();
  }, 30_000);
  afterAll(async () => {
    try {
      const keys = await sql<
        { object_key: string }[]
      >`SELECT object_key FROM filesv2.s3_revisions UNION SELECT object_key FROM filesv2.s3_object_deletions`;
      for (const { object_key } of keys) await storage.file(object_key).delete();
    } finally {
      await processSync?.stop();
    }
  });
  useTestSettings({
    "storage.endpoint": process.env.CLOUD_TEST_S3_ENDPOINT,
    "storage.region": process.env.CLOUD_TEST_S3_REGION,
    "storage.bucket": process.env.CLOUD_TEST_S3_BUCKET,
    "storage.access_key_id": process.env.CLOUD_TEST_S3_ACCESS_KEY_ID,
    "storage.secret_access_key": process.env.CLOUD_TEST_S3_SECRET_ACCESS_KEY,
    "storage.max_object_bytes": 32 * 1024 ** 2,
    "storage.deleted_object_retention_days": 30,
  });
  beforeEach(async () => {
    await sql`TRUNCATE filesv2.bases,filesv2.operations,filesv2.activity,filesv2.s3_lifecycle_failures,audit.events CASCADE`.simple();
    await sql`TRUNCATE auth.users,auth.groups CASCADE`.simple();
    for (const actor of [owner, administrator])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,is_admin) VALUES(${actor.user.id},${actor.user.uid},'local','user',${actor === administrator})`;
    filegateCalls.length = 0;
    config.cloud.prefix = `lifecycle-${++caseId}`;
  });

  test("provision, inspect, retire, archive, browse, restore and delete keep one S3 binding", async () => {
    const created = await provision();
    await assertDone(created.id);
    const [binding] = await bindings.find(base());
    expect(binding).toMatchObject({ lifecycle: "active", root: S3_ROOT });
    expect(await provision()).toEqual(created);
    const original = await root.put(`${home()}/note.txt`, new Blob(["original bytes"]));
    await root.put(`${home()}/note.txt`, new Blob(["new bytes"]), { onConflict: "overwrite" });
    const revision = (await root.versions(`${home()}/note.txt`))[0]!;
    const inventory = await service.admin(call(), { area: "cloud", kind: "users" });
    expect(inventory.items.find((item) => item.name === "alice")).toMatchObject({ status: "existing", baseId: binding!.id });
    filegateCalls.length = 0; // The mixed inventory also probes the configured Filegate root.
    await lifecycle.retire(call(), target);
    await expect(service.list(testCall(owner), { baseId: `cloud:users:${owner.user.id}`, path: "" })).rejects.toMatchObject({
      code: "retired",
    });
    const revisionKeys = await sql<
      { id: string; object_key: string }[]
    >`SELECT id,object_key FROM filesv2.s3_revisions WHERE entry_id=${original.id} ORDER BY id`;
    await expect(provision()).rejects.toMatchObject({ code: "retired" });
    const archived = await lifecycle.archive(call(), target);
    await assertDone(archived.id);
    expect(
      await sql<
        { id: string; object_key: string }[]
      >`SELECT id,object_key FROM filesv2.s3_revisions WHERE entry_id=${original.id} ORDER BY id`,
    ).toEqual(revisionKeys);
    expect(await bindings.byId(binding!.id)).toMatchObject({ root: S3_ROOT, path: home(), lifecycle: "archived" });
    expect((await lifecycle.archives(call(), { area: "cloud" })).items).toMatchObject([{ id: archived.id, canRestore: true }]);
    const locator = { area: "cloud" as const, archiveId: archived.id, path: "" };
    expect((await lifecycle.adminList(call(), locator)).items).toMatchObject([{ name: "note.txt" }]);
    expect(await lifecycle.adminVersions(call(), { ...locator, path: "note.txt" })).toMatchObject([{ id: revision.id }]);
    const lease = await lifecycle.adminDownload(call(), { ...locator, path: "note.txt" });
    expect(await (await fetch(lease.url)).text()).toBe("new bytes");
    await expect(lifecycle.restore(call(), archived.id, { confirmPath: "wrong" })).rejects.toMatchObject({ code: "confirmation_mismatch" });
    const restored = await lifecycle.restore(call(), archived.id, { confirmPath: home() });
    await assertDone(restored.id);
    expect((await root.stat(`${home()}/note.txt`)).id).toBe(original.id);
    expect(await bindings.byId(binding!.id)).toMatchObject({ lifecycle: "active", root: S3_ROOT });
    const deleted = await removeHome();
    await assertDone(deleted.id);
    expect(await bindings.byId(binding!.id)).toMatchObject({ lifecycle: "deleted" });
    expect(await sql`SELECT 1 FROM filesv2.s3_object_deletions WHERE due_at>now()`).not.toHaveLength(0);
    await expect(provision()).rejects.toMatchObject({ code: "retired" });
  });

  test("an existing Filegate claim cannot be replaced by an S3 claim", async () => {
    const claimed = await bindings.claim({ ...base(), root: config.cloud.root });
    await expect(provision()).rejects.toMatchObject({ code: "binding_conflict" });
    expect(await bindings.byId(claimed[0]!.id)).toEqual(claimed[0]!);
    await expect(root.stat(home())).rejects.toMatchObject({ status: 404 });
    expect(filegateCalls).toEqual([]);
  });

  test("a replacement identity and a new destination never take over archived data", async () => {
    await provision();
    const archived = await lifecycle.archive(call(), target);
    const replacement = await root.mkdir(home());
    await expect(lifecycle.restore(call(), archived.id, { confirmPath: home() })).rejects.toMatchObject({ code: "path_conflict" });
    expect((await root.stat(home())).id).toBe(replacement.id);
    await root.remove(home());
    await sql`UPDATE auth.users SET uid='renamed' WHERE id=${owner.user.id}`;
    await expect(lifecycle.restore(call(), archived.id, { confirmPath: home() })).rejects.toMatchObject({ code: "identity_unknown" });
    expect(await root.stat(archived.path!)).toMatchObject({ directory: true });
  });

  test("archived storage remains inspectable after its owner is deleted", async () => {
    await provision();
    await root.put(`${home()}/note.txt`, new Blob(["retained"]));
    const archived = await lifecycle.archive(call(), target);
    await sql`DELETE FROM auth.users WHERE id=${owner.user.id}`;
    expect((await lifecycle.adminList(call(), { area: "cloud", archiveId: archived.id, path: "" })).items).toHaveLength(1);
    await expect(lifecycle.restore(call(), archived.id, { confirmPath: home() })).rejects.toMatchObject({ code: "identity_incomplete" });
    const deleted = await lifecycle.deleteArchive(call(), archived.id, { confirmPath: archived.path! });
    await assertDone(deleted.id);
  });

  test("an existing S3 group uses the same lifecycle and keeps its binding", async () => {
    const groupId = "10000000-0000-4000-8000-000000000003";
    await sql`INSERT INTO auth.groups(id,name,provider,gid_number) VALUES(${groupId},'team','local',220001)`;
    const group: NewBinding = {
      ...base(),
      kind: "groups",
      identity_id: groupId,
      identity_name: "team",
      path: `${config.cloud.prefix}/groups/team`,
      gid_number: 220001,
    };
    const created = await lifecycle.provisionCandidate(config, group, administrator.user.id, administrator.user.uid, call());
    await assertDone(created.id);
    expect(await lifecycle.provision(call(), { area: "cloud", kind: "groups", identityId: groupId })).toMatchObject({ id: created.id });
    const archived = await lifecycle.archive(call(), { area: "cloud", kind: "groups", name: "team" });
    await lifecycle.restore(call(), archived.id, { confirmPath: group.path });
    expect((await bindings.find(group))[0]).toMatchObject({ lifecycle: "active", root: S3_ROOT });
    config.cloud.autoArchive = true;
    try {
      await sql`UPDATE auth.groups SET gid_number=NULL WHERE id=${groupId}`;
      expect(await lifecycle.maintain()).toMatchObject({ archived: 0 });
      expect((await bindings.find(group))[0]).toMatchObject({ lifecycle: "active" });
      await sql`DELETE FROM auth.groups WHERE id=${groupId}`;
      expect(await lifecycle.maintain()).toMatchObject({ archived: 1 });
    } finally {
      config.cloud.autoArchive = false;
    }
  });

  test("a group without a Linux number resumes its creation, archives and restores", async () => {
    const groupId = "10000000-0000-4000-8000-000000000004";
    await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${groupId},'plain','local')`;
    const group: NewBinding = {
      ...base(),
      kind: "groups",
      identity_id: groupId,
      identity_name: "plain",
      path: `${config.cloud.prefix}/groups/plain`,
    };
    await fail("receipt");
    await expect(lifecycle.provisionCandidate(config, group, administrator.user.id, administrator.user.uid, call())).rejects.toThrow();
    const id = await pending();
    await fail("receipt", false);
    expect(await lifecycle.retry(call(), id)).toMatchObject({ id, state: "complete" });
    await assertDone(id);
    await root.put(`${group.path}/note.txt`, new Blob(["kept"]));
    const archived = await lifecycle.archive(call(), { area: "cloud", kind: "groups", name: "plain" });
    const restored = await lifecycle.restore(call(), archived.id, { confirmPath: group.path });
    await assertDone(restored.id);
    expect((await bindings.find(group))[0]).toMatchObject({ lifecycle: "active", root: S3_ROOT, gid_number: null });
    expect(await (await root.contentRaw(`${group.path}/note.txt`)).text()).toBe("kept");
  });

  test("a pending step and an archive survive another Filegate address, or none", async () => {
    const saved = { url: config.url, token: config.token, tokenConfigured: config.tokenConfigured };
    try {
      await provision();
      await root.put(`${home()}/note.txt`, new Blob(["kept"]));
      await fail("receipt");
      await expect(lifecycle.archive(call(), target)).rejects.toThrow();
      const id = await pending();
      await fail("receipt", false);
      config.url = "http://other.example.test";
      expect(await lifecycle.retry(call(), id)).toMatchObject({ id, state: "complete" });
      Object.assign(config, { url: "", token: "", tokenConfigured: false });
      expect((await lifecycle.archives(call(), { area: "cloud" })).items).toMatchObject([{ id, canRestore: true }]);
      await lifecycle.restore(call(), id, { confirmPath: home() });
      expect(await (await root.contentRaw(`${home()}/note.txt`)).text()).toBe("kept");
      const deleted = await removeHome();
      await assertDone(deleted.id);
    } finally {
      Object.assign(config, saved);
    }
  });

  test("maintenance recovers committed receipts and auto-archives only deleted identities", async () => {
    await provision();
    await fail("audit");
    await expect(lifecycle.archive(call(), target)).rejects.toThrow();
    const id = await pending();
    await fail("audit", false);
    expect(await lifecycle.maintain()).toMatchObject({ processed: 1, pending: 0 });
    await assertDone(id);
    await lifecycle.restore(call(), id, { confirmPath: home() });
    config.cloud.autoArchive = true;
    try {
      await lifecycle.maintain();
      expect(await root.stat(home())).toMatchObject({ directory: true });
      await sql`DELETE FROM auth.users WHERE id=${owner.user.id}`;
      expect(await lifecycle.maintain()).toMatchObject({ archived: 1 });
      expect((await bindings.find(base()))[0]).toMatchObject({ root: S3_ROOT, lifecycle: "archived" });
    } finally {
      config.cloud.autoArchive = false;
    }
  });

  test("an automatic archive interrupted before its move finishes with the next maintenance run", async () => {
    await provision();
    await root.put(`${home()}/note.txt`, new Blob(["kept"]));
    await sql`DELETE FROM auth.users WHERE id=${owner.user.id}`;
    config.cloud.autoArchive = true;
    try {
      await fail("receipt");
      expect(await lifecycle.maintain()).toMatchObject({ archived: 0, pending: 1 });
      const id = await pending();
      expect(await root.stat(home())).toMatchObject({ directory: true });
      await fail("receipt", false);
      expect(await lifecycle.maintain()).toMatchObject({ archived: 1 });
      const archived = (await operations.get(id))!;
      expect(archived).toMatchObject({ state: "complete", error_code: null });
      expect(await (await root.contentRaw(`${archived.target}/note.txt`)).text()).toBe("kept");
      expect((await bindings.find(base()))[0]).toMatchObject({ lifecycle: "archived" });
    } finally {
      config.cloud.autoArchive = false;
    }
  });

  test("a restore that moved but did not finish keeps both of its paths from another operation", async () => {
    await provision();
    await root.put(`${home()}/note.txt`, new Blob(["kept"]));
    const archived = await lifecycle.archive(call(), target);
    await fail("audit");
    await expect(lifecycle.restore(call(), archived.id, { confirmPath: home() })).rejects.toThrow();
    const id = await pending();
    expect(await root.stat(home())).toMatchObject({ directory: true });
    await fail("audit", false);
    await expect(removeHome()).rejects.toMatchObject({
      code: "operation_pending",
    });
    expect((await service.admin(call(), { area: "cloud", kind: "users" })).items.find((item) => item.name === "alice")).toMatchObject({
      status: "unknown",
      reason: "operation_pending",
      operationId: id,
      actions: { delete: false, archive: false },
    });
    filegateCalls.length = 0; // The mixed inventory also probes the configured Filegate root.
    expect(await lifecycle.maintain()).toMatchObject({ processed: 1, pending: 0 });
    await assertDone(id);
    expect((await bindings.find(base()))[0]).toMatchObject({ lifecycle: "active" });
    const deleted = await removeHome();
    await assertDone(deleted.id);
  });

  test("legacy uncertain operations cannot acquire the new retry guarantee", async () => {
    await fail("receipt");
    await expect(provision()).rejects.toThrow();
    const id = await pending();
    await sql`UPDATE filesv2.activity SET detail=detail-'s3_atomic_receipt' WHERE operation_id=${id}::uuid`;
    await fail("receipt", false);
    await expect(lifecycle.retry(call(), id)).rejects.toMatchObject({ code: "operation_unresolved" });
    await expect(root.stat(home())).rejects.toMatchObject({ status: 404 });
  });

  test("bound S3 storage remains usable and administrable with local Linux identities disabled", async () => {
    await provision();
    const [setting] = await sql<{ value: string }[]>`SELECT value FROM settings.entries WHERE key='linux.identity_config'`;
    await sql`UPDATE settings.entries SET value=${await secrets.encrypt(JSON.stringify({ enabled: false, rangeStart: 200000, rangeEnd: 200100, homeTemplate: "/home/{username}", loginShell: "/bin/bash" }))} WHERE key='linux.identity_config'`;
    try {
      expect((await service.bases(testCall(owner))).items).toMatchObject([{ status: "existing" }]);
      expect((await service.list(testCall(owner), { baseId: `cloud:users:${owner.user.id}`, path: "" })).items).toEqual([]);
      const archived = await lifecycle.archive(call(), target);
      await lifecycle.restore(call(), archived.id, { confirmPath: home() });
      expect(filegateCalls).toEqual([]);
    } finally {
      await sql`UPDATE settings.entries SET value=${setting!.value} WHERE key='linux.identity_config'`;
    }
  });

  test("receipt failure rolls back creation; retry resumes the same operation", async () => {
    await fail("receipt");
    await expect(provision()).rejects.toThrow();
    const id = await pending();
    await expect(root.stat(home())).rejects.toMatchObject({ status: 404 });
    expect(await operations.get(id)).toMatchObject({ receipt: null });
    await fail("receipt", false);
    expect(await lifecycle.retry(call(), id)).toMatchObject({ id, state: "complete" });
    await assertDone(id);
  });

  test("an interrupted file deletion never takes a later edit; only a new confirmation deletes it", async () => {
    await provision();
    const path = `${home()}/plan.txt`;
    await root.put(path, new Blob(["first draft"]));
    const shown = async () => {
      const page = await lifecycle.adminList(call(), { ...target, path: "" });
      const { entryId, revision } = page.items[0]!;
      return { ...target, path: "plan.txt", locationKey: page.locationKey, confirmPath: path, entryId, revision };
    };
    const first = await shown();
    const { entryId: _id, revision: _revision, ...unspecific } = first;
    await fail("receipt");
    await expect(lifecycle.adminDelete(call(), first)).rejects.toThrow();
    const id = await pending();
    await fail("receipt", false);
    // The owner's access follows the storage's own path, so the file stays editable meanwhile.
    const edited = await root.put(path, new Blob(["second draft"]), { onConflict: "overwrite" });
    await expect(lifecycle.retry(call(), id)).rejects.toMatchObject({ code: "source_changed" });
    expect(await lifecycle.maintain()).toMatchObject({ processed: 1 });
    expect(await (await root.contentRaw(path)).text()).toBe("second draft");
    // The removal itself checks the locked entry, also when the edit lands after the operation looked.
    const op = (await operations.get(id))!;
    await expect(root.withLifecycleReceipt(operations.s3Receipt(op)).remove(path, true)).rejects.toMatchObject({ code: "source_changed" });
    expect((await root.stat(path)).revision).toBe(edited.revision!);
    // Repeating the first request, with or without what it showed, stays a request for the first draft.
    for (const repeated of [first, unspecific])
      await expect(lifecycle.adminDelete(call(), repeated)).rejects.toMatchObject({ code: "source_changed" });
    expect((await operations.get(id))!.snapshot).toEqual(op.snapshot);
    expect((await root.stat(path)).revision).toBe(edited.revision!);
    // The page read again shows the edit, and its confirmation is a deletion of its own.
    const deleted = await lifecycle.adminDelete(call(), await shown());
    expect(deleted.id).not.toBe(id);
    await assertDone(deleted.id);
    await expect(root.stat(path)).rejects.toMatchObject({ status: 404 });
    expect(await operations.get(id)).toBeNull();
    expect(
      await sql<
        { operation_id: string; state: string; revision_before: string }[]
      >`SELECT operation_id,state,revision_before FROM filesv2.activity WHERE action='item.purge' ORDER BY id`,
    ).toEqual([
      { operation_id: id, state: "not_done", revision_before: op.snapshot!.revision! },
      { operation_id: deleted.id, state: "done", revision_before: edited.revision! },
    ]);
  });

  test("a deletion confirmed for an older state is refused before anything is recorded", async () => {
    await provision();
    const path = `${home()}/plan.txt`;
    await root.put(path, new Blob(["first draft"]));
    const page = await lifecycle.adminList(call(), { ...target, path: "" });
    const { entryId, revision } = page.items[0]!;
    const confirmation = { ...target, path: "plan.txt", locationKey: page.locationKey, confirmPath: path };
    await root.put(path, new Blob(["second draft"]), { onConflict: "overwrite" });
    await expect(lifecycle.adminDelete(call(), { ...confirmation, entryId, revision })).rejects.toMatchObject({ code: "source_changed" });
    await root.remove(path);
    await root.mkdir(path);
    await expect(lifecycle.adminDelete(call(), { ...confirmation, entryId, revision })).rejects.toMatchObject({ code: "source_changed" });
    expect(await root.stat(path)).toMatchObject({ directory: true });
    expect(await sql`SELECT 1 FROM filesv2.operations WHERE action='delete'`).toHaveLength(0);
  });

  test("a large deletion closes its trash records page by page and goes on after an interruption", async () => {
    await provision();
    await root.put(`${home()}/note.txt`, new Blob(["gone"]));
    const [binding] = await bindings.find(base());
    const record = (n: number) => `30000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
    // Three pages of 50, the last one with 20.
    for (let n = 1; n <= 120; n++)
      await sql`INSERT INTO filesv2.trash(id,base_id,user_id,root,original,trashed,directory,snapshot,state,server_url)
        VALUES(${record(n)}::uuid,${binding!.id}::uuid,${owner.user.id}::uuid,${S3_ROOT},${`old-${n}.txt`},${`trash/${record(n)}`},false,NULL,'trashed',${S3_ROOT})`;
    await sql`CREATE FUNCTION filesv2.reject_trash_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.state='gone' AND NEW.original='old-70.txt' THEN RAISE EXCEPTION 'injected trash failure'; END IF; RETURN NEW; END $$`.simple();
    await sql`CREATE TRIGGER reject_trash_record BEFORE UPDATE ON filesv2.trash FOR EACH ROW EXECUTE FUNCTION filesv2.reject_trash_record()`.simple();
    const left = async () => (await sql`SELECT 1 FROM filesv2.trash WHERE state='trashed'`).length;
    try {
      await expect(removeHome()).rejects.toThrow("injected trash failure");
      const id = await pending();
      // The storage is gone and the receipt says so; the first page of records stays closed.
      await expect(root.stat(home())).rejects.toMatchObject({ status: 404 });
      expect((await operations.get(id))!.receipt).toEqual({ deleted: true });
      expect(await left()).toBe(70);
      await sql`DROP TRIGGER reject_trash_record ON filesv2.trash`.simple();
      expect(await lifecycle.retry(call(), id)).toMatchObject({ id, state: "complete" });
      await assertDone(id);
      expect(await left()).toBe(0);
      expect(await sql`SELECT 1 FROM filesv2.trash WHERE state='gone'`).toHaveLength(120);
    } finally {
      await sql`DROP TRIGGER IF EXISTS reject_trash_record ON filesv2.trash`.simple();
      await sql`DROP FUNCTION filesv2.reject_trash_record()`.simple();
      await sql`TRUNCATE filesv2.trash CASCADE`.simple();
    }
  });

  for (const action of ["archive", "restore", "delete"] as const) {
    test(`receipt failure rolls back ${action}, including deletion scheduling`, async () => {
      await provision();
      await root.put(`${home()}/note.txt`, new Blob(["kept"]));
      const archived = action === "restore" ? await lifecycle.archive(call(), target) : null;
      const run = () =>
        action === "archive"
          ? lifecycle.archive(call(), target)
          : action === "restore"
            ? lifecycle.restore(call(), archived!.id, { confirmPath: home() })
            : removeHome();
      const deletionQueue = (await sql`SELECT 1 FROM filesv2.s3_object_deletions`).length;
      await fail("receipt");
      await expect(run()).rejects.toThrow();
      const id = await pending();
      expect(await operations.get(id)).toMatchObject({ receipt: null });
      const source = action === "restore" ? archived!.path! : home();
      expect(await (await root.contentRaw(`${source}/note.txt`)).text()).toBe("kept");
      if (action === "delete") expect(await sql`SELECT 1 FROM filesv2.s3_object_deletions`).toHaveLength(deletionQueue);
      await fail("receipt", false);
      await lifecycle.retry(call(), id);
      await assertDone(id);
    });
  }

  for (const action of ["create", "archive", "restore", "delete"] as const) {
    test(`committed ${action} receipt survives failed audit and repeated retries`, async () => {
      if (action !== "create") await provision();
      const archived = action === "restore" ? await lifecycle.archive(call(), target) : null;
      await fail("audit");
      const run = () =>
        action === "create"
          ? provision()
          : action === "archive"
            ? lifecycle.archive(call(), target)
            : action === "restore"
              ? lifecycle.restore(call(), archived!.id, { confirmPath: home() })
              : removeHome();
      await expect(run()).rejects.toThrow();
      const id = await pending();
      const op = await operations.get(id);
      expect(op?.receipt).not.toBeNull();
      if (action === "delete") await expect(root.stat(home())).rejects.toMatchObject({ status: 404 });
      await fail("audit", false);
      await lifecycle.retry(call(), id);
      await lifecycle.retry(call(), id);
      await assertDone(id);
    });
  }

  test("ordinary users are denied before any S3 administration", async () => {
    const created = await provision();
    await root.put(`${home()}/note.txt`, new Blob(["private"]));
    const denied = testCall(owner);
    for (const run of [
      () => lifecycle.provision(denied, { area: "cloud", kind: "users", identityId: owner.user.id }),
      () => lifecycle.retire(denied, target),
      () => lifecycle.archive(denied, target),
      () => lifecycle.adminList(denied, { ...target, path: "" }),
      () => lifecycle.archives(denied, { area: "cloud" }),
      () => lifecycle.deleteDirectory(denied, { ...target, confirmPath: home() }),
      () => lifecycle.retry(denied, created.id),
      () => lifecycle.adminDownload(denied, { ...target, path: "note.txt" }),
      () => lifecycle.adminVersions(denied, { ...target, path: "note.txt" }),
      () => lifecycle.adminDeleteVersion(denied, { ...target, path: "note.txt", id: created.id, confirmPath: `${home()}/note.txt` }),
    ])
      await expect(run()).rejects.toMatchObject({ code: "admin_required" });
    expect(await root.stat(home())).toMatchObject({ directory: true });
    const archive = await lifecycle.archive(call(), target);
    await expect(lifecycle.restore(denied, archive.id, { confirmPath: home() })).rejects.toMatchObject({ code: "admin_required" });
    await expect(lifecycle.deleteArchive(denied, archive.id, { confirmPath: archive.path! })).rejects.toMatchObject({
      code: "admin_required",
    });
    expect(filegateCalls).toEqual([]);
  });

  test("concurrent archive attempts have one effect and one receipt", async () => {
    await provision();
    const attempts = await Promise.allSettled(Array.from({ length: 8 }, () => lifecycle.archive(call(), target)));
    expect(attempts.some((result) => result.status === "fulfilled")).toBe(true);
    for (const attempt of attempts) if (attempt.status === "rejected") expect(attempt.reason).toMatchObject({ code: "operation_busy" });
    const archived = await lifecycle.archive(call(), target);
    await assertDone(archived.id);
    expect(await sql`SELECT 1 FROM filesv2.operations WHERE action='archive'`).toHaveLength(1);
  });

  test("a held root rejects conflicting lifecycle work without mutation", async () => {
    await provision();
    await withRootLock(S3_ROOT, async () => {
      await expect(lifecycle.archive(call(), target)).rejects.toMatchObject({ code: "operation_busy" });
      expect(await root.stat(home())).toMatchObject({ directory: true });
    });
    expect(await sql`SELECT 1 FROM filesv2.operations WHERE action='archive'`).toHaveLength(0);
  });

  test("archival statement count stays constant as a subtree grows; report reproducible timings", async () => {
    await provision();
    const meter = await meterSql();
    try {
      const measure = async (entries: number) => {
        await sql`INSERT INTO filesv2.s3_entries(root,path,parent,directory)
          SELECT ${S3_ROOT},${home()}||'/folder-'||n,${home()},true FROM generate_series(1,${entries}) n ON CONFLICT DO NOTHING`;
        const samples: { ms: number; statements: number }[] = [];
        for (let i = 0; i < 4; i++) {
          let archiveId = "";
          const start = performance.now();
          const statements = await meter.during(async () => {
            archiveId = (await lifecycle.archive(call(), target)).id;
          });
          if (i > 0) samples.push({ ms: performance.now() - start, statements: statements.length });
          await lifecycle.restore(call(), archiveId, { confirmPath: home() });
        }
        return samples;
      };
      const small = await measure(1);
      const large = await measure(1000);
      expect([...small, ...large].map((sample) => sample.statements)).toEqual(Array(6).fill(71));
      console.info(
        "S3 lifecycle archive benchmark (one warmup, three samples; 1 and 1000 descendant folders)",
        JSON.stringify({ small, large }),
      );
      expect(filegateCalls).toEqual([]);
    } finally {
      await meter.close();
    }
  }, 30_000);
});
