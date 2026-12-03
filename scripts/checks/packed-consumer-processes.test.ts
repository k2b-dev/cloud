import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkPackedConsumerProcessesSource, rule } from "./packed-consumer-processes";

test("consumer launches require an explicit timeout in either Bun call form", () => {
  for (const source of [
    "Bun.spawnSync({cmd})",
    "Bun.spawn(cmd, {cwd})",
    "Bun.spawn({cmd, timeout: 0})",
    "Bun.spawn({cmd, timeout: undefined})",
  ])
    expect(checkPackedConsumerProcessesSource("consumer.ts", source)).toHaveLength(1);
  for (const source of [
    "Bun.spawnSync({cmd, timeout: limit})",
    "Bun.spawn(cmd, {timeout: 120_000})",
    "Bun.spawn({cmd, timeout})",
    "run(cmd, cwd)",
  ])
    expect(checkPackedConsumerProcessesSource("consumer.ts", source)).toEqual([]);
});

test("the rule covers both consumers and their command and infrastructure helpers", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "packed-process-rule-"));
  const files = [
    "packages/ui/scripts/check-packed-consumer.ts",
    "scripts/check-cloud-packed-consumer.ts",
    "scripts/fixtures/packed-consumer-command.ts",
    "scripts/fixtures/packed-consumer-infrastructure.ts",
  ];
  try {
    for (const file of files) {
      await mkdir(dirname(join(workspaceRoot, file)), { recursive: true });
      await writeFile(join(workspaceRoot, file), "Bun.spawn(cmd, {cwd});");
    }
    const findings = await rule.run({ workspaceRoot, fix: false, flags: new Set() });
    expect(findings.map(({ file }) => file).sort()).toEqual(files.sort());
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
