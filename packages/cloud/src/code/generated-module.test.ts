import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GENERATED_IMPORT_MS, importGenerated } from "./generated-module.test-fixture";

// The import of a generated module in a test (#6095): whole under its final name, a new name each time, and a stall
// says what stalled long before the runner's 5 s timeout.
const directory = await mkdtemp(join(tmpdir(), "cloud-code-generated-module-"));
afterAll(() => rm(directory, { recursive: true, force: true }));

test("a generated module loads under a new name each time and leaves no partial file", async () => {
  const first = await importGenerated(directory, "sdk", "export const value = 1;");
  const second = await importGenerated(directory, "sdk", "export const value = 2;");
  expect([first.value, second.value]).toEqual([1, 2]);
  const files = await readdir(directory);
  expect(files).toHaveLength(2);
  expect(files.every((file) => /^sdk-[0-9a-f-]{36}\.mjs$/.test(file))).toBe(true);
});

test("an import that never settles fails on its own message before the test timeout", async () => {
  const started = performance.now();
  await expect(importGenerated(directory, "stalled", "await new Promise(() => {});")).rejects.toThrow(
    `did not settle within ${GENERATED_IMPORT_MS} ms`,
  );
  expect(performance.now() - started).toBeLessThan(GENERATED_IMPORT_MS + 1000);
});
