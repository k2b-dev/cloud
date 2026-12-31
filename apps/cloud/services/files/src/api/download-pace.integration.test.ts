import { afterAll, expect, test } from "bun:test";
import { at, pausing, readAtPace } from "../../../../../../scripts/fixtures/slow-reader";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { createFile, useObjectStorage } from "./entries.test-fixture";
import { createPerson, createStorageOf, listen } from "./storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey && testInfra.s3) {
  const database = await useMigratedDatabase("files_download_pace");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

suiteFor(
  "s3",
  "database",
  "nats",
  "valkey",
)("The pace of a download", () => {
  useObjectStorage();

  test("a slow reader and one that pauses for a minute get every byte", async () => {
    const owner = await createPerson();
    const storage = (await createStorageOf(owner)).id;
    // More than all buffers between the two sides hold, so that the server really waits for the reader.
    const content = Uint8Array.from({ length: 24 * 1024 ** 2 }, (_, index) => (index * 7 + (index >> 12)) % 256);
    const file = await createFile(owner, storage, "large", content);
    const server = listen();
    try {
      const url = new URL(`/api/files/entries/${file.id}/content`, server.url);
      const arrived = await Promise.all(
        [at(400_000), pausing(1024 ** 2, 65_000)].map((pace) => readAtPace(url, { cookie: owner.headers.cookie ?? "" }, pace)),
      );
      expect(arrived.map((bytes) => ({ size: bytes.byteLength, same: Bun.hash(bytes) === Bun.hash(content) }))).toEqual(
        Array(2).fill({ size: content.byteLength, same: true }),
      );
    } finally {
      await server.stop(true);
    }
  }, 120_000);
});
