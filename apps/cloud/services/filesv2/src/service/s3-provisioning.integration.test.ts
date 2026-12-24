import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { type ProcessSync, sql, startProcessSync, storage } from "@k2b/cloud";
import { type RequestActor, resolveDisplayNames } from "@k2b/cloud/server";
import { accountIdentities, secrets } from "@k2b/cloud/services";
import { set } from "@k2b/cloud/services/settings";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { DirectSession } from "@k2b/filegate/utils";
import { bindProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { migrateGroupLabels } from "../../../core/src/migrate/core/group-labels";
import { migratePosix } from "../../../core/src/migrate/core/posix";
import { testActor, testCall } from "../../test/files-call";
import { assertPrivateDatabase } from "../../test/private-database";
import { ConfigurationSchema } from "../contracts";
import { type Binding, bindings } from "../data/bases";
import { homeProvisioning } from "../data/home-provisioning";
import { operations, prepareFilesLocks, withRootLock } from "../data/operations";
import { migrate } from "../migrate";
import { connectFilegate, FilesRoot } from "./filegate-facade";
import { createFilesService } from "./index";
import { S3_ROOT, S3RootClient } from "./s3-root";
import { handleS3SessionRequest } from "./s3-sessions";

const id = (n: number) => `20000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const actor = (n: number, admin = false): Extract<RequestActor, { kind: "user" }> => {
  if (testActor.kind !== "user") throw new Error("Expected a person");
  return { kind: "user", user: { ...testActor.user, id: id(n), uid: `person${n}`, roles: admin ? ["user", "admin"] : ["user"] } };
};
const owner = actor(1);
const other = actor(2);
const admin = actor(3, true);
const ipaMember: typeof other = {
  ...other,
  user: {
    ...other.user,
    provider: "ipa",
    ipa: {
      uidNumber: null,
      phone: null,
      employeeType: null,
      mobile: null,
      address: { street: null, postalCode: null, city: null, state: null },
      passwordExpires: null,
      lastLoginIpa: null,
      syncedAt: null,
      sshPublicKeys: [],
      sshFingerprints: [],
    },
  },
};
const suite = suiteFor("s3", "database", "valkey", "nats");
suite("Normal local Files creation uses S3 without Linux identities", () => {
  let processSync: ProcessSync | undefined;
  let caseId = 0;
  let uploadSequence = 0;
  const config = {
    ...ConfigurationSchema.parse({
      url: "",
      cloud: {
        enabled: true,
        autoCreate: true,
        autoArchive: false,
        root: "cloud",
        prefix: "",
        homes: "users",
        groups: "groups",
        archive: "archive",
      },
      freeipa: { enabled: false, root: "freeipa", prefix: "", homes: "users", groups: "groups", archive: "archive" },
    }),
    token: "",
    tokenConfigured: false,
    unreadable: false,
  };
  const root = new S3RootClient(S3_ROOT);
  const baseId = (person = owner) => `cloud:users:${person.user.id}`;
  const path = (person = owner) => `${config.cloud.prefix}/users/${person.user.uid}`;
  const requests: string[] = [];
  let legacy: "absent" | "existing" | "unavailable" | "unauthorized" | "root_missing" = "absent";
  const transport: typeof fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      requests.push(url.pathname);
      if (legacy === "unavailable") throw new Error("Filegate connection lost");
      if (legacy === "unauthorized") return Response.json({ code: "forbidden" }, { status: 403 });
      if (legacy === "root_missing") return Response.json({ code: "not_found" }, { status: 404 });
      if (url.pathname === "/v1/roots/cloud")
        return Response.json({
          name: "cloud",
          execution: false,
          managed: true,
          stableIds: true,
          index: { enabled: false },
          versioning: { enabled: false },
        });
      const node = (path: string) => ({
        root: "cloud",
        path,
        directory: true,
        uid: 99,
        gid: 99,
        mode: "0700",
        size: 0,
        modified: "2026-01-01T00:00:00Z",
      });
      if (url.pathname === "/v1/roots/cloud/entries")
        return Response.json({ items: legacy === "existing" ? [node(`${url.searchParams.get("path")}/team`)] : [], next: null });
      if (legacy === "absent") return Response.json({ code: "not_found" }, { status: 404 });
      return Response.json({
        root: "cloud",
        path: url.searchParams.get("path"),
        directory: true,
        uid: 99,
        gid: 99,
        mode: "0700",
        size: 0,
        modified: "2026-01-01T00:00:00Z",
      });
    },
    { preconnect: fetch.preconnect },
  );
  const makeService = (customBindings = bindings) =>
    createFilesService({
      identities: accountIdentities,
      bindings: customBindings,
      displayNames: resolveDisplayNames,
      readConfiguration: async () => config,
      writeConfiguration: async () => {},
      resetConfiguration: async () => {},
      publicOrigin: async () => "https://cloud.example.test",
      userById: async () => null,
      transfer: transport,
      connect: (configuration, signal) => connectFilegate(configuration, transport, signal),
    });
  const service = makeService();
  const browser: typeof fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      if (init?.body instanceof Blob) headers.set("content-length", String(init.body.size));
      return handleS3SessionRequest(url.pathname.split("/").at(-1)!, new Request(url, { ...init, headers }));
    },
    { preconnect: fetch.preconnect },
  );
  const setting = async (key: string, value: unknown) => {
    const encrypted = await secrets.encrypt(value);
    await sql`INSERT INTO settings.entries(key,value) VALUES(${key},${encrypted}) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`;
  };
  beforeAll(async () => {
    await assertPrivateDatabase();
    bindProcessApplicationId("filesv2");
    processSync = await startProcessSync({ application: "filesv2" });
    await prepareFilesLocks();
    await sql`CREATE SCHEMA auth`.simple();
    await sql`CREATE SCHEMA settings`.simple();
    await sql`CREATE TABLE auth.users(id uuid PRIMARY KEY,uid text,provider text,profile text,status text NOT NULL DEFAULT 'active',is_admin boolean,account_expires timestamptz,display_name text,avatar_hash text)`.simple();
    await sql`CREATE TABLE auth.groups(id uuid PRIMARY KEY,name text,provider text,gid_number integer,UNIQUE(provider,name))`.simple();
    await sql`CREATE TYPE auth.permission_level AS ENUM ('none','read','write','admin')`.simple();
    await sql`CREATE TABLE auth.access(id uuid PRIMARY KEY,user_id uuid,group_id uuid,service_account_id uuid,authenticated_only boolean DEFAULT false,permission auth.permission_level,created_at timestamptz DEFAULT now())`.simple();
    await sql`CREATE TABLE auth.user_groups_v2(user_id uuid,group_id uuid)`.simple();
    await sql`CREATE TABLE auth.group_groups_v2(parent_group_id uuid,child_group_id uuid)`.simple();
    await sql`CREATE TABLE settings.entries(key text PRIMARY KEY,value text,updated_at timestamptz DEFAULT now(),updated_by uuid)`.simple();
    await migrateGroupLabels();
    await migratePosix();
    await migrate();
  }, 30_000);
  useTestSettings({
    "storage.endpoint": process.env.CLOUD_TEST_S3_ENDPOINT,
    "storage.region": process.env.CLOUD_TEST_S3_REGION,
    "storage.bucket": process.env.CLOUD_TEST_S3_BUCKET,
    "storage.access_key_id": process.env.CLOUD_TEST_S3_ACCESS_KEY_ID,
    "storage.secret_access_key": process.env.CLOUD_TEST_S3_SECRET_ACCESS_KEY,
    "storage.max_object_bytes": 32 * 1024 ** 2,
    "storage.deleted_object_retention_days": 30,
    "app.url": "https://cloud.example.test",
  });
  beforeEach(async () => {
    await sql`TRUNCATE filesv2.bases,filesv2.operations,filesv2.home_provisioning,auth.users,auth.groups,auth.user_groups_v2,auth.group_groups_v2,auth.personal_groups CASCADE`.simple();
    config.url = "";
    config.token = "";
    config.tokenConfigured = false;
    config.unreadable = false;
    config.cloud.enabled = true;
    config.cloud.autoCreate = true;
    config.cloud.newStorage = undefined;
    config.cloud.prefix = `new-local-${++caseId}`;
    requests.length = 0;
    uploadSequence = 0;
    legacy = "absent";
    await setting(
      "linux.identity_config",
      JSON.stringify({ enabled: false, rangeStart: 200000, rangeEnd: 200100, homeTemplate: "/home/{username}", loginShell: "/bin/bash" }),
    );
    await setting("freeipa.enable", false);
    for (const person of [owner, other, admin])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,is_admin) VALUES(${person.user.id},${person.user.uid},'local','user',${person === admin})`;
  });
  afterAll(async () => {
    const keys = await sql<
      { object_key: string }[]
    >`SELECT object_key FROM filesv2.s3_revisions UNION SELECT object_key FROM filesv2.s3_upload_sessions`;
    await Promise.all(
      keys.map(({ object_key }) =>
        storage
          .file(object_key)
          .delete()
          .catch(() => {}),
      ),
    );
    await processSync?.stop();
  });
  const upload = async (person: typeof owner, selectedBase: string, name: string, contents: string) => {
    const body = new Blob([contents]);
    const opened = await service.upload(testCall(person), {
      baseId: selectedBase,
      path: name,
      size: body.size,
      onConflict: "error",
      idempotencyKey: id(1000 + caseId * 10 + ++uploadSequence),
    });
    await new DirectSession(opened.url!, browser).upload(body);
    return service.commitUpload(testCall(person), { baseId: selectedBase, id: opened.id });
  };
  /** Filegate beside the bucket. Most cases here are about an installation that chose the bucket for new storage. */
  const configureLegacy = (newStorage: "filegate" | "s3" | "unset" = "s3") => {
    config.cloud.newStorage = newStorage === "unset" ? undefined : newStorage;
    config.url = "http://filegate.example.test";
    config.token = "test-token";
    config.tokenConfigured = true;
  };
  // Advance the one shared budget without sleeping or depending on the test runner's clock.
  const withInventoryDeadline = async <T>(run: (expire: () => void) => Promise<T>) => {
    const controller = new AbortController();
    let now = Date.parse("2026-01-01T00:00:00Z");
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const clock = spyOn(Date, "now").mockImplementation(() => now);
    const timer = spyOn(AbortSignal, "timeout").mockImplementation((ms) => (ms === 5_000 ? controller.signal : timeout(ms)));
    try {
      return await run(() => {
        now += 5_000;
        controller.abort(new DOMException("Inventory budget exhausted", "TimeoutError"));
      });
    } finally {
      timer.mockRestore();
      clock.mockRestore();
    }
  };

  test("account event creates one S3 home; owner uploads and downloads, outsiders cannot access it", async () => {
    const provisioned = await service.provisionUserHome(owner.user.id, { eventId: id(90) });
    expect(provisioned).toMatchObject({ state: "done", area: "cloud" });
    expect(await service.provisionUserHome(owner.user.id, { eventId: id(91) })).toEqual(provisioned);
    expect((await service.bases(testCall(owner))).items).toMatchObject([{ id: baseId(), status: "existing" }]);
    await upload(owner, baseId(), "note.txt", "S3 bytes without POSIX");
    const downloaded = await service.download(testCall(owner), { baseId: baseId(), path: "note.txt" });
    expect(await (await fetch(downloaded.url)).text()).toBe("S3 bytes without POSIX");
    await expect(service.list(testCall(other), { baseId: baseId() })).rejects.toMatchObject({ code: "not_found" });
    await expect(
      service.upload(testCall(other), { baseId: baseId(), path: "attack", size: 1, onConflict: "error", idempotencyKey: id(200) }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(service.provision(testCall(owner), { area: "cloud", kind: "users", identityId: other.user.id })).rejects.toMatchObject({
      code: "admin_required",
    });
    expect(await sql`SELECT 1 FROM filesv2.bases WHERE identity_id=${owner.user.id}`).toHaveLength(1);
    expect(await sql`SELECT 1 FROM filesv2.operations WHERE action='create' AND name=${owner.user.uid}`).toHaveLength(1);
    expect(requests).toEqual([]);
  });

  test("first access alone creates local home and non-POSIX group storage", async () => {
    await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(10)},'team','local')`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${owner.user.id},${id(10)})`;
    const listed = await service.bases(testCall(owner));
    expect(listed.issues).toEqual([]);
    expect(listed.items).toMatchObject([
      { id: baseId(), status: "existing" },
      { id: `cloud:groups:${id(10)}`, status: "existing" },
    ]);
    expect(await sql<{ root: string }[]>`SELECT root FROM filesv2.bases ORDER BY kind`).toEqual([{ root: S3_ROOT }, { root: S3_ROOT }]);
    await upload(owner, `cloud:groups:${id(10)}`, "team.txt", "first access");
    expect(requests).toEqual([]);
  });

  test("on-demand, event and administrator creation converge on one binding and receipt", async () => {
    const raced = await Promise.allSettled([
      service.provisionUserHome(owner.user.id),
      service.bases(testCall(owner)),
      service.provision(testCall(admin), { area: "cloud", kind: "users", identityId: owner.user.id }),
    ]);
    // Lifecycle acquisition is intentionally fail-fast; a loser must expose busy and succeed on replay.
    for (const result of raced) if (result.status === "rejected") expect(result.reason).toMatchObject({ code: "operation_busy" });
    expect(raced.some((result) => result.status === "fulfilled")).toBe(true);
    const event = await service.provisionUserHome(owner.user.id);
    const manual = await service.provision(testCall(admin), { area: "cloud", kind: "users", identityId: owner.user.id });
    expect(event).toMatchObject({ state: "done", operationId: manual.id });
    expect((await service.bases(testCall(owner))).items).toMatchObject([{ id: baseId(), status: "existing" }]);
    expect(await root.stat(path())).toMatchObject({ directory: true });
    expect(await sql`SELECT 1 FROM filesv2.bases WHERE identity_id=${owner.user.id}`).toHaveLength(1);
    expect(await sql`SELECT 1 FROM filesv2.operations WHERE source=${path()}`).toHaveLength(1);
    expect(requests).toEqual([]);
  });

  test("a local group without GID uses its exact group ID and nested membership; revocation blocks access", async () => {
    await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(10)},'team','local'),(${id(11)},'child','local'),(${id(12)},'team','ipa')`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${owner.user.id},${id(11)})`;
    await sql`INSERT INTO auth.group_groups_v2 VALUES(${id(10)},${id(11)})`;
    config.cloud.autoCreate = false;
    const inventory = await service.admin(testCall(admin), { area: "cloud", kind: "groups" });
    expect(inventory.items.find((item) => item.identityId === id(10))).toMatchObject({ status: "missing", actions: { create: true } });
    await service.provision(testCall(admin), { area: "cloud", kind: "groups", identityId: id(10) });
    const selected = `cloud:groups:${id(10)}`;
    expect((await service.bases(testCall(owner))).items).toContainEqual(expect.objectContaining({ id: selected, status: "existing" }));
    await upload(owner, selected, "group.txt", "group bytes");
    await expect(service.list(testCall(other), { baseId: selected })).rejects.toMatchObject({ code: "not_found" });
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id=${owner.user.id}`;
    await expect(service.list(testCall(owner), { baseId: selected })).rejects.toMatchObject({ code: "not_found" });
    expect(
      await sql<{ root: string; gid_number: number | null }[]>`SELECT root,gid_number FROM filesv2.bases WHERE identity_id=${id(10)}`,
    ).toEqual([{ root: S3_ROOT, gid_number: null }]);
    expect(await sql`SELECT 1 FROM filesv2.bases WHERE identity_id=${id(12)}`).toHaveLength(0);
    expect(requests).toEqual([]);
  });

  test("support for non-POSIX S3 groups does not authorize Filegate adoption", async () => {
    await setting(
      "linux.identity_config",
      JSON.stringify({ enabled: true, rangeStart: 200000, rangeEnd: 200100, homeTemplate: "/home/{username}", loginShell: "/bin/bash" }),
    );
    await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(10)},'team','local')`;
    configureLegacy();
    legacy = "existing";
    await expect(service.adopt(testCall(admin), { area: "cloud", kind: "groups", identityId: id(10) })).rejects.toMatchObject({
      code: "not_found",
    });
    expect(await sql`SELECT 1 FROM filesv2.bases`).toHaveLength(0);
    expect(requests).toEqual([]);
  });

  test("a replacement local group cannot inherit the previous group's S3 files", async () => {
    await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(10)},'team','local')`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${owner.user.id},${id(10)})`;
    await service.provision(testCall(admin), { area: "cloud", kind: "groups", identityId: id(10) });
    await upload(owner, `cloud:groups:${id(10)}`, "kept.txt", "original group bytes");
    await sql`DELETE FROM auth.groups WHERE id=${id(10)}`;
    await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(11)},'team','local')`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${owner.user.id},${id(11)})`;
    await expect(service.provision(testCall(admin), { area: "cloud", kind: "groups", identityId: id(11) })).rejects.toMatchObject({
      code: "binding_conflict",
    });
    await expect(service.list(testCall(owner), { baseId: `cloud:groups:${id(11)}` })).rejects.toMatchObject({ code: "binding_conflict" });
    expect(await (await root.contentRaw(`${config.cloud.prefix}/groups/team/kept.txt`)).text()).toBe("original group bytes");
  });

  test("personal Linux groups never acquire new S3 group storage", async () => {
    await sql`INSERT INTO auth.groups(id,name,provider,gid_number) VALUES(${id(10)},'personal','local',99000)`;
    await sql`INSERT INTO auth.personal_groups(group_id,owner_id,group_name,gid_number) VALUES(${id(10)},${owner.user.id},'personal',99000)`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${owner.user.id},${id(10)})`;
    expect((await service.bases(testCall(owner))).items.some((item) => item.id === `cloud:groups:${id(10)}`)).toBe(false);
    await expect(service.provision(testCall(admin), { area: "cloud", kind: "groups", identityId: id(10) })).rejects.toMatchObject({
      code: "identity_incomplete",
    });
    expect(await sql`SELECT 1 FROM filesv2.bases WHERE identity_id=${id(10)}`).toHaveLength(0);
  });

  test("a failed home-status commit reuses the already completed S3 operation", async () => {
    await sql`CREATE FUNCTION filesv2.reject_home_status() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.state='done' THEN RAISE EXCEPTION 'injected home status failure'; END IF; RETURN NEW; END $$`.simple();
    await sql`CREATE TRIGGER reject_home_status BEFORE INSERT OR UPDATE ON filesv2.home_provisioning
      FOR EACH ROW EXECUTE FUNCTION filesv2.reject_home_status()`.simple();
    try {
      await expect(service.provisionUserHome(owner.user.id)).rejects.toThrow("injected home status failure");
      expect(await homeProvisioning.get(owner.user.id)).toMatchObject({ state: "failed" });
    } finally {
      await sql`DROP TRIGGER reject_home_status ON filesv2.home_provisioning`.simple();
      await sql`DROP FUNCTION filesv2.reject_home_status()`.simple();
    }
    const [receipt] = await sql<{ id: string }[]>`SELECT id FROM filesv2.operations WHERE source=${path()}`;
    expect(await service.provisionUserHome(owner.user.id)).toMatchObject({ state: "done", operationId: receipt!.id });
    expect(await sql`SELECT 1 FROM filesv2.operations WHERE source=${path()}`).toHaveLength(1);
    expect(requests).toEqual([]);
  });

  test("auto-create off, disabled and unreadable settings leave no new binding", async () => {
    config.cloud.autoCreate = false;
    expect(await service.provisionUserHome(owner.user.id)).toMatchObject({ state: "auto_create_off" });
    config.cloud.autoCreate = true;
    config.cloud.enabled = false;
    expect(await service.provisionUserHome(owner.user.id)).toMatchObject({ state: "not_configured" });
    config.cloud.enabled = true;
    config.unreadable = true;
    expect(await service.provisionUserHome(owner.user.id)).toMatchObject({ state: "not_configured" });
    expect(await sql`SELECT 1 FROM filesv2.bases`).toHaveLength(0);
    expect(requests).toEqual([]);
  });

  const enableLinux = (enabled: boolean) =>
    setting(
      "linux.identity_config",
      JSON.stringify({ enabled, rangeStart: 200000, rangeEnd: 200100, homeTemplate: "/home/{username}", loginShell: "/bin/bash" }),
    );
  const withoutObjectStorage = async (run: () => Promise<void>) => {
    await set("storage.bucket", "");
    try {
      await run();
    } finally {
      await set("storage.bucket", process.env.CLOUD_TEST_S3_BUCKET);
    }
  };

  test("a confirmation for one storage never reaches another one with the same name", async () => {
    configureLegacy();
    await enableLinux(true);
    config.cloud.autoCreate = false;
    legacy = "existing";
    const row = async () =>
      (await service.admin(testCall(admin), { area: "cloud", kind: "users" })).items.find((item) => item.name === owner.user.uid)!;
    const shown = await row();
    expect(shown).toMatchObject({ backend: "filegate", status: "unassigned", path: path(), actions: { delete: true } });
    // Meanwhile Filegate is disconnected, and the account gets its home in the bucket under the same path.
    Object.assign(config, { url: "", token: "", tokenConfigured: false });
    config.cloud.autoCreate = true;
    await service.bases(testCall(owner));
    await upload(owner, baseId(), "kept.txt", "kept bytes");
    const target = { area: "cloud" as const, kind: "users" as const, name: owner.user.uid };
    const stale = { ...target, locationKey: shown.locationKey };
    for (const run of [
      () => service.deleteDirectory(testCall(admin), { ...stale, confirmPath: shown.path }),
      () => service.adminDelete(testCall(admin), { ...stale, path: "kept.txt", confirmPath: `${shown.path}/kept.txt` }),
      () => service.archive(testCall(admin), stale),
      () => service.retire(testCall(admin), stale),
    ])
      await expect(run()).rejects.toMatchObject({ code: "binding_changed", status: 409 });
    // The name leads to the bucket now, and a request without the key may still mean Filegate: nothing is deleted for good.
    const file = { ...target, path: "kept.txt", confirmPath: `${shown.path}/kept.txt` };
    for (const run of [
      () => service.deleteDirectory(testCall(admin), { ...target, confirmPath: shown.path }),
      () => service.adminDelete(testCall(admin), file),
      () => service.adminDeleteVersion(testCall(admin), { ...file, id: id(400) }),
    ])
      await expect(run()).rejects.toMatchObject({ code: "location_key_required", status: 400 });
    expect(await (await root.contentRaw(`${path()}/kept.txt`)).text()).toBe("kept bytes");
    expect(await sql`SELECT 1 FROM filesv2.operations WHERE action<>'create'`).toHaveLength(0);
    // The page read again carries the storage of now, and its confirmation works.
    const current = await row();
    expect((await service.adminList(testCall(admin), { ...target, path: "" })).locationKey).toBe(current.locationKey!);
    await service.deleteDirectory(testCall(admin), { ...target, locationKey: current.locationKey, confirmPath: current.path });
    await expect(root.stat(path())).rejects.toMatchObject({ status: 404 });
  });

  test("without object storage and without Filegate nothing is created and every surface says so", async () => {
    await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(10)},'team','local')`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${owner.user.id},${id(10)})`;
    await withoutObjectStorage(async () => {
      expect(await service.provisionUserHome(owner.user.id)).toMatchObject({ state: "not_configured" });
      const listed = await service.bases(testCall(owner));
      expect(listed).toMatchObject({ items: [], issues: [{ area: "cloud", code: "not_configured" }] });
      expect((await service.admin(testCall(admin), { area: "cloud", kind: "users" })).issue).toBe("not_configured");
      await expect(service.provision(testCall(admin), { area: "cloud", kind: "users", identityId: owner.user.id })).rejects.toMatchObject({
        code: "not_configured",
      });
      const { token: _token, tokenConfigured: _configured, unreadable: _unreadable, ...saved } = config;
      await expect(service.saveConfiguration(testCall(admin), saved)).rejects.toMatchObject({ code: "not_configured" });
    });
    expect(await sql`SELECT 1 FROM filesv2.bases`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM filesv2.operations`).toHaveLength(0);
    expect(await service.provisionUserHome(owner.user.id)).toMatchObject({ state: "done" });
    expect(requests).toEqual([]);
  });

  for (const bucket of [true, false])
    test(`with Filegate connected a new home keeps using it, and still needs Linux identities, bucket ${bucket}`, async () => {
      // The bucket may be there for another application; nobody chose it for Files.
      configureLegacy("unset");
      legacy = "existing";
      await (bucket ? (run: () => Promise<void>) => run() : withoutObjectStorage)(async () => {
        expect(await service.provisionUserHome(owner.user.id)).toMatchObject({ state: "not_configured" });
        await enableLinux(true);
        expect(await service.provisionUserHome(owner.user.id)).toMatchObject({ state: "posix_incomplete" });
        await sql`INSERT INTO auth.groups(id,name,provider,gid_number) VALUES(${id(11)},'person1','local',200001)`;
        await sql`INSERT INTO auth.user_posix(user_id,managed_by,uid_number,primary_gid_number,primary_group_id,home_directory,login_shell)
        VALUES(${owner.user.id},'local',200001,200001,${id(11)},'/srv/person1','/bin/bash')`;
        requests.length = 0;
        // The transport double holds no writable Filegate; reaching it at the configured root is the decision under test.
        await expect(service.provisionUserHome(owner.user.id)).rejects.toBeDefined();
        expect(requests.some((request) => request.startsWith("/v1/roots/cloud"))).toBe(true);
      });
      expect(await sql`SELECT 1 FROM filesv2.bases WHERE root=${S3_ROOT}`).toHaveLength(0);
      await expect(root.stat(path())).rejects.toMatchObject({ status: 404 });
    });

  test("Filegate connected later takes new storage only; homes in object storage stay complete and in sight", async () => {
    // The home exists since the first visit; the account event has not been recorded yet.
    await service.bases(testCall(owner));
    await upload(owner, baseId(), "kept.txt", "stays in object storage");
    configureLegacy("unset");
    const inventory = async () => service.admin(testCall(admin), { area: "cloud", kind: "users" });
    // Without local Linux accounts Filegate takes nobody new, and the page still shows and manages the bucket.
    expect(await service.provisionUserHome(other.user.id)).toMatchObject({ state: "not_configured" });
    expect(await inventory()).toMatchObject({ issue: null });
    expect((await inventory()).items.find((item) => item.identityId === owner.user.id)).toMatchObject({
      backend: "s3",
      status: "existing",
      actions: { archive: true, browse: true },
    });
    expect((await inventory()).items.find((item) => item.identityId === other.user.id)?.actions.create).toBe(false);
    expect(await service.provisionUserHome(owner.user.id)).toMatchObject({ state: "done" });
    expect((await service.list(testCall(owner), { baseId: baseId() })).items).toMatchObject([{ name: "kept.txt" }]);
    expect(await sql<{ root: string }[]>`SELECT root FROM filesv2.bases`).toEqual([{ root: S3_ROOT }]);
  });

  test("object storage can be chosen for new storage only while a bucket is connected", async () => {
    configureLegacy("s3");
    legacy = "existing";
    const { token: _token, tokenConfigured: _configured, unreadable: _unreadable, ...saved } = config;
    await service.saveConfiguration(testCall(admin), saved);
    await withoutObjectStorage(async () => {
      await expect(service.saveConfiguration(testCall(admin), saved)).rejects.toMatchObject({ code: "not_configured" });
      await service.saveConfiguration(testCall(admin), { ...saved, cloud: { ...saved.cloud, newStorage: "filegate" } });
    });
  });

  test.each(["users", "homes"])(
    "a new account with the name of one whose files are in object storage gets no second storage in Filegate under %s",
    async (homes) => {
      await service.provisionUserHome(owner.user.id);
      await upload(owner, baseId(), "kept.txt", "the first person's file");
      const [first] = await sql<Binding[]>`SELECT * FROM filesv2.bases`;
      await sql`DELETE FROM auth.users WHERE id=${owner.user.id}`;
      const successor = id(20);
      await sql`INSERT INTO auth.users(id,uid,provider,profile,is_admin) VALUES(${successor},${owner.user.uid},'local','user',false)`;
      await enableLinux(true);
      await sql`INSERT INTO auth.groups(id,name,provider,gid_number) VALUES(${id(11)},'person1','local',200001)`;
      await sql`INSERT INTO auth.user_posix(user_id,managed_by,uid_number,primary_gid_number,primary_group_id,home_directory,login_shell)
      VALUES(${successor},'local',200001,200001,${id(11)},'/srv/person1','/bin/bash')`;
      configureLegacy("filegate");
      // The name keeps its storage, also when new homes meanwhile get another path.
      config.cloud.homes = homes;
      try {
        for (const state of ["absent", "existing"] as const) {
          legacy = state;
          await expect(service.provision(testCall(admin), { area: "cloud", kind: "users", identityId: successor })).rejects.toMatchObject({
            code: "binding_conflict",
          });
          await expect(service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: successor })).rejects.toMatchObject({
            code: "binding_conflict",
          });
        }
      } finally {
        config.cloud.homes = "users";
      }
      expect(await sql<Binding[]>`SELECT * FROM filesv2.bases`).toEqual([first!]);
      // One storage answers to the name, so an administrator still reaches the first person's files.
      const browsed = await service.adminList(testCall(admin), { area: "cloud", kind: "users", name: owner.user.uid, path: "" });
      expect(browsed.items).toMatchObject([{ name: "kept.txt" }]);
    },
  );

  test("an area in object storage keeps its binding when the bucket settings are cleared", async () => {
    await service.provisionUserHome(owner.user.id);
    await withoutObjectStorage(async () => {
      // The setting only decides where new storage goes; the binding of an existing area does not move.
      expect((await service.bases(testCall(owner))).items).toMatchObject([{ id: baseId(), status: "existing" }]);
      expect((await service.list(testCall(owner), { baseId: baseId() })).items).toEqual([]);
    });
    expect(await sql<{ root: string }[]>`SELECT root FROM filesv2.bases`).toEqual([{ root: S3_ROOT }]);
  });

  test("a file above the installation's object limit is refused with that reason before anything is reserved", async () => {
    await service.provisionUserHome(owner.user.id);
    await set("storage.max_object_bytes", 1024 ** 2);
    try {
      await expect(
        service.upload(testCall(owner), {
          baseId: baseId(),
          path: "large.bin",
          size: 1024 ** 2 + 1,
          onConflict: "error",
          idempotencyKey: id(300),
        }),
      ).rejects.toMatchObject({ code: "file_too_large" });
      expect(await sql`SELECT 1 FROM filesv2.uploads WHERE id=${id(300)}`).toHaveLength(0);
      expect(await sql`SELECT 1 FROM filesv2.s3_upload_sessions WHERE state='open'`).toHaveLength(0);
    } finally {
      await set("storage.max_object_bytes", 32 * 1024 ** 2);
    }
  });

  test("a copy between object storage and Filegate is refused by name and changes nothing", async () => {
    await service.provisionUserHome(owner.user.id);
    await upload(owner, baseId(), "note.txt", "stays here");
    await enableLinux(true);
    await sql`INSERT INTO auth.groups(id,name,provider,gid_number) VALUES(${id(10)},'team','local',200050)`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${owner.user.id},${id(10)})`;
    await bindings.claim({
      area: "cloud",
      kind: "groups",
      identity_id: id(10),
      identity_name: "team",
      root: "cloud",
      path: `${config.cloud.prefix}/groups/team`,
      uid_number: null,
      gid_number: 200050,
    });
    configureLegacy();
    legacy = "existing";
    const copied = await service.copy(testCall(owner), {
      baseId: baseId(),
      paths: ["note.txt"],
      targetBaseId: `cloud:groups:${id(10)}`,
      folder: "",
    });
    expect(copied.results).toMatchObject([{ path: "note.txt", ok: false, error: "different_storage" }]);
    expect(await sql`SELECT 1 FROM filesv2.activity WHERE action='item.copy'`).toHaveLength(0);
    expect((await service.list(testCall(owner), { baseId: baseId() })).items).toMatchObject([{ name: "note.txt" }]);
  });

  test("another Filegate address, or none, leaves trash, history and storage of S3 areas in place", async () => {
    await service.provisionUserHome(owner.user.id);
    await upload(owner, baseId(), "kept.txt", "kept across the change");
    const removed = await service.remove(testCall(owner), { baseId: baseId(), paths: ["kept.txt"] });
    const id = removed.entries[0]!.id;
    for (const url of ["http://filegate.example.test", "http://other.example.test", ""]) {
      config.url = url;
      config.token = url && "test-token";
      config.tokenConfigured = Boolean(url);
      expect((await service.trash(testCall(owner), { baseId: baseId() })).entries).toMatchObject([{ id }]);
      const history = await service.activity(testCall(owner), {});
      expect(history.items.map((item) => item.action).sort()).toEqual(["file.upload", "item.trash", "place.provision"]);
    }
    config.url = "http://other.example.test";
    config.token = "test-token";
    config.tokenConfigured = true;
    await service.restoreTrash(testCall(owner), { baseId: baseId(), id });
    const downloaded = await service.download(testCall(owner), { baseId: baseId(), path: "kept.txt" });
    expect(await (await fetch(downloaded.url)).text()).toBe("kept across the change");
    expect(requests).toEqual([]);
  });

  test("configured Filegate must prove absence; errors and existing bytes never select S3", async () => {
    configureLegacy();
    for (const state of ["existing", "unavailable", "unauthorized", "root_missing"] as const) {
      legacy = state;
      await expect(service.provisionUserHome(owner.user.id)).rejects.toBeDefined();
      expect(await sql`SELECT 1 FROM filesv2.bases`).toHaveLength(0);
      await expect(root.stat(path())).rejects.toMatchObject({ status: 404 });
      expect(await homeProvisioning.get(owner.user.id)).toMatchObject({ state: "failed" });
    }
    legacy = "absent";
    expect(await service.provisionUserHome(owner.user.id)).toMatchObject({ state: "done" });
    expect(requests.every((request) => ["/v1/roots/cloud", "/v1/roots/cloud/stat"].includes(request))).toBe(true);
    requests.length = 0;
    legacy = "unavailable";
    await service.bases(testCall(owner));
    await upload(owner, baseId(), "independent.txt", "existing S3 needs no Filegate");
    expect(requests).toEqual([]);
  });

  test("a failed legacy absence check does not hide an existing S3 group", async () => {
    await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(10)},'team','local')`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${owner.user.id},${id(10)})`;
    await service.provision(testCall(admin), { area: "cloud", kind: "groups", identityId: id(10) });
    configureLegacy();
    legacy = "unavailable";
    const listed = await service.bases(testCall(owner));
    expect(listed.items).toMatchObject([{ id: `cloud:groups:${id(10)}`, status: "existing" }]);
    expect(listed.issues).toEqual([{ area: "cloud", code: "unavailable" }]);
    expect(await sql`SELECT 1 FROM filesv2.bases WHERE identity_id=${owner.user.id}`).toHaveLength(0);
  });

  test("a legacy path conflict remains visible without hiding other new or bound S3 storage", async () => {
    await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(10)},'team','local'),(${id(11)},'new-team','local')`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${owner.user.id},${id(10)}),(${owner.user.id},${id(11)})`;
    await service.provision(testCall(admin), { area: "cloud", kind: "groups", identityId: id(10) });
    configureLegacy();
    legacy = "existing";
    const listed = await service.bases(testCall(owner));
    expect(listed.issues).toEqual([]);
    expect(listed.items).toMatchObject([
      { id: baseId(), status: "conflict", reason: "path_conflict" },
      { id: `cloud:groups:${id(10)}`, status: "existing" },
      { id: `cloud:groups:${id(11)}`, status: "conflict", reason: "path_conflict" },
    ]);
    expect(await sql`SELECT 1 FROM filesv2.bases`).toHaveLength(1);
  });

  for (const action of ["archive", "delete", "restore"] as const)
    test(`listing and direct access leave pending ${action} alone`, async () => {
      await service.provisionUserHome(owner.user.id);
      await sql`UPDATE filesv2.operations SET action=${action},state='pending' WHERE source=${path()}`;
      const before = await operations.pending(S3_ROOT, path());
      await withRootLock(S3_ROOT, async () => {
        expect((await service.bases(testCall(owner))).items).toMatchObject([
          { id: baseId(), status: "unknown", reason: "operation_pending" },
        ]);
        await expect(service.list(testCall(owner), { baseId: baseId() })).rejects.toMatchObject({ code: "operation_pending" });
      });
      expect(await operations.pending(S3_ROOT, path())).toEqual(before);
      expect(await sql`SELECT 1 FROM filesv2.operations`).toHaveLength(1);
    });

  for (const gid of [null, 220010])
    for (const ipaFirst of [true, false])
      test(`mixed local group GID ${gid} uses one S3 binding with ${ipaFirst ? "IPA" : "local"} first`, async () => {
        const ipa = ipaMember;
        await sql`UPDATE auth.users SET provider='ipa' WHERE id=${ipa.user.id}`;
        await setting("freeipa.enable", true);
        await sql`INSERT INTO auth.groups(id,name,provider,gid_number) VALUES(${id(10)},'team','local',${gid})`;
        await sql`INSERT INTO auth.user_groups_v2 VALUES(${owner.user.id},${id(10)}),(${ipa.user.id},${id(10)})`;
        const selected = `cloud:groups:${id(10)}`;
        for (const person of ipaFirst ? [ipa, owner] : [owner, ipa]) {
          expect((await service.bases(testCall(person))).items).toContainEqual(
            expect.objectContaining({ id: selected, status: "existing" }),
          );
          await upload(person, selected, `${person.user.uid}.txt`, "shared group");
        }
        expect(await sql`SELECT 1 FROM filesv2.bases WHERE identity_id=${id(10)} AND root=${S3_ROOT}`).toHaveLength(1);
        expect(await sql`SELECT 1 FROM filesv2.operations WHERE source=${`${config.cloud.prefix}/groups/team`}`).toHaveLength(1);
        await sql`DELETE FROM auth.user_groups_v2 WHERE user_id=${ipa.user.id}`;
        await expect(service.list(testCall(ipa), { baseId: selected })).rejects.toMatchObject({ code: "not_found" });
        expect(requests).toEqual([]);
      });

  test("mixed group members preserve an existing Filegate binding", async () => {
    const ipa = ipaMember;
    await sql`UPDATE auth.users SET provider='ipa' WHERE id=${ipa.user.id}`;
    await setting("freeipa.enable", true);
    await setting(
      "linux.identity_config",
      JSON.stringify({ enabled: true, rangeStart: 200000, rangeEnd: 200100, homeTemplate: "/home/{username}", loginShell: "/bin/bash" }),
    );
    await sql`INSERT INTO auth.groups(id,name,provider,gid_number) VALUES(${id(10)},'team','local',220010)`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${owner.user.id},${id(10)}),(${ipa.user.id},${id(10)})`;
    configureLegacy();
    legacy = "existing";
    const selected = {
      area: "cloud" as const,
      kind: "groups" as const,
      identity_id: id(10),
      identity_name: "team",
      root: "cloud",
      path: `${config.cloud.prefix}/groups/team`,
      uid_number: null,
      gid_number: 220010,
    };
    const [bound] = await bindings.claim(selected);
    for (const person of [ipa, owner])
      expect((await service.bases(testCall(person))).items).toContainEqual(
        expect.objectContaining({ id: `cloud:groups:${id(10)}`, status: "existing" }),
      );
    expect(await bindings.byId(bound!.id)).toEqual(bound!);
    expect(await sql`SELECT 1 FROM filesv2.bases WHERE root=${S3_ROOT}`).toHaveLength(0);
  });

  test("admin inventory lists a non-POSIX S3 group once without a configured Filegate backend", async () => {
    await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(10)},'team','local')`;
    await service.provision(testCall(admin), { area: "cloud", kind: "groups", identityId: id(10) });
    const inventory = await service.admin(testCall(admin), { area: "cloud", kind: "groups" });
    expect(inventory.items).toHaveLength(1);
    expect(inventory.items[0]).toMatchObject({
      backend: "s3",
      identityId: id(10),
      status: "existing",
      actions: { archive: true, browse: true },
    });
  });

  for (const filegate of [false, true]) {
    for (const kind of ["users", "groups"] as const)
      test(`admin inventory keeps a bound S3 ${kind} orphan manageable, Filegate ${filegate}`, async () => {
        if (kind === "groups") await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(10)},'team','local')`;
        await service.provision(testCall(admin), { area: "cloud", kind, identityId: kind === "users" ? owner.user.id : id(10) });
        const [before] = await sql<Binding[]>`SELECT * FROM filesv2.bases`;
        const entriesBefore = await sql`SELECT * FROM filesv2.s3_entries ORDER BY path`;
        if (kind === "users") await sql`DELETE FROM auth.users WHERE id=${owner.user.id}`;
        else await sql`DELETE FROM auth.groups WHERE id=${id(10)}`;
        if (filegate) configureLegacy();
        const inventory = await service.admin(testCall(admin), { area: "cloud", kind, status: "orphaned" });
        expect(inventory.items).toHaveLength(1);
        expect(inventory.items[0]).toMatchObject({
          backend: "s3",
          status: "orphaned",
          reason: "identity_missing",
          baseId: before!.id,
          actions: { create: false, adopt: false, archive: true, browse: true, delete: true, retire: true },
        });
        expect(await sql<Binding[]>`SELECT * FROM filesv2.bases`).toEqual([before!]);
        expect(await sql`SELECT * FROM filesv2.s3_entries ORDER BY path`).toEqual(entriesBefore);
        expect(inventory.availability.localLinuxEnabled).toBe(false);
      });

    test(`unbound S3 orphans paginate without exposing actions for an ambiguous backend, Filegate ${filegate}`, async () => {
      await service.provision(testCall(admin), { area: "cloud", kind: "users", identityId: owner.user.id });
      const parent = `${config.cloud.prefix}/users`;
      await sql`INSERT INTO filesv2.s3_entries(root,path,parent,directory)
        SELECT ${S3_ROOT},${parent}||'/orphan-'||lpad(n::text,3,'0'),${parent},true FROM generate_series(1,55) n`;
      const before = await sql`SELECT * FROM filesv2.s3_entries ORDER BY path`;
      const bindingsBefore = await sql`SELECT * FROM filesv2.bases ORDER BY id`;
      if (filegate) configureLegacy();
      const first = await service.admin(testCall(admin), { area: "cloud", kind: "users", status: "orphaned" });
      expect(first.items).toHaveLength(50);
      expect(first.next).toBeString();
      const second = await service.admin(testCall(admin), { area: "cloud", kind: "users", status: "orphaned", after: first.next! });
      expect(second.items).toHaveLength(5);
      expect(second.next).toBeNull();
      const items = [...first.items, ...second.items];
      expect(new Set(items.map((item) => item.path)).size).toBe(55);
      for (const item of items) {
        expect(item).toMatchObject({ backend: "s3", status: "orphaned", reason: "identity_missing", baseId: null });
        expect(Object.values(item.actions).every((allowed) => !allowed)).toBe(true);
      }
      const filtered = await service.admin(testCall(admin), { area: "cloud", kind: "users", q: "orphan-055", status: "orphaned" });
      expect(filtered.items.map((item) => item.name)).toEqual(["orphan-055"]);
      expect(filtered.next).toBeNull();
      // Fill the first page with identities and part of an S3 source page, then resume its offset.
      const mixedFirst = await service.admin(testCall(admin), { area: "cloud", kind: "users" });
      expect(mixedFirst.items).toHaveLength(50);
      const mixedSecond = await service.admin(testCall(admin), { area: "cloud", kind: "users", after: mixedFirst.next! });
      expect(mixedSecond.next).toBeNull();
      const mixed = [...mixedFirst.items, ...mixedSecond.items];
      expect(mixed).toHaveLength(58);
      expect(new Set(mixed.map((item) => item.path)).size).toBe(58);
      expect(mixed.filter((item) => item.name === owner.user.uid)).toHaveLength(1);
      await expect(service.admin(testCall(other), { area: "cloud", kind: "users" })).rejects.toMatchObject({ code: "admin_required" });
      expect(await sql`SELECT * FROM filesv2.s3_entries ORDER BY path`).toEqual(before);
      expect(await sql`SELECT * FROM filesv2.bases ORDER BY id`).toEqual(bindingsBefore);
    });
  }

  test("S3 orphan scanning survives a failed Filegate list and retains its retry cursor", async () => {
    await service.provision(testCall(admin), { area: "cloud", kind: "users", identityId: owner.user.id });
    await sql`DELETE FROM auth.users WHERE id=${owner.user.id}`;
    configureLegacy();
    legacy = "unavailable";
    const inventory = await service.admin(testCall(admin), { area: "cloud", kind: "users", after: "s3:" });
    expect(inventory.items).toHaveLength(1);
    expect(inventory.items[0]).toMatchObject({ status: "orphaned", actions: { archive: true, browse: true } });
    expect(inventory.issue).toBe("unavailable");
    expect(inventory.next).toBe("fs:");
    expect(requests).toEqual(["/v1/roots/cloud/entries"]);
    legacy = "absent";
    const retried = await service.admin(testCall(admin), { area: "cloud", kind: "users", after: inventory.next! });
    expect(retried.items).toEqual([]);
    expect(retried.issue).toBeNull();
    expect(retried.next).toBeNull();
  });

  test("an S3 scan reports a foreign Filegate binding as a conflict without offering actions", async () => {
    await sql`INSERT INTO auth.groups(id,name,provider,gid_number) VALUES(${id(10)},'team','local',220010)`;
    await service.provision(testCall(admin), { area: "cloud", kind: "groups", identityId: id(10) });
    await sql`UPDATE filesv2.bases SET root=${config.cloud.root} WHERE identity_id=${id(10)}`;
    const before = await sql`SELECT * FROM filesv2.bases`;
    configureLegacy();
    legacy = "existing";
    const inventory = await service.admin(testCall(admin), { area: "cloud", kind: "groups" });
    expect(inventory.items).toHaveLength(2);
    expect(inventory.items[1]).toMatchObject({ status: "conflict", reason: "binding_conflict", baseId: null });
    expect(Object.values(inventory.items[1]!.actions).every((allowed) => !allowed)).toBe(true);
    expect(await sql`SELECT * FROM filesv2.bases`).toEqual(before);
  });

  for (const progress of [false, true])
    test(`a filtered identity scan resumes its interrupted row after the shared deadline, progress ${progress}`, async () => {
      if (progress) await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(10)},'first','local')`;
      await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(11)},'second','local')`;
      const reconcile = accountIdentities.reconcile;
      const first = await withInventoryDeadline(async (expire) => {
        const lookup = spyOn(accountIdentities, "reconcile").mockImplementation(async (actor, input) => {
          if (input.name === "second") {
            expire();
            // The public reconciliation contract converts an aborted provider call to unknown.
            return { state: "unknown", reason: "provider_unavailable" };
          }
          return reconcile(actor, input);
        });
        try {
          return await service.admin(testCall(admin), { area: "cloud", kind: "groups", status: "missing" });
        } finally {
          lookup.mockRestore();
        }
      });
      expect(first.issue).toBeNull();
      expect(first.items.map((item) => item.name)).toEqual(progress ? ["first"] : []);
      expect(first.next).toBe(progress ? id(10) : "");
      const resumed = await service.admin(testCall(admin), { area: "cloud", kind: "groups", status: "missing", after: first.next! });
      expect(resumed.items).toMatchObject([{ name: "second", backend: "s3", status: "missing" }]);
      expect(resumed.next).toBeNull();
      expect(resumed.issue).toBeNull();
    });

  test("a filtered S3 scan keeps its progress and offset without querying Filegate after the deadline", async () => {
    const parent = `${config.cloud.prefix}/groups`;
    await root.mkdir(config.cloud.prefix);
    await root.mkdir(parent);
    await sql`INSERT INTO filesv2.s3_entries(root,path,parent,directory) VALUES
      (${S3_ROOT},${`${parent}/first`},${parent},true),(${S3_ROOT},${`${parent}/second`},${parent},true)`;
    configureLegacy();
    const first = await withInventoryDeadline(async (expire) => {
      const interrupted = makeService({
        ...bindings,
        async path(root, path) {
          if (root === S3_ROOT && path === `${parent}/second`) {
            expire();
            throw new DOMException("Inventory budget exhausted", "TimeoutError");
          }
          return bindings.path(root, path);
        },
      });
      return interrupted.admin(testCall(admin), { area: "cloud", kind: "groups", status: "orphaned", after: "s3:" });
    });
    expect(first.items).toMatchObject([{ name: "first", backend: "s3", status: "orphaned" }]);
    expect(first.issue).toBeNull();
    expect(first.root).toBeNull();
    expect(first.next).toBeString();
    expect(first.next).not.toBe("s3:");
    expect(requests).toEqual([]);
    const resumed = await service.admin(testCall(admin), {
      area: "cloud",
      kind: "groups",
      status: "orphaned",
      after: first.next!,
    });
    expect(resumed.items).toMatchObject([{ name: "second", backend: "s3", status: "orphaned" }]);
    expect(resumed.next).toBeNull();
    expect(resumed.issue).toBeNull();
  });

  test("an optional Filegate root summary interrupted by the shared deadline preserves the completed S3 inventory", async () => {
    await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(10)},'team','local')`;
    await service.provision(testCall(admin), { area: "cloud", kind: "groups", identityId: id(10) });
    configureLegacy();
    const info = FilesRoot.prototype.info;
    const inventory = await withInventoryDeadline(async (expire) => {
      const summary = spyOn(FilesRoot.prototype, "info").mockImplementation(function (this: FilesRoot, ...args) {
        if (!this.s3) {
          expire();
          return Promise.reject(new DOMException("Inventory budget exhausted", "TimeoutError"));
        }
        return info.apply(this, args);
      });
      try {
        return await service.admin(testCall(admin), { area: "cloud", kind: "groups" });
      } finally {
        summary.mockRestore();
      }
    });
    expect(inventory.items).toMatchObject([{ backend: "s3", name: "team", status: "existing" }]);
    expect(inventory.root).toBeNull();
    expect(inventory.next).toBeNull();
    expect(inventory.issue).toBeNull();
  });

  for (const resolved of [false, true])
    test(`a real identity-row failure retains the resolved backend, resolved ${resolved}`, async () => {
      await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(10)},'team','local')`;
      const unavailable = makeService({
        ...bindings,
        async find(input) {
          if (!resolved) throw new Error("Binding lookup unavailable");
          return bindings.find(input);
        },
        async path() {
          throw new Error("Path lookup unavailable");
        },
      });
      const inventory = await unavailable.admin(testCall(admin), { area: "cloud", kind: "groups" });
      expect(inventory.items).toMatchObject([
        {
          identityId: id(10),
          backend: resolved ? "s3" : null,
          status: "unknown",
          reason: "unavailable",
        },
      ]);
      expect(Object.values(inventory.items[0]!.actions).every((allowed) => !allowed)).toBe(true);
    });

  test("an unbound identity with paths in Filegate and S3 has an S3 conflict without actions or Retry", async () => {
    await sql`INSERT INTO auth.groups(id,name,provider) VALUES(${id(10)},'team','local')`;
    const parent = `${config.cloud.prefix}/groups`;
    await root.mkdir(config.cloud.prefix);
    await root.mkdir(parent);
    const path = `${parent}/team`;
    await sql`INSERT INTO filesv2.s3_entries(root,path,parent,directory) VALUES(${S3_ROOT},${path},${parent},true)`;
    await sql`INSERT INTO filesv2.operations(id,area,kind,root,server_url,name,action,source)
      VALUES(${id(50)},'cloud','groups',${S3_ROOT},'','team','create',${path})`;
    configureLegacy();
    legacy = "existing";
    const inventory = await service.admin(testCall(admin), { area: "cloud", kind: "groups" });
    expect(inventory.items).toHaveLength(2);
    expect(inventory.items[0]).toMatchObject({ backend: "filegate", identityId: id(10), baseId: null });
    expect(inventory.items[1]).toMatchObject({
      backend: "s3",
      identityId: id(10),
      status: "conflict",
      reason: "binding_conflict",
      baseId: null,
      operationId: null,
    });
    expect(Object.values(inventory.items[1]!.actions).every((allowed) => !allowed)).toBe(true);
    expect(await sql`SELECT 1 FROM filesv2.bases`).toHaveLength(0);
  });

  test("an unbound S3 orphan with a pending operation does not expose a Retry target", async () => {
    const parent = `${config.cloud.prefix}/groups`;
    await root.mkdir(config.cloud.prefix);
    await root.mkdir(parent);
    const path = `${parent}/orphan`;
    await sql`INSERT INTO filesv2.s3_entries(root,path,parent,directory) VALUES(${S3_ROOT},${path},${parent},true)`;
    await sql`INSERT INTO filesv2.operations(id,area,kind,root,server_url,name,action,source)
      VALUES(${id(50)},'cloud','groups',${S3_ROOT},'','orphan','create',${path})`;
    const inventory = await service.admin(testCall(admin), { area: "cloud", kind: "groups", after: "s3:" });
    expect(inventory.items).toMatchObject([
      {
        backend: "s3",
        status: "unknown",
        reason: "operation_pending",
        baseId: null,
        operationId: null,
      },
    ]);
    expect(Object.values(inventory.items[0]!.actions).every((allowed) => !allowed)).toBe(true);
  });

  test("S3 creation refuses a Filegate binding that wins the claim race", async () => {
    let winner: Awaited<ReturnType<typeof bindings.byId>> = null;
    const racing = makeService({
      ...bindings,
      async claim(selected, context) {
        winner = (await bindings.claim({ ...selected, root: config.cloud.root }))[0] ?? null;
        return bindings.claim(selected, context);
      },
    });
    await expect(racing.provision(testCall(admin), { area: "cloud", kind: "users", identityId: owner.user.id })).rejects.toMatchObject({
      code: "binding_conflict",
    });
    expect(winner).not.toBeNull();
    expect(await bindings.byId(winner!.id)).toEqual(winner);
    expect(await sql`SELECT 1 FROM filesv2.operations`).toHaveLength(0);
    await expect(root.stat(path())).rejects.toMatchObject({ status: 404 });
  });

  test("adoption cannot claim a Filegate path while local provisioning holds its root lock", async () => {
    configureLegacy();
    legacy = "existing";
    await setting(
      "linux.identity_config",
      JSON.stringify({ enabled: true, rangeStart: 200000, rangeEnd: 200100, homeTemplate: "/home/{username}", loginShell: "/bin/bash" }),
    );
    await expect(service.adopt(testCall(other), { area: "cloud", kind: "users", identityId: owner.user.id })).rejects.toMatchObject({
      code: "admin_required",
    });
    await withRootLock(config.cloud.root, async () => {
      await expect(service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: owner.user.id })).rejects.toMatchObject({
        code: "operation_busy",
      });
      expect(await sql`SELECT 1 FROM filesv2.bases`).toHaveLength(0);
    });
    await service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: owner.user.id });
    expect(await sql<{ root: string }[]>`SELECT root FROM filesv2.bases`).toEqual([{ root: config.cloud.root }]);
  }, 15_000);

  for (const legacyBinding of [false, true])
    test(`admin inventory keeps S3 manageable and Filegate conflicts visible, legacy binding ${legacyBinding}`, async () => {
      await sql`INSERT INTO auth.groups(id,name,provider,gid_number) VALUES(${id(10)},'team','local',220010)`;
      await service.provision(testCall(admin), { area: "cloud", kind: "groups", identityId: id(10) });
      configureLegacy();
      legacy = "existing";
      if (legacyBinding)
        await bindings.claim({
          area: "cloud",
          kind: "groups",
          identity_id: id(11),
          identity_name: "team",
          root: "cloud",
          path: `${config.cloud.prefix}/groups/team`,
          uid_number: null,
          gid_number: 220011,
        });
      const inventory = await service.admin(testCall(admin), { area: "cloud", kind: "groups" });
      expect(inventory.items).toHaveLength(2);
      expect(inventory.items[0]).toMatchObject({
        identityId: id(10),
        status: "existing",
        actions: { archive: true, browse: true, delete: true },
      });
      expect(inventory.items[1]).toMatchObject({
        identityId: id(10),
        status: "conflict",
        reason: "binding_conflict",
        actions: { create: false, adopt: false, archive: false, browse: false, delete: false, retire: false },
      });
    });

  for (const gid of [null, 220010])
    test(`admin inventory shows an unassigned Filegate group once with Linux off, GID ${gid}`, async () => {
      await sql`INSERT INTO auth.groups(id,name,provider,gid_number) VALUES(${id(10)},'team','local',${gid})`;
      configureLegacy();
      legacy = "existing";
      const inventory = await service.admin(testCall(admin), { area: "cloud", kind: "groups" });
      expect(inventory.items).toHaveLength(1);
      expect(inventory.items[0]).toMatchObject({
        identityId: id(10),
        actions: { create: false, adopt: false, archive: false, browse: false, delete: false, retire: false },
      });
    });

  test("admin creation refuses a legacy path binding even without its physical directory", async () => {
    const old = {
      area: "cloud" as const,
      kind: "users" as const,
      identity_id: other.user.id,
      identity_name: owner.user.uid,
      root: "cloud",
      path: path(),
      uid_number: null,
      gid_number: null,
    };
    const [bound] = await bindings.claim(old);
    await expect(service.provision(testCall(admin), { area: "cloud", kind: "users", identityId: owner.user.id })).rejects.toMatchObject({
      code: "binding_conflict",
    });
    expect(await bindings.byId(bound!.id)).toEqual(bound!);
    expect(await sql`SELECT 1 FROM filesv2.bases`).toHaveLength(1);
    expect(await sql`SELECT 1 FROM filesv2.operations`).toHaveLength(0);
    await expect(root.stat(path())).rejects.toMatchObject({ status: 404 });
  });

  test("an existing Filegate binding remains unchanged even when its backend is down", async () => {
    configureLegacy();
    legacy = "unavailable";
    const [bound] = await bindings.claim({
      area: "cloud",
      kind: "users",
      identity_id: owner.user.id,
      identity_name: owner.user.uid,
      root: "cloud",
      path: path(),
      uid_number: null,
      gid_number: null,
    });
    await expect(service.provisionUserHome(owner.user.id)).rejects.toBeDefined();
    expect(await bindings.byId(bound!.id)).toEqual(bound!);
    await expect(root.stat(path())).rejects.toMatchObject({ status: 404 });
  });

  for (const direct of [false, true])
    test(`an S3 publication failure resumes its creation through ${direct ? "direct access" : "listing"}`, async () => {
      await sql`CREATE FUNCTION filesv2.reject_new_home() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.path LIKE '%/users/person1' THEN RAISE EXCEPTION 'injected publication failure'; END IF; RETURN NEW; END $$`.simple();
      await sql`CREATE TRIGGER reject_new_home BEFORE INSERT ON filesv2.s3_entries FOR EACH ROW EXECUTE FUNCTION filesv2.reject_new_home()`.simple();
      try {
        await expect(service.provisionUserHome(owner.user.id)).rejects.toBeDefined();
        expect(await homeProvisioning.get(owner.user.id)).toMatchObject({ state: "failed" });
        expect(
          await sql<{ root: string; lifecycle: string }[]>`SELECT root,lifecycle FROM filesv2.bases WHERE identity_id=${owner.user.id}`,
        ).toEqual([{ root: S3_ROOT, lifecycle: "provisioning" }]);
      } finally {
        await sql`DROP TRIGGER reject_new_home ON filesv2.s3_entries`.simple();
        await sql`DROP FUNCTION filesv2.reject_new_home()`.simple();
      }
      const [receipt] = await sql<{ id: string }[]>`SELECT id FROM filesv2.operations WHERE source=${path()}`;
      if (direct) expect((await service.list(testCall(owner), { baseId: baseId() })).base.status).toBe("existing");
      else expect((await service.bases(testCall(owner))).items).toMatchObject([{ id: baseId(), status: "existing" }]);
      expect(await service.provisionUserHome(owner.user.id)).toMatchObject({ state: "done", operationId: receipt!.id });
      expect(await sql`SELECT 1 FROM filesv2.operations WHERE source=${path()}`).toHaveLength(1);
      expect(requests).toEqual([]);
    });
});
