import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { CAPABILITY_PROTOCOL_VERSION } from "../packages/cloud/src/contracts/capability-calls";

const root = join(import.meta.dir, "..");
const folders = ["apps", "packages", "scripts", "skills", "tests"];
/** The history of the numbers, and an application that stays at the release it was built with. */
const keeps = ["apps/cloud/docs/docs/en/reference/migrations-platform.md", "tests/fixtures/older-app/"];

const filesOf = async (folder: string): Promise<string[]> => {
  const entries = await readdir(folder, { withFileTypes: true });
  const found = await Promise.all(
    entries.map(async (entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === "dist" ? [] : filesOf(path);
      return entry.isFile() && /\.(json|md|mdx|mjs|ts|tsx)$/.test(entry.name) ? [path] : [];
    }),
  );
  return found.flat();
};

test("no manifest and no example has the protocol version of the release before", async () => {
  const before = new RegExp(`\\bprotocolVersion["']?\\s*:\\s*${CAPABILITY_PROTOCOL_VERSION - 1}\\b`);
  const files = (await Promise.all(folders.map((folder) => filesOf(join(root, folder))))).flat();
  expect(files.length).toBeGreaterThan(1_000);
  const old: string[] = [];
  let current = 0;
  for (const file of files) {
    const text = await Bun.file(file).text();
    if (!text.includes("protocolVersion")) continue;
    const path = relative(root, file);
    if (before.test(text) && !keeps.some((kept) => path.startsWith(kept))) old.push(path);
    if (new RegExp(`\\bprotocolVersion["']?\\s*:\\s*${CAPABILITY_PROTOCOL_VERSION}\\b`).test(text)) current++;
  }
  expect(current).toBeGreaterThan(10);
  expect(old).toEqual([]);
}, 30_000);
