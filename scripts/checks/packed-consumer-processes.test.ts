import { expect, test } from "bun:test";
import { checkPackedConsumerProcessesSource } from "./packed-consumer-processes";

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
