import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceRoot } from "../workspace";
import { downloadsWithoutRetry, rule } from "./ci-checkout";

test("all current workflows retry every download of the code", async () => {
  expect(await rule.run({ workspaceRoot, fix: false, flags: new Set() })).toEqual([]);
});

test("finds a download in a script that nothing retries", () => {
  for (const command of [
    'git fetch --quiet origin "refs/tags/v1:refs/tags/v1"',
    'git fetch origin "$BASE" || exit 0',
    "git -c protocol.version=2 fetch origin main",
    "git -C work pull",
    "cd work && git clone https://example.org/a.git",
    ".github/retry.sh true && git fetch origin",
  ])
    expect(downloadsWithoutRetry(command)).toBe(true);
});

test("allows retried downloads, local Git commands, and comments", () => {
  for (const command of [
    ".github/retry.sh timeout 120s git fetch --depth 1 origin main",
    '.github/retry.sh git fetch origin "$BASE" || { all; exit 0; }',
    'git diff --name-only "$BASE"',
    "git log -1 # no fetch here\n# git fetch origin",
  ])
    expect(downloadsWithoutRetry(command)).toBe(false);
});

test("reports missing limits and checkout inputs that download later", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-ci-checkout-"));
  try {
    await mkdir(join(root, ".github/workflows"), { recursive: true });
    const checkout = { uses: "actions/checkout@v7", with: { filter: "blob:none", "sparse-checkout": "scripts" } };
    await writeFile(join(root, ".github/workflows/new.yml"), JSON.stringify({ jobs: { probe: { steps: [checkout] } } }));
    const messages = (await rule.run({ workspaceRoot: root, fix: false, flags: new Set() })).map((finding) => finding.message);
    expect(messages).toEqual([
      expect.stringContaining("`filter`"),
      expect.stringContaining("`sparse-checkout`"),
      expect.stringContaining("GIT_HTTP_LOW_SPEED_LIMIT and GIT_HTTP_LOW_SPEED_TIME"),
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("allows later downloads where both limits are off", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-ci-checkout-"));
  try {
    await mkdir(join(root, ".github/workflows"), { recursive: true });
    const env = { GIT_HTTP_LOW_SPEED_LIMIT: "500000", GIT_HTTP_LOW_SPEED_TIME: "20" };
    const off = { GIT_HTTP_LOW_SPEED_LIMIT: "0", GIT_HTTP_LOW_SPEED_TIME: "0" };
    const jobs = {
      job: { env: off, steps: [{ uses: "actions/checkout@v7", with: { filter: "blob:none" } }] },
      step: { steps: [{ env: off, run: "git fetch origin" }] },
    };
    await writeFile(join(root, ".github/workflows/new.yml"), JSON.stringify({ env, jobs }));
    expect(await rule.run({ workspaceRoot: root, fix: false, flags: new Set() })).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
