import { afterEach, beforeEach, expect, jest, mock, setSystemTime, test } from "bun:test";
import { redis } from "@k2b/cloud";
import { valkeySuite } from "../../../../../../scripts/fixtures/test-infra";
import { signEditorToken, verifyEditorToken } from "../service/collabora";
import { FilesError } from "../service/errors";

/** Documents by id, with the refusal of the real service: the token decides which document it opens. */
const documents = new Map<string, string>();
let serviceCalls = 0;
/** Saves whose document has arrived, and what keeps them from finishing at the store. */
let arrived = 0;
let store: Promise<void> | null = null;
const open = (token: string, id: string) => {
  serviceCalls++;
  const payload = verifyEditorToken(token);
  if (!payload || payload.path !== `Docs/${id}.odt`) throw new FilesError("forbidden", 403);
};
mock.module("../service", () => ({
  FilesError,
  EDITOR_DOCUMENT_LIMIT: 256 * 1024 * 1024,
  filesService: {
    editorFileInfo: async (token: string, id: string) => {
      open(token, id);
      return { BaseFileName: `${id}.odt` };
    },
    editorContent: async (token: string, id: string) => {
      open(token, id);
      return new Response(documents.get(id) ?? "");
    },
    editorSave: async (token: string, id: string, input: { read: () => Promise<Blob> }) => {
      open(token, id);
      const body = await input.read();
      arrived++;
      await store;
      documents.set(id, body.size > 1000 ? `${body.size} bytes` : await body.text());
      return { modified: "2026-12-28T12:00:00.000000Z" };
    },
  },
}));

const { wopiApi } = await import("./wopi");
const { s3SessionApi } = await import("./s3-sessions");

const LIMIT = 20;
const now = Date.parse("2026-12-28T12:00:00Z");
const people = ["6f0f2a4e-6d0d-4b3e-9d0e-3f1a8c1f0a11", "7f0f2a4e-6d0d-4b3e-9d0e-3f1a8c1f0a12"] as const;
const editorToken = (id: string, person: string = people[0], expiresAt = now + 60 * 60_000) =>
  signEditorToken({ userId: person, baseId: "cloud:users:u1", path: `Docs/${id}.odt`, expiresAt, canWrite: true });

