import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { workspaceRoot } from "../workspace";
import {
  gateStep,
  lineQueueCondition,
  lockCommands,
  lockCondition,
  rule,
  stopCommand,
  stopCondition,
  stopJobId,
  stoppedJobs,
  webkitOutput,
  workflowSchema,
} from "./ci-gate";

// The gate step runs jq, as it does on the runner; name the missing tool instead of failing every case.
if (!Bun.which("jq")) throw new Error("scripts/checks/ci-gate.test.ts needs jq on PATH to run the gate step from ci.yml");

const sourceText = await readFile(join(workspaceRoot, ".github", "workflows", "ci.yml"), "utf8");
const source = Bun.YAML.parse(sourceText);
const workflow = workflowSchema.parse(source);
const step = gateStep(workflow);
const jobs = workflow.jobs.gate?.needs ?? [];
/** Each job that may be skipped, with the outputs of `changes` that decide it. */
const deciding = Object.fromEntries(
  `${step?.env?.MAY_SKIP} ${step?.env?.PR_MAY_SKIP}`.split(" ").map((entry) => {
    const [id = "", outputs = ""] = entry.split("=");
    return [id, outputs.split(",")];
  }),
);
const pathFiltered = Object.keys(deciding);
/** The outputs of `changes` when these jobs are needed and no other. */
const outputsFor = (needed: string[]): Record<string, string> => ({
  workspaces: "all",
  ...Object.fromEntries(
    Object.values(deciding)
      .flat()
      .map((output) => [output, output === "bundles" ? "" : "false"]),
  ),
  ...Object.fromEntries(
    needed.flatMap((id) => (deciding[id] ?? []).map((output) => [output, output === "bundles" ? "core mail" : "true"])),
  ),
});
/** The branch that the merge queue of a line lands on, as GitHub names it in the event. */
const line = "refs/heads/line/next";
const draftFailure = { code: 1, stderr: "Draft: light checks only - the full gate runs after ready for review" };

