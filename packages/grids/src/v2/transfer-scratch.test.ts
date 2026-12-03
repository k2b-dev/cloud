import { expect, test } from "bun:test";
import { symlink, unlink, writeFile } from "node:fs/promises";
import { z } from "zod";
import { sweepTransferFiles, withTransferFiles } from "./transfer-scratch";

test("startup removes orphan scratch and sidecars while retaining active files and unrelated entries", async () => {
  const source = [
    `import { withTransferFiles } from ${JSON.stringify(import.meta.dir + "/transfer-scratch.ts")};`,
    'import { writeFile } from "node:fs/promises";',
    "await withTransferFiles(async (paths) => {",
    'await writeFile(paths.output, "orphan", { mode: 0o600 });',
    'await writeFile(paths.output + "-wal", "orphan", { mode: 0o600 });',
    "console.log(JSON.stringify(paths)); process.exit(0);",
    "});",
  ].join("\n");
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", source], { stdout: "pipe", stderr: "inherit" });
  expect(await child.exited).toBe(0);
  const orphan = z.object({ input: z.string(), output: z.string() }).parse(await new Response(child.stdout).json());
  const unrelated = `${orphan.input}.unrelated`;
  const link = `${orphan.output}-shm`;
  await writeFile(unrelated, "retain", { mode: 0o600 });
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
