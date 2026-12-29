import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { distinctBytes, type Fault, pacedObjectStore, type StoreRequest } from "../../../../scripts/fixtures/paced-object-store";
import { downloadObjectRange, type OpenRange, DOWNLOAD_PIECE_BYTES as PIECE, DOWNLOAD_PIECES as PIECES } from "./object-store-download";
import { openObjectRange } from "./s3-multipart";

const content = distinctBytes(5 * PIECE + 5);
// Each test has its own, because a request of the one before can still be on its way.
let store: Awaited<ReturnType<typeof pacedObjectStore>>;
beforeEach(async () => {
  store = await pacedObjectStore(content);
});
afterEach(() => store.stop());

const connection = () => ({
  endpoint: store.url,
  bucket: "cloud-test",
  region: "garage",
  access_key_id: "access",
  secret_access_key: "secret",
});
/** Far above what a busy test machine can lose between two steps of the store, and still short. */
const SILENT = 1_000;
const download = (range = { start: 0, endExclusive: content.length }, options: { signal?: AbortSignal; silentMs?: number } = {}) =>
  downloadObjectRange((part, etag, signal) => openObjectRange(connection(), "content", { ...part, etag }, signal), range, {
    silentMs: SILENT,
    ...options,
  });
/** Everything until the end or the failure, whichever comes, and the longest time without a byte. */
const arrived = async (stream: ReadableStream<Uint8Array>, hears: (received: number) => void = () => {}) => {
  const parts: Uint8Array[] = [];
  const start = performance.now();
  let failure: unknown;
  let received = 0;
  let last = start;
  let longest = 0;
  const waited = () => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  };
  try {
    for await (const part of stream) {
      waited();
      parts.push(part);
      received += part.length;
      hears(received);
    }
  } catch (error) {
    failure = error;
  }
  waited();
  const bytes = Buffer.concat(parts);
  const right = bytes.equals(content.subarray(0, bytes.length));
  return { size: bytes.length, right, failure, ms: performance.now() - start, longest };
};
const until = async (reached: () => boolean) => {
  for (let round = 0; !reached() && round < 500; round++) await Bun.sleep(10);
  expect(reached()).toBe(true);
};
const intervals = () => store.asked.map(({ start, endExclusive }): [number, number] => [start, endExclusive]).toSorted(([a], [b]) => a - b);
/** The fault for the piece with this number, as often as `times` says. */
const inPiece = (piece: number, fault: Fault, times = Number.POSITIVE_INFINITY) => {
  let left = times;
  store.state.fault = ({ start }: StoreRequest) => (Math.floor(start / PIECE) === piece && left-- > 0 ? fault : undefined);
};
const asksFor = (piece: number) => store.asked.filter(({ start }) => Math.floor(start / PIECE) === piece);

describe("the pieces of a download", () => {
  test.each([
    ["a file smaller than a piece", 0, 5],
    ["one byte", 3, 4],
    ["exactly one piece", 0, PIECE],
    ["one byte more than a piece", 7, PIECE + 8],
    ["exactly three pieces", 0, 3 * PIECE],
    ["everything", 0, content.length],
    ["the last byte", content.length - 1, content.length],
  ])("%s: every byte is asked for once, and arrives once", async (_name, start, endExclusive) => {
    const bytes = await new Response(download({ start, endExclusive })).bytes();
    expect(Buffer.from(bytes).equals(content.subarray(start, endExclusive))).toBe(true);
    const expected: [number, number][] = [];
    for (let from = start; from < endExclusive; from += PIECE) expected.push([from, Math.min(from + PIECE, endExclusive)]);
    expect(intervals()).toEqual(expected);
    // The first answer says which object it is, and all others have to come from the same.
    expect(store.asked.map(({ ifMatch }) => ifMatch)).toEqual([undefined, ...Array(expected.length - 1).fill(store.state.etag)]);
  });

  test("a reader who pauses longer than the store may be silent has only a few pieces ahead, and no request open", async () => {
    const reader = download().getReader();
    const parts: Uint8Array[] = [];
    let received = 0;
    let paused = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      parts.push(next.value);
      received += next.value.length;
      // In the middle of the second, the third, and the fourth piece.
      if (paused === 3 || received <= (paused + 1) * PIECE) continue;
      const ahead = Math.min(++paused + PIECES, 6);
      await until(() => store.asked.length === ahead && store.open() === 0);
      // fixed wait: the pause itself, longer than the limit of the store.
      await Bun.sleep(SILENT * 1.2);
      expect({ asked: store.asked.length, open: store.open() }).toEqual({ asked: ahead, open: 0 });
    }
    expect(paused).toBe(3);
    expect(Buffer.concat(parts).equals(content)).toBe(true);
  });
});

