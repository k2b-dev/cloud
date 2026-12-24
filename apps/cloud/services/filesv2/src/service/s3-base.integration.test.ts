import { afterAll, beforeAll, expect, test } from "bun:test";
import { type ProcessSync, sql, startProcessSync, storage } from "@k2b/cloud";
import { installLiveOutbox } from "@k2b/cloud/events/testing";
import { type RequestActor, resolveDisplayNames } from "@k2b/cloud/server";
import { accountIdentities } from "@k2b/cloud/services";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { DirectSession } from "@k2b/filegate/utils";
import { bindProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";

import { migrate as migrateAudit } from "../../../core/src/migrate/core/audit";
import { testActor, testCall } from "../../test/files-call";
import { assertPrivateDatabase } from "../../test/private-database";
import { bindings } from "../data/bases";
import { migrate } from "../migrate";
import { entryRefId } from "../resource-ref";
import { createFilesService } from ".";
import { readConfiguration, resetConfiguration, writeConfiguration } from "./configuration";
import { connectFilegate } from "./filegate-facade";
import { filePreviewSource, readFilePreview } from "./previews";
import { S3_ROOT, S3RootClient } from "./s3-root";
import { handleS3SessionRequest, S3_SEGMENT_BYTES } from "./s3-sessions";

/** The browser's requests, delivered to the session route as the gateway would. */
const browser: typeof fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (init?.body instanceof Blob) headers.set("content-length", String(init.body.size));
    return handleS3SessionRequest(url.pathname.split("/").at(-1) ?? "", new Request(url, { ...init, headers }));
  },
  { preconnect: fetch.preconnect },
);
/**
 * A Filegate server Files must not call for an S3 base: every request fails. With `filegateAnswersInfo` it describes its
 * root and then fails every other request, as a root that is up but cannot read its files.
 */
const filegateRequests: string[] = [];
let filegateAnswersInfo = false;
const filegateInfo = {
  name: "cloud",
  stableIds: true,
  managed: true,
  execution: false,
  index: { enabled: true, rebuilding: false, scanned: 0, lastBuilt: null, durationMs: 0 },
  stats: null,
  versioning: { enabled: false, keep: {} },
  cooldown: "1m",
  versions: 0,
  versionBytes: 0,
  filesystem: "ext4",
  capacity: 0,
  available: 0,
  activeUploads: 0,
  stagingBytes: 0,
};
const filegate: typeof fetch = Object.assign(
  async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    filegateRequests.push(url);
    if (filegateAnswersInfo && /\/roots\/[^/?]+$/.test(new URL(url).pathname)) return Response.json(filegateInfo);
    return Response.json({ code: "unexpected", message: "Filegate was called for an S3 base." }, { status: 500 });
  },
  { preconnect: fetch.preconnect },
);
const configuration = {
  activityRetentionDays: 365,
  url: "http://filegate.example.org",
  token: "test-token",
  cloud: {
    autoCreate: false,
    autoArchive: true,
    enabled: true,
    root: "cloud",
    prefix: "",
    homes: "users",
    groups: "groups",
    archive: "archive",
  },
  freeipa: { autoCreate: false, enabled: false, root: "freeipa", prefix: "", homes: "users", groups: "groups", archive: "archive" },
  collabora: { url: "", internalUrl: "", wopiOrigin: "", documentFormat: "odf" },
};
const person = (name: string): RequestActor => {
  if (testActor.kind !== "user") throw new Error("The test actor is a person.");
  return { kind: "user", user: { ...testActor.user, id: crypto.randomUUID(), uid: name, displayName: name } };
};
const self = (actor: RequestActor) => {
  if (actor.kind !== "user") throw new Error("Only people have a Cloud base here.");
  return actor.user;
};
type Group = Awaited<ReturnType<typeof accountIdentities.groups>>["items"][number];
/** The Cloud groups each person belongs to, by person. */
const memberships = new Map<string, Group[]>();
const service = createFilesService({
  identities: {
    ...accountIdentities,
    async self(actor: RequestActor) {
      const user = self(actor);
      return {
        user: { id: user.id, provider: "local" as const, username: user.uid, profile: "user" as const, posix: null },
        availability: { localLinuxEnabled: true, freeipaEnabled: false },
      };
    },
    async groups(actor: RequestActor) {
      return { items: memberships.get(self(actor).id) ?? [], nextCursor: null };
    },
  },
  displayNames: resolveDisplayNames,
  bindings,
  readConfiguration,
  writeConfiguration,
  resetConfiguration,
  publicOrigin: async () => "https://cloud.example.org",
  userById: async () => null,
  transfer: filegate,
  connect: (config, signal) => connectFilegate(config, filegate, signal),
});

