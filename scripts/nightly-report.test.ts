import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const { jobs } = z
  .object({
    jobs: z.record(
      z.string(),
      z.object({
        needs: z.union([z.string().transform((id) => [id]), z.array(z.string())]).optional(),
        if: z.string().optional(),
        permissions: z.record(z.string(), z.string()).optional(),
        steps: z.array(z.object({ run: z.string().optional(), uses: z.string().optional() })).default([]),
      }),
    ),
  })
  .parse(Bun.YAML.parse(readFileSync(new URL("../.github/workflows/nightly.yml", import.meta.url), "utf8")));

type Issue = { number: number; title: string; author: string };

const script = fileURLToPath(new URL("../.github/nightly-report.sh", import.meta.url));

/** The red jobs of a run as GitHub lists them, and the end of the log of each. Without a log, GitHub has none. */
type RedJob = { id: number; name: string; conclusion: string | null; log?: string };

/**
 * Runs the report script with a `gh` that records what it was asked to change, and a `curl` that prints the log of a job
 * only to the token of the run. The `issue list` of `gh` answers like GitHub: the workflow token's issues only by their
 * author, nothing for `--app github-actions` (#6813), and an error for any other lookup, or for every lookup when `open`
 * is "error". It does not list the jobs when `redJobs` is "error".
 */
