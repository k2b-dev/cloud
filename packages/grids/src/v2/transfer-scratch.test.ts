import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweepTransferFiles, withTransferFiles } from "./transfer-scratch";

test("startup removes old scratch even with its own reused PID, retaining fresh files and unrelated entries", async () => {
  const stem = join(tmpdir(), `grids-transfer-${process.pid}-${crypto.randomUUID()}`);
  const orphan = { input: `${stem}-input.sqlite`, output: `${stem}-output.sqlite` };
  const unrelated = join(tmpdir(), `unrelated-${crypto.randomUUID()}`);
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
  try {
    await withTransferFiles(async (active) => {
      await sweepTransferFiles();
      expect(await Bun.file(active.input).exists()).toBe(true);
      for (const path of [orphan.input, orphan.output, `${orphan.output}-wal`]) expect(await Bun.file(path).exists()).toBe(false);
      expect(await Bun.file(unrelated).text()).toBe("retain");
      expect(await Bun.file(link).text()).toBe("retain");
    });
  } finally {
    for (const path of [orphan.input, orphan.output, `${orphan.output}-wal`, unrelated, link]) await unlink(path).catch(() => undefined);
  }
});

test("scratch cleanup failure preserves the original error", async () => {
  const original = new TypeError("original failure");
  const paths: string[] = [];
  const unlinkFile = fs.unlink;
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
    for (const path of paths) await unlinkFile(path).catch(() => undefined);
  }
});
