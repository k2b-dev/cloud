import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { backgroundWorkFindings, rule } from "./background-work";

const findings = async (files: Record<string, string>) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-background-work-"));
  try {
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ workspaces: { packages: ["apps/cloud/services/example", "apps/cloud/services/gateway", "packages/cloud"] } }),
    );
    for (const [path, source] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), source);
    }
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return found.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("a timer with a reason, the platform interval and comments pass", () => {
  const source = [
    "// runtime-timer: lease heartbeat of work already in flight.",
    "const lease = setInterval(() => void extend(), 10_000);",
    "const sweep = startRuntimeInterval({ run, intervalMs: 30_000, onError });",
    " * setInterval(() => sweep()) in a comment",
    "const live = setInterval(ping, 5_000); // runtime-timer: serves open live connections.",
  ].join("\n");
  expect(backgroundWorkFindings(source)).toEqual([]);
});

test("a raw timer, a marker without a reason, and a second Sync are reported", () => {
  const source = [
    "const timer = setInterval(() => void recover(), 30_000);",
    "// runtime-timer:",
    "const other = setInterval(scan, 1_000);",
    'const sync = createSync({ connection, namespace, application: "example" });',
  ].join("\n");
  expect(backgroundWorkFindings(source)).toEqual([
    { line: 1, kind: "timer" },
    { line: 3, kind: "timer" },
    { line: 4, kind: "sync" },
  ]);
  expect(backgroundWorkFindings(source, { allowCreateSync: true })).toEqual([
    { line: 1, kind: "timer" },
    { line: 3, kind: "timer" },
  ]);
});

test("a global timer, a supervised task and a self-scheduling timeout loop are reported unless marked", () => {
  const source = [
    "const timer = globalThis.setInterval(scan, 1_000);",
    'void superviseRuntimeTask({ name: "reader", signal, run });',
    "const poll = () => {",
    "  void check().finally(() => {",
    "    timer = setTimeout(poll, 5_000);",
    "  });",
    "};",
    "function tick() {",
    "  setTimeout(() => void tick(), 25);",
    "}",
    "// runtime-timer: watches one request in flight.",
    "const watch = () => { timer = setTimeout(watch, 200); };",
  ].join("\n");
  expect(backgroundWorkFindings(source)).toEqual([
    { line: 1, kind: "timer" },
    { line: 2, kind: "timer" },
    { line: 5, kind: "timer" },
    { line: 9, kind: "timer" },
  ]);
});

test("a one-shot timeout, a deadline and a callback declared elsewhere are not loops", () => {
  const source = [
    "const expire = () => process.exit(1);",
    "let deadline = setTimeout(expire, 240_000);",
    "const finish = () => {",
    "  clearTimeout(timer);",
    "};",
    "const timer = setTimeout(finish, 1_000);",
    "const run = async () => {",
    "  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 50))]);",
    "};",
  ].join("\n");
  expect(backgroundWorkFindings(source)).toEqual([]);
});

test("global, block-bodied, async, multi-line, method and chained timeout loops are reported", () => {
  const source = [
    "const poll = () => {",
    "  globalThis.setTimeout(poll, 1_000);",
    "};",
    "const refresh = async () => {",
    "  timer = setTimeout(async () => {",
    "    await check();",
    "    await refresh();",
    "  }, 5_000);",
    "};",
    "const schedule = (",
    "  delayMs: number,",
    ") => {",
    "  timer = setTimeout(",
    "    () => {",
    "      void refreshOnce().finally(schedule);",
    "    },",
    "    delayMs,",
    "  );",
    "};",
    "class Snapshots {",
    "  private async save(): Promise<void> {",
    "    this.timer ??= setTimeout(() => void this.save(), 50);",
    "  }",
    "}",
    "const tick = () => setTimeout(tick, 10);",
  ].join("\n");
  expect(backgroundWorkFindings(source)).toEqual([
    { line: 2, kind: "timer" },
    { line: 5, kind: "timer" },
    { line: 13, kind: "timer" },
    { line: 22, kind: "timer" },
    { line: 25, kind: "timer" },
  ]);
});

test("timers in strings, comments and regular expressions, and a function that only ends near a timeout, are not loops", () => {
  const source = [
    'const help = "setInterval(scan, 1_000)";',
    "/* setInterval(() => scan()) */",
    "const quote = /[\"'(]/;",
    "const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));",
    "const later = () => wait(5);",
    "setTimeout(() => later(), 10);",
    "const handler = (value: number) => value + 1",
    "const once = setTimeout(() => handler(1), 10);",
  ].join("\n");
  expect(backgroundWorkFindings(source)).toEqual([]);
});

test("only server code of quiescing packages is in scope", async () => {
  const timer = "setInterval(() => void scan(), 1_000);\n";
  expect(
    await findings({
      "apps/cloud/services/example/src/service/runtime.ts": timer,
      "apps/cloud/services/example/src/frontend/Clock.ts": timer,
      "apps/cloud/services/example/src/service/runtime.test.ts": timer,
      "apps/cloud/services/example/src/Widget.tsx": timer,
      "apps/cloud/services/gateway/src/runtime.ts": timer,
      "packages/cloud/src/_internal/process-sync.ts": "sync = createSync({ connection });\n",
      "apps/cloud/services/example/src/own-sync.ts": "const sync = createSync({ connection });\n",
    }),
  ).toEqual(["apps/cloud/services/example/src/own-sync.ts:1", "apps/cloud/services/example/src/service/runtime.ts:1"]);
});
