import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { redis, sql, storage } from "@k2b/cloud";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { bindProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { assertPrivateDatabase } from "../../test/private-database";
import { s3SessionApi } from "../api/s3-sessions";
import { wopiApi } from "../api/wopi";
import { migrateS3Store } from "../data/s3-store-migration";
import { transferUpload, UploadTransferError } from "../upload-transfer";
import { EDITOR_DOCUMENT_LIMIT, filesService } from ".";
import { signEditorToken } from "./collabora";
import { S3RootClient } from "./s3-root";
import { S3_SEGMENT_BYTES, SEGMENTS_AT_ONCE, sweepS3Sessions, UPLOAD_ROOM_BYTES } from "./s3-sessions";

const MiB = 1024 ** 2;
const now = Date.parse("2026-12-29T12:00:00Z");
const office = "192.0.2.40";
const tokenOf = (url: string) => new URL(url).pathname.split("/").at(-1) ?? "";
/** A request to the route, as the gateway hands it over. */
const send = async (url: string, init: RequestInit = {}, ip = office): Promise<Response> => {
  const headers = new Headers(init.headers);
  headers.set("x-forwarded-for", ip);
  if (init.body instanceof Blob) headers.set("content-length", String(init.body.size));
  return s3SessionApi.request(`/${tokenOf(url)}${new URL(url).search}`, { ...init, headers });
};
/** A body that arrives as far as it is given, and then stays open until the test ends it. */
const openBody = () => {
  let sender: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      sender = controller;
    },
  });
  return { body, send: (bytes: number) => sender!.enqueue(new Uint8Array(bytes)), end: () => sender!.close() };
};

