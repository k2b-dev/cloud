import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { symlink, utimes, writeFile } from "node:fs/promises";
import * as os from "node:os";
import { join } from "node:path";
import { stopTransferSweep, sweepTransferFiles, withTransferFiles } from "./transfer-scratch";

let root: string;
let restore: () => void;

beforeEach(async () => {
  root = await fs.mkdtemp(join(os.tmpdir(), "transfer-sweep-"));
  const temp = spyOn(os, "tmpdir").mockReturnValue(root);
  restore = () => temp.mockRestore();
});
afterEach(async () => {
  restore();
  await stopTransferSweep();
  await fs.rm(root, { recursive: true, force: true });
});

test("startup removes old scratch even with its own reused PID, retaining fresh files and unrelated entries", async () => {
  const stem = join(os.tmpdir(), `grids-transfer-${process.pid}-${crypto.randomUUID()}`);
  const orphan = { input: `${stem}-input.sqlite`, output: `${stem}-output.sqlite` };
  const unrelated = join(os.tmpdir(), `unrelated-${crypto.randomUUID()}`);
  const link = `${orphan.output}-shm`;
  // Fixed historical time is older than both process start and the ten-minute grace period.
  const old = new Date("2000-01-01T00:00:00Z");
  for (const path of [orphan.input, orphan.output, `${orphan.output}-wal`]) {
    await writeFile(path, "orphan", { mode: 0o600 });
    await utimes(path, old, old);
  }
  await writeFile(unrelated, "retain", { mode: 0o600 });
  await utimes(unrelated, old, old);
  await symlink(unrelated, link);
  await withTransferFiles(async (active) => {
    await sweepTransferFiles();
    expect(await Bun.file(active.input).exists()).toBe(true);
    for (const path of [orphan.input, orphan.output, `${orphan.output}-wal`]) expect(await Bun.file(path).exists()).toBe(false);
    expect(await Bun.file(unrelated).text()).toBe("retain");
    expect(await Bun.file(link).text()).toBe("retain");
  });
});

test("recovery reaches an abandoned file beyond the first thousand directory entries", async () => {
  for (let i = 0; i <= 1000; i++) await writeFile(join(root, `grids-transfer-${i}-input.sqlite`), "recent", { mode: 0o600 });
  // Choose the last entry in the actual scan order, which depends on the filesystem.
  let last = "";
  for await (const entry of await fs.opendir(root)) last = join(root, entry.name);
  const old = new Date("2000-01-01T00:00:00Z");
  await utimes(last, old, old);
  await sweepTransferFiles();
  expect(await Bun.file(last).exists()).toBe(true);
  await sweepTransferFiles();
  expect(await Bun.file(last).exists()).toBe(false);
  expect(await fs.readdir(root)).toHaveLength(1000);
});

test("overlapping recovery ticks share the deletion budget and can finish the next page", async () => {
  const old = new Date("2000-01-01T00:00:00Z");
  for (let i = 0; i < 101; i++) {
    const path = join(root, `grids-transfer-${i}-input.sqlite`);
    await writeFile(path, "abandoned", { mode: 0o600 });
    await utimes(path, old, old);
  }
  await Promise.all([sweepTransferFiles(), sweepTransferFiles()]);
  expect(await fs.readdir(root)).toHaveLength(1);
  await sweepTransferFiles();
  expect(await fs.readdir(root)).toEqual([]);
});

test("one inaccessible file cannot prevent later cleanup, and a stopped worker releases the scan", async () => {
  const old = new Date("2000-01-01T00:00:00Z");
  for (let i = 0; i < 2; i++) {
    const path = join(root, `grids-transfer-${i}-input.sqlite`);
    await writeFile(path, "abandoned", { mode: 0o600 });
    await utimes(path, old, old);
  }
  const names: string[] = [];
  for await (const entry of await fs.opendir(root)) names.push(entry.name);
  const first = names[0]!;
  const unlink = fs.unlink;
  const denied = new Error("Cannot remove the first file");
  const cleanup = spyOn(fs, "unlink").mockImplementation(async (path) => {
    if (path === join(root, first)) throw denied;
    await unlink(path);
  });
  try {
    await expect(sweepTransferFiles()).rejects.toBe(denied);
    await sweepTransferFiles();
    expect(await fs.readdir(root)).toEqual([first]);
    await expect(sweepTransferFiles()).rejects.toBe(denied);
    await stopTransferSweep();
    await expect(sweepTransferFiles()).rejects.toBe(denied);
  } finally {
    cleanup.mockRestore();
  }
  await stopTransferSweep();
  await sweepTransferFiles();
  expect(await fs.readdir(root)).toEqual([]);
});

test("scratch cleanup failure preserves the original error", async () => {
  const original = new TypeError("original failure");
  const paths: string[] = [];
  const cleanup = spyOn(fs, "unlink").mockRejectedValue(Object.assign(new Error("Cleanup denied"), { code: "EACCES" }));
  try {
    await expect(
      withTransferFiles(async ({ input, output }) => {
        paths.push(input, output);
        throw original;
      }),
    ).rejects.toBe(original);
    expect(paths).toHaveLength(2);
    expect(await Bun.file(paths[0]!).exists()).toBe(true);
  } finally {
    cleanup.mockRestore();
  }
});
