import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALLOWED, mutexesWithoutOwner, rule } from "./shared-mutex-owner";

test("finds mutexes without an owner, inline and through a constant of the file", () => {
  const source = [
    'export const SHARED = { id: "a", ttlMs: 1 } as const;',
    'export const OWNED = { id: "b", owner: OWNER } as const satisfies MutexConfig;',
    "lazySync((sync) => sync.mutex(SHARED));",
    "lazySync((sync) => sync.mutex(OWNED));",
    'sync.mutex({ id: "c", owner: "cloud" });',
    'sync.mutex({ id: "d" });',
    "sync.mutex(IMPORTED);",
    "store.mutexes(SHARED);",
  ].join("\n");
  expect(mutexesWithoutOwner("lock.ts", source)).toEqual({ lines: [3, 6, 7], findings: [] });
});

test("reports platform code only, and exceptions that no longer apply", async () => {
  const root = await mkdtemp(join(tmpdir(), "shared-mutex-owner-"));
  const write = async (file: string) => {
    await mkdir(join(root, file, ".."), { recursive: true });
    await writeFile(join(root, file), '\nsync.mutex({ id: "x" });\n');
  };
  const [allowed, ...stale] = Object.keys(ALLOWED);
  try {
    for (const file of ["packages/cloud/src/lock.ts", "packages/cloud/src/lock.test.ts", "apps/cloud/services/notes/src/lock.ts", allowed!])
      await write(file);
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map(({ file, line }) => [file, line])).toEqual([
      ["packages/cloud/src/lock.ts", 2],
      ...stale.map((file) => [file, undefined]),
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
