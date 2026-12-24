import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql, storage } from "@k2b/cloud";
import { resolveDisplayNames } from "@k2b/cloud/server";
import { accountIdentities } from "@k2b/cloud/services";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { extractZip } from "@k2b/stdlib/browser";
import { bindProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testActor, testCall } from "../../test/files-call";
import { assertPrivateDatabase } from "../../test/private-database";
import type { ArchiveDownload } from "../contracts";
import { bindings } from "../data/bases";
import { migrate } from "../migrate";
import { readConfiguration, resetConfiguration, writeConfiguration } from "./configuration";
import { connectFilegate } from "./filegate-facade";
import { createFilesService } from "./index";
import { S3_ROOT, S3RootClient } from "./s3-root";

const suite = suiteFor("s3", "database", "valkey");
suite("Private and shared ZIP downloads without Filegate", () => {
  if (testActor.kind !== "user") throw new Error("Expected a person");
  const { user } = testActor;
  const team = { id: "20000000-0000-4000-8000-000000000001", provider: "local" as const, name: "team", gidNumber: null, personal: false };
  const baseId = `cloud:groups:${team.id}`;
  const root = new S3RootClient(S3_ROOT);
  const call = testCall(testActor);
  let member = true;
  const service = createFilesService({
    identities: {
      ...accountIdentities,
      self: async () => ({
        user: { id: user.id, provider: "local", username: user.uid, profile: "user", posix: null },
        availability: { localLinuxEnabled: false, freeipaEnabled: false },
      }),
      groups: async () => ({ items: member ? [team] : [], nextCursor: null }),
    },
    displayNames: resolveDisplayNames,
    bindings,
    readConfiguration: async () => {
      const config = await readConfiguration();
      return { ...config, cloud: { ...config.cloud, enabled: true } };
    },
    writeConfiguration,
    resetConfiguration,
    publicOrigin: async () => "https://cloud.example.org",
    userById: async (id) => (id === user.id ? user : null),
    transfer: fetch,
    connect: (config, signal) => connectFilegate(config, undefined, signal),
  });

  beforeAll(async () => {
    await assertPrivateDatabase();
    bindProcessApplicationId("filesv2");
    await sql`CREATE SCHEMA settings`.simple();
    await sql`CREATE TABLE settings.entries(key text PRIMARY KEY,value text,updated_at timestamptz DEFAULT now(),updated_by uuid)`.simple();
    await sql`CREATE SCHEMA auth`.simple();
    await sql`CREATE TABLE auth.access(id uuid PRIMARY KEY DEFAULT gen_random_uuid())`.simple();
    await sql`CREATE TABLE auth.users(id uuid PRIMARY KEY,uid text,provider text,profile text,status text NOT NULL DEFAULT 'active',is_admin boolean,account_expires timestamptz)`.simple();
    await migrate();
    await sql`INSERT INTO auth.users(id,uid,provider,profile,is_admin) VALUES(${user.id},${user.uid},'local','user',false)`;
    await sql`INSERT INTO filesv2.bases(area,kind,identity_id,identity_name,root,path)
      VALUES('cloud','groups',${team.id},${team.name},${S3_ROOT},'groups/team')`;
  });
  afterAll(async () => {
    for (const { object_key } of await sql<
      { object_key: string }[]
    >`SELECT object_key FROM filesv2.s3_revisions WHERE object_key NOT LIKE 'unused/%'`)
      await storage.file(object_key).delete();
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
  beforeAll(async () => {
    for (const path of ["groups", "groups/team", "groups/team/Docs", "groups/team/Docs/Empty"]) await root.mkdir(path);
    await root.put("groups/team/Docs/März & 🌷.txt", new Blob(["hello"]));
    await root.put("groups/team/empty.txt", new Blob([]));
    await root.put("groups/team/Docs-other", new Blob(["outside"]));
  });

  const issue = (paths = ["Docs"]) => service.bundle(call, { baseId, paths });
  const redeem = (lease: ArchiveDownload, signal?: AbortSignal) =>
    service.transfer(
      lease.url.split("/").at(-1)!,
      new Request(lease.url, {
        method: lease.method,
        body: new URLSearchParams({ manifest: lease.manifest }),
        signal,
      }),
    );
  const files = async (lease: ArchiveDownload) => {
    const response = await redeem(lease);
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="files.zip"');
    expect(response.headers.get("content-type")).toBe("application/zip");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(bytes.byteLength).toBe(Number(response.headers.get("content-length")));
    expect(new TextDecoder().decode(bytes)).toContain("Docs/Empty/");
    return (await extractZip(bytes)).map(({ filename, data }) => [filename, new TextDecoder().decode(data)]);
  };

  test("relative names, empty folders and zero-byte files survive a normalized selection", async () => {
    const lease = await issue(["Docs", "Docs/Empty", "empty.txt"]);
    expect(lease.method).toBe("POST");
    expect(lease.url).toBe("https://cloud.example.org/share/filesv2/transfer/s3-archive");
    expect(lease.manifest).not.toContain("groups/team");
    expect((await files(lease)).sort()).toEqual([
      ["Docs/März & 🌷.txt", "hello"],
      ["empty.txt", ""],
    ]);
    await expect(issue(["trash"])).rejects.toMatchObject({ code: "reserved_path" });
    await expect(issue(["Docs", "not-here"])).rejects.toMatchObject({ status: 404 });
  });

  test("the SQL cost of issuing and streaming a ZIP is independent of the selection size", async () => {
    const meter = await meterSql();
    try {
      for (const paths of [["Docs"], ["Docs", "empty.txt", "Docs-other"]]) {
        const statements = await meter.during(async () => files(await issue(paths)));
        expect(
          statements.filter((statement) => statement.includes("filesv2.s3_entries") || statement.includes("s.path AS selected")),
        ).toHaveLength(4);
      }
    } finally {
      await meter.close();
    }
  });

  test("a protected link must be unlocked and revocation also stops an issued ZIP", async () => {
    const password = "test passphrase";
    const share = await service.createShare(call, { baseId, kind: "download", paths: ["Docs"], title: "Team", password });
    const token = share.url.split("/").at(-1)!;
    await expect(service.publicShareArchive(token)).rejects.toMatchObject({ code: "share_password_required" });
    const access = await service.unlockShare(token, "download", password);
    const lease = await service.publicShareArchive(token, access);
    expect(await files(lease)).toEqual([["Docs/März & 🌷.txt", "hello"]]);
    await service.revokeShare(call, { id: share.id });
    await expect(redeem(lease)).rejects.toMatchObject({ status: 404 });
    await expect(service.publicShareArchive(token, access)).rejects.toMatchObject({ status: 404 });
  });

  test("revoking a share stops an open stream before it releases the rest of the archive", async () => {
    const share = await service.createShare(call, { baseId, kind: "download", paths: ["Docs"], title: "Team" });
    const lease = await service.publicShareArchive(share.url.split("/").at(-1)!);
    const response = await redeem(lease);
    const reader = response.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    await service.revokeShare(call, { id: share.id });
    const time = spyOn(Date, "now").mockReturnValue(Date.parse(lease.expires) - 1000);
    try {
      await expect(reader.read()).rejects.toMatchObject({ code: "not_found" });
    } finally {
      time.mockRestore();
      await reader.cancel().catch(() => {});
    }
  });

  test("both downloads lose access with the group membership", async () => {
    const share = await service.createShare(call, { baseId, kind: "download", paths: ["Docs"], title: "Team" });
    const shared = await service.publicShareArchive(share.url.split("/").at(-1)!);
    const personal = await issue();
    member = false;
    try {
      await expect(issue()).rejects.toMatchObject({ status: 404 });
      await expect(redeem(personal)).rejects.toMatchObject({ status: 404 });
      await expect(redeem(shared)).rejects.toMatchObject({ status: 404 });
    } finally {
      member = true;
    }
  });

  test("manifests cannot be modified, replayed past expiry or redirected to a replacement", async () => {
    await root.mkdir("groups/team/Replace");
    const lease = await issue(["Replace"]);
    await expect(redeem({ ...lease, manifest: `${lease.manifest}00` })).rejects.toMatchObject({ status: 403 });
    const time = spyOn(Date, "now").mockReturnValue(Date.parse(lease.expires));
    try {
      await expect(redeem(lease)).rejects.toMatchObject({ status: 410 });
    } finally {
      time.mockRestore();
    }
    await root.transfer("groups/team/Replace", S3_ROOT, "groups/team/Moved", { move: true });
    await root.mkdir("groups/team/Replace");
    await expect(redeem(lease)).rejects.toMatchObject({ status: 404 });
  });

  test("ambiguous descendants and oversized trees fail before the response starts", async () => {
    await root.mkdir("groups/team/CON.txt");
    await expect(issue(["CON.txt"])).rejects.toMatchObject({ code: "invalid_path" });
    await root.mkdir("groups/team/Case");
    await root.mkdir("groups/team/Case/Report");
    await root.mkdir("groups/team/Case/report");
    await expect(redeem(await issue(["Case"]))).rejects.toMatchObject({ code: "path_conflict" });
    await root.mkdir("groups/team/Large");
    await sql`INSERT INTO filesv2.s3_entries(root,path,parent,directory)
      SELECT ${S3_ROOT}, 'groups/team/Large/' || n, 'groups/team/Large', true FROM generate_series(1,10000) n`;
    await expect(redeem(await issue(["Large"]))).rejects.toMatchObject({ code: "archive_limited" });
  });

  test("ZIP64 length includes the larger descriptor and central entry at the 32-bit size sentinel", async () => {
    const name = "Boundary";
    await root.put(`groups/team/${name}`, new Blob(["small fixture"]));
    for (const size of [0xfffffffe, 0xffffffff]) {
      await sql`UPDATE filesv2.s3_entries SET size = ${size} WHERE root = ${S3_ROOT} AND path = 'groups/team/Boundary'`;
      const response = await redeem(await issue([name]));
      try {
        // Both totals already need the ZIP64 end records. Only the second file itself needs 64-bit sizes.
        const overhead = 30 + 16 + 46 + 2 * name.length + 22 + 76 + (size === 0xffffffff ? 8 + 28 : 0);
        expect(Number(response.headers.get("content-length"))).toBe(size + overhead);
      } finally {
        await response.body!.cancel();
      }
    }
  });

  test("an archive over 100 GiB is rejected from metadata before any download", async () => {
    await root.mkdir("groups/team/Huge");
    await sql`INSERT INTO filesv2.s3_entries(root,path,parent,directory,size,revision_id)
      SELECT ${S3_ROOT}, 'groups/team/Huge/' || n, 'groups/team/Huge', false, ${10 * 1024 ** 3}, gen_random_uuid()
      FROM generate_series(1,11) n`;
    await sql`INSERT INTO filesv2.s3_revisions(id,entry_id,object_key,size)
      SELECT revision_id, id, 'unused/' || id, size FROM filesv2.s3_entries WHERE parent = 'groups/team/Huge'`;
    await expect(redeem(await issue(["Huge"]))).rejects.toMatchObject({ code: "archive_limited" });
  });

  test("a shorter S3 object interrupts the ZIP instead of finalizing an incomplete file", async () => {
    await root.put("groups/team/Short", new Blob(["short"]));
    await sql`UPDATE filesv2.s3_entries SET size = 10 WHERE root = ${S3_ROOT} AND path = 'groups/team/Short'`;
    const response = await redeem(await issue(["Short"]));
    await expect(response.arrayBuffer()).rejects.toBeDefined();
  });

  test("cancelling and aborting release stream capacity", async () => {
    const lease = await issue();
    const requests = Array.from({ length: 4 }, () => new AbortController());
    const responses = await Promise.all(requests.map((request) => redeem(lease, request.signal)));
    try {
      await expect(redeem(lease)).rejects.toMatchObject({ status: 503 });
    } finally {
      requests[0]!.abort();
      await expect(responses[0]!.arrayBuffer()).rejects.toBeDefined();
      for (const response of responses.slice(1)) await response.body!.cancel();
    }
    expect(await files(lease)).toHaveLength(1);
  });
});
