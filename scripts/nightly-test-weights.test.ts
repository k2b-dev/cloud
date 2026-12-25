import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const { jobs } = z
  .object({
    jobs: z.record(z.string(), z.object({ steps: z.array(z.object({ run: z.string().optional() })) })),
  })
  .parse(Bun.YAML.parse(readFileSync(new URL("../.github/workflows/nightly.yml", import.meta.url), "utf8")));

const finding = "- unit shard 2/28: 930 s measured, 750 s planned (1.24x). `a` 500 s instead of 320 s";

/**
 * Runs the job's script with a `bun` that reports `stale` and a `gh` that names three runs, answers from `open`,
 * and records what it was asked to change.
 */
const check = async (stale: string, open: { number: number; title: string }[], ref = "refs/heads/main") => {
  const directory = mkdtempSync(join(tmpdir(), "nightly-test-weights-"));
  try {
    const fake = (name: string, body: string) => {
      const path = join(directory, name);
      writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(path, 0o755);
    };
    fake(
      "gh",
      `if [[ "$1" == api ]]; then printf '11\\n12\\n13\\n'; elif [[ "$2" == list ]]; then jq -r "\${@: -1}" <<< "$OPEN"; else printf '%s\\n' "$*" >> "$CALLS"; fi`,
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
        OPEN: JSON.stringify(open),
        GITHUB_REF: ref,
        GH_REPO: "example/repo",
        RUN: "https://ci.test/runs/7",
        TITLE: "Test weights are stale",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [output, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ errors, code }).toEqual({ errors: "", code: 0 });
    expect(readFileSync(imported, "utf8")).toBe("scripts/test-weights.ts --check --run 11 12 13\n");
    return { output, calls: readFileSync(calls, "utf8") };
  } finally {
    rmSync(directory, { recursive: true });
  }
};

const opened = [
  { number: 3, title: "Another topic" },
  { number: 4, title: "Test weights are stale" },
];

test("stale weights open one issue, which a later night adds to", async () => {
  const created = await check(finding, [{ number: 3, title: "Another topic" }]);
  expect(created.calls).toStartWith("issue create --title Test weights are stale --label new --label bug --body ");
  expect(created.calls).toContain(finding);
  expect(created.calls).toContain("`bun scripts/test-weights.ts --run 11 12 13`");
  expect(created.calls).toContain("[nightly run](https://ci.test/runs/7)");

  const added = await check(finding, opened);
  expect(added.calls).toStartWith("issue comment 4 --body ");
  expect(added.calls).toContain(finding);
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
