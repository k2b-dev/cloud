import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { distinctBytes, type Fault, pacedObjectStore } from "../../../../../../scripts/fixtures/paced-object-store";
import { answerAtPace, at, pausing } from "../../../../../../scripts/fixtures/slow-reader";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { contentUrl, headersOf, listenWithGateway, versionOf } from "./download.test-fixture";
import { createFile, useObjectStorage } from "./entries.test-fixture";
import { createPerson, createStorageOf } from "./storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey && testInfra.s3) {
  const database = await useMigratedDatabase("files_download_pace");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

const suite = suiteFor("s3", "database", "nats", "valkey");
const MiB = 1024 ** 2;
/** Every difference counts, but nobody wants to read megabytes when a test fails. */
const compared = (got: { status: number; body: Uint8Array; complete: boolean }, expected: Uint8Array) => ({
  status: got.status,
  size: got.body.length,
  same: Buffer.from(got.body).equals(expected.subarray(0, got.body.length)),
  complete: got.complete,
});

/**
 * The limits here are 12 times shorter than in a running Cloud: 20 seconds for a reader who takes nothing instead of 240.
 * `scripts/long-downloads.ts` runs the same with the real ones.
 */
const HURRY = 12;

suite("The pace of a download", () => {
  useObjectStorage();

  test("a slow reader and one with three pauses get every byte, one who takes nothing any more is disconnected", async () => {
    const owner = await createPerson();
    const storage = (await createStorageOf(owner)).id;
    // More than all buffers between the two sides hold, so that the server really waits for the reader.
    const content = distinctBytes(24 * MiB);
    const file = await createFile(owner, storage, "large", content);
    const servers = listenWithGateway(HURRY);
    // Whoever limits the time of a whole request has to be noticed. All together take much longer than these two seconds.
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const limits = spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms >= 60_000 ? 2_000 : ms));
    try {
      const readers = Object.entries(servers.ways).flatMap(([way, url]) =>
        [undefined, [1_234_567, 22_345_678] as const].flatMap((part) => {
          const expected = part ? content.subarray(part[0], part[1] + 1) : content;
          const headers = headersOf(owner, part && `bytes=${part[0]}-${part[1]}`);
          return Object.entries({ slow: at(600_000), pausing: pausing(6 * MiB, 15_000, 3) }).map(async ([pace, next]) => ({
            case: `${way}, ${part ? "part" : "whole"}, ${pace}`,
            ...compared(await answerAtPace(contentUrl(url, file.id), headers, next), expected),
          }));
        }),
      );
      const gone = Object.entries(servers.ways).map(async ([way, url]) => {
        const got = await answerAtPace(contentUrl(url, file.id), headersOf(owner), pausing(MiB, 45_000));
        return { way, ...compared(got, content) };
      });
      for (const got of await Promise.all(readers)) {
        const part = got.case.includes("part");
        expect(got).toMatchObject({ status: part ? 206 : 200, size: part ? 21_111_112 : content.length, same: true, complete: true });
      }
      for (const got of await Promise.all(gone)) expect(got).toMatchObject({ same: true, complete: false });
      expect({ files: servers.files.pendingRequests, gateway: servers.gateway.pendingRequests }).toEqual({ files: 0, gateway: 0 });
    } finally {
      limits.mockRestore();
      await servers.stop();
    }
  }, 120_000);
});