const suite = suiteFor("s3", "database", "valkey");
suite("limits of uploads to S3 storage", () => {
  const root = new S3RootClient(`s3-${crypto.randomUUID()}`);
  let parts = 0;
  /** Keeps parts from finishing at the store while a test looks at the memory. */
  let hold: Promise<void> | null = null;
  const real = storage.file.bind(storage);
  // The bytes end here: these tests look at the requests and the memory, and `s3-sessions.integration.test.ts` at the store.
  const discard = spyOn(storage, "file").mockImplementation((key) => {
    const file = Object.create(real(key));
    Object.defineProperty(file, "upload", {
      value: {
        start: async () => "discarded",
        part: async () => {
          parts++;
          await hold;
          return `"part"`;
        },
        abort: async () => "absent",
        complete: async () => 0,
      },
    });
    return file;
  });
  const clean = async () => {
    for (const key of (await redis.send("KEYS", ["cloud:rate-limit:*"])) as string[])
      if (key.includes(":ip:192.0.2.")) await redis.del(key);
  };
  beforeAll(async () => {
    await assertPrivateDatabase();
    bindProcessApplicationId("filesv2");
    await sql`CREATE SCHEMA IF NOT EXISTS settings`.simple();
    await sql`CREATE TABLE IF NOT EXISTS settings.entries (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid)`.simple();
    await sql`CREATE SCHEMA IF NOT EXISTS filesv2`.simple();
    await migrateS3Store();
    await sql`CREATE TABLE IF NOT EXISTS filesv2.uploads (id text PRIMARY KEY, state text NOT NULL)`.simple();
    await sql`ALTER TABLE filesv2.uploads ADD COLUMN IF NOT EXISTS user_id uuid, ADD COLUMN IF NOT EXISTS share_id uuid`.simple();
  });
  afterAll(() => discard.mockRestore());
  useTestSettings({
    "storage.endpoint": process.env.CLOUD_TEST_S3_ENDPOINT,
    "storage.region": process.env.CLOUD_TEST_S3_REGION,
    "storage.bucket": process.env.CLOUD_TEST_S3_BUCKET,
    "storage.access_key_id": process.env.CLOUD_TEST_S3_ACCESS_KEY_ID,
    "storage.secret_access_key": process.env.CLOUD_TEST_S3_SECRET_ACCESS_KEY,
    "storage.max_object_bytes": 10 * 1024 * MiB,
    "app.url": "https://cloud.example.org",
  });
  // The clock stands still, so all requests of a test fall into the same moment on a machine of any speed.
  beforeEach(async () => {
    setSystemTime(new Date(now));
    parts = 0;
    hold = null;
    await clean();
  });
  afterEach(async () => {
    await clean();
    setSystemTime();
  });

  /** An upload with its reservation, as Files stores it: by a person, or by a visitor through a link of that person. */
  const start = async (size: number, by: { person?: string; link?: string } | null) => {
    const key = crypto.randomUUID();
    if (by)
      await sql`INSERT INTO filesv2.uploads (id, state, user_id, share_id)
        VALUES (${key}, 'open', ${by.person ?? crypto.randomUUID()}::uuid, ${by.link ?? null}::uuid)`;
    const { session, lease } = await root.createSession(`in/${key}.bin`, size, { idempotencyKey: key, expiresIn: 300 });
    return { id: session.id, path: session.path, size, chunkSize: session.chunkSize, state: "open" as const, ...lease! };
  };
  /** One upload with the client of the browser. */
  const upload = async (file: Blob, session: Awaited<ReturnType<typeof start>>, statuses: number[], ip = office) => {
    const request: typeof fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await send(String(input), init, ip);
        statuses.push(response.status);
        return response;
      },
      { preconnect: fetch.preconnect },
    );
    await transferUpload(file, session, {
      signal: new AbortController().signal,
      renew: (id) => root.sessionLease(id),
      request,
      failure: "Upload failed",
    });
  };
  /** Requests that one upload may make at once. */
  const allowance = async (size: number) => {
    const { url, id } = await start(size, { person: crypto.randomUUID() });
    for (let count = 0; ; count++) {
      if (count % 20) {
        const response = await send(url);
        if (response.status === 429) return count;
        continue;
      }
      // Every process of Files counts in the row of the upload; reading it saves this test thousands of requests.
      const [row] = await sql<{ used: number }[]>`SELECT extract(epoch FROM requests_until - ${new Date(now)}::timestamptz)::int / 3 AS used
        FROM filesv2.s3_upload_sessions WHERE id = ${id}`;
      expect(row!.used ?? 0).toBe(count);
      expect((await send(url)).status).toBe(200);
    }
  };

  test("one file of 1 GiB, 200 small files, and three people behind one address finish without a pause", async () => {
    const statuses: number[] = [];
    const large = new Blob(Array.from({ length: 64 }, () => new Uint8Array(16 * MiB)));
    await upload(large, await start(large.size, { person: crypto.randomUUID() }), statuses);
    expect(parts).toBe(128);
    expect(statuses).toHaveLength(130);
    const small = async (count: number) => {
      const person = crypto.randomUUID();
      for (let index = 0; index < count; index++) await upload(new Blob(["photo"]), await start(5, { person }), statuses);
    };
    await small(200);
    await Promise.all([small(10), small(10), small(10)]);
    expect(statuses.filter((status) => status !== 200)).toEqual([]);
  }, 60_000);

  test("the number of requests follows from the size of the upload", async () => {
    expect(await allowance(1)).toBe(62);
    expect(await allowance(S3_SEGMENT_BYTES)).toBe(62);
    expect(await allowance(1024 * MiB)).toBe(316);
  }, 60_000);

  test("a connection that breaks ten times does not stop a file", async () => {
    const file = new Blob([new Uint8Array(3 * S3_SEGMENT_BYTES)]);
    const session = await start(file.size, { person: crypto.randomUUID() });
    const statuses: number[] = [];
    for (let broken = 0; broken < 10; broken++) {
      // The client sends a segment three times and reads the state again before it goes on.
      for (let index = 0; index < 3; index++)
        statuses.push(
          (await send(`${session.url}?segment=0`, { method: "PUT", body: "lost", headers: { "content-length": String(S3_SEGMENT_BYTES) } }))
            .status,
        );
      statuses.push((await send(session.url)).status, (await send(`${session.url}?segments=1`)).status);
    }
    expect(statuses).not.toContain(429);
    const finished: number[] = [];
    await upload(file, session, finished);
    expect(finished).toEqual([200, 200, 200, 200, 200]);
  }, 30_000);

  test("an upload that repeats without end is stopped, a new lease does not help, and other uploads go on", async () => {
    const link = crypto.randomUUID();
    const session = await start(S3_SEGMENT_BYTES + 1, { link });
    // The last segment has one byte, so the test repeats it without moving much.
    const put = (url: string) => send(`${url}?segment=1`, { method: "PUT", body: new Blob(["x"]) });
    let sent = 0;
    while ((await put(session.url)).status === 200) sent++;
    expect(sent).toBe(64);
    const refused = await put(session.url);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    expect(await refused.json()).toMatchObject({ error: "upload_requests" });
    expect((await put((await root.sessionLease(session.id)).url)).status).toBe(429);
    const others: number[] = [];
    await upload(new Blob(["other"]), await start(5, { link }), others);
    await upload(new Blob(["other"]), await start(5, { person: crypto.randomUUID() }), others);
    expect(others.filter((status) => status !== 200)).toEqual([]);

    // The person reads which limit it was, and after the pause only the missing segment is sent.
    const file = new Blob([new Uint8Array(S3_SEGMENT_BYTES), "x"]);
    const failure = await upload(file, session, []).catch((error: unknown) => error);
    if (!(failure instanceof UploadTransferError)) throw new Error("The upload was not refused");
    expect(failure).toMatchObject({ kind: "rate_limited", code: "upload_requests", retryAfter: 60_000 });
    setSystemTime(new Date(now + 60_000));
    parts = 0;
    await upload(file, session, []);
    expect(parts).toBe(1);
  }, 30_000);

  test("a visitor with one link and many addresses never takes the place of a person, and gives way to other visitors", async () => {
    const link = crypto.randomUUID();
    const started: Promise<Response>[] = [];
    const bodies: ReturnType<typeof openBody>[] = [];
    // As many as a link takes at once, each with more requests than its upload may have, from several addresses.
    for (let count = 0; count < 20; count++) {
      const { url } = await start(4 * S3_SEGMENT_BYTES, { link });
      for (let index = 0; index < 6; index++) {
        const slow = openBody();
        bodies.push(slow);
        started.push(
          send(
            `${url}?segment=${index % 4}`,
            { method: "PUT", body: slow.body, headers: { "content-length": String(S3_SEGMENT_BYTES) } },
            `192.0.2.${100 + (count % 4)}`,
          ),
        );
      }
    }
    const answered: number[] = [];
    for (const response of started) void response.then(({ status }) => answered.push(status));
    // Every place that the visitors' room has is held, and the rest is refused.
    const places = UPLOAD_ROOM_BYTES.visitors / (2 * S3_SEGMENT_BYTES);
    while (answered.length < started.length - places) await Bun.sleep(5);
    expect(answered.every((status) => status === 503)).toBe(true);

    const statuses: number[] = [];
    const file = new Blob([new Uint8Array(3 * S3_SEGMENT_BYTES)]);
    await Promise.all(
      Array.from({ length: 8 }, async () => upload(file, await start(file.size, { person: crypto.randomUUID() }), statuses)),
    );
    // Somebody else with the same link, and with another one.
    await upload(file, await start(file.size, { link }), statuses, "192.0.2.150");
    await upload(file, await start(file.size, { link: crypto.randomUUID() }), statuses, "192.0.2.100");
    expect(statuses.filter((status) => status !== 200)).toEqual([]);

    for (const slow of bodies)
      try {
        slow.end();
      } catch {
        // Files has ended this one already.
      }
    await Promise.all(started);
  }, 30_000);

  test("one upload holds only a few segments, and an upload without a stored person counts as a visitor's", async () => {
    let release = () => {};
    hold = new Promise((resolve) => {
      release = resolve;
    });
    const put = (url: string, ip = office) =>
      send(`${url}?segment=0`, { method: "PUT", body: new Blob([new Uint8Array(S3_SEGMENT_BYTES)]) }, ip);
    try {
      const own = await start(S3_SEGMENT_BYTES, { person: crypto.randomUUID() });
      const running = Array.from({ length: SEGMENTS_AT_ONCE }, () => put(own.url));
      while (parts < SEGMENTS_AT_ONCE) await Bun.sleep(5);
      const refused = await put(own.url);
      expect(refused.status).toBe(503);
      expect(refused.headers.get("retry-after")).toBe("1");
      expect(await refused.json()).toMatchObject({ error: "upload_memory" });

      // Segments on their way to the store cannot give their place back, so the visitors' room stays full.
      const places = UPLOAD_ROOM_BYTES.visitors / (2 * S3_SEGMENT_BYTES);
      for (let index = 0; index < places; index++) running.push(put((await start(S3_SEGMENT_BYTES, null)).url));
      while (parts < SEGMENTS_AT_ONCE + places) await Bun.sleep(5);
      expect((await put((await start(S3_SEGMENT_BYTES, { link: crypto.randomUUID() })).url)).status).toBe(503);
      running.push(put((await start(S3_SEGMENT_BYTES, { person: crypto.randomUUID() })).url));
      release();
      expect((await Promise.all(running)).map(({ status }) => status).filter((status) => status !== 200)).toEqual([]);
    } finally {
      release();
    }
  }, 30_000);

  test("uploads that hold all their memory do not stop a save of the office editor, and a save does not stop uploads", async () => {
    let release = () => {};
    hold = new Promise((resolve) => {
      release = resolve;
    });
    const saved: number[] = [];
    const editor = spyOn(filesService, "editorSave").mockImplementation(async (_token, _id, input) => {
      const document = await input.read();
      saved.push(document.size);
      await hold;
      return { modified: "2026-12-29T12:00:00.000000Z" };
    });
    const token = signEditorToken({
      userId: crypto.randomUUID(),
      baseId: "cloud:users:u1",
      path: "Docs/a.odt",
      expiresAt: now + 60_000,
      canWrite: true,
    });
    const save = async (size: number) =>
      wopiApi.request(`/files/a/contents?access_token=${encodeURIComponent(token)}`, {
        method: "POST",
        body: new Blob([new Uint8Array(size)]),
        headers: { "content-length": String(size) },
      });
    const put = (url: string) => send(`${url}?segment=0`, { method: "PUT", body: new Blob([new Uint8Array(S3_SEGMENT_BYTES)]) });
    const running: Promise<Response>[] = [];
    try {
      const signedIn = UPLOAD_ROOM_BYTES.signedIn / (2 * S3_SEGMENT_BYTES);
      const visitors = UPLOAD_ROOM_BYTES.visitors / (2 * S3_SEGMENT_BYTES);
      const largest = save(EDITOR_DOCUMENT_LIMIT);
      while (saved.length < 1) await Bun.sleep(5);
      for (let index = 0; index < signedIn; index++)
        running.push(put((await start(S3_SEGMENT_BYTES, { person: crypto.randomUUID() })).url));
      for (let index = 0; index < visitors; index++) running.push(put((await start(S3_SEGMENT_BYTES, { link: crypto.randomUUID() })).url));
      while (parts < signedIn + visitors) await Bun.sleep(5);
      running.push(largest, save(5));
      while (saved.length < 2) await Bun.sleep(5);
      expect(saved).toEqual([EDITOR_DOCUMENT_LIMIT, 5]);
      release();
      expect((await Promise.all(running)).map(({ status }) => status).filter((status) => status !== 200)).toEqual([]);
    } finally {
      release();
      editor.mockRestore();
    }
  }, 60_000);

  test("requests without a valid lease stay limited for each address, and valid ones go on", async () => {
    const session = await start(5, { link: crypto.randomUUID() });
    const expired = await root.sessionLease(session.id, { expiresIn: 1 });
    setSystemTime(new Date(now + 1000));
    const strangers = ["https://cloud.example.org/x/wrong", `${session.url.slice(0, -2)}AA`, expired.url];
    for (let index = 0; index < 20; index++) expect((await send(strangers[index % 3]!)).status).toBe(401);
    for (const stranger of strangers) expect((await send(stranger)).status).toBe(429);
    const statuses: number[] = [];
    await upload(new Blob(["photo"]), session, statuses);
    expect(statuses).toEqual([200, 200, 200]);
    await sweepS3Sessions({ signal: new AbortController().signal });
  }, 30_000);
});
