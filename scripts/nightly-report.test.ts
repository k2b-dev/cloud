import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const { jobs } = z
  .object({
    jobs: z.record(
      z.string(),
      z.object({
        needs: z.array(z.string()).optional(),
        if: z.string().optional(),
        permissions: z.record(z.string(), z.string()).optional(),
        steps: z.array(z.object({ run: z.string().optional() })),
      }),
    ),
  })
  .parse(Bun.YAML.parse(readFileSync(new URL("../.github/workflows/nightly.yml", import.meta.url), "utf8")));

/** Runs the job's script with a `gh` that answers from `open` and records what it was asked to change. */
const report = async (results: Record<string, string>, open: { number: number; title: string }[], ref = "refs/heads/main") => {
  const directory = mkdtempSync(join(tmpdir(), "nightly-report-"));
  try {
    const gh = join(directory, "gh");
    writeFileSync(
      gh,
      `#!/usr/bin/env bash
if [[ "$2" == list ]]; then jq -r "\${@: -1}" <<< "$OPEN"; else printf '%s\\n' "$*" >> "$CALLS"; fi
`,
    );
    chmodSync(gh, 0o755);
    const calls = join(directory, "calls");
    writeFileSync(calls, "");
    const child = Bun.spawn(["bash", "-c", jobs.report?.steps[0]?.run ?? "exit 9"], {
      env: {
        PATH: `${directory}:${process.env.PATH}`,
        CALLS: calls,
        OPEN: JSON.stringify(open),
        NEEDS: JSON.stringify(Object.fromEntries(Object.entries(results).map(([job, result]) => [job, { result, outputs: {} }]))),
        GITHUB_REF: ref,
        GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
        RUN: "https://ci.test/runs/7",
        TITLE: "Nightly is red",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [output, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ errors, code }).toEqual({ errors: "", code: 0 });
    return { output, calls: readFileSync(calls, "utf8") };
  } finally {
    rmSync(directory, { recursive: true });
  }
};

const red = { grids: "success", integration: "cancelled", dependencies: "failure" };
const green = { grids: "success", integration: "success", dependencies: "success" };
const opened = [
  { number: 3, title: "Another topic" },
  { number: 12, title: "Nightly is red" },
];

test("the report waits for every other nightly job and may only write issues", () => {
  const { report, ...others } = jobs;
  expect(report?.needs?.toSorted()).toEqual(Object.keys(others).sort());
  expect(report?.if).toBe("always()");
  expect(report?.permissions).toEqual({ issues: "write" });
});

test("a red run opens an issue with the labels of a new bug that names the red jobs and the run", async () => {
  const { calls } = await report(red, [{ number: 3, title: "Another topic" }]);
  expect(calls).toStartWith(
    "issue create --title Nightly is red --label new --label bug --body These jobs failed in the [nightly run](https://ci.test/runs/7) of 0123456789ab:",
  );
  expect(calls).toContain("- `integration`: cancelled\n- `dependencies`: failure");
  expect(calls).not.toContain("grids");
});

test("a red run adds to the open issue", async () => {
  const { calls } = await report(red, opened);
  expect(calls).toStartWith("issue comment 12 --body These jobs failed in the [nightly run](https://ci.test/runs/7)");
});

test("a green run closes the open issue and says nothing without one", async () => {
  expect((await report(green, opened)).calls).toBe(
    "issue close 12 --comment Every job passed in the [nightly run](https://ci.test/runs/7).\n",
  );
  expect((await report(green, [])).calls).toBe("");
});

test("a run on another branch names its red jobs and leaves the issue alone", async () => {
  const { output, calls } = await report({ ...red, "gateway-load": "skipped" }, opened, "refs/heads/fix/example");
  expect(output).toContain("- `dependencies`: failure");
  expect(output).not.toContain("gateway-load");
  expect(calls).toBe("");
});