const report = async (
  results: Record<string, string>,
  open: Issue[] | "error",
  ref = "refs/heads/main",
  redJobs: RedJob[] | "error" = [],
) => {
  const directory = mkdtempSync(join(tmpdir(), "nightly-report-"));
  try {
    const gh = join(directory, "gh");
    writeFileSync(
      gh,
      `#!/usr/bin/env bash
if [[ "$1 $2 $3" == "api --paginate repos/example/repo/actions/runs/7/jobs?per_page=100" ]]; then
  if [[ "$JOBS" == error ]]; then exit 1; fi
  jq -r "\${@: -1}" <<< "$JOBS"; exit
fi
if [[ "$2" != list ]]; then printf '%s\\n' "$*" >> "$CALLS"; exit; fi
if [[ "$OPEN" == error ]]; then echo "HTTP 502" >&2; exit 1; fi
case "\${*:3:\$#-3}" in
  "--state open --author github-actions[bot] --json number,title --jq") found='map(select(.author == "github-actions[bot]"))' ;;
  "--state open --app github-actions --json number,title --jq") found='[]' ;;
  *) echo "unknown lookup: $*" >&2; exit 1 ;;
esac
jq "$found" <<< "$OPEN" | jq -r "\${@: -1}"
`,
    );
    chmodSync(gh, 0o755);
    const curl = join(directory, "curl");
    writeFileSync(
      curl,
      `#!/usr/bin/env bash
if [[ "$(cat)" != 'header = "Authorization: Bearer made-up-token"' ]]; then exit 2; fi
id=$(sed -nE 's#.* https://api.github.com/repos/example/repo/actions/jobs/([0-9]+)/logs$#\\1#p' <<< "$*")
jq -er --argjson id "$id" '.jobs[] | select(.id == $id).log' <<< "$JOBS" || exit 22
`,
    );
    chmodSync(curl, 0o755);
    const calls = join(directory, "calls");
    writeFileSync(calls, "");
    const child = Bun.spawn([script], {
      env: {
        PATH: `${directory}:${process.env.PATH}`,
        CALLS: calls,
        OPEN: open === "error" ? open : JSON.stringify(open),
        JOBS:
          redJobs === "error"
            ? redJobs
            : JSON.stringify({ jobs: redJobs.map((job) => ({ ...job, html_url: `https://ci.test/job/${job.id}` })) }),
        GH_TOKEN: "made-up-token",
        GH_REPO: "example/repo",
        NEEDS: JSON.stringify(Object.fromEntries(Object.entries(results).map(([job, result]) => [job, { result, outputs: {} }]))),
        GITHUB_REF: ref,
        GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
        RUN: "https://ci.test/runs/7",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [output, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ errors, code }).toEqual(open === "error" ? { errors: "HTTP 502\n", code: 1 } : { errors: "", code: 0 });
    return { output, calls: readFileSync(calls, "utf8") };
  } finally {
    rmSync(directory, { recursive: true });
  }
};

const red = { grids: "success", integration: "cancelled", dependencies: "failure" };
const green = { grids: "success", integration: "success", dependencies: "success" };
const bot = "github-actions[bot]";
const other = { number: 3, title: "Another topic", author: bot };
const byPerson = { number: 5, title: "Nightly is red", author: "someone" };
const own = { number: 12, title: "Nightly is red", author: bot };
const opened = [other, byPerson, own];
// GitHub lists the newest first.
const twice = [{ ...own, number: 20 }, own];

test("the report waits for every other nightly job, may write only issues, and runs the script from a checkout", () => {
  const { report, ...others } = jobs;
  expect(report?.needs?.toSorted()).toEqual(Object.keys(others).sort());
  expect(report?.if).toBe("always()");
  expect(report?.permissions).toEqual({ actions: "read", issues: "write" });
  // The second checkout runs only after the first one failed (ci-checkout).
  for (const index of [0, 1]) expect(report?.steps[index]?.uses).toStartWith("actions/checkout@");
  expect(report?.steps[2]?.run).toBe(".github/nightly-report.sh");
});

test("a red run without an open issue of its own opens one that names the red jobs and the run", async () => {
  // An issue a person wrote under the same title is not the job's.
  const { calls } = await report(red, [other, byPerson]);
  expect(calls).toStartWith(
    "issue create --title Nightly is red --label new --label bug --body These jobs failed in the [nightly run](https://ci.test/runs/7) of 0123456789ab:",
  );
  expect(calls).toContain("- `integration`: cancelled\n- `dependencies`: failure");
  expect(calls).not.toContain("grids");
});

test("a red run adds to the open issue, to the oldest one of two, and opens no other", async () => {
  for (const open of [opened, twice]) {
    const { calls } = await report(red, open);
    expect(calls).toStartWith("issue comment 12 --body These jobs failed in the [nightly run](https://ci.test/runs/7)");
    expect(calls).not.toContain("issue create");
    expect(calls).not.toContain("issue comment 20");
  }
});

test("a green run closes every open issue of its own and says nothing without one", async () => {
  const closed = (number: number) => `issue close ${number} --comment Every job passed in the [nightly run](https://ci.test/runs/7).\n`;
  expect((await report(green, opened)).calls).toBe(closed(12));
  expect((await report(green, twice)).calls).toBe(closed(12) + closed(20));
  expect((await report(green, [other, byPerson])).calls).toBe("");
});

test("a failed lookup turns the job red and writes nothing", async () => {
  expect((await report(red, "error")).calls).toBe("");
  expect((await report(green, "error")).calls).toBe("");
});

test("a run on another branch names its red jobs and leaves the issue alone", async () => {
  const { output, calls } = await report({ ...red, "gateway-load": "skipped" }, opened, "refs/heads/fix/example");
  expect(output).toContain("- `dependencies`: failure");
  expect(output).not.toContain("gateway-load");
  expect(calls).toBe("");
});

const at = "2027-01-02T00:08:12.6934494Z";
const shards: RedJob[] = [
  { id: 1, name: "webkit / webkit (1)", conclusion: "success", log: `${at} All 9 test suites passed.` },
  {
    id: 37,
    name: "webkit / webkit (37)",
    conclusion: "failure",
    log: [
      `${at} === @k2b/ui src/v2/a.browser.test.ts ===`,
      `${at} (fail) opens [1.00ms]`,
      `${at} Failed test suites (2): @k2b/ui src/v2/a.browser.test.ts, @k2b/notes src/b.browser.test.ts`,
    ].join("\n"),
  },
  {
    id: 38,
    name: "webkit / webkit (38)",
    conclusion: "failure",
    log: `${at} ##[error]Time budget exhausted during @k2b/ui src/c.browser.test.ts; stopping the suite and its descendants`,
  },
  // A job without a test suite in its log is named by the list above.
  { id: 39, name: "dependencies", conclusion: "failure", log: `${at} ##[error]Process completed with exit code 1.` },
  { id: 40, name: "webkit / webkit (40)", conclusion: "cancelled" },
  { id: 41, name: "report", conclusion: null },
];

test("a red shard is reported with the test files that failed, on main in the issue and elsewhere in the log", async () => {
  const files = [
    "Failed tests:",
    "- [webkit / webkit (37)](https://ci.test/job/37): @k2b/ui src/v2/a.browser.test.ts, @k2b/notes src/b.browser.test.ts",
    "- [webkit / webkit (38)](https://ci.test/job/38): @k2b/ui src/c.browser.test.ts (stopped at the time limit)",
    "- [webkit / webkit (40)](https://ci.test/job/40): its log could not be read",
  ].join("\n");
  const { calls } = await report({ webkit: "failure" }, opened, "refs/heads/main", shards);
  expect(calls).toEndWith(`:\n\n- \`webkit\`: failure\n\n${files}\n`);
  const line = await report({ webkit: "failure" }, opened, "refs/heads/line/next", shards);
  expect(line.output).toContain(files);
  expect(line.calls).toBe("");
});

test("a run with many red jobs, or whose jobs cannot be listed, is still reported", async () => {
  const many = Array.from({ length: 104 }, (_, index) => ({ ...shards[1]!, id: index + 1, name: `webkit / webkit (${index + 1})` }));
  const full = (await report({ webkit: "failure" }, opened, "refs/heads/main", many)).calls;
  expect(full.match(/^- \[webkit/gm)).toHaveLength(20);
  expect(full).toContain("- More than 20 jobs are red, the run shows the others.");
  expect(full.length).toBeLessThan(65_536);
  const unlisted = (await report({ webkit: "failure" }, opened, "refs/heads/main", "error")).calls;
  expect(unlisted).toContain("- `webkit`: failure\n\nThe list of the red jobs could not be read.");
});
