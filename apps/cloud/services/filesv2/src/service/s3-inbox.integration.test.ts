import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql, storage } from "@k2b/cloud";
import { resolveDisplayNames } from "@k2b/cloud/server";
import { accountIdentities } from "@k2b/cloud/services";
import { set } from "@k2b/cloud/services/settings";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { bindProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testActor, testCall } from "../../test/files-call";
import { assertPrivateDatabase } from "../../test/private-database";
import { bindings } from "../data/bases";
import { uploads } from "../data/uploads";
import { migrate } from "../migrate";
import { readConfiguration, resetConfiguration, writeConfiguration } from "./configuration";
import { connectFilegate } from "./filegate-facade";
import { createFilesService } from "./index";
import { S3_ROOT, S3RootClient } from "./s3-root";
import { handleS3SessionRequest, sweepS3Sessions } from "./s3-sessions";

const suite = suiteFor("s3", "database", "valkey");
suite("Public S3 inboxes without a Filegate server", () => {
  if (testActor.kind !== "user") throw new Error("Expected a person");
  const { user } = testActor;
  const root = new S3RootClient(S3_ROOT);
  let filegateUrl = "";
  const service = createFilesService({
    identities: {
      ...accountIdentities,
      self: async () => ({
        user: { id: user.id, provider: "local", username: user.uid, profile: "user", posix: null },
        availability: { localLinuxEnabled: false, freeipaEnabled: false },
      }),
      groups: async () => ({ items: [], nextCursor: null }),
    },
    displayNames: resolveDisplayNames,
    bindings,
    readConfiguration: async () => {
      const config = await readConfiguration();
      return { ...config, url: filegateUrl, token: filegateUrl && "test-token", cloud: { ...config.cloud, enabled: true } };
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
    await sql`CREATE TABLE auth.users(id uuid PRIMARY KEY,uid text,provider text,profile text,status text NOT NULL DEFAULT 'active',is_admin boolean,account_expires timestamptz,display_name text,avatar_hash text)`.simple();
    await migrate();
    await sql`INSERT INTO auth.users(id,uid,provider,profile,is_admin) VALUES(${user.id},${user.uid},'local','user',false)`;
    await sql`INSERT INTO filesv2.bases(area,kind,identity_id,identity_name,root,path)
      VALUES('cloud','users',${user.id},${user.uid},${S3_ROOT},'users/alice')`;
    for (const path of ["users", "users/alice", "users/alice/Inbox"]) await root.mkdir(path);
  });
  afterAll(async () => {
    const sessions = await sql<
      { id: string; object_key: string; state: string }[]
    >`SELECT id,object_key,state FROM filesv2.s3_upload_sessions`;
    for (const session of sessions) {
      if (session.state === "open") await root.abortSession(session.id);
      if (session.state === "committed") await storage.file(session.object_key).delete();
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
    "app.url": "https://cloud.example.org",
  });
  const inbox = async (limits = { maxFileSize: 3, maxTotalSize: 3 }) => {
    const link = await service.createShare(testCall(testActor), {
      baseId: `cloud:users:${user.id}`,
      kind: "inbox",
      folder: "Inbox",
      title: "Inbox",
      expiresIn: "unlimited",
      ...limits,
    });
    return { id: link.id, token: link.url.split("/").at(-1)! };
  };

  const sessionId = async (upload: string, share: string) => {
    const id = (await uploads.getForShare(upload, share))?.filegate_session_id;
    if (!id) throw new Error("Missing S3 session");
    return id;
  };

  test("a visitor can commit a segment and retry the same receipt", async () => {
    const { id, token } = await inbox();
    const input = { idempotencyKey: "10000000-0000-4000-8000-000000000101", name: "visitor.txt", size: 3 };
    const opened = await service.publicInboxUpload(token, input);
    expect(await uploads.getForShare(opened.id, id)).toMatchObject({ root: S3_ROOT, server_url: S3_ROOT });
    const lease = await service.publicInboxLease(token, opened.id);
    expect(lease.url).toStartWith("https://cloud.example.org/api/filesv2/s3-sessions/");
    const request = new Request(`${lease.url}?segment=0`, { method: "PUT", headers: { "content-length": "3" }, body: "abc" });
    expect((await handleS3SessionRequest(lease.url.split("/").at(-1)!, request)).status).toBe(200);
    expect(await service.publicInboxUpload(token, input)).toMatchObject({ id: opened.id, state: "open" });
    expect(await service.publicInboxCommit(token, opened.id)).toEqual({ name: input.name, size: 3 });
    expect(await service.publicInboxUpload(token, input)).toMatchObject({ id: opened.id, state: "committed", url: undefined });
    await service.revokeShare(testCall(testActor), { id });
    expect(await service.publicInboxCommit(token, opened.id)).toEqual({ name: input.name, size: 3 });
    expect(await (await root.contentRaw("users/alice/Inbox/visitor.txt")).text()).toBe("abc");
  });

  test("a lost create response recovers the original session, and a confirmed abort restores the budget", async () => {
    const { id, token } = await inbox();
    const input = { idempotencyKey: "10000000-0000-4000-8000-000000000102", name: "retry.txt", size: 3 };
    const opened = await service.publicInboxUpload(token, input);
    const original = await sessionId(opened.id, id);
    // The session exists, but Files did not persist its ID before the request stopped.
    await sql`UPDATE filesv2.uploads SET filegate_session_id=NULL,error_code='session_creation_unknown' WHERE id=${opened.id}`;
    await service.reconcileInboxUploads();
    expect(await uploads.getForShare(opened.id, id)).toMatchObject({ filegate_session_id: original, error_code: null });
    expect(await service.publicInboxUpload(token, input)).toMatchObject({ id: opened.id, state: "open" });
    const next = { ...input, idempotencyKey: "10000000-0000-4000-8000-000000000103" };
    await expect(service.publicInboxUpload(token, next)).rejects.toMatchObject({ code: "inbox_total_limit" });
    await service.publicInboxAbort(token, opened.id);
    expect(await uploads.getForShare(opened.id, id)).toMatchObject({ state: "aborted" });
    expect(await service.publicInboxUpload(token, next)).toMatchObject({ state: "open" });
    await service.publicInboxAbort(token, next.idempotencyKey);
  });

  test("an upload that began before Filegate was connected still finishes and settles its reservation", async () => {
    const { id, token } = await inbox();
    const input = { idempotencyKey: "10000000-0000-4000-8000-000000000107", name: "moved.txt", size: 3 };
    const opened = await service.publicInboxUpload(token, input);
    try {
      filegateUrl = "http://filegate.example.test";
      const lease = await service.publicInboxLease(token, opened.id);
      const request = new Request(`${lease.url}?segment=0`, { method: "PUT", headers: { "content-length": "3" }, body: "abc" });
      expect((await handleS3SessionRequest(lease.url.split("/").at(-1)!, request)).status).toBe(200);
      await service.reconcileInboxUploads();
      expect(await uploads.getForShare(opened.id, id)).toMatchObject({ state: "open", error_code: null });
      expect(await service.publicInboxCommit(token, opened.id)).toEqual({ name: input.name, size: 3 });
      expect(await uploads.getForShare(opened.id, id)).toMatchObject({ state: "committed" });
    } finally {
      filegateUrl = "";
    }
  });

  test("a file above the installation's object limit reserves nothing, and the page names the limit that applies", async () => {
    const limit = 1024 ** 2;
    const { id, token } = await inbox({ maxFileSize: 2 * limit, maxTotalSize: 2 * limit });
    await set("storage.max_object_bytes", limit);
    try {
      expect(await service.publicShare(token, "inbox")).toMatchObject({ maxFileSize: limit, maxTotalSize: 2 * limit });
      const input = { idempotencyKey: "10000000-0000-4000-8000-000000000108", name: "large.bin", size: limit + 1 };
      await expect(service.publicInboxUpload(token, input)).rejects.toMatchObject({ code: "inbox_file_limit" });
      expect(await uploads.getForShare(input.idempotencyKey, id)).toBeNull();
    } finally {
      await set("storage.max_object_bytes", 32 * 1024 ** 2);
    }
    // The refused file left the whole budget free.
    const whole = { idempotencyKey: "10000000-0000-4000-8000-000000000109", name: "whole.bin", size: 2 * limit };
    expect(await service.publicInboxUpload(token, whole)).toMatchObject({ state: "open" });
    await service.publicInboxAbort(token, whole.idempotencyKey);
  });

  test("a limit lowered before publication refuses both commits and keeps the upload for a raised limit", async () => {
    const { id, token } = await inbox({ maxFileSize: 6, maxTotalSize: 6 });
    const input = { idempotencyKey: "10000000-0000-4000-8000-000000000110", name: "limited.txt", size: 6 };
    const opened = await service.publicInboxUpload(token, input);
    const lease = await service.publicInboxLease(token, opened.id);
    const request = new Request(`${lease.url}?segment=0`, { method: "PUT", headers: { "content-length": "6" }, body: "abcdef" });
    expect((await handleS3SessionRequest(lease.url.split("/").at(-1)!, request)).status).toBe(200);
    await set("storage.max_object_bytes", 5);
    try {
      const commits = await Promise.allSettled([1, 2].map(() => service.publicInboxCommit(token, opened.id)));
      for (const commit of commits) expect(commit).toMatchObject({ status: "rejected", reason: { code: "inbox_file_limit" } });
    } finally {
      await set("storage.max_object_bytes", 32 * 1024 ** 2);
    }
    expect(await uploads.getForShare(opened.id, id)).toMatchObject({ state: "open", error_code: null });
    expect(await service.publicInboxCommit(token, opened.id)).toEqual({ name: input.name, size: 6 });
    expect(await (await root.contentRaw("users/alice/Inbox/limited.txt")).text()).toBe("abcdef");
  });

  test("an upload that finished just before a long outage still settles its reservation", async () => {
    const { id, token } = await inbox();
    const input = { idempotencyKey: "10000000-0000-4000-8000-000000000111", name: "outage.txt", size: 3 };
    const opened = await service.publicInboxUpload(token, input);
    const lease = await service.publicInboxLease(token, opened.id);
    const request = new Request(`${lease.url}?segment=0`, { method: "PUT", headers: { "content-length": "3" }, body: "abc" });
    expect((await handleS3SessionRequest(lease.url.split("/").at(-1)!, request)).status).toBe(200);
    const stopped = spyOn(uploads, "finish").mockRejectedValue(new Error("Files stopped"));
    try {
      await expect(service.publicInboxCommit(token, opened.id)).rejects.toThrow("Files stopped");
    } finally {
      stopped.mockRestore();
    }
    const session = await sessionId(opened.id, id);
    expect(await root.session(session)).toMatchObject({ state: "committed" });
    expect(await uploads.getForShare(opened.id, id)).toMatchObject({ state: "open" });
    // Eight days later the first maintenance run cleans up before it settles uploads.
    await sql`UPDATE filesv2.s3_upload_sessions SET terminal_at=now()-interval '8 days' WHERE id=${session}::uuid`;
    const sweep = () => sweepS3Sessions({ signal: new AbortController().signal });
    await sweep();
    await service.reconcileInboxUploads();
    expect(await uploads.getForShare(opened.id, id)).toMatchObject({ state: "committed", error_code: null });
    expect(await sql`SELECT 1 FROM filesv2.activity WHERE upload_id=${opened.id} AND state='done'`).toHaveLength(1);
    // The settled reservation no longer needs the session.
    await sweep();
    await expect(root.session(session)).rejects.toMatchObject({ status: 404 });
  });

  test("revocation prevents new leases, publication and replay of an unconfirmed create", async () => {
    const { id, token } = await inbox();
    const input = { idempotencyKey: "10000000-0000-4000-8000-000000000106", name: "revoked.txt", size: 0 };
    const opened = await service.publicInboxUpload(token, input);
    await service.revokeShare(testCall(testActor), { id });
    await expect(service.publicInboxLease(token, opened.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(service.publicInboxCommit(token, opened.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(service.publicInboxUpload(token, input)).rejects.toMatchObject({ code: "not_found" });
    await sql`UPDATE filesv2.uploads SET filegate_session_id=NULL WHERE id=${opened.id}`;
    await service.reconcileInboxUploads();
    expect(await uploads.getForShare(opened.id, id)).toMatchObject({
      state: "open",
      filegate_session_id: null,
      error_code: "receipt_unknown",
    });
  });

  test("a foreign session for the same path and size cannot settle an inbox reservation", async () => {
    const first = await inbox();
    const second = await inbox();
    const input = { idempotencyKey: "10000000-0000-4000-8000-000000000104", name: "same.txt", size: 3 };
    const opened = await service.publicInboxUpload(first.token, input);
    const other = await service.publicInboxUpload(second.token, { ...input, idempotencyKey: "10000000-0000-4000-8000-000000000105" });
    const foreign = await sessionId(other.id, second.id);
    await service.publicInboxAbort(second.token, other.id);
    await sql`UPDATE filesv2.uploads SET filegate_session_id=${foreign} WHERE id=${opened.id}`;
    await expect(service.publicInboxCommit(first.token, opened.id)).rejects.toMatchObject({ code: "upload_changed" });
    await sql`UPDATE filesv2.uploads SET write_options=NULL WHERE id=${opened.id}`;
    await service.reconcileInboxUploads();
    expect(await uploads.getForShare(opened.id, first.id)).toMatchObject({ state: "open", error_code: "receipt_unknown" });
  });
});
