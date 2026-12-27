import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { allowed, rule } from "./root-entries";

test("reports every tracked entry without a reason, and leaves local files alone", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-root-entries-"));
  const git = (...args: string[]) => expect(Bun.spawnSync(["git", ...args], { cwd: root }).exitCode).toBe(0);
  const write = async (path: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), "");
  };
  const run = async () =>
    (await rule.run({ workspaceRoot: root, fix: false, flags: new Set() })).map(({ file, message }) => [
      relative(root, file!),
      message.split(/[.;] /)[0],
    ]);
  try {
    for (const entry of Object.keys(allowed)) await write(entry.endsWith("/") ? `${entry}deep/file.ts` : entry);
    git("init", "--quiet");
    git("add", "-A");
    await write("notes.md");
    await write("drafts/plan.md");
    expect(await run()).toEqual([]);

    // a folder name with a letter that Git quotes without -z
    await write("entwürfe/plan.md");
    git("add", "-A");
    git("rm", "--quiet", "--cached", "biome.json");
    expect(await run()).toEqual([
      ["drafts", "Does not belong at the top of the repository"],
      ["entwürfe", "Does not belong at the top of the repository"],
      ["notes.md", "Does not belong at the top of the repository"],
      ["scripts/checks/root-entries.ts", "biome.json is no longer at the top of the repository"],
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