describe("a store that is slow", () => {
  test("a piece may take much longer than the limit for silence, and the reader hears something meanwhile", async () => {
    store.state.bytesPerSecond = PIECE / 2;
    const got = await arrived(download({ start: 0, endExclusive: 2 * PIECE }));
    expect(got).toMatchObject({ size: 2 * PIECE, right: true, failure: undefined });
    expect(store.asked).toHaveLength(2);
    expect(got.longest).toBeLessThan(SILENT);
  }, 20_000);

  test.each<[string, "arrives" | "breaks off", { furthest?: true; fault?: Fault }]>([
    ["serves the piece furthest ahead first", "arrives", { furthest: true }],
    ["refuses the next piece while it serves the ones ahead", "arrives", { fault: { status: 503 } }],
    ["sends nothing of the next piece while it serves the ones ahead", "breaks off", { fault: { silent: true } }],
  ])(
    "one that %s: the file %s, and the reader does not wait for the pieces ahead",
    async (_name, end, { furthest, fault }) => {
      // Longer than the longest wait before a piece is asked for again.
      const silentMs = 4_500;
      if (furthest) store.state.inTurn = "furthest";
      // After the first piece the line is so slow that even one piece ahead would take twelve seconds.
      store.state.fault = ({ start }) => {
        if (store.asked.length === 2) store.state.bytesPerSecond = PIECE / 12;
        return start === PIECE && (store.asked.length <= PIECES || store.open() > 1) ? fault : undefined;
      };
      const got = await arrived(download({ start: 0, endExclusive: 4 * PIECE }, { silentMs }), (received) => {
        // Not at the first few bytes, which can come before the pieces ahead are even asked for.
        if (received > PIECE * 1.05) store.state.bytesPerSecond = Number.POSITIVE_INFINITY;
      });
      expect(got.longest).toBeLessThan((silentMs * 4) / 3 + 1_000);
      if (end === "breaks off") expect(got).toMatchObject({ size: PIECE, right: true, failure: { name: "TimeoutError" } });
      else {
        expect(got).toMatchObject({ size: 4 * PIECE, right: true, failure: undefined });
        // What had arrived of the pieces ahead was kept, and only the rest is asked for again.
        expect(store.asked.some(({ start }) => start > 2 * PIECE && start % PIECE > 0)).toBe(true);
      }
    },
    30_000,
  );

  test("whichever piece is held back while others are served, and however late the first answer is, the reader soon hears something", async () => {
    const waits = async (late: number, held: number, from: "head" | "body") => {
      const running = new Set<AbortSignal>();
      let served = false;
      const alone = async (signal: AbortSignal) => {
        for (; running.size > 1; await Bun.sleep(5)) signal.throwIfAborted();
      };
      const open: OpenRange = async ({ start, endExclusive }, _etag, signal) => {
        const piece = Math.floor(start / PIECE);
        running.add(signal);
        signal.addEventListener("abort", () => running.delete(signal), { once: true });
        if (start === 0) await Bun.sleep(late);
        if (piece === held && from === "head") await alone(signal);
        let at = start;
        const pull = async (controller: ReadableStreamDefaultController<Uint8Array>) => {
          if (piece === held) await alone(signal);
          served ||= piece === held;
          // The pieces ahead of the one that is held back come so slowly that they would take five seconds each.
          if (piece > held && !served) await Bun.sleep(50);
          const until = piece > held && !served ? Math.min(at + 10_000, endExclusive) : endExclusive;
          controller.enqueue(content.slice(at, until));
          at = until;
          if (at < endExclusive) return;
          running.delete(signal);
          controller.close();
        };
        return { body: new ReadableStream({ pull }, { highWaterMark: 0 }), etag: '"stored"' };
      };
      const got = await arrived(downloadObjectRange(open, { start: 0, endExclusive: content.length }, { silentMs: SILENT }));
      return { late, held, from, size: got.size, right: got.right, failure: got.failure, soon: got.longest < (SILENT * 4) / 3 + 500 };
    };
    // Before and after the moment at which the reader has waited too long.
    const cases = [0, SILENT / 2].flatMap((late) =>
      [0, 1, 2, 3, 4, 5].flatMap((held) => (["head", "body"] as const).map((from) => ({ late, held, from }))),
    );
    const all = await Promise.all(cases.map(({ late, held, from }) => waits(late, held, from)));
    expect(all).toEqual(cases.map((of) => ({ ...of, size: content.length, right: true, failure: undefined, soon: true })));
  }, 20_000);

  test("14 readers share the line, and all get everything", async () => {
    store.state.bytesPerSecond = 14 * PIECE;
    const range = { start: 0, endExclusive: 3 * PIECE };
    const all = await Promise.all(Array.from({ length: 14 }, () => arrived(download(range))));
    expect(all.map(({ size, right, failure }) => ({ size, right, failure }))).toEqual(
      Array(14).fill({ size: 3 * PIECE, right: true, failure: undefined }),
    );
  }, 20_000);

  test("a store that answers one request after the other is not silent, although each one waits longer than the limit", async () => {
    Object.assign(store.state, { inTurn: "oldest", bytesPerSecond: PIECE / 1.5 });
    expect(await arrived(download({ start: 0, endExclusive: 3 * PIECE }))).toMatchObject({
      size: 3 * PIECE,
      right: true,
      failure: undefined,
    });
    expect(store.asked).toHaveLength(3);
  }, 20_000);
});

