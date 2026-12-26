import { expect, test } from "bun:test";
import { createTestBodies } from "./test-bodies";

test("the hook of the next test waits until a test that ran into its limit has ended", async () => {
  const bodies = createTestBodies();
  const slow = Promise.withResolvers<void>();
  const steps: string[] = [];
  // Bun stops waiting for a test at its limit; nothing awaits this body here either.
  const late = bodies.body(async (name: string) => {
    await slow.promise;
    steps.push(`${name} ended`);
    throw new Error("late failure");
  })("first test");
  late.catch(() => {});
  const hook = bodies.ended().then(() => steps.push("tables emptied"));
  await Bun.sleep(0);
  expect(steps).toEqual([]);
  slow.resolve();
  await hook;
  expect(steps).toEqual(["first test ended", "tables emptied"]);
});
