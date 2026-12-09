import { afterAll, beforeAll, expect, test } from "bun:test";
import { type ProcessSync, sql, startProcessSync, storage } from "@k2b/cloud";
import { installLiveOutbox } from "@k2b/cloud/events/testing";
import { type RequestActor, resolveDisplayNames } from "@k2b/cloud/server";
import { accountIdentities } from "@k2b/cloud/services";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { DirectSession } from "@k2b/filegate/utils";
import { bindProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";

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
import { handleS3SessionRequest } from "./s3-sessions";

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

    expect(filegateRequests).toEqual([]);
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
