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
        needs: z.array(z.string()).optional(),
        if: z.string().optional(),
        permissions: z.record(z.string(), z.string()).optional(),
        steps: z.array(z.object({ run: z.string().optional(), uses: z.string().optional() })),
      }),
    ),
  })
  .parse(Bun.YAML.parse(readFileSync(new URL("../.github/workflows/nightly.yml", import.meta.url), "utf8")));

type Issue = { number: number; title: string; author: string };

const script = fileURLToPath(new URL("../.github/nightly-report.sh", import.meta.url));

/**
 * Runs the report script with a `gh` that records what it was asked to change. Its `issue list` answers like GitHub:
 * the workflow token's issues only by their author, nothing for `--app github-actions` (#6813), and an error for any
 * other lookup, or for every lookup when `open` is "error".
 */
const report = async (results: Record<string, string>, open: Issue[] | "error", ref = "refs/heads/main") => {
  const directory = mkdtempSync(join(tmpdir(), "nightly-report-"));
  try {
    const gh = join(directory, "gh");
    writeFileSync(
      gh,
      `#!/usr/bin/env bash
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
    const calls = join(directory, "calls");
    writeFileSync(calls, "");
    const child = Bun.spawn([script], {
      env: {
        PATH: `${directory}:${process.env.PATH}`,
        CALLS: calls,
        OPEN: open === "error" ? open : JSON.stringify(open),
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

test("the report waits for every other nightly job, may only write issues, and runs the script from a checkout", () => {
  const { report, ...others } = jobs;
  expect(report?.needs?.toSorted()).toEqual(Object.keys(others).sort());
  expect(report?.if).toBe("always()");
  expect(report?.permissions).toEqual({ issues: "write" });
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