/** The statements of the bases list for a person with one S3 base, pinned: the backend rides in the storage read. */
const BASES_STATEMENTS = 5;
const suite = suiteFor("s3", "database", "valkey", "nats");
suite("A Cloud base on S3, from upload to preview", () => {
  let processSync: ProcessSync | undefined;
  beforeAll(async () => {
    await assertPrivateDatabase();
    bindProcessApplicationId("filesv2");
    processSync = await startProcessSync({ application: "filesv2" });
    await sql`CREATE SCHEMA IF NOT EXISTS settings`.simple();
    await sql`CREATE TABLE IF NOT EXISTS settings.entries (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid)`.simple();
    await installLiveOutbox(sql);
    await migrateAudit();
    // The account tables Files' schema refers to, as the platform keeps them.
    await sql`CREATE SCHEMA IF NOT EXISTS auth`.simple();
    await sql`DO $$ BEGIN CREATE TYPE auth.permission_level AS ENUM ('none','read','write','admin'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.access(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, group_id uuid, service_account_id uuid, authenticated_only boolean NOT NULL DEFAULT false, permission auth.permission_level NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),uid text,provider text,profile text,status text NOT NULL DEFAULT 'active',is_admin boolean,account_expires timestamptz)`.simple();
    await migrate();
    // Every S3 base of this file lives below one shared folder per kind, as Cloud homes and group folders do.
    await new S3RootClient(S3_ROOT).mkdir("users");
    await new S3RootClient(S3_ROOT).mkdir("groups");
  }, 30_000);
  useTestSettings({
    "storage.endpoint": process.env.CLOUD_TEST_S3_ENDPOINT,
    "storage.region": process.env.CLOUD_TEST_S3_REGION,
    "storage.bucket": process.env.CLOUD_TEST_S3_BUCKET,
    "storage.access_key_id": process.env.CLOUD_TEST_S3_ACCESS_KEY_ID,
    "storage.secret_access_key": process.env.CLOUD_TEST_S3_SECRET_ACCESS_KEY,
    "storage.max_object_bytes": 32 * 1024 ** 2,
    "storage.deleted_object_retention_days": 30,
    "app.url": "https://cloud.example.org",
    "filesv2.configuration": JSON.stringify(configuration),
  });
  afterAll(async () => {
    const keys = await sql<{ object_key: string }[]>`
      SELECT object_key FROM filesv2.s3_revisions UNION SELECT object_key FROM filesv2.s3_upload_sessions`;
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

  /**
   * A person whose Cloud base lives in S3: the bound row names the S3 root, and its folder exists there. With `home:
   * "filegate"` the person has no bound row, so the home stays on the area's Filegate root.
   */
  const s3Person = async (home: "s3" | "filegate" = "s3") => {
    const actor = person(`s3-${crypto.randomUUID().slice(0, 8)}`);
    const user = self(actor);
    await sql`INSERT INTO auth.users(id,uid,provider,profile,is_admin) VALUES(${user.id},${user.uid},'local','user',false)`;
    if (home === "s3") {
      await new S3RootClient(S3_ROOT).mkdir(`users/${user.uid}`);
      await sql`
        INSERT INTO filesv2.bases (area, kind, identity_id, identity_name, root, path)
        VALUES ('cloud', 'users', ${user.id}, ${user.uid}, ${S3_ROOT}, ${`users/${user.uid}`})`;
    } else {
      await sql`INSERT INTO filesv2.bases (area,kind,identity_id,identity_name,root,path)
        VALUES ('cloud','users',${user.id},${user.uid},'cloud',${`users/${user.uid}`})`;
    }
    return { actor, baseId: `cloud:users:${user.id}` };
  };
  let gidNumber = 71_000;
  /** A Cloud group of `members` whose base lives in S3. */
  const s3Group = async (...members: RequestActor[]) => {
    const group: Group = {
      id: crypto.randomUUID(),
      provider: "local",
      name: `team-${crypto.randomUUID().slice(0, 8)}`,
      gidNumber: gidNumber++,
      personal: false,
    };
    await new S3RootClient(S3_ROOT).mkdir(`groups/${group.name}`);
    await sql`
      INSERT INTO filesv2.bases (area, kind, identity_id, identity_name, root, path, gid_number)
      VALUES ('cloud', 'groups', ${group.id}, ${group.name}, ${S3_ROOT}, ${`groups/${group.name}`}, ${group.gidNumber})`;
    for (const member of members) memberships.set(self(member).id, [...(memberships.get(self(member).id) ?? []), group]);
    return { group, baseId: `cloud:groups:${group.id}` };
  };
  const upload = async (actor: RequestActor, baseId: string, path: string, body: Blob) => {
    const opened = await service.upload(testCall(actor), {
      baseId,
      path,
      size: body.size,
      onConflict: "error",
      idempotencyKey: crypto.randomUUID(),
    });
    expect(new URL(opened.url!).pathname).toStartWith("/api/filesv2/s3-sessions/");
    await new DirectSession(opened.url!, browser).upload(body);
    return (await service.commitUpload(testCall(actor), { baseId, id: opened.id })).entry;
  };

  test("shared tags follow stable objects and suggestions obey current membership, including after revocation", async () => {
    const owner = await s3Person(),
      reader = await s3Person();
    const team = await s3Group(owner.actor, reader.actor);
    const call = testCall(owner.actor),
      other = testCall(reader.actor);
    const file = await upload(owner.actor, team.baseId, "plan.txt", new Blob(["plan"]));
    const folder = await service.mkdir(call, { baseId: owner.baseId, path: "Personal" });
    const id = file.resourceId!,
      personal = folder.entry.resourceId!;
    expect(id).toStartWith("n:");
    expect(personal).toStartWith("n:");
    const add = (id: string, tag: string) => service.setTag(call, id, { tag, attached: true });
    await add(id, "  Frühling   2027 ");
    expect(await add(id, "FRU\u0308HLING 2027")).toEqual({ tags: ["Frühling 2027"] });
    await Promise.all([add(id, "Archiv"), add(id, "Kunden")]);
    await add(personal, "Privat");
    await add(personal, "ARCHIV");
    expect((await service.tags(call, { baseId: owner.baseId })).suggestions).toEqual(["ARCHIV", "Privat", "Frühling 2027", "Kunden"]);
    const readable = await service.entryById(other, id);
    expect(readable.tags).toEqual(["Archiv", "Frühling 2027", "Kunden"]);
    expect(await service.tags(other, {})).toEqual({ items: [], suggestions: readable.tags!, next: null });
    expect((await service.tags(other, { tag: "PRIVAT" })).items).toEqual([]);
    await expect(service.setTag(other, personal, { tag: "Privat", attached: false })).rejects.toMatchObject({ status: 404 });
    await expect(add(id, "one\ntwo")).rejects.toMatchObject({ code: "invalid_input" });
    await expect(add(id, " ".repeat(2))).rejects.toMatchObject({ code: "invalid_input" });
    await expect(add(id, "a".repeat(201))).rejects.toMatchObject({ code: "invalid_input" });
    await service.rename(call, { baseId: team.baseId, path: "plan.txt", name: "new.txt" });
    await upload(owner.actor, team.baseId, "plan.txt", new Blob(["another"]));
    expect((await service.entry(call, { baseId: team.baseId, path: "plan.txt" })).tags).toEqual([]);
    expect((await service.tags(other, { tag: " frÜhling   2027 " })).items.map((item) => item.entry.path)).toEqual(["new.txt"]);
    expect((await service.tags(call, { tag: "archiv", baseId: owner.baseId })).items.map((item) => item.entry.path)).toEqual([
      "Personal",
      "new.txt",
    ]);
    expect(await service.setTag(other, id, { tag: "archiv", attached: false })).toEqual({ tags: ["Frühling 2027", "Kunden"] });
    memberships.set(self(reader.actor).id, []);
    expect(await service.tags(other, {})).toEqual({ items: [], suggestions: [], next: null });
    expect((await service.tags(other, { tag: "kunden" })).items).toEqual([]);
    await expect(service.setTag(other, id, { tag: "Test", attached: true })).rejects.toMatchObject({ status: 404 });
    await service.remove(call, { baseId: team.baseId, paths: ["new.txt"] });
    expect((await service.tags(call, { tag: "Kunden" })).items).toEqual([]);
    expect((await service.tags(call, {})).suggestions).toEqual(["ARCHIV", "Privat"]);
  }, 30000);

  test("tag search checks one S3 page in a fixed number of statements and seals its continuation to the reader and tag", async () => {
    const owner = await s3Person(),
      reader = await s3Person();
    const team = await s3Group(owner.actor, reader.actor),
      call = testCall(owner.actor);
    const scoped = "groups/" + team.group.name;
    const [base] = await sql<{ id: string }[]>`SELECT id FROM filesv2.bases WHERE root=${S3_ROOT} AND path=${scoped}`;
    const create = async (start: number, end: number) => sql`
     WITH objects AS (
      INSERT INTO filesv2.s3_entries (root,path,parent,directory)
      SELECT ${S3_ROOT},${scoped}||'/folder-'||n,${scoped},true FROM generate_series(${start}::int,${end}::int) n RETURNING id
     )INSERT INTO filesv2.entry_tags(base_id,file_id,s3_id,tag_key,label)
      SELECT ${base!.id},id,id,'project','Project' FROM objects`;
    await create(1, 1);
    const search = () => service.tags(call, { tag: "Project" });
    await search();
    const meter = await meterSql();
    try {
      const one = await meter.during(search);
      await create(2, 51);
      expect(await meter.during(search)).toHaveLength(one.length);
    } finally {
      await meter.close();
    }
    const page = await search();
    expect(page.items).toHaveLength(50);
    const cursor = page.next!;
    expect(cursor).toStartWith("c1.");
    const second = await service.tags(call, { tag: "PROJECT", cursor });
    expect(second.next).toBeNull();
    expect(new Set([...page.items, ...second.items].map((x) => x.entry.resourceId)).size).toBe(51);
    await expect(service.tags(call, { tag: "different", cursor })).rejects.toMatchObject({ code: "invalid_cursor" });
    await expect(service.tags(testCall(reader.actor), { tag: "project", cursor })).rejects.toMatchObject({ code: "invalid_cursor" });
    await expect(service.tags(call, { cursor })).rejects.toMatchObject({ code: "invalid_cursor" });
    await sql`DELETE FROM filesv2.s3_entries WHERE root=${S3_ROOT} AND parent=${scoped}`;
    expect(await sql`SELECT 1 FROM filesv2.entry_tags WHERE base_id=${base!.id}`).toHaveLength(0);
  });

  test("a bound base stays in S3, and only a Cloud base may be there", async () => {
    filegateRequests.length = 0;
    const { actor, baseId } = await s3Person();
    expect((await service.bases(testCall(actor))).items).toMatchObject([{ id: baseId, status: "existing" }]);
    expect(filegateRequests).toEqual([]);
    await expect(
      sql`INSERT INTO filesv2.bases (area, kind, identity_id, identity_name, root, path)
        VALUES ('freeipa', 'users', ${crypto.randomUUID()}, 'nobody', ${S3_ROOT}, 'users/nobody')`.execute(),
    ).rejects.toMatchObject({ errno: "23514" });
  });

  test("an upload lands in S3, and the preview, a capability read and the PDF viewer read its bytes from there", async () => {
    filegateRequests.length = 0;
    const { actor, baseId } = await s3Person();
    const text = new Blob(["# Quarterly notes\n\nThe numbers are fictional.\n"], { type: "text/markdown" });
    const notes = await upload(actor, baseId, "notes.md", text);
    expect(notes).toMatchObject({ path: "notes.md", size: text.size });

    const node = await new S3RootClient(S3_ROOT).stat(`users/${self(actor).uid}/notes.md`);
    const source = filePreviewSource({ id: baseId, stableIds: true }, "notes.md", node);
    expect(await (await readFilePreview(source, AbortSignal.timeout(10_000))).text()).toBe(await text.text());

    const read = await service.capabilityDownload(
      testCall(actor),
      { id: entryRefId(baseId, "notes.md")!, revision: source.revision },
      AbortSignal.timeout(10_000),
    );
    expect(await read.text()).toBe(await text.text());

    const pdf = new Blob(["%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"]);
    await upload(actor, baseId, "report.pdf", pdf);
    const inline = await service.inlinePdf(testCall(actor), { baseId, path: "report.pdf" }, AbortSignal.timeout(10_000));
    expect(await new Response(inline.body).text()).toBe(await pdf.text());

    // What a page shows or edits comes through Cloud with the version it is saved against; S3 itself allows no page to read it.
    const viewed = await service.content(testCall(actor), { baseId, path: "notes.md" }, AbortSignal.timeout(10_000));
    expect(viewed).toMatchObject({ type: "text/markdown; charset=utf-8", length: String(text.size), revision: `"${notes.revision}"` });
    expect(await new Response(viewed.body).text()).toBe(await text.text());
    await expect(
      service.content(testCall((await s3Person()).actor), { baseId, path: "notes.md" }, AbortSignal.timeout(10_000)),
    ).rejects.toMatchObject({ status: 404 });

    expect(filegateRequests).toEqual([]);
  });

  test("a capability stream writes a file of several segments into the person's own S3 base only", async () => {
    filegateRequests.length = 0;
    const alice = await s3Person();
    const bob = await s3Person();
    const bytes = new Uint8Array(S3_SEGMENT_BYTES + 5).map((_, index) => index % 251);
    const opened = await service.upload(testCall(alice.actor), {
      baseId: alice.baseId,
      path: "saved.bin",
      size: bytes.byteLength,
      onConflict: "error",
      idempotencyKey: crypto.randomUUID(),
    });
    const write = (who: typeof alice, body: Uint8Array<ArrayBuffer>) =>
      service.capabilityUpload(
        testCall(who.actor),
        { baseId: alice.baseId, id: opened.id },
        new Blob([body]).stream(),
        AbortSignal.timeout(20_000),
      );
    // The reservation belongs to Alice, and a short body publishes nothing.
    await expect(write(bob, bytes)).rejects.toMatchObject({ code: "not_found" });
    await expect(write(alice, bytes.slice(0, 9))).rejects.toThrow("Incomplete upload");
    const root = new S3RootClient(S3_ROOT);
    const path = `users/${self(alice.actor).uid}/saved.bin`;
    await expect(root.stat(path)).rejects.toMatchObject({ status: 404 });

    const saved = await write(alice, bytes);
    expect(saved.entry).toMatchObject({ path: "saved.bin", size: bytes.byteLength });
    expect(new Uint8Array(await (await root.contentRaw(path)).arrayBuffer())).toEqual(bytes);
    expect(await service.capabilityUploadStatus(testCall(alice.actor), { baseId: alice.baseId, id: opened.id })).toMatchObject({
      state: "completed",
      entry: { path: "saved.bin" },
    });
    // A repeat after a lost answer returns the same file.
    expect((await write(alice, bytes)).entry).toEqual(saved.entry);
    expect(filegateRequests).toEqual([]);
  });

  test("a capability upload that stopped between the finished object and its publication is completed by a repeat", async () => {
    const alice = await s3Person();
    const bytes = new Uint8Array(S3_SEGMENT_BYTES + 5).map((_, index) => index % 249);
    const opened = await service.upload(testCall(alice.actor), {
      baseId: alice.baseId,
      path: "joined.bin",
      size: bytes.byteLength,
      onConflict: "error",
      idempotencyKey: crypto.randomUUID(),
    });
    const write = (body: Uint8Array<ArrayBuffer>) =>
      service.capabilityUpload(
        testCall(alice.actor),
        { baseId: alice.baseId, id: opened.id },
        new Blob([body]).stream(),
        AbortSignal.timeout(20_000),
      );
    const root = new S3RootClient(S3_ROOT);
    const path = `users/${self(alice.actor).uid}/joined.bin`;
    await sql`CREATE FUNCTION filesv2.reject_publication() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected publication failure'; END $$`.simple();
    await sql`CREATE TRIGGER reject_publication BEFORE UPDATE ON filesv2.s3_upload_sessions FOR EACH ROW WHEN (NEW.state='committed') EXECUTE FUNCTION filesv2.reject_publication()`.simple();
    try {
      await expect(write(bytes)).rejects.toThrow();
    } finally {
      await sql`DROP TRIGGER reject_publication ON filesv2.s3_upload_sessions`.simple();
      await sql`DROP FUNCTION filesv2.reject_publication()`.simple();
    }
    // S3 has joined the segments, and the file is not there yet.
    const [session] = await sql<{ state: string; object_key: string }[]>`SELECT state,object_key FROM filesv2.s3_upload_sessions
      WHERE size=${bytes.byteLength} AND path=${path}`;
    expect(session).toMatchObject({ state: "open" });
    expect((await storage.file(session!.object_key).stat()).size).toBe(bytes.byteLength);
    await expect(root.stat(path)).rejects.toMatchObject({ status: 404 });
    // Only the bytes that were sent count as a repeat.
    await expect(write(bytes.map((byte) => byte ^ 1))).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(root.stat(path)).rejects.toMatchObject({ status: 404 });

    const saved = await write(bytes);
    expect(saved.entry).toMatchObject({ path: "joined.bin", size: bytes.byteLength });
    expect(new Uint8Array(await (await root.contentRaw(path)).arrayBuffer())).toEqual(bytes);
    expect((await write(bytes)).entry).toEqual(saved.entry);
  });

  test("a download is a short presigned GET for the file in the person's own base, and Filegate hears nothing of it", async () => {
    filegateRequests.length = 0;
    const alice = await s3Person();
    const bob = await s3Person();
    const own = new Blob(["Alice's fictional plan\n"]);
    await upload(alice.actor, alice.baseId, "plan.txt", own);
    await upload(bob.actor, bob.baseId, "plan.txt", new Blob(["Bob's fictional plan, which Alice never sees\n"]));

    const before = Date.now();
    const lease = await service.download(testCall(alice.actor), { baseId: alice.baseId, path: "plan.txt", intent: "download" });
    const after = Date.now();
    const url = new URL(lease.url);
    expect(url.origin).toBe(new URL(process.env.CLOUD_TEST_S3_ENDPOINT!).origin);
    expect(url.searchParams.get("X-Amz-Expires")).toBe("60");
    expect(Date.parse(lease.expires)).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000 + 60_000);
    expect(Date.parse(lease.expires)).toBeLessThanOrEqual(after + 60_000);
    expect(await (await fetch(url)).text()).toBe(await own.text());

    // Another person's base is not Alice's to name, wherever it lives.
    await expect(service.download(testCall(alice.actor), { baseId: bob.baseId, path: "plan.txt" })).rejects.toMatchObject({
      code: "not_found",
    });
    expect(filegateRequests).toEqual([]);
  });

  test("group bases in S3 stay there, each found by its own kind and id", async () => {
    filegateRequests.length = 0;
    const { actor, baseId } = await s3Person();
    const design = await s3Group(actor);
    const finance = await s3Group(actor);
    const { items, issues } = await service.bases(testCall(actor));
    expect(issues).toEqual([]);
    expect(items.map((item) => [item.id, item.status]).sort()).toEqual(
      [
        [baseId, "existing"],
        [design.baseId, "existing"],
        [finance.baseId, "existing"],
      ].sort(),
    );
    const budget = new Blob(["Fictional budget for the finance team\n"]);
    expect(await upload(actor, finance.baseId, "budget.txt", budget)).toMatchObject({ path: "budget.txt", size: budget.size });
    const stored = await new S3RootClient(S3_ROOT).stat(`groups/${finance.group.name}/budget.txt`);
    expect(stored.size).toBe(budget.size);
    expect(filegateRequests).toEqual([]);
  });

  test("a root that fails hides only its own bases", async () => {
    // The home stays on Filegate, which answers nothing here; the group's base lives in S3 and stays listed.
    const { actor } = await s3Person("filegate");
    const team = await s3Group(actor);
    const { items, issues } = await service.bases(testCall(actor));
    expect(items).toMatchObject([{ id: team.baseId, status: "existing" }]);
    expect(issues).toEqual([{ area: "cloud", code: "unavailable" }]);
  });

  test("a root that answers but cannot read is asked once, not once per base", async () => {
    // Home and one group on the Filegate root, which describes itself and then fails; a second group lives in S3.
    const { actor } = await s3Person("filegate");
    const local: Group = { id: crypto.randomUUID(), provider: "local", name: "team-local", gidNumber: gidNumber++, personal: false };
    memberships.set(self(actor).id, [local]);
    const team = await s3Group(actor);
    filegateRequests.length = 0;
    filegateAnswersInfo = true;
    try {
      const { items, issues } = await service.bases(testCall(actor));
      expect(items).toMatchObject([{ id: team.baseId, status: "existing" }]);
      expect(issues).toEqual([{ area: "cloud", code: "unavailable" }]);
    } finally {
      filegateAnswersInfo = false;
    }
    expect(filegateRequests.map((url) => new URL(url).pathname)).toEqual(["/v1/roots/cloud", "/v1/roots/cloud/stat"]);
  });

  test("knowing that a base lives in S3 costs a request no statement of its own", async () => {
    const { actor } = await s3Person();
    await service.bases(testCall(actor));
    const meter = await meterSql();
    try {
      // The context reads the person's S3 bases in the statement that reads the storage granted to them.
      expect(await meter.during(() => service.bases(testCall(actor)))).toHaveLength(BASES_STATEMENTS);
    } finally {
      await meter.close();
    }
  });
});
