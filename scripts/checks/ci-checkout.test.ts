import { describe, expect, test } from "bun:test";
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
      expect.stringContaining("add a second checkout"),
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

describe("a second checkout behind each first one", () => {
  const env = { GIT_HTTP_LOW_SPEED_LIMIT: "500000", GIT_HTTP_LOW_SPEED_TIME: "20" };
  const off = { GIT_HTTP_LOW_SPEED_LIMIT: "0", GIT_HTTP_LOW_SPEED_TIME: "0" };
  const uses = "actions/checkout@v7";
  const failed = "steps.checkout.outcome == 'failure'";
  const first = { id: "checkout", uses, "continue-on-error": true };
  const second = { name: "Again", uses, if: failed };
  const build = { run: "bun run build" };

  const messages = async (...steps: object[]): Promise<string[]> => {
    const root = await mkdtemp(join(tmpdir(), "cloud-ci-checkout-"));
    try {
      await mkdir(join(root, ".github/workflows"), { recursive: true });
      await writeFile(join(root, ".github/workflows/new.yml"), JSON.stringify({ env, jobs: { probe: { steps } } }));
      return (await rule.run({ workspaceRoot: root, fix: false, flags: new Set() })).map((finding) => finding.message);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };

  const inputs = { ref: "${{ inputs.sha }}", "fetch-tags": true };
  const queue = "github.event_name == 'merge_group'";
  test.each([
    ["without inputs", [first, second, build]],
    [
      "with the same inputs and env",
      [
        { ...first, with: inputs, env: { A: "1" } },
        { ...second, with: inputs, env: { A: "1" } },
      ],
    ],
    [
      "with a condition of its own",
      [
        { ...first, if: queue },
        { ...second, if: `${queue} && ${failed}` },
      ],
    ],
    [
      "with a condition in braces",
      [
        { ...first, if: `\${{ ${queue} }}` },
        { ...second, if: `${queue} && ${failed}` },
      ],
    ],
    [
      "with a condition of two parts",
      [
        { ...first, if: "a || b" },
        { ...second, if: `(a || b) && ${failed}` },
      ],
    ],
    [
      "for two checkouts in one job",
      [
        first,
        second,
        { ...first, id: "other", with: { path: "b" } },
        { ...second, if: "steps.other.outcome == 'failure'", with: { path: "b" } },
      ],
    ],
    ["not needed where both limits are off", [{ uses, env: off }, build]],
  ])("allowed: %s", async (_name, steps) => {
    expect(await messages(...steps)).toEqual([]);
  });

  test.each([
    ["no second one", [{ uses }, build], ["add a second checkout directly behind"]],
    ["another step in between", [first, build, second], ["the job would go on without the code", "add a second checkout"]],
    ["a first one that may fail alone", [first, build], ["the job would go on without the code"]],
    ["a first one that may fail alone, with both limits off", [{ ...first, env: off }, build], ["the job would go on without the code"]],
    ["a first one that ends the job", [{ id: "checkout", uses }, second], ["the first checkout needs `continue-on-error: true`"]],
    ["a second one that may fail too", [first, { ...second, "continue-on-error": true }], ["remove `continue-on-error` from the second"]],
    ["another version", [first, { ...second, uses: "actions/checkout@v6" }], ["`uses` of the second checkout"]],
    [
      "a missing ref",
      [
        { ...first, with: inputs },
        { ...second, with: { "fetch-tags": true } },
      ],
      ["`with` of the second checkout"],
    ],
    ["an input only in the second", [first, { ...second, with: { path: "b" } }], ["`with` of the second checkout"]],
    ["another env", [first, { ...second, env: off }], ["`env` of the second checkout"]],
    ["a time limit in one of them", [first, { ...second, "timeout-minutes": 1 }], ["`timeout-minutes` of the second checkout"]],
    ["a second one that always runs", [first, { name: "Again", uses }], [`must have \`if: ${failed}\``]],
    ["a second one without the condition of the first", [{ ...first, if: queue }, second], [`must have \`if: ${queue} && ${failed}\``]],
    [
      "a condition without parentheses",
      [
        { ...first, if: "a || b" },
        { ...second, if: `a || b && ${failed}` },
      ],
      ["must have `if: (a || b) && "],
    ],
    ["the outcome of another step", [{ ...first, id: "code" }, second], ["must have `if: steps.code.outcome == 'failure'`"]],
    ["no id", [{ uses, "continue-on-error": true }, second], ["the first checkout needs an `id`"]],
    ["a third checkout alone", [first, second, { uses, with: { path: "b" } }], ["add a second checkout directly behind"]],
  ])("reported: %s", async (_name, steps, expected) => {
    expect(await messages(...steps)).toEqual(expected.map((text) => expect.stringContaining(text)));
  });
});
