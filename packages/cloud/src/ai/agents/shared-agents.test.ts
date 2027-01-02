import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { isTestFile, listPackageFiles, sourceFilePattern } from "../../../../../scripts/checks/files";

const root = resolve(import.meta.dir, "../../../../..");

/**
 * Nobody can create an agent that belongs to nobody yet: no route, no Action, and no command calls `createSharedAgent()`. The part
 * that lets such an agent act with its own account (#7846) takes this test away.
 */
test("nothing outside the tests creates a shared agent", () => {
  const named = listPackageFiles(root, sourceFilePattern)
    .filter((file) => !isTestFile(file) && /\bcreateSharedAgent\b/.test(readFileSync(file, "utf8")))
    .map((file) => relative(root, file));
  expect(named).toEqual(["packages/cloud/src/ai/agents/shared-agents.ts"]);
});