const suite = valkeySuite();
suite("requests of the office editor", () => {
  const editorServer = "192.0.2.20";
  const otherServer = "192.0.2.21";
  const keys = async () => (await redis.send("KEYS", ["cloud:rate-limit:*"])) as string[];
  const clean = async () => {
    for (const key of await keys()) if (key.includes(`:ip:${editorServer}:`) || key.includes(`:ip:${otherServer}:`)) await redis.del(key);
  };
  const query = (token: string | null) => (token === null ? "" : `?access_token=${encodeURIComponent(token)}`);
  const info = (id: string, token: string | null, ip = editorServer) =>
    wopiApi.request(`/files/${id}${query(token)}`, { headers: { "x-forwarded-for": ip } });
  const read = (id: string, token: string | null, ip = editorServer) =>
    wopiApi.request(`/files/${id}/contents${query(token)}`, { headers: { "x-forwarded-for": ip } });
  const save = (id: string, token: string | null, text: string, ip = editorServer) =>
    wopiApi.request(`/files/${id}/contents${query(token)}`, {
      method: "POST",
      body: text,
      headers: { "x-forwarded-for": ip, "content-length": String(text.length) },
    });

  // The clock stands still, so every request of a test falls into the same minute on a machine of any speed.
  beforeEach(async () => {
    setSystemTime(new Date(now));
    documents.clear();
    serviceCalls = 0;
    arrived = 0;
    store = null;
    await clean();
  });
  afterEach(async () => {
    try {
      await clean();
    } finally {
      setSystemTime();
    }
  });

  test("opens and stores more documents within a minute than one address may ask for without a token", async () => {
    const ids = Array.from({ length: LIMIT + 10 }, (_, index) => `report-${index}`);
    for (const id of ids)
      for (const person of people) {
        const token = editorToken(id, person);
        expect((await info(id, token)).status).toBe(200);
        expect((await read(id, token)).status).toBe(200);
        expect((await save(id, token, `${id} typed by ${person}`)).status).toBe(200);
      }
    for (const id of ids) expect(documents.get(id)).toBe(`${id} typed by ${people[1]}`);
  });

  test("stores with a valid token after requests with a token that has run out used up the limit", async () => {
    const expired = editorToken("report", people[0], now - 1);
    for (let index = 0; index < LIMIT; index++) expect((await save("report", expired, "late")).status).toBe(403);
    expect((await save("report", expired, "late")).status).toBe(429);
    const saved = await save("report", editorToken("report"), "typed");
    expect(saved.status).toBe(200);
    expect(documents.get("report")).toBe("typed");
  });

  test("stores with a valid token after uploads from the same address used up the counter that both limits share", async () => {
    const upload = () => s3SessionApi.request("/no-lease?segment=0", { method: "PUT", headers: { "x-forwarded-for": editorServer } });
    for (let index = 0; index < LIMIT; index++) expect((await upload()).status).toBe(401);
    expect((await upload()).status).toBe(429);
    // Uploads and wrong editor tokens count together.
    expect((await info("report", "wrong")).status).toBe(429);

    const token = editorToken("report");
    expect((await info("report", token)).status).toBe(200);
    expect((await read("report", token)).status).toBe(200);
    expect((await save("report", token, "typed")).status).toBe(200);
    expect(documents.get("report")).toBe("typed");
  });

  test("limits everything that is no valid token for each address, however many valid requests come between", async () => {
    const valid = editorToken("report");
    const [body = "", signature = ""] = valid.split(".");
    const strangers = [
      null,
      "",
      "wrong",
      `${body}.`,
      `${body}.${"A".repeat(signature.length)}`,
      `${editorToken("other").split(".")[0]}.${signature}`,
      `${valid}.x`,
      ` ${valid}`,
      "a".repeat(5000),
      editorToken("report", people[0], now),
    ];
    for (let index = 0; index < LIMIT; index++) {
      const refused = await info("report", strangers[index % strangers.length]!);
      expect(refused.status).toBe(403);
      expect(refused.headers.get("X-RateLimit-Remaining")).toBe(String(LIMIT - 1 - index));
      for (let request = 0; request < 3; request++) expect((await info("report", valid)).status).toBe(200);
    }
    const reached = serviceCalls;
    for (const token of strangers) {
      const limited = await save("report", token, "x");
      expect(limited.status).toBe(429);
      expect(limited.headers.get("Retry-After")).toBe("60");
    }
    // The first token counts, as it does for the service: a valid one behind it opens nothing.
    const second = await wopiApi.request(`/files/report?access_token=wrong&access_token=${valid}`, {
      headers: { "x-forwarded-for": editorServer },
    });
    expect(second.status).toBe(429);
    // The limit answers before the service, and so before the database.
    expect(serviceCalls).toBe(reached);

    expect((await info("report", "wrong", otherServer)).status).toBe(403);
    expect((await info("report", valid)).status).toBe(200);
    expect((await info("report", valid, otherServer)).status).toBe(200);
    // A valid token still opens only its own document.
    expect((await info("other", valid)).status).toBe(403);
  });

  test("a token counts as none from the moment it runs out, and no token is kept in Valkey", async () => {
    const token = editorToken("report", people[0], now + 1000);
    expect((await info("report", token)).headers.get("X-RateLimit-Limit")).toBeNull();
    setSystemTime(new Date(now + 1000));
    const late = await info("report", token);
    expect(late.status).toBe(403);
    expect(late.headers.get("X-RateLimit-Limit")).toBe(String(LIMIT));
    const stored = await keys();
    expect(stored.some((key) => key.includes(`:ip:${editorServer}:`))).toBe(true);
    expect(stored.every((key) => !key.includes(token))).toBe(true);
  });

  const MiB = 1024 ** 2;
  const saveBody = async (id: string, body: BodyInit, size: number) =>
    wopiApi.request(`/files/${id}/contents${query(editorToken(id))}`, {
      method: "POST",
      body,
      headers: { "x-forwarded-for": editorServer, "content-length": String(size) },
    });
  /** Leaves the clock of a test; the date stands still again, or the tokens would have run out. */
  const realTimers = () => {
    jest.useRealTimers();
    setSystemTime(new Date(now));
  };
  /** Lets everything run that waits for no timer. */
  const settled = async () => {
    for (let index = 0; index < 200; index++) await Promise.resolve();
  };

  test("saves of many large documents at once wait for each other, and every one is stored", async () => {
    let release = () => {};
    store = new Promise((resolve) => {
      release = resolve;
    });
    const large = new Blob([new Uint8Array(64 * MiB)]);
    const saves = Array.from({ length: 10 }, (_, index) => saveBody(`large-${index}`, large, large.size));
    // Each holds 160 MiB of the 672 MiB: the document twice, and four parts of 8 MiB on their way to the store.
    while (arrived < 4) await Bun.sleep(5);
    await Bun.sleep(100);
    expect(arrived).toBe(4);
    release();
    expect((await Promise.all(saves)).map(({ status }) => status)).toEqual(Array(10).fill(200));
    for (let index = 0; index < 10; index++) expect(documents.get(`large-${index}`)).toBe(`${64 * MiB} bytes`);
  }, 30_000);

  test("a save that finds no room is answered so that the editor tries again, and the next try stores the text", async () => {
    let release = () => {};
    store = new Promise((resolve) => {
      release = resolve;
    });
    const largest = new Blob([new Uint8Array(256 * MiB)]);
    const first = saveBody("largest", largest, largest.size);
    while (arrived < 1) await Bun.sleep(5);
    jest.useFakeTimers({ now });
    try {
      const second = saveBody("report", "x".repeat(60 * MiB), 60 * MiB);
      let status = 0;
      void second.then((response) => {
        status = response.status;
      });
      await settled();
      jest.advanceTimersByTime(19_999);
      await settled();
      expect(status).toBe(0);
      jest.advanceTimersByTime(1);
      // 413, 409, and 403 would each end the editing in the editor, and the typed text with it.
      expect((await second).status).toBe(503);
    } finally {
      realTimers();
    }
    // A document that still fits does not wait behind them.
    const small = saveBody("small", "typed", 5);
    while (arrived < 2) await Bun.sleep(5);
    release();
    expect([(await first).status, (await small).status]).toEqual([200, 200]);
    expect((await saveBody("report", "typed", 5)).status).toBe(200);
    expect(documents.get("report")).toBe("typed");
  }, 30_000);

  test("a save whose document stops arriving, or is not as long as announced, stores nothing and gives its place back", async () => {
    jest.useFakeTimers({ now });
    try {
      const silent = Array.from({ length: 3 }, (_, index) =>
        saveBody(`silent-${index}`, new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array(1)) }), 256 * MiB),
      );
      await settled();
      for (let index = 0; index < 3; index++) {
        jest.advanceTimersByTime(10_000);
        await settled();
      }
      expect((await Promise.all(silent)).map(({ status }) => status)).toEqual([503, 503, 503]);
    } finally {
      realTimers();
    }
    expect((await saveBody("report", "typed", 6)).status).toBe(400);
    expect((await saveBody("report", "typed", 4)).status).toBe(400);
    expect(documents.size).toBe(0);
    expect((await saveBody("report", new Blob([new Uint8Array(256 * MiB)]), 256 * MiB)).status).toBe(200);
  }, 30_000);
});