/** Runs the gate step of ci.yml with this RESULTS value, like the runner does. */
const runGate = async (results: string, isDraft = false, event = "pull_request", queue?: string) => {
  const lineQueue = String(evaluateCondition(step?.env?.LINE_QUEUE?.slice(3, -2) ?? "false", event, undefined, true, queue));
  const child = Bun.spawn(["bash", "-c", step?.run ?? "exit 2"], {
    env: { PATH: process.env.PATH, ...step?.env, RESULTS: results, IS_DRAFT: String(isDraft), EVENT: event, LINE_QUEUE: lineQueue },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  return { code, stderr: stderr.trim() };
};

/**
 * Runs the gate step with these job results; every unnamed job succeeded. Without other outputs, `changes` says that no
 * job is needed.
 */
const gate = (
  results: Record<string, string | undefined>,
  isDraft = false,
  event = "pull_request",
  outputs: Record<string, string> = outputsFor([]),
  queue?: string,
) =>
  runGate(
    JSON.stringify(
      Object.fromEntries(jobs.map((id) => [id, { result: results[id] ?? "success", outputs: id === "changes" ? outputs : {} }])),
    ),
    isDraft,
    event,
    queue,
  );

// These workflow expressions use the same comparisons and boolean operators as JavaScript. A missing property is empty there.
const evaluateCondition = (expression: string, eventName: string, draft?: boolean, changed = true, queue = ""): boolean =>
  new Function("github", "needs", "startsWith", `return (${expression})`)(
    { event_name: eventName, event: { pull_request: draft === undefined ? undefined : { draft }, merge_group: { base_ref: queue } } },
    {
      changes: {
        outputs: outputsFor(changed ? pathFiltered : []),
      },
    },
    (text: string, start: string) => text.startsWith(start),
  ) === true;

test("ready_for_review runs CI and PR concurrency never cancels merge groups", () => {
  const trigger = z
    .object({
      on: z.object({ pull_request: z.object({ types: z.array(z.string()) }), merge_group: z.null(), workflow_dispatch: z.null() }),
      concurrency: z.object({ group: z.string(), "cancel-in-progress": z.string() }),
    })
    .parse(source);
  expect(trigger.on.pull_request.types).toEqual(["opened", "synchronize", "reopened", "ready_for_review"]);
  expect(trigger.concurrency).toEqual({
    group: "ci-${{ github.workflow }}-${{ github.event_name }}-${{ github.event.pull_request.number || github.run_id }}",
    "cancel-in-progress": "${{ github.event_name == 'pull_request' }}",
  });
});

test("draft events run only the light jobs; ready PRs, merge groups, and dispatch retain full CI", async () => {
  for (const [eventName, draft] of [
    ["pull_request", true],
    ["pull_request", false],
    ["merge_group", undefined],
    ["merge_group", true],
    ["workflow_dispatch", undefined],
  ] as const) {
    const isDraft = evaluateCondition(step?.env?.IS_DRAFT?.slice(3, -2) ?? "false", eventName, draft);
    expect(isDraft).toBe(eventName === "pull_request" && draft === true);
    for (const changed of [true, false]) {
      // A stop job depends on another job's result, not on the event; its own test covers it.
      const selected = Object.entries(workflow.jobs)
        .filter(([id]) => !stoppedJobs.map(stopJobId).includes(id))
        .filter(
          ([id, job]) =>
            id === "gate" || job.if === undefined || (typeof job.if === "string" && evaluateCondition(job.if, eventName, draft, changed)),
        )
        .map(([id]) => id);
      expect(selected).toEqual(
        isDraft
          ? ["changes", "setup", "check", "gate"]
          : changed
            ? [...jobs, "gate"]
            : ["changes", "mirror", "setup", "check", "unit", ...(eventName === "pull_request" ? [] : ["integration"]), "gate"],
      );
      expect(
        await gate(
          Object.fromEntries(jobs.filter((id) => !selected.includes(id)).map((id) => [id, "skipped"])),
          isDraft,
          eventName,
          outputsFor(changed ? pathFiltered : []),
        ),
      ).toEqual(isDraft ? draftFailure : { code: 0, stderr: "" });
    }
  }
});

test("a successful light run leaves a red required gate that cannot authorize the PR after it becomes ready", async () => {
  const skipped = Object.fromEntries(jobs.filter((id) => !["changes", "setup", "check"].includes(id)).map((id) => [id, "skipped"]));
  expect(workflow.jobs.gate?.if).toBe("always()");
  expect(workflow.jobs.check?.if).toBeUndefined();
  expect(await gate(skipped, true)).toEqual(draftFailure);
  // Even success in every job must not publish a successful draft gate for the head SHA.
  expect(await gate({}, true)).toEqual(draftFailure);
  expect(await gate(skipped)).toEqual({
    code: 1,
    stderr: "Jobs that did not pass: mirror (skipped), unit (skipped)",
  });
});

test("the gate passes when every job succeeded or a path-filtered job was skipped", async () => {
  expect(await gate({})).toEqual({ code: 0, stderr: "" });
  expect(await gate(Object.fromEntries(pathFiltered.map((id) => [id, "skipped"])))).toEqual({ code: 0, stderr: "" });
});

test("only pull requests and the queue of a line may skip integration; the queue of main and manual runs require it", async () => {
  expect(step?.env?.MAY_SKIP).not.toContain("integration");
  expect(step?.env?.PR_MAY_SKIP).toBe("integration=integrationtests");
  expect(await gate({ integration: "skipped" })).toEqual({ code: 0, stderr: "" });
  const condition = String(workflow.jobs.integration?.if);
  for (const needed of [true, false]) expect(evaluateCondition(condition, "merge_group", undefined, needed, line)).toBe(needed);
  expect(await gate({ integration: "skipped" }, false, "merge_group", outputsFor([]), line)).toEqual({ code: 0, stderr: "" });
  expect((await gate({ integration: "skipped" }, false, "merge_group", outputsFor(["integration"]), line)).code).toBe(1);
  expect(evaluateCondition(condition, "merge_group", undefined, false, "refs/heads/main")).toBeTrue();
  for (const event of ["merge_group", "workflow_dispatch"]) {
    expect(evaluateCondition(condition, event, undefined, false)).toBeTrue();
    expect(await gate({ integration: "skipped" }, false, event)).toEqual({
      code: 1,
      stderr: "Jobs that did not pass: integration (skipped)",
    });
    expect(await gate({ integration: "cancelled" }, false, event)).toEqual({
      code: 1,
      stderr: "Jobs that did not pass: integration (cancelled)",
    });
  }
});

test("a skipped job fails the gate when any output of changes asked for it, in a pull request and in the queue", async () => {
  for (const id of pathFiltered)
    for (const output of deciding[id] ?? []) {
      const outputs = { ...outputsFor([]), [output]: output === "bundles" ? "mail" : "true" };
      // Everything else that this output starts ran.
      expect({ id, output, ...(await gate({ [id]: "skipped" }, false, "pull_request", outputs)) }).toEqual({
        id,
        output,
        code: 1,
        stderr: `Jobs that did not pass: ${id} (skipped)`,
      });
    }
  expect(await gate({ webkit: "skipped" }, false, "merge_group", outputsFor(["webkit"]))).toEqual({
    code: 1,
    stderr: "Jobs that did not pass: webkit (skipped)",
  });
  // An output that is missing says nothing, so it excuses no skip. `bundles` is a list, and an empty one names no application.
  expect(await gate({ grids: "skipped", bundles: "skipped" }, false, "pull_request", {})).toEqual({
    code: 1,
    stderr: "Jobs that did not pass: grids (skipped)",
  });
});

/** The output `webkit` of `changes` in this event, after its step `filter` found out whether the selection holds such tests. */
const webkitFor = (event: object, selected: string) =>
  new Function("github", "steps", `return (${workflow.jobs.changes?.outputs.webkit?.slice(3, -2)})`)(
    { event: { merge_group: {}, ...event } },
    { filter: { outputs: { webkit: selected } } },
  );

test("the merge queue of main starts no WebKit job and its gate accepts that; every other run that needs WebKit requires it", async () => {
  const condition = String(workflow.jobs.webkit?.if);
  const starts = (eventName: string, webkit: string) =>
    new Function("github", "needs", `return (${condition})`)(
      { event_name: eventName, event: { pull_request: {} } },
      { changes: { outputs: { webkit } } },
    ) === true;
  const red = { code: 1, stderr: "Jobs that did not pass: webkit (skipped)" };
  for (const [name, eventName, event, runs] of [
    ["queue of main", "merge_group", { merge_group: { base_ref: "refs/heads/main" } }, false],
    ["queue of a line", "merge_group", { merge_group: { base_ref: "refs/heads/line/next" } }, true],
    // A line may be called like main, and its queue still keeps WebKit.
    ["queue of line/main", "merge_group", { merge_group: { base_ref: "refs/heads/line/main" } }, true],
    ["pull request", "pull_request", { pull_request: { draft: false } }, true],
    ["run by hand", "workflow_dispatch", {}, true],
  ] as const) {
    const webkit = webkitFor(event, "true");
    expect({ name, webkit, starts: starts(eventName, webkit) }).toEqual({ name, webkit: String(runs), starts: runs });
    const outputs = { ...outputsFor([]), webkit };
    expect({ name, ...(await gate({ webkit: "skipped" }, false, eventName, outputs)) }).toEqual({
      name,
      ...(runs ? red : { code: 0, stderr: "" }),
    });
    expect((await gate({ webkit: "failure" }, false, eventName, outputs)).code).toBe(1);
  }
  // A pull request without browser tests still runs none.
  expect(webkitFor({ pull_request: { draft: false } }, "false")).toBe("false");
});

test("only a pull request and the merge queue of a line may pass with a part of the tests", async () => {
  for (const workspaces of ["apps/cloud/services/mail", ""]) {
    const outputs = { ...outputsFor([]), workspaces };
    expect(await gate({}, false, "pull_request", outputs)).toEqual({ code: 0, stderr: "" });
    expect(await gate({}, false, "merge_group", outputs, line)).toEqual({ code: 0, stderr: "" });
    for (const [event, queue] of [
      ["merge_group", "refs/heads/main"],
      ["merge_group", "refs/heads/feature/line/x"],
      ["merge_group", ""],
      ["workflow_dispatch", ""],
      // A run started by hand on a line is no queue.
      ["workflow_dispatch", line],
    ] as const)
      expect({ event, queue, ...(await gate({}, false, event, outputs, queue)) }).toEqual({
        event,
        queue,
        code: 1,
        stderr: "This run tested only a part of the repository",
      });
  }
});

test("the gate fails on every other result and names the jobs", async () => {
  for (const result of ["failure", "cancelled", "abandoned", "timed_out", "neutral", ""]) {
    expect(await gate({ integration: result })).toEqual({ code: 1, stderr: `Jobs that did not pass: integration (${result})` });
  }
});

test("the UI build job does not repeat the unit shards' tests", () => {
  const commands = workflow.jobs.ui?.steps.map((step) => step.run ?? "");
  expect(commands).toBeDefined();
  expect(commands?.some((command) => /\bbun (?:run .*\btest\b|test\b)/.test(command))).toBeFalse();
});

test("the gate fails when a job that must always run was skipped", async () => {
  // setup failed, so check, unit, and integration were skipped behind it.
  expect(await gate({ setup: "failure", check: "skipped", unit: "skipped", integration: "skipped" })).toEqual({
    code: 1,
    stderr: "Jobs that did not pass: setup (failure), check (skipped), unit (skipped)",
  });
  // An abandoned `changes` skips every path-filtered job; only `changes` reveals it.
  expect(await gate({ changes: "abandoned", ...Object.fromEntries(pathFiltered.map((id) => [id, "skipped"])) })).toEqual({
    code: 1,
    stderr: "Jobs that did not pass: changes (abandoned)",
  });
  expect(await gate({ changes: "skipped" })).toEqual({ code: 1, stderr: "Jobs that did not pass: changes (skipped)" });
});

test("the gate fails when it got no job results", async () => {
  for (const results of ["", "{}", "[]", "null"]) {
    expect(await runGate(results)).toEqual({ code: 1, stderr: "The gate got no job results" });
  }
});

test("a .github file that a ci.yml step runs is a shared input, so changing it runs the jobs that use it", () => {
  const runs = Object.values(workflow.jobs).flatMap((job) => job.steps.map((step) => step.run ?? ""));
  const shared = runs.map((run) => /^\s*shared='([^']+)'$/m.exec(run)?.[1]).find(Boolean);
  if (!shared) throw new Error("the changes job no longer sets shared='<pattern>'");
  const files = new Set(runs.flatMap((run) => [...run.matchAll(/\.github\/[\w./-]+/g)].map(([path]) => path)));
  expect(files.size).toBeGreaterThan(0);
  expect([...files].filter((file) => !new RegExp(shared).test(file))).toEqual([]);
});

test("a failed merge group stops its run; a pull request and a passing merge group run every job", () => {
  const stops = (eventName: string, failed: boolean) =>
    new Function("failure", "github", `return (${stopCondition})`)(() => failed, { event_name: eventName }) === true;
  expect(stops("merge_group", true)).toBeTrue();
  expect(stops("merge_group", false)).toBeFalse();
  expect(stops("pull_request", true)).toBeFalse();
  expect(stops("workflow_dispatch", true)).toBeFalse();
  expect(stoppedJobs).toEqual(["check", "docs", "changes"]);
  for (const target of stoppedJobs) {
    const job = workflow.jobs[stopJobId(target)];
    expect(job?.needs).toEqual([target]);
    expect(job?.if).toBe(stopCondition);
    expect(job?.steps.map((step) => [step.uses, step.run])).toEqual([[undefined, stopCommand]]);
    // The gate never waits for a stop job, so a green run reports as soon as its jobs end.
    expect(jobs).not.toContain(stopJobId(target));
  }
});

test("the review lock runs in the merge queue only, before the first test and before the gate decides", () => {
  for (const [id, command] of Object.entries(lockCommands)) {
    const steps = workflow.jobs[id]?.steps ?? [];
    const lock = steps.findIndex((step) => step.run === command);
    expect(steps[lock]?.if).toBe(lockCondition);
    expect(lock).toBeLessThan(steps.findIndex((step) => step.run?.startsWith("set -euo pipefail")));
  }
  for (const [eventName, runs] of [
    ["merge_group", true],
    ["pull_request", false],
    ["workflow_dispatch", false],
  ] as const)
    expect(evaluateCondition(lockCondition, eventName)).toBe(runs);
  // Outside the queue the gate has one step left, the same as without the lock.
  const outside = workflow.jobs.gate?.steps.filter(({ if: condition = "true" }) => evaluateCondition(condition, "pull_request"));
  expect(outside).toEqual(step ? [step] : []);
  // A refused entry fails `changes`, so every job that needs it is skipped.
  expect(jobs.filter((id) => !workflow.jobs[id]?.needs.includes("changes"))).toEqual(["changes", "mirror", "setup", "check"]);
});

test("only the stop jobs may write actions; every other job keeps a read-only token for actions", () => {
  const writers = Object.entries(workflow.jobs)
    .filter(([, job]) => (job.permissions ?? workflow.permissions)?.actions === "write")
    .map(([id]) => id);
  expect(writers).toEqual(stoppedJobs.map(stopJobId));
  expect(workflow.permissions).toEqual({ contents: "read" });
});

test("ci.yml passes the rule", async () => {
  expect(await rule.run({ workspaceRoot, fix: false, flags: new Set() })).toEqual([]);
});

test("the rule rejects widening skip allowances or dropping draft guards", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-ci-drafts-"));
  try {
    await mkdir(join(root, ".github", "workflows"), { recursive: true });
    for (const [before, after, message] of [
      [
        "PR_MAY_SKIP: integration=integrationtests",
        "PR_MAY_SKIP: integration=integrationtests unit",
        "PR_MAY_SKIP lists unit, which it must not",
      ],
      ["MAY_SKIP: webkit", "MAY_SKIP: integration=integrationtests webkit", "integration may skip only through PR_MAY_SKIP"],
      [
        'if [[ "$EVENT" == pull_request || "$LINE_QUEUE" == true ]]; then MAY_SKIP="$MAY_SKIP $PR_MAY_SKIP"; fi',
        'MAY_SKIP="$MAY_SKIP $PR_MAY_SKIP"',
        "the gate must apply PR_MAY_SKIP only for a pull_request event and the merge queue of a line",
      ],
      // A name that a pull request writes, and the queue of main.
      ...[
        `github.event_name == 'merge_group' && contains(github.event.merge_group.head_commit.message, 'line/')`,
        "github.event_name == 'merge_group'",
      ].map((condition) => [
        `LINE_QUEUE: \${{ ${lineQueueCondition} }}`,
        `LINE_QUEUE: \${{ ${condition} }}`,
        "the gate step must set LINE_QUEUE by the event and the branch that the merge queue lands on, and by nothing else",
      ]),
      [
        '[[ "$EVENT" != pull_request && "$LINE_QUEUE" != true ]]',
        '[[ "$EVENT" == workflow_dispatch ]]',
        "the gate must fail outside pull_request events and the merge queue of a line when the tests were selected partially",
      ],
      [
        "!startsWith(github.event.merge_group.base_ref, 'refs/heads/line/')) || needs",
        "github.event_name != 'merge_group') || needs",
        "integration must run outside pull_request events and the merge queue of a line, regardless of the selection",
      ],
      ["MAY_SKIP: webkit", "MAY_SKIP: unit webkit", "MAY_SKIP lists unit, which it must not"],
      // Off in every queue, on in the queue of main, and off in every run.
      ...[
        webkitOutput.replace("github.event.merge_group.base_ref == 'refs/heads/main'", "github.event_name == 'merge_group'"),
        "${{ steps.filter.outputs.webkit }}",
        "'false'",
      ].map((output) => [
        `webkit: ${webkitOutput}`,
        `webkit: ${output}`,
        `changes must leave WebKit out in the merge queue of main only, with the output \`webkit: ${webkitOutput}\``,
      ]),
      ["docs=docs,ui,cloud", "docs=docs", "the gate must decide a skip of docs by the outputs its `if:` reads: docs=docs,ui,cloud"],
      [
        '.changes.outputs.workspaces == "all"',
        "true",
        "the gate must fail outside pull_request events and the merge queue of a line when the tests were selected partially",
      ],
      [
        "needs.changes.outputs.webkit == 'true')",
        "needs.changes.outputs.webkit == 'true' && github.event_name != 'merge_group')",
        "webkit must use only the full-CI condition and an optional path filter",
      ],
      [
        "needs.changes.outputs.webkit == 'true')",
        "needs.changes.outputs.webkit == 'true') && (github.event_name != 'merge_group')",
        "webkit must use only the full-CI condition and an optional path filter",
      ],
      [
        "  mirror:\n    if: github.event_name != 'pull_request' || github.event.pull_request.draft != true",
        "  mirror:",
        "mirror must use only the full-CI condition and an optional path filter",
      ],
      [
        "IS_DRAFT: ${{ github.event_name == 'pull_request' && github.event.pull_request.draft == true }}",
        "IS_DRAFT: ${{ github.event.pull_request.draft == true }}",
        "the gate step must restrict IS_DRAFT to an actual draft pull_request event",
      ],
      ["  stop-after-docs:\n", "  stop-docs-later:\n", "stop-after-docs must stop a failed merge group run after docs"],
      [`if: ${stopCondition}`, "if: failure()", `stop-after-check must run only with \`if: ${stopCondition}\``],
      ["    needs: check\n", "    needs: [check, setup]\n", "stop-after-check must need only check"],
      [
        "    steps:\n      - env:\n          GH_TOKEN",
        "    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n      - env:\n          GH_TOKEN",
        `stop-after-check must run one step, \`${stopCommand}\` with GH_TOKEN, and check out nothing`,
      ],
      [
        "    permissions:\n      actions: write\n",
        "    permissions:\n      actions: write\n      contents: read\n",
        "stop-after-check must have only `actions: write`",
      ],
      [
        "permissions:\n  contents: read\n\n",
        "permissions:\n  contents: read\n  actions: write\n\n",
        "ci.yml may grant `actions: write` only to its stop jobs, not to the workflow",
      ],
      [
        "  check:\n    needs: setup\n",
        "  check:\n    needs: setup\n    permissions:\n      actions: write\n",
        "check may not have `actions: write`; only the stop jobs may",
      ],
      [
        "        run: bun scripts/review-lock.ts\n",
        "        run: echo skipped\n",
        `changes must run \`${lockCommands.changes}\` with GH_TOKEN and \`if: ${lockCondition}\`, and fail with it`,
      ],
      [
        "        run: bun scripts/review-lock.ts --carried\n",
        "        continue-on-error: true\n        run: bun scripts/review-lock.ts --carried\n",
        `gate must run \`${lockCommands.gate}\` with GH_TOKEN and \`if: ${lockCondition}\`, and fail with it`,
      ],
      [
        "  images:\n    needs: [changes, mirror]",
        "  images:\n    needs: [mirror]",
        "images must need changes, so that no test starts before the review lock",
      ],
      [
        "    needs: [changes, mirror, setup, check,",
        "    needs: [changes, mirror, setup, check, stop-after-check,",
        "jobs.gate.needs lists stop-after-check, which it must not",
      ],
    ]) {
      expect(sourceText).toContain(before);
      await writeFile(join(root, ".github", "workflows", "ci.yml"), sourceText.replace(before, after));
      const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
      expect(findings.map((finding) => finding.message)).toContain(message);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports a gate that misses a job, allows a skip that is not a path filter, or hides a cascading skip", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-ci-gate-"));
  try {
    await mkdir(join(root, ".github", "workflows"), { recursive: true });
    await writeFile(
      join(root, ".github", "workflows", "ci.yml"),
      [
        "jobs:",
        "  changes: {}",
        "  check: { needs: changes, if: false }",
        "  lint: { needs: changes, if: \"github.event_name != 'merge_group'\" }",
        "  docs: { needs: changes, if: \"needs.changes.outputs.docs == 'true'\" }",
        "  ui: { needs: changes, if: \"needs.changes.outputs.ui == 'true'\" }",
        "  site: { needs: [changes, ui], if: \"needs.changes.outputs.site == 'true'\" }",
        "  gate:",
        "    needs: [changes, check, lint, docs, site]",
        "    steps:",
        "      - env: { RESULTS: '${{ toJSON(needs.docs) }}', MAY_SKIP: docs ui site check lint setup }",
      ].join("\n"),
    );
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map((finding) => finding.message)).toEqual([
      "jobs.gate must run with `if: always()`",
      "the gate step must set RESULTS to `${{ toJSON(needs) }}`",
      "the gate step must restrict IS_DRAFT to an actual draft pull_request event",
      "jobs.gate.needs is missing ui",
      "check may be skipped only by a path filter: its `if:` must read needs.changes.outputs and it must need changes",
      "lint may be skipped only by a path filter: its `if:` must read needs.changes.outputs and it must need changes",
      "lint must use only the full-CI condition and an optional path filter",
      "docs must use only the full-CI condition and an optional path filter",
      "ui must use only the full-CI condition and an optional path filter",
      "site must use only the full-CI condition and an optional path filter",
      "check must run for draft PRs too, without a job condition",
      "MAY_SKIP lists check, which it must not",
      "MAY_SKIP lists lint, which it must not",
      "MAY_SKIP lists setup, which it must not",
      "the gate must decide a skip of docs by the outputs its `if:` reads: docs=docs",
      "the gate must decide a skip of ui by the outputs its `if:` reads: ui=ui",
      "the gate must decide a skip of site by the outputs its `if:` reads: site=site",
      "the gate must fail outside pull_request events and the merge queue of a line when the tests were selected partially",
      "the gate step must set LINE_QUEUE by the event and the branch that the merge queue lands on, and by nothing else",
      "site needs ui, which may be skipped; a cascading skip would hide in the gate",
      `changes must run \`${lockCommands.changes}\` with GH_TOKEN and \`if: ${lockCondition}\`, and fail with it`,
      `gate must run \`${lockCommands.gate}\` with GH_TOKEN and \`if: ${lockCondition}\`, and fail with it`,
      "stop-after-check must stop a failed merge group run after check",
      "stop-after-docs must stop a failed merge group run after docs",
      "stop-after-changes must stop a failed merge group run after changes",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Gotenberg jobs keep rotating debug logs and inspect their exact container only on failure", () => {
  const diagnosticJob = z.object({
    services: z.object({ gotenberg: z.object({ env: z.object({ LOG_LEVEL: z.string() }), options: z.string() }) }),
    steps: z.array(
      z.object({
        name: z.string().optional(),
        if: z.string().optional(),
        "continue-on-error": z.boolean().optional(),
        "timeout-minutes": z.number().optional(),
        run: z.string().optional(),
      }),
    ),
  });
  const jobs = z.object({ jobs: z.object({ integration: diagnosticJob, grids: diagnosticJob }) }).parse(source).jobs;
  for (const job of [jobs.integration, jobs.grids]) {
    expect(job.services.gotenberg.env.LOG_LEVEL).toBe("debug");
    expect(job.services.gotenberg.options).toBe("--log-opt max-size=1m --log-opt max-file=2");
    const step = job.steps.find((step) => step.name === "Print Gotenberg container state on failure");
    expect(step).toMatchObject({ if: "failure()", "continue-on-error": true, "timeout-minutes": 1 });
    expect(step?.run).toBe(
      "docker inspect --format '{{.State.Status}} oom={{.State.OOMKilled}} exit={{.State.ExitCode}} restarts={{.RestartCount}}' ${{ job.services.gotenberg.id }}",
    );
  }
});
