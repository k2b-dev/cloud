import { afterAll, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { sql, storage } from "@k2b/cloud";
import { type ObjectStoreFile, redactSensitivePath } from "@k2b/cloud/services";
import { set } from "@k2b/cloud/services/settings";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { FilegateError } from "@k2b/filegate";
import { DirectSession } from "@k2b/filegate/utils";
import { bindProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { assertPrivateDatabase } from "../../test/private-database";
import { s3SessionApi } from "../api/s3-sessions";
import { migrateS3Store } from "../data/s3-store-migration";
import { transferUpload } from "../upload-transfer";
import { type S3Objects, sweepObjectDeletions } from "./s3-objects";
import { S3RootClient } from "./s3-root";
import { handleS3SessionRequest, S3_SEGMENT_BYTES, sweepS3Sessions } from "./s3-sessions";

const failure = async (run: Promise<unknown>) => {
  const error = await run.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof FilegateError)) throw new Error(`Expected a FilegateError, got ${String(error)}`);
  return { status: error.status, code: error.code };
};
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
/** The object store with some upload steps replaced; everything else is the file as it is. */
const withUpload = (replace: (upload: ObjectStoreFile["upload"]) => Partial<ObjectStoreFile["upload"]>): S3Objects => ({
  file: (key) => {
    const file = storage.file(key);
    const wrapped: ObjectStoreFile = Object.create(file);
    Object.defineProperty(wrapped, "upload", { value: { ...file.upload, ...replace(file.upload) } });
    return wrapped;
  },
});
const tokenOf = (url: string) => new URL(url).pathname.split("/").at(-1) ?? "";
const pattern = (size: number, seed: number) => {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index++) bytes[index] = (index * 31 + seed) % 251;
  return new Blob([bytes], { type: "application/octet-stream" });
};