describe("a store that fails in the middle", () => {
  test.each<[string, Fault, [number, number][]]>([
    ["is busy (503)", { status: 503 }, Array(3).fill([PIECE, 2 * PIECE])],
    ["is busy (429)", { status: 429 }, Array(3).fill([PIECE, 2 * PIECE])],
    [
      "breaks off",
      { after: { bytes: 1000, then: "break" } },
      [
        [PIECE, 2 * PIECE],
        [PIECE + 1000, 2 * PIECE],
        [PIECE + 2000, 2 * PIECE],
      ],
    ],
    [
      "sends less than it says",
      { after: { bytes: 1000, then: "end" } },
      [
        [PIECE, 2 * PIECE],
        [PIECE + 1000, 2 * PIECE],
        [PIECE + 2000, 2 * PIECE],
      ],
    ],
  ])("%s: asks again for what is missing, and the file arrives", async (_name, fault, asks) => {
    inPiece(1, fault, 2);
    expect(await arrived(download())).toMatchObject({ size: content.length, right: true, failure: undefined });
    expect(asksFor(1).map(({ start, endExclusive }) => [start, endExclusive])).toEqual(asks);
    // Each time it waits longer.
    const [first, second, third] = asksFor(1).map(({ at }) => at);
    expect(second! - first!).toBeGreaterThanOrEqual(240);
    expect(third! - second!).toBeGreaterThanOrEqual(490);
  });

  test.each<[string, Fault]>([
    ["stays busy", { status: 503 }],
    ["says nothing at all", { silent: true }],
    ["falls silent before the first byte", { after: { bytes: 0, then: "silence" } }],
    ["falls silent in the middle", { after: { bytes: 1000, then: "silence" } }],
  ])("%s: the download breaks off after the limit, with a correct beginning", async (_name, fault) => {
    inPiece(1, fault);
    const got = await arrived(download());
    expect(got).toMatchObject({ right: true, failure: { name: "TimeoutError" } });
    expect(got.size).toBeGreaterThanOrEqual(PIECE);
    expect(got.size).toBeLessThanOrEqual(PIECE + 1000);
    expect(got.ms).toBeGreaterThan(SILENT * 0.9);
    expect(got.ms).toBeLessThan(SILENT * 4);
    await until(() => store.open() === 0);
  });

  test.each<[string, Fault]>([
    ["no longer has the object", { status: 404 }],
    ["refuses for good", { status: 403 }],
    ["sends the whole object", { status: 200 }],
    ["sends another interval", { headers: { "content-range": `bytes 0-${PIECE - 1}/${content.length}` } }],
    ["sends another length", { headers: { "content-length": "7" }, after: { bytes: 7, then: "end" } }],
    ["sends more than was asked for", { extra: 5 }],
    ["sends another object although it was told which one", { headers: { etag: '"other"' } }],
  ])("%s: the download breaks off at once, with a correct beginning", async (_name, fault) => {
    inPiece(1, fault);
    const got = await arrived(download(undefined, { silentMs: 60_000 }));
    expect(got).toMatchObject({ size: PIECE, right: true });
    expect(got.failure).toBeInstanceOf(Error);
    expect(asksFor(1)).toHaveLength(1);
    await until(() => store.open() === 0);
  });

  test("an object that is replaced meanwhile is never pieced together from both versions", async () => {
    const reader = download(undefined, { silentMs: 60_000 }).getReader();
    const first = await reader.read();
    // As many pieces as one download holds are here.
    await until(() => store.asked.length === PIECES && store.open() === 0);
    store.state.etag = '"replaced"';
    const parts = [first.value!];
    const failure = await (async () => {
      for (;;) {
        const next = await reader.read();
        if (next.done) return undefined;
        parts.push(next.value);
      }
    })().catch((error: unknown) => error);
    expect(failure).toMatchObject({ status: 412 });
    expect(Buffer.concat(parts).equals(content.subarray(0, PIECES * PIECE))).toBe(true);
  });

  test("a refusal of the very first request is reported at once, while the reader can still be told", async () => {
    inPiece(0, { status: 503 });
    expect(await arrived(download(undefined, { silentMs: 60_000 }))).toMatchObject({ size: 0, failure: { status: 503 } });
    expect(store.asked).toHaveLength(1);
  });
});

