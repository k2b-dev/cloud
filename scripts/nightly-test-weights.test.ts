import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const { concurrency, jobs } = z
  .object({
    concurrency: z.object({ group: z.string(), "cancel-in-progress": z.boolean() }),
    jobs: z.record(z.string(), z.object({ steps: z.array(z.object({ run: z.string().optional() })).default([]) })),
  })
  .parse(Bun.YAML.parse(readFileSync(new URL("../.github/workflows/nightly.yml", import.meta.url), "utf8")));

const finding = "- unit shard 2/28: 930 s measured, 750 s planned (1.24x). `a` 500 s instead of 320 s";

type Issue = { number: number; title: string; author: string };

/** The latest green queue runs, newest first. The queues of a line and of a branch named like main do not count. */
const queueRuns = [
  [21, "line/next"],
  [11, "main"],
  [22, "line/main"],
  [23, "maintenance"],
  [12, "main"],
  [13, "main"],
  [14, "main"],
].map(([id, branch]) => ({ id, head_branch: `gh-readonly-queue/${branch}/pr-7-0123abc` }));

/** The latest finished nightly runs of main. A red one measured its tests as well, a cancelled one only some. */
const nightlyRuns = ["failure", "cancelled", "success", "timed_out", "success", "success"].map((conclusion, index) => ({
  id: 31 + index,
  conclusion,
}));

/**
 * Runs the job's script with a `bun` that reports `stale` and a `gh` that knows both kinds of runs and records what it was
 * asked to change. Its `issue list` answers like GitHub: the workflow token's issues only by their author, nothing
 * for `--app github-actions` (#6813), an error for any other lookup, or for every lookup when `open` is "error".
 */
const check = async (stale: string, open: Issue[] | "error", ref = "refs/heads/main") => {
  const directory = mkdtempSync(join(tmpdir(), "nightly-test-weights-"));
  try {
    const fake = (name: string, body: string) => {
      const path = join(directory, name);
      writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(path, 0o755);
    };
    fake(
      "gh",
      `case "$1 $2" in
  "api repos/example/repo/actions/workflows/ci.yml/runs?event=merge_group&status=success&per_page=100") jq "\${@: -1}" <<< "$QUEUE"; exit ;;
  "api repos/example/repo/actions/workflows/nightly.yml/runs?branch=main&status=completed&per_page=20") jq "\${@: -1}" <<< "$NIGHTLY"; exit ;;
esac
if [[ "$2" != list ]]; then printf '%s\\n' "$*" >> "$CALLS"; exit; fi
if [[ "$OPEN" == error ]]; then echo "HTTP 502" >&2; exit 1; fi
case "\${*:3:\$#-3}" in
  "--state open --author github-actions[bot] --json number,title --jq") found='map(select(.author == "github-actions[bot]"))' ;;
  "--state open --app github-actions --json number,title --jq") found='[]' ;;
  *) echo "unknown lookup: $*" >&2; exit 1 ;;
esac
jq "$found" <<< "$OPEN" | jq -r "\${@: -1}"`,
    );
    fake("bun", `printf '%s\\n' "$*" > "$IMPORT"; printf '%s' "$STALE"`);
    const calls = join(directory, "calls");
    const imported = join(directory, "import");
    writeFileSync(calls, "");
    const script = jobs["test-weights"]?.steps.at(-1)?.run ?? "exit 9";
    const child = Bun.spawn(["bash", "-c", script], {
      env: {
        PATH: `${directory}:${process.env.PATH}`,
        CALLS: calls,
        IMPORT: imported,
        STALE: stale,
        QUEUE: JSON.stringify({ workflow_runs: queueRuns }),
        NIGHTLY: JSON.stringify({ workflow_runs: nightlyRuns }),
        OPEN: open === "error" ? open : JSON.stringify(open),
        GITHUB_REF: ref,
        GH_REPO: "example/repo",
        RUN: "https://ci.test/runs/7",
        TITLE: "Test weights are stale",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [output, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ errors, code }).toEqual(open === "error" ? { errors: "HTTP 502\n", code: 1 } : { errors: "", code: 0 });
    expect(readFileSync(imported, "utf8")).toBe("scripts/test-weights.ts --check --run 11 12 13 31 33 35\n");
    return { output, calls: readFileSync(calls, "utf8") };
  } finally {
    rmSync(directory, { recursive: true });
  }
};

test("runs of two branches do not share a place in the queue of GitHub, and none is cancelled", () => {
  expect(concurrency).toEqual({ group: "nightly-${{ github.ref }}", "cancel-in-progress": false });
});

const bot = "github-actions[bot]";
const other = { number: 3, title: "Another topic", author: bot };
const byPerson = { number: 5, title: "Test weights are stale", author: "someone" };
const own = { number: 4, title: "Test weights are stale", author: bot };
const opened = [other, byPerson, own];

test("stale weights open one issue, which a later night adds to", async () => {
  // An issue a person wrote under the same title is not the job's.
  const created = await check(finding, [other, byPerson]);
  expect(created.calls).toStartWith("issue create --title Test weights are stale --label new --label bug --body ");
  expect(created.calls).toContain(finding);
  expect(created.calls).toContain("`bun scripts/test-weights.ts --run 11 12 13 31 33 35`");
  expect(created.calls).toContain("[nightly run](https://ci.test/runs/7)");

  const added = await check(finding, opened);
  expect(added.calls).toStartWith("issue comment 4 --body ");
  expect(added.calls).toContain(finding);
});

test("with two open issues of its own the job adds to one and opens no third", async () => {
  const { calls } = await check(finding, [own, { ...own, number: 6 }]);
  expect(calls).toStartWith("issue comment 4 --body ");
  expect(calls).not.toContain("issue create");
});

test("a failed lookup turns the job red and writes nothing", async () => {
  expect((await check(finding, "error")).calls).toBe("");
});

test("current weights write nothing, also with the issue open", async () => {
  const { calls, output } = await check("", opened);
  expect(calls).toBe("");
  expect(output).toContain("No shard takes more than 1.2 times its planned time.");
});

test("a run outside main shows the shards and writes nothing", async () => {
  const { calls, output } = await check(finding, opened, "refs/heads/fix/example");
  expect(calls).toBe("");
  expect(output).toContain(finding);
  expect(output).toContain("Only a run on main writes the issue.");
});
