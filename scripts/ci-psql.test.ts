import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceRoot } from "./workspace";

const docker = `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
let calls = [];
try { calls = readFileSync(process.env.FAKE_LOG, "utf8").trim().split("\\n").map(JSON.parse); } catch {}
appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\\n");
if (args.includes("--command=SELECT 1")) {
  if (process.env.FAKE_TIMEOUT === "1") {
    process.kill(Number(process.env.FAKE_LOOP_PID), "SIGTERM");
    process.exit(2);
  }
  const attempt = calls.filter(call => call.includes("--command=SELECT 1")).length + 1;
  if (attempt <= 2 || process.env.FAKE_PROBE_TIMEOUT === "1") {
    console.error("probe " + attempt + ": FATAL: database cloud_test does not exist");
    process.exit(2);
  }
  process.exit(0);
}
process.exit(Number(process.env.FAKE_SQL_EXIT || 0));
`;

const run = async (options: { timeout?: boolean; probeTimeout?: boolean; sqlExit?: number } = {}) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-ci-psql-"));
  try {
    await Promise.all([
      writeFile(join(root, "docker"), docker, { mode: 0o755 }),
      writeFile(
        join(root, "timeout"),
        '#!/usr/bin/env bash\n[[ "$1" == 60s ]] || exit 99\nshift\nexport FAKE_LOOP_PID=$BASHPID\nexec "$@"\n',
        { mode: 0o755 },
      ),
      writeFile(
        join(root, "sleep"),
        `#!/usr/bin/env bun
import { readFileSync } from "node:fs";
if (process.env.FAKE_PROBE_TIMEOUT === "1" && readFileSync(process.env.FAKE_LOG, "utf8").trim().split("\\n").length >= 2)
  process.kill(process.ppid, "SIGTERM");
`,
        { mode: 0o755 },
      ),
    ]);
    const log = join(root, "calls.jsonl");
    const child = Bun.spawn(
      ["bash", join(workspaceRoot, ".github/psql.sh"), "postgres", "cloud", "cloud_test", "-c", "CREATE EXTENSION pg_textsearch"],
      {
        env: {
          PATH: `${root}:${process.env.PATH}`,
          FAKE_LOG: log,
          FAKE_TIMEOUT: options.timeout ? "1" : "0",
          FAKE_PROBE_TIMEOUT: options.probeTimeout ? "1" : "0",
          FAKE_SQL_EXIT: String(options.sqlExit ?? 0),
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    const contents = await readFile(log, "utf8").catch(() => "");
    const calls: string[][] = contents.trim()
      ? contents
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
    return { code, stderr, calls };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("waits for successful TCP queries against the exact database, then runs SQL once", async () => {
  const result = await run();
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.calls).toHaveLength(4);
  for (const call of result.calls) {
    expect(call.slice(0, 6)).toEqual(["exec", "--env", "PGCONNECT_TIMEOUT=5", "postgres", "sh", "-ec"]);
    expect(call[6]).toContain('export PGPASSWORD="$POSTGRES_PASSWORD"');
    expect(call[6]).toContain('exec psql "$@"');
    for (const option of [
      "--host=127.0.0.1",
      "--username=cloud",
      "--dbname=cloud_test",
      "--no-password",
      "--no-psqlrc",
      "--set=ON_ERROR_STOP=1",
    ])
      expect(call).toContain(option);
  }
  expect(result.calls.slice(0, 3).every((call) => call.includes("--command=SELECT 1"))).toBe(true);
  expect(result.calls[3]?.slice(-2)).toEqual(["-c", "CREATE EXTENSION pg_textsearch"]);
});

test("reports a bounded timeout before the first probe completes without executing SQL", async () => {
  const result = await run({ timeout: true });
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("database cloud_test in postgres did not accept a TCP query within 60 seconds");
  expect(result.stderr).toContain("(no completed probe)");
  expect(result.calls).toHaveLength(1);
  expect(result.calls[0]).toContain("--command=SELECT 1");
});

test("preserves SQL failure status without retrying the command", async () => {
  const result = await run({ sqlExit: 17 });
  expect(result.code).toBe(17);
  expect(result.calls).toHaveLength(4);
  expect(result.calls.filter((call) => call.includes("CREATE EXTENSION pg_textsearch"))).toHaveLength(1);
});

test("prints the last failed probe stderr on timeout without running SQL", async () => {
  const result = await run({ probeTimeout: true });
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("probe 2: FATAL: database cloud_test does not exist");
  expect(result.stderr).not.toContain("probe 1:");
  expect(result.stderr).toContain("did not accept a TCP query within 60 seconds");
  expect(result.calls).toHaveLength(2);
  expect(result.calls.every((call) => call.includes("--command=SELECT 1"))).toBe(true);
});