describe("a reader who leaves", () => {
  const ways = {
    "by closing the stream": () => {
      const reader = download(undefined, { silentMs: 60_000 }).getReader();
      return { reader, leave: () => void reader.cancel() };
    },
    "by the signal": () => {
      const abort = new AbortController();
      return { reader: download(undefined, { silentMs: 60_000, signal: abort.signal }).getReader(), leave: () => abort.abort() };
    },
  };
  test.each(Object.entries(ways))("%s ends the open requests at once, and those that wait to be sent again", async (_name, start) => {
    // One piece is under way, and the others wait for their next try.
    store.state.fault = ({ start }) =>
      start === PIECE ? { after: { bytes: 10, then: "silence" } } : start > PIECE ? { status: 503 } : undefined;
    const { reader, leave } = start();
    for (let received = 0; received < PIECE; ) received += (await reader.read()).value?.length ?? 0;
    await until(() => store.asked.length >= 4 && store.open() === 1);
    const waiting = reader.read().then(
      ({ done }) => done,
      () => true,
    );
    leave();
    const left = performance.now();
    expect(await waiting).toBe(true);
    await until(() => store.open() === 0);
    expect(performance.now() - left).toBeLessThan(1_000);
    const asked = store.asked.length;
    // fixed wait: longer than the wait before the next try would have been.
    await Bun.sleep(1_500);
    expect(store.asked).toHaveLength(asked);
  });
});
