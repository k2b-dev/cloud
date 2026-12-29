/**
 * Downloads with the limits that apply in a running Cloud, which takes about twelve minutes when its parts run beside each
 * other. It is no part of the tests, because of its time. `src/api/download-pace.integration.test.ts` holds the same cases with shorter limits.
 */
import { afterAll, expect, test } from "bun:test";
import { distinctBytes, pacedObjectStore } from "../../../../../scripts/fixtures/paced-object-store";
import { answerAtPace, at, pausing } from "../../../../../scripts/fixtures/slow-reader";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { contentUrl, headersOf, listenWithGateway, versionOf, type Ways } from "../src/api/download.test-fixture";
import { createFile, useObjectStorage } from "../src/api/entries.test-fixture";
import { createPerson, createStorageOf } from "../src/api/storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey && testInfra.s3) {
  const database = await useMigratedDatabase("files_long_downloads");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");

const suite = suiteFor("s3", "database", "nats", "valkey");
const MiB = 1024 ** 2;
const LONG = 40 * 60_000;
type Outcome = { case: string; seconds: number; bytes: number; same: boolean; complete: boolean };
const measured = async (name: string, expected: Uint8Array, work: ReturnType<typeof answerAtPace>, start = performance.now()) => {
  const { body, complete } = await work;
  const same = body.length === expected.length && Bun.hash(body) === Bun.hash(expected);
  const outcome: Outcome = { case: name, seconds: Math.round((performance.now() - start) / 1000), bytes: body.length, same, complete };
  console.log(JSON.stringify(outcome));
  return { name, same, complete };
};
const whole = (results: { name: string }[]) => results.map(({ name }) => ({ name, same: true, complete: true }));

suite("A reader who takes long, with the real object storage", () => {
  useObjectStorage();

  test(
    "slow, and with three pauses of 230 seconds, whole and in part, directly and through the gateway",
    async () => {
      const owner = await createPerson();
      const storage = (await createStorageOf(owner)).id;
      const content = distinctBytes(24 * MiB);
      const file = await createFile(owner, storage, "large", content);
      const servers = listenWithGateway();
      try {
        const runs = Object.entries(servers.ways).flatMap(([way, url]) =>
          [undefined, [1_234_567, 22_345_678] as const].flatMap((part) => {
            const expected = part ? content.subarray(part[0], part[1] + 1) : content;
            const headers = headersOf(owner, part && `bytes=${part[0]}-${part[1]}`);
            const paces = { "40,000 bytes a second": at(40_000), "three pauses of 230 s": pausing(6 * MiB, 230_000, 3) };
            return Object.entries(paces).map(([pace, next]) =>
              measured(`${pace}, ${part ? "part" : "whole"}, ${way}`, expected, answerAtPace(contentUrl(url, file.id), headers, next)),
            );
          }),
        );
        const results = await Promise.all(runs);
        expect(results).toEqual(whole(results));
      } finally {
        await servers.stop();
      }
    },
    LONG,
  );

  test(
    "one who takes nothing any more is disconnected after about 240 seconds",
    async () => {
      const owner = await createPerson();
      const storage = (await createStorageOf(owner)).id;
      const content = distinctBytes(24 * MiB);
      const file = await createFile(owner, storage, "large", content);
      const servers = listenWithGateway();
      try {
        const start = performance.now();
        const gone = Object.entries(servers.ways).map(([way, url]) =>
          measured(
            `takes nothing after 1 MiB, ${way}`,
            content,
            answerAtPace(contentUrl(url, file.id), headersOf(owner), pausing(MiB, 400_000)),
          ),
        );
        const connections = () => servers.files.pendingRequests + servers.gateway.pendingRequests;
        while (connections() === 0) await Bun.sleep(10);
        while (connections() > 0) await Bun.sleep(1000);
        const seconds = Math.round((performance.now() - start) / 1000);
        console.log(JSON.stringify({ case: "no connection is left", seconds }));
        expect(seconds).toBeGreaterThan(200);
        expect(seconds).toBeLessThan(320);
        for (const { complete } of await Promise.all(gone)) expect(complete).toBe(false);
      } finally {
        await servers.stop();
      }
    },
    LONG,
  );
});

const content = distinctBytes(6 * MiB);
const source = await pacedObjectStore(content);
afterAll(() => source.stop());
suite("An object storage that sends slowly but steadily", () => {
  useObjectStorage({ "storage.endpoint": source.url });

  test.each([
    { name: "95,000 bytes a second for one reader", rate: 95_000, readers: 1, size: 6 * MiB },
    { name: "1,250,000 bytes a second for 14 readers", rate: 1_250_000, readers: 14, size: 6 * MiB },
    { name: "1,000 bytes a second for one reader", rate: 1_000, readers: 1, size: MiB / 2 },
  ])(
    "$name",
    async ({ name, rate, readers, size }) => {
      const owner = await createPerson();
      const storage = (await createStorageOf(owner)).id;
      const file = await versionOf(storage, content.length);
      const servers = listenWithGateway();
      const ways = Object.entries(servers.ways);
      // Both ways at once, each with the line that the name says.
      source.state.bytesPerSecond = rate * ways.length;
      const headers = headersOf(owner, size === content.length ? undefined : `bytes=0-${size - 1}`);
      try {
        const results = await Promise.all(
          ways.flatMap(([way, url]) =>
            Array.from({ length: readers }, () =>
              measured(
                `${name}, ${way}`,
                content.subarray(0, size),
                answerAtPace(contentUrl(url, file.id), headers, () => 0),
              ),
            ),
          ),
        );
        expect(results).toEqual(whole(results));
      } finally {
        await servers.stop();
      }
    },
    LONG,
  );

  test.each<{ name: string; way: Ways; furthest?: boolean; fault: typeof source.state.fault }>([
    {
      name: "7,000 bytes a second, and the next piece is refused while the pieces ahead are served",
      way: "through the gateway",
      fault: ({ start }) => (start === MiB && (source.asked.length <= 3 || source.open() > 1) ? { status: 503 } : undefined),
    },
    {
      name: "7,000 bytes a second for the piece furthest ahead, and the first answer comes after 12 seconds",
      way: "directly",
      furthest: true,
      fault: (_request, count) => (count === 1 ? { late: 12_000 } : undefined),
    },
  ])(
    "$name",
    async ({ name, way, furthest, fault }) => {
      const owner = await createPerson();
      const storage = (await createStorageOf(owner)).id;
      const size = 3 * MiB;
      const file = await versionOf(storage, content.length);
      const servers = listenWithGateway();
      source.asked.length = 0;
      Object.assign(source.state, { bytesPerSecond: 7_000, inTurn: furthest ? "furthest" : undefined, fault });
      try {
        const headers = headersOf(owner, `bytes=0-${size - 1}`);
        const read = answerAtPace(contentUrl(servers.ways[way], file.id), headers, () => 0);
        const result = await measured(`${name}, ${way}`, content.subarray(0, size), read);
        expect(result).toMatchObject({ same: true, complete: true });
      } finally {
        Object.assign(source.state, { inTurn: undefined, fault: () => undefined });
        await servers.stop();
      }
    },
    LONG,
  );
});
