import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASELINE, directoryWrites, rule } from "./directory-operations";

test("finds RPC client calls and the password change endpoint, not reads", () => {
  const source = [
    'await freeipa.client.call({ method: "user_mod" });',
    'await freeipa.client.read({ method: "user_show" });',
    "await fetch(`${base}/ipa/session/change_password`);",
    "const call = directory.call;",
  ].join("\n");
  expect(directoryWrites(source)).toEqual([1, 3]);
});

test("allows the baseline, reports growth and stale entries, ignores the helper, the client and tests, and --fix only lowers", async () => {
  const root = await mkdtemp(join(tmpdir(), "directory-operations-"));
  try {
    for (const dir of [
      "packages/cloud/src/services/account-source",
      "packages/cloud/src/server/services/freeipa",
      "packages/core/src",
      "scripts/checks",
    ])
      await mkdir(join(root, dir), { recursive: true });
    const write = "await freeipa.client.call({});\n";
    await writeFile(join(root, "packages/cloud/src/services/account-source/operations.ts"), write);
    await writeFile(join(root, "packages/cloud/src/server/services/freeipa/client.ts"), write);
    await writeFile(join(root, "packages/cloud/src/services/ipa.test.ts"), write);
    await writeFile(join(root, "packages/cloud/src/services/new.ts"), `const a = 1;\n${write}`);
    await writeFile(join(root, "packages/core/src/old.ts"), write);
    await writeFile(join(root, BASELINE), "# header\n2 packages/core/src/old.ts\n");
    const run = (fix: boolean) => rule.run({ workspaceRoot: root, fix, flags: new Set() });

    expect((await run(false)).map((finding) => [finding.file, finding.line])).toEqual([
      ["packages/cloud/src/services/new.ts", 2],
      ["packages/core/src/old.ts", undefined],
    ]);

    expect((await run(true)).map((finding) => finding.file)).toEqual(["packages/cloud/src/services/new.ts"]);
    const baseline = await readFile(join(root, BASELINE), "utf8");
    expect(baseline).toContain("\n1 packages/core/src/old.ts\n");
    expect(baseline).not.toContain("new.ts");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