const content = distinctBytes(6 * MiB);
const source = testInfra.s3 ? await pacedObjectStore(content) : undefined;
afterAll(() => source?.stop());
suite("The line to the object storage", () => {
  if (!source) return;
  useObjectStorage({ "storage.endpoint": source.url });
  const usual = { ...source.state };
  beforeEach(() => {
    Object.assign(source.state, usual);
    source.asked.length = 0;
  });
  const setUp = async () => {
    const owner = await createPerson();
    const storage = (await createStorageOf(owner)).id;
    return { owner, id: (await versionOf(storage, content.length)).id, servers: listenWithGateway() };
  };
  const until = async (reached: () => boolean, forMs = 10_000) => {
    const end = performance.now() + forMs;
    while (!reached() && performance.now() < end) await Bun.sleep(10);
    return reached();
  };
  /** A fault in every piece after the first three. */
  const later = (fault: Fault) => {
    source.state.fault = ({ start }) => (start >= 2 * MiB ? fault : undefined);
  };

  test("14 readers who share it all get the whole file, although each piece takes longer than any request may wait", async () => {
    const { owner, id, servers } = await setUp();
    source.state.bytesPerSecond = 14 * MiB;
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const limits = spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms >= 60_000 ? 500 : ms));
    try {
      const answers = await Promise.all(
        Array.from({ length: 14 }, (_, index) =>
          answerAtPace(contentUrl(index % 2 ? servers.ways.directly : servers.ways["through the gateway"], id), headersOf(owner), () => 0),
        ),
      );
      expect(answers.map((got) => compared(got, content))).toEqual(
        Array(14).fill({ status: 200, size: content.length, same: true, complete: true }),
      );
    } finally {
      limits.mockRestore();
      await servers.stop();
    }
  }, 60_000);

  test("a refusal in the middle is asked again, and the person notices nothing", async () => {
    const { owner, id, servers } = await setUp();
    try {
      for (const url of Object.values(servers.ways)) {
        source.asked.length = 0;
        let refusals = 0;
        source.state.fault = ({ start }) => (start === 2 * MiB && refusals++ < 2 ? { status: 503 } : undefined);
        const got = await answerAtPace(contentUrl(url, id), headersOf(owner), () => 0);
        expect(compared(got, content)).toEqual({ status: 200, size: content.length, same: true, complete: true });
        expect(source.asked.filter(({ start }) => start === 2 * MiB)).toHaveLength(3);
      }
    } finally {
      await servers.stop();
    }
  }, 30_000);

  test("a part of a file is never marked as complete, whatever goes wrong", async () => {
    const { owner, id, servers } = await setUp();
    const faults: Fault[] = [
      { status: 404 },
      { headers: { "content-range": "bytes 0-9/10" } },
      { extra: 3 },
      { headers: { etag: '"other"' } },
    ];
    try {
      for (const url of Object.values(servers.ways))
        for (const fault of faults) {
          later(fault);
          const got = await answerAtPace(contentUrl(url, id), headersOf(owner), () => 0);
          expect({ fault, ...compared(got, content) }).toMatchObject({ fault, status: 200, same: true, complete: false });
          // What was still on its way when the connection broke may be missing as well.
          expect(got.body.length).toBeLessThanOrEqual(2 * MiB);
        }
    } finally {
      await servers.stop();
    }
  }, 30_000);

  test("a person who leaves ends the open requests within a second, also while one waits for its next try", async () => {
    const { owner, id, servers } = await setUp();
    try {
      for (const url of Object.values(servers.ways))
        for (const fault of [{ after: { bytes: 1000, then: "silence" } }, { status: 503 }] as const) {
          later(fault);
          source.asked.length = 0;
          const leave = new AbortController();
          const reading = answerAtPace(contentUrl(url, id), headersOf(owner), () => 0, leave.signal);
          // The first try of two pieces, and for a refusal also the second one.
          expect(await until(() => source.asked.filter(({ start }) => start >= 2 * MiB).length >= ("status" in fault ? 4 : 2))).toBe(true);
          leave.abort();
          await reading;
          expect(await until(() => servers.files.pendingRequests === 0 && source.open() === 0, 1_000)).toBe(true);
          // fixed wait: a request that was on its way already still arrives.
          await Bun.sleep(200);
          const asked = source.asked.length;
          // fixed wait: longer than the wait before the next try would have been.
          await Bun.sleep(1_500);
          expect(source.asked).toHaveLength(asked);
        }
    } finally {
      await servers.stop();
    }
  }, 60_000);
});