const suite = suiteFor("s3", "database", "valkey");
suite("Files S3 upload sessions against Postgres and S3", () => {
  // Registered before the settings hooks, which need the table.
  beforeAll(async () => {
    await assertPrivateDatabase();
    bindProcessApplicationId("filesv2");
    await sql`CREATE SCHEMA IF NOT EXISTS settings`.simple();
    await sql`CREATE TABLE IF NOT EXISTS settings.entries (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid)`.simple();
    await sql`CREATE SCHEMA IF NOT EXISTS filesv2`.simple();
    await migrateS3Store();
    // Maintenance asks the reservations whether a finished session is still needed; these sessions have none.
    await sql`CREATE TABLE IF NOT EXISTS filesv2.uploads (id text PRIMARY KEY, state text NOT NULL)`.simple();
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
  let root: S3RootClient;
  beforeEach(async () => {
    root = new S3RootClient(`s3-${crypto.randomUUID()}`);
    await root.mkdir("in");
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
  });

  test("a browser upload in segments becomes the file's revision, and a repeated commit returns it", async () => {
    const file = pattern(2 * S3_SEGMENT_BYTES + 100, 1);
    const created = await root.createSession("in/video.bin", file.size, { idempotencyKey: "upload-1", expiresIn: 300 });
    expect(created.session).toMatchObject({
      root: root.name,
      path: "in/video.bin",
      size: file.size,
      chunkSize: S3_SEGMENT_BYTES,
      state: "open",
    });
    expect(created.lease?.url).toStartWith("https://cloud.example.org/api/filesv2/s3-sessions/");
    expect(created.lease?.operations).toEqual(["status", "write"]);
    // The lease is the credential: logs keep the route, not the token.
    expect(redactSensitivePath(new URL(created.lease!.url).pathname)).toBe("/api/filesv2/s3-sessions/:token");
    const uploaded = await new DirectSession(created.lease!.url, browser).upload(file);
    expect(uploaded).toMatchObject({ state: "open", received: file.size, uploadedSegments: 3 });
    expect(await failure(root.stat("in/video.bin"))).toEqual({ status: 404, code: "not_found" });

    const node = await root.commitSession(created.session.id);
    expect(node).toMatchObject({ path: "in/video.bin", size: file.size, directory: false });
    expect(await (await root.contentRaw("in/video.bin")).bytes()).toEqual(await file.bytes());
    expect(await root.commitSession(created.session.id)).toEqual(node);
    expect(await root.session(created.session.id)).toMatchObject({ state: "committed", result: node });
    expect((await root.createSession("in/video.bin", file.size, { idempotencyKey: "upload-1" })).session.id).toBe(created.session.id);
    expect(await failure(root.createSession("in/other.bin", file.size, { idempotencyKey: "upload-1" }))).toEqual({
      status: 409,
      code: "idempotency_conflict",
    });
    expect(await failure(root.sessionLease(created.session.id))).toEqual({ status: 409, code: "session_closed" });
  });

  test("a resumed upload checks received segments and sends only the rest", async () => {
    const file = pattern(S3_SEGMENT_BYTES + 10, 2);
    const created = await root.createSession("in/resume.bin", file.size, { expiresIn: 300 });
    const first = new DirectSession(created.lease!.url, browser);
    expect(await first.put(0, file.slice(0, S3_SEGMENT_BYTES))).toMatchObject({ received: S3_SEGMENT_BYTES, uploadedSegments: 1 });
    expect(await root.sessionSegments(created.session.id)).toEqual({
      items: [
        { index: 0, hash: `sha256:${new Bun.CryptoHasher("sha256").update(await file.slice(0, S3_SEGMENT_BYTES).bytes()).digest("hex")}` },
      ],
    });
    await expect(new DirectSession(created.lease!.url, browser).upload(pattern(file.size, 3))).rejects.toThrow("File contents differ");
    const lease = await root.sessionLease(created.session.id, { expiresIn: 60 });
    let puts = 0;
    const counting: typeof fetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "PUT") puts++;
        return browser(input, init);
      },
      { preconnect: fetch.preconnect },
    );
    expect(await new DirectSession(lease.url, counting).upload(file)).toMatchObject({ received: file.size, uploadedSegments: 2 });
    expect(puts).toBe(1);
    await root.commitSession(created.session.id);
    expect(await (await root.contentRaw("in/resume.bin")).bytes()).toEqual(await file.bytes());
  });

  test("leases, segment bounds and abort rights hold at the session route", async () => {
    // The operator's object size setting caps a session before any part arrives.
    expect(await failure(root.createSession("in/huge.bin", 32 * 1024 ** 2 + 1))).toEqual({ status: 413, code: "limit_exceeded" });
    const created = await root.createSession("in/guarded.bin", 20, { expiresIn: 300, allowAbort: false });
    const url = created.lease!.url;
    const call = (init: RequestInit & { headers?: Record<string, string> }, query = "") =>
      handleS3SessionRequest(tokenOf(url), new Request(`${url}${query}`, init));
    expect((await call({ method: "PUT", body: "x".repeat(19), headers: { "content-length": "19" } }, "?segment=0")).status).toBe(400);
    expect((await call({ method: "PUT", body: "x".repeat(20), headers: { "content-length": "20" } }, "?segment=1")).status).toBe(400);
    expect((await call({ method: "PUT", body: "x".repeat(20) }, "?segment=0")).status).toBe(400);
    expect((await call({ method: "DELETE" })).status).toBe(403);
    expect((await call({ method: "POST" })).status).toBe(405);
    const forged = await handleS3SessionRequest(`${tokenOf(url).slice(0, -2)}AA`, new Request(url));
    expect(forged.status).toBe(401);
    expect(await forged.json()).toMatchObject({ error: "invalid_capability" });
    const short = await root.sessionLease(created.session.id, { expiresIn: 1 });
    setSystemTime(new Date(Date.now() + 2000));
    const expired = await handleS3SessionRequest(tokenOf(short.url), new Request(short.url)).finally(() => setSystemTime());
    expect(expired.status).toBe(401);
    expect(await expired.json()).toMatchObject({ error: "expired_capability" });
    expect(await failure(root.commitSession(created.session.id))).toEqual({ status: 409, code: "session_incomplete" });
    // Another root never opens this session.
    expect(await failure(new S3RootClient("other").session(created.session.id))).toEqual({ status: 404, code: "not_found" });

    const abortable = await root.createSession("in/ended.bin", 20, { expiresIn: 300, allowAbort: true });
    expect(
      (await handleS3SessionRequest(tokenOf(abortable.lease!.url), new Request(abortable.lease!.url, { method: "DELETE" }))).status,
    ).toBe(204);
    expect(await root.session(abortable.session.id)).toMatchObject({ state: "aborted" });
    expect(await failure(root.commitSession(abortable.session.id))).toEqual({ status: 409, code: "session_closed" });
  });

  test("people behind one address upload many files within a minute, and only requests without a valid lease are limited", async () => {
    const ip = "192.0.2.30";
    const route = (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set("x-forwarded-for", ip);
      if (init.body instanceof Blob) headers.set("content-length", String(init.body.size));
      return s3SessionApi.request(`/${tokenOf(url)}${new URL(url).search}`, { ...init, headers });
    };
    let requests = 0;
    const request: typeof fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        requests++;
        return route(String(input), init);
      },
      { preconnect: fetch.preconnect },
    );
    const upload = async (path: string) => {
      const file = new Blob([path]);
      const { session, lease } = await root.createSession(path, file.size, { expiresIn: 300 });
      await transferUpload(
        file,
        { id: session.id, path, size: file.size, chunkSize: session.chunkSize, state: "open", ...lease! },
        { signal: new AbortController().signal, renew: async () => root.sessionLease(session.id), request, failure: "Upload failed" },
      );
      await root.commitSession(session.id);
      expect(await (await root.contentRaw(path)).text()).toBe(path);
    };
    // The clock stands still, so all requests fall into the same minute on a machine of any speed.
    setSystemTime(new Date());
    try {
      for (let index = 0; index < 10; index++) await upload(`in/photo-${index}.jpg`);
      expect(requests).toBeGreaterThan(20);

      const url = "https://cloud.example.org/api/filesv2/s3-sessions/";
      const { session, lease } = await root.createSession("in/last.jpg", 20, { expiresIn: 300 });
      const expired = await root.sessionLease(session.id, { expiresIn: 1 });
      setSystemTime(new Date(Date.now() + 1000));
      const strangers = [`${url}wrong`, `${lease!.url.slice(0, -2)}AA`, expired.url];
      for (let index = 0; index < 20; index++) expect((await route(strangers[index % 3]!)).status).toBe(401);
      for (const stranger of strangers) expect((await route(stranger)).status).toBe(429);
      expect((await route(lease!.url)).status).toBe(200);
      await upload("in/after.jpg");
      expect((await route(expired.url)).status).toBe(429);
    } finally {
      setSystemTime();
    }
  });

  test("a refused publish ends the session and queues its object; an empty file commits without parts", async () => {
    await root.put("in/taken.txt", new Blob(["first"]));
    const created = await root.createSession("in/taken.txt", 4, { expiresIn: 300, precondition: { ifNoneMatch: true } });
    expect(created.session.options).toEqual({ precondition: { ifNoneMatch: true } });
    await new DirectSession(created.lease!.url, browser).upload(new Blob(["next"]));
    expect(await failure(root.commitSession(created.session.id))).toEqual({ status: 412, code: "precondition_failed" });
    expect(await root.session(created.session.id)).toMatchObject({ state: "aborted" });
    const [row] = await sql<{ object_key: string }[]>`SELECT object_key FROM filesv2.s3_upload_sessions WHERE id = ${created.session.id}`;
    expect(await sql`SELECT 1 FROM filesv2.s3_object_deletions WHERE object_key = ${row!.object_key}`).toHaveLength(1);
    expect(await (await root.contentRaw("in/taken.txt")).text()).toBe("first");

    const empty = await root.createSession("in/empty.txt", 0, { expiresIn: 300 });
    expect(await new DirectSession(empty.lease!.url, browser).upload(new Blob([]))).toMatchObject({ state: "open", received: 0 });
    expect(await root.commitSession(empty.session.id)).toMatchObject({ path: "in/empty.txt", size: 0 });
    expect(await (await root.contentRaw("in/empty.txt")).text()).toBe("");
  });

  test("a session's object is queued for deletion from the start, so a crash after complete cannot strand it", async () => {
    const queued = async (id: string) =>
      (
        await sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM filesv2.s3_object_deletions d
          JOIN filesv2.s3_upload_sessions s ON s.object_key = d.object_key WHERE s.id = ${id}`
      )[0]!.count;
    const lost = await root.createSession("in/lost.bin", 4, { expiresIn: 300, allowAbort: true });
    expect(await queued(lost.session.id)).toBe(1);
    await new DirectSession(lost.lease!.url, browser).upload(new Blob(["lost"]));
    // The process completes the S3 upload, then ends before it publishes; the abort that follows finds no upload.
    const [row] = await sql<{ object_key: string; upload_id: string }[]>`
      SELECT object_key, upload_id FROM filesv2.s3_upload_sessions WHERE id = ${lost.session.id}`;
    const [part] = await sql<{ etag: string }[]>`SELECT etag FROM filesv2.s3_upload_segments WHERE session_id = ${lost.session.id}`;
    await storage.file(row!.object_key).upload.complete(row!.upload_id, [{ partNumber: 1, etag: part!.etag }]);
    await root.abortSession(lost.session.id);
    expect(await root.session(lost.session.id)).toMatchObject({ state: "aborted" });
    expect(await storage.file(row!.object_key).stat()).toMatchObject({ size: 4 });
    expect(await queued(lost.session.id)).toBe(1);

    // Two commits of one session publish once; the published object leaves the queue.
    const kept = await root.createSession("in/kept.bin", 4, { expiresIn: 300 });
    await new DirectSession(kept.lease!.url, browser).upload(new Blob(["kept"]));
    const [first, second] = await Promise.all([root.commitSession(kept.session.id), root.commitSession(kept.session.id)]);
    expect(second).toEqual(first);
    expect(
      await sql`SELECT 1 FROM filesv2.s3_revisions WHERE object_key = (
      SELECT object_key FROM filesv2.s3_upload_sessions WHERE id = ${kept.session.id})`,
    ).toHaveLength(1);
    expect(await queued(kept.session.id)).toBe(0);
  });

  test("an upload longer than the deletion delay keeps its object until publication; an abort after a commit is refused", async () => {
    const created = await root.createSession("in/long.bin", 4, { expiresIn: 300, allowAbort: true });
    await new DirectSession(created.lease!.url, browser).upload(new Blob(["long"]));
    // The upload took longer than the delay: its queue row from the start is due. A sweep runs right after `complete`.
    await sql`UPDATE filesv2.s3_object_deletions SET due_at = now() - interval '1 minute'
      WHERE object_key = (SELECT object_key FROM filesv2.s3_upload_sessions WHERE id = ${created.session.id})`;
    const sweeping = withUpload((upload) => ({
      complete: async (...args) => {
        const done = await upload.complete(...args);
        await sweepObjectDeletions({ signal: AbortSignal.timeout(10_000) });
        return done;
      },
    }));
    expect(await new S3RootClient(root.name, sweeping).commitSession(created.session.id)).toMatchObject({ path: "in/long.bin", size: 4 });
    expect(await (await root.contentRaw("in/long.bin")).text()).toBe("long");

    // An abort that started before a commit published, and ends after it, reports the commit instead of success.
    const raced = await root.createSession("in/raced.bin", 4, { expiresIn: 300, allowAbort: true });
    await new DirectSession(raced.lease!.url, browser).upload(new Blob(["race"]));
    const committing = withUpload((upload) => ({
      abort: async (...args) => {
        await root.commitSession(raced.session.id);
        return upload.abort(...args);
      },
    }));
    expect(await failure(new S3RootClient(root.name, committing).abortSession(raced.session.id))).toEqual({
      status: 409,
      code: "session_closed",
    });
    expect(await (await root.contentRaw("in/raced.bin")).text()).toBe("race");
  });

  test("a limit lowered during an upload refuses every commit without touching the parts; a raised limit lets it finish", async () => {
    const file = pattern(S3_SEGMENT_BYTES + 10, 6);
    const created = await root.createSession("in/limited.bin", file.size, { expiresIn: 300 });
    await new DirectSession(created.lease!.url, browser).upload(file);
    const tooLarge = { status: 413, code: "limit_exceeded" };
    try {
      await set("storage.max_object_bytes", S3_SEGMENT_BYTES);
      expect(await Promise.all([1, 2, 3].map(() => failure(root.commitSession(created.session.id))))).toEqual([
        tooLarge,
        tooLarge,
        tooLarge,
      ]);
      expect(await failure(root.stat("in/limited.bin"))).toEqual({ status: 404, code: "not_found" });
      // The limit falls after this commit has read it: the store refuses the known total and keeps the parts.
      const late = withUpload((upload) => ({
        complete: async (...args) => {
          await set("storage.max_object_bytes", S3_SEGMENT_BYTES);
          return upload.complete(...args);
        },
      }));
      await set("storage.max_object_bytes", 32 * 1024 ** 2);
      expect(await failure(new S3RootClient(root.name, late).commitSession(created.session.id))).toEqual(tooLarge);
    } finally {
      await set("storage.max_object_bytes", 32 * 1024 ** 2);
    }
    expect(await root.session(created.session.id)).toMatchObject({ state: "open", received: file.size });
    expect(await root.commitSession(created.session.id)).toMatchObject({ path: "in/limited.bin", size: file.size });
    expect(await (await root.contentRaw("in/limited.bin")).bytes()).toEqual(await file.bytes());
  });

  test("an abort that S3 does not confirm ends the session now and its parts with later maintenance", async () => {
    const created = await root.createSession("in/unconfirmed.bin", S3_SEGMENT_BYTES + 1, { expiresIn: 300, allowAbort: true });
    await new DirectSession(created.lease!.url, browser).put(0, pattern(S3_SEGMENT_BYTES, 5));
    const silent = withUpload(() => ({ abort: async () => "unknown" }));
    const row = async () =>
      (
        await sql<{ state: string; terminal_at: Date | null; object_key: string; upload_id: string }[]>`
          SELECT state, terminal_at, object_key, upload_id FROM filesv2.s3_upload_sessions WHERE id = ${created.session.id}`
      )[0]!;
    await new S3RootClient(root.name, silent).abortSession(created.session.id);
    expect(await root.session(created.session.id)).toMatchObject({ state: "aborted" });
    expect(await failure(root.commitSession(created.session.id))).toEqual({ status: 409, code: "session_closed" });
    // A sweep that still gets no answer keeps the upload for the next one.
    await sweepS3Sessions({ signal: new AbortController().signal }, silent);
    expect(await row()).toMatchObject({ state: "aborted", terminal_at: null });
    await sweepS3Sessions({ signal: new AbortController().signal });
    const ended = await row();
    expect(ended).toMatchObject({ state: "aborted", terminal_at: expect.any(Date) });
    expect(await storage.file(ended.object_key).upload.abort(ended.upload_id)).toBe("absent");
  });

  test("one segment costs three statements, its status one", async () => {
    const created = await root.createSession("in/metered.bin", 30, { expiresIn: 300 });
    const session = new DirectSession(created.lease!.url, browser);
    const meter = await meterSql();
    try {
      // The session, the object store settings the platform reads per call, and the segment record.
      expect(await meter.during(() => session.put(0, new Blob(["x".repeat(30)])))).toHaveLength(3);
      expect(await meter.during(() => session.status())).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });

  test("maintenance ends idle sessions in S3", async () => {
    const created = await root.createSession("in/idle.bin", S3_SEGMENT_BYTES + 1, { expiresIn: 300 });
    await new DirectSession(created.lease!.url, browser).put(0, pattern(S3_SEGMENT_BYTES, 4));
    await sql`UPDATE filesv2.s3_upload_sessions SET expires_at = now() - interval '1 second' WHERE id = ${created.session.id}`;
    expect(await root.session(created.session.id)).toMatchObject({ state: "expired" });
    const swept = await sweepS3Sessions({ signal: new AbortController().signal });
    expect(swept.expired).toBeGreaterThanOrEqual(1);
    const [row] = await sql<{ state: string; object_key: string; upload_id: string }[]>`
      SELECT state, object_key, upload_id FROM filesv2.s3_upload_sessions WHERE id = ${created.session.id}`;
    expect(row?.state).toBe("expired");
    expect(await storage.file(row!.object_key).upload.abort(row!.upload_id)).toBe("absent");
  });
});
