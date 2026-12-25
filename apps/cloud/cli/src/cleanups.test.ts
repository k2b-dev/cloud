import { expect, test } from "bun:test";
import { createCleanups } from "../test/fixtures/cleanups";

test("a cleanup that ends late leaves what the next test registered meanwhile", async () => {
  const cleanups = createCleanups();
  const processEnded = Promise.withResolvers<void>();
  const undone: string[] = [];
  cleanups.defer(() => undone.push("folder of the first test"));
  cleanups.defer(() => processEnded.promise);

  const late = cleanups.run();
  cleanups.defer(() => undone.push("folder of the next test"));
  processEnded.resolve();
  await late;
  expect(undone).toEqual(["folder of the first test"]);

  await cleanups.run();
  expect(undone).toEqual(["folder of the first test", "folder of the next test"]);
});
