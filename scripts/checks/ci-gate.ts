import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Finding, Rule } from "./rule";

/** The parts of ci.yml the gate depends on. Actions turns every `env` value into a string. */
const permissionsSchema = z.record(z.string(), z.string()).optional();

export const workflowSchema = z.object({
  permissions: permissionsSchema,
  jobs: z.record(
    z.string(),
    z.object({
      needs: z.union([z.string().transform((id) => [id]), z.array(z.string())]).default([]),
      if: z.union([z.string(), z.boolean()]).optional(),
      outputs: z.record(z.string(), z.string()).default({}),
      permissions: permissionsSchema,
      steps: z
        .array(
          z.object({
            if: z.string().optional(),
            "continue-on-error": z.unknown().optional(),
            uses: z.string().optional(),
            env: z.record(z.string(), z.coerce.string()).optional(),
            run: z.string().optional(),
          }),
        )
        .default([]),
    }),
  ),
});

type Workflow = z.infer<typeof workflowSchema>;

type Job = Workflow["jobs"][string];

const draftCondition = "github.event_name == 'pull_request' && github.event.pull_request.draft == true";
const fullCiCondition = "github.event_name != 'pull_request' || github.event.pull_request.draft != true";
const fullCiPrefix = `(${fullCiCondition}) && (`;
/** The merge queue of a line, by the branch that GitHub names in the event: no pull request can write it. */
const lineQueue = "startsWith(github.event.merge_group.base_ref, 'refs/heads/line/')";
export const lineQueueCondition = `github.event_name == 'merge_group' && ${lineQueue}`;
const prIntegrationFilter = `(github.event_name != 'pull_request' && !${lineQueue}) || needs.changes.outputs.integrationtests == 'true'`;
const wholeRunCheck = `if [[ "$EVENT" != pull_request && "$LINE_QUEUE" != true ]]; then
  jq -e '.changes.result != "success" or .changes.outputs.workspaces == "all"' <<<"$RESULTS" >/dev/null ||`;
const prSkipStatement = 'if [[ "$EVENT" == pull_request || "$LINE_QUEUE" == true ]]; then MAY_SKIP="$MAY_SKIP $PR_MAY_SKIP"; fi';
const lightJobs = ["changes", "setup", "check"];
const pathFilter =
  /^(?:needs\.changes\.outputs\.[a-z]+ == 'true'(?: \|\| needs\.changes\.outputs\.[a-z]+ == 'true')*|needs\.changes\.outputs\.bundles != '')$/;
const hasDraftPrefix = (condition: string) => condition.startsWith(fullCiPrefix) && condition.endsWith(")");
const isPathFiltered = (job: Job) => {
  if (!job.needs.includes("changes") || typeof job.if !== "string") return false;
  const condition = hasDraftPrefix(job.if) ? job.if.slice(fullCiPrefix.length, -1) : job.if;
  return pathFilter.test(condition) || condition === prIntegrationFilter;
};
const isDraftFiltered = (job: Job) =>
  typeof job.if === "string" && (job.if === fullCiCondition || (hasDraftPrefix(job.if) && isPathFiltered(job)));

/**
 * A failed merge group cannot merge, so a small job cancels the rest of its run after the jobs that
 * fail early while the test shards still run. Pull requests run every job. The stop jobs alone may
 * write actions: they check out nothing and run one command.
 */
export const stoppedJobs = ["check", "docs", "changes"];
export const stopJobId = (id: string) => `stop-after-${id}`;
export const stopCondition = "failure() && github.event_name == 'merge_group'";
export const stopCommand = 'gh run cancel "$GITHUB_RUN_ID" --repo "$GITHUB_REPOSITORY"';
const stopJobIds = stoppedJobs.map(stopJobId);
const stopJobFindings = (id: string, job: Job | undefined, target: string): string[] => {
  if (!job) return [`${id} must stop a failed merge group run after ${target}`];
  const [step, ...rest] = job.steps;
  const permissions = Object.entries(job.permissions ?? {});
  return [
    ...(job.needs.length === 1 && job.needs[0] === target ? [] : [`${id} must need only ${target}`]),
    ...(job.if === stopCondition ? [] : [`${id} must run only with \`if: ${stopCondition}\``]),
    ...(permissions.length === 1 && job.permissions?.actions === "write" ? [] : [`${id} must have only \`actions: write\``]),
    ...(step && rest.length === 0 && !step.uses && step.run === stopCommand && step.env?.GH_TOKEN === "${{ github.token }}"
      ? []
      : [`${id} must run one step, \`${stopCommand}\` with GH_TOKEN, and check out nothing`]),
  ];
};

/**
 * The review lock (scripts/review-lock.ts) runs before any test and again before the gate turns green, in the merge
 * queue only. This rule keeps a change from dropping it by accident: the queue runs the workflow of the entry itself.
 * A revert of the lock takes this part back too, so it still lands.
 */
export const lockCondition = "github.event_name == 'merge_group'";
export const lockCommands = { changes: "bun scripts/review-lock.ts", gate: "bun scripts/review-lock.ts --carried" };
const lockFindings = (id: string, command: string, job: Job | undefined): string[] => {
  const step = job?.steps.find(({ run }) => run === command);
  return step?.if === lockCondition && step["continue-on-error"] === undefined && step.env?.GH_TOKEN === "${{ github.token }}"
    ? []
    : [`${id} must run \`${command}\` with GH_TOKEN and \`if: ${lockCondition}\`, and fail with it`];
};

/**
 * The output of `changes` that starts WebKit, which the job and the gate both read. It is off in the merge queue of main
 * and nowhere else: nightly.yml runs the full set there, and the queue of a line keeps it.
 */
export const webkitOutput = "${{ github.event.merge_group.base_ref == 'refs/heads/main' && 'false' || steps.filter.outputs.webkit }}";

/** `docs=docs,ui,cloud`: the job that may be skipped, and the outputs of `changes` that decide it. */
const skipEntries = (value = "") => new Map(value.split(" ").flatMap((entry) => (entry ? [entry.split("=") as [string, string?]] : [])));
/** The outputs of `changes` that a job's `if:` reads, as `MAY_SKIP` lists them. */
const readOutputs = (job: Job) => [...String(job.if).matchAll(/needs\.changes\.outputs\.([a-z]+)/g)].map(([, name]) => name).join(",");

const differences = (subject: string, expected: string[], actual: string[]): string[] => [
  ...expected.filter((id) => !actual.includes(id)).map((id) => `${subject} is missing ${id}`),
  ...actual.filter((id) => !expected.includes(id)).map((id) => `${subject} lists ${id}, which it must not`),
];

/** The step that decides the required `gate` status check. */
export const gateStep = (workflow: Workflow) => workflow.jobs.gate?.steps.find((step) => step.env?.MAY_SKIP !== undefined);

/**
 * `gate` is the only required status check, so it must see every job and
 * accept a skip only where the job's own path filter caused it. Draft gates
 * always fail so a light result cannot authorize a PR after it becomes ready. The gate
 * compares each skip with the outputs of `changes`, to find a job that was skipped although
 * it was needed. It demands the full test selection, except in a pull request and in the merge queue of a line. A skip that
 * cascades from a failed or abandoned upstream job is then always visible as
 * that upstream job's result. The stop jobs are not gate inputs; see
 * `stoppedJobs`.
 */
export const rule: Rule = {
  name: "ci-gate",
  description:
    "the CI gate needs every job and the review lock, allows only path-filter skips outside draft PRs, and a failed merge group stops early",
  run: async ({ workspaceRoot }) => {
    const file = join(workspaceRoot, ".github", "workflows", "ci.yml");
    const parsed = workflowSchema.safeParse(Bun.YAML.parse(readFileSync(file, "utf8")));
    if (!parsed.success) return [{ file, message: `ci.yml has an unexpected shape:\n${z.prettifyError(parsed.error)}` }];
    const workflow = parsed.data;
    const jobs = Object.entries(workflow.jobs).filter(([id]) => id !== "gate" && !stopJobIds.includes(id));
    const gate = workflow.jobs.gate;
    const step = gateStep(workflow);
    if (!gate || !step?.env?.MAY_SKIP) return [{ file, message: "jobs.gate needs a step with a MAY_SKIP environment variable" }];

    const alwaysMaySkip = [...skipEntries(step.env.MAY_SKIP).keys()];
    const prMaySkip = [...skipEntries(step.env.PR_MAY_SKIP).keys()];
    const maySkip = [...alwaysMaySkip, ...prMaySkip];
    const deciding = new Map([...skipEntries(step.env.MAY_SKIP), ...skipEntries(step.env.PR_MAY_SKIP)]);
    const messages = [
      ...(workflow.jobs.integration
        ? [
            ...differences("PR_MAY_SKIP", ["integration"], prMaySkip),
            ...(alwaysMaySkip.includes("integration") ? ["integration may skip only through PR_MAY_SKIP"] : []),
            ...(step.env.EVENT === "${{ github.event_name }}" && step.run?.includes(prSkipStatement)
              ? []
              : ["the gate must apply PR_MAY_SKIP only for a pull_request event and the merge queue of a line"]),
            ...(workflow.jobs.integration.if === `${fullCiPrefix}${prIntegrationFilter})`
              ? []
              : ["integration must run outside pull_request events and the merge queue of a line, regardless of the selection"]),
          ]
        : []),
      ...(workflow.jobs.webkit && workflow.jobs.changes?.outputs.webkit !== webkitOutput
        ? [`changes must leave WebKit out in the merge queue of main only, with the output \`webkit: ${webkitOutput}\``]
        : []),
      ...(gate.if === "always()" ? [] : ["jobs.gate must run with `if: always()`"]),
      ...(step.env.RESULTS === "${{ toJSON(needs) }}" ? [] : ["the gate step must set RESULTS to `${{ toJSON(needs) }}`"]),
      ...(step.env.IS_DRAFT === "${{ " + draftCondition + " }}"
        ? []
        : ["the gate step must restrict IS_DRAFT to an actual draft pull_request event"]),
      ...differences(
        "jobs.gate.needs",
        jobs.map(([id]) => id),
        gate.needs,
      ),
      ...jobs
        .filter(([, job]) => job.if !== undefined && !isPathFiltered(job) && !isDraftFiltered(job))
        .map(([id]) => `${id} may be skipped only by a path filter: its \`if:\` must read needs.changes.outputs and it must need changes`),
      ...jobs
        .filter(([id, job]) => !lightJobs.includes(id) && !isDraftFiltered(job))
        .map(([id]) => `${id} must use only the full-CI condition and an optional path filter`),
      ...jobs
        .filter(([id, job]) => lightJobs.includes(id) && job.if !== undefined)
        .map(([id]) => `${id} must run for draft PRs too, without a job condition`),
      ...differences(
        "MAY_SKIP",
        jobs.filter(([, job]) => isPathFiltered(job)).map(([id]) => id),
        maySkip,
      ),
      ...jobs
        .filter(([id, job]) => isPathFiltered(job) && maySkip.includes(id) && deciding.get(id) !== readOutputs(job))
        .map(([id, job]) => `the gate must decide a skip of ${id} by the outputs its \`if:\` reads: ${id}=${readOutputs(job)}`),
      ...(step.run?.replace(/\n +/g, "\n  ").includes(wholeRunCheck)
        ? []
        : ["the gate must fail outside pull_request events and the merge queue of a line when the tests were selected partially"]),
      ...(step.env.LINE_QUEUE === "${{ " + lineQueueCondition + " }}"
        ? []
        : ["the gate step must set LINE_QUEUE by the event and the branch that the merge queue lands on, and by nothing else"]),
      ...jobs
        .filter(([id]) => maySkip.includes(id))
        .flatMap(([id, job]) =>
          job.needs
            .filter((need) => maySkip.includes(need))
            .map((need) => `${id} needs ${need}, which may be skipped; a cascading skip would hide in the gate`),
        ),
      ...Object.entries(lockCommands).flatMap(([id, command]) => lockFindings(id, command, workflow.jobs[id])),
      // setup and check run no tests and mirror only copies images, so these may start early.
      ...jobs
        .filter(([id, job]) => ![...lightJobs, "mirror"].includes(id) && !job.needs.includes("changes"))
        .map(([id]) => `${id} must need changes, so that no test starts before the review lock`),
      ...stoppedJobs.flatMap((target) => stopJobFindings(stopJobId(target), workflow.jobs[stopJobId(target)], target)),
      ...(workflow.permissions?.actions === "write"
        ? ["ci.yml may grant `actions: write` only to its stop jobs, not to the workflow"]
        : []),
      ...[...jobs, ["gate", gate] as const]
        .filter(([, job]) => job.permissions?.actions === "write")
        .map(([id]) => `${id} may not have \`actions: write\`; only the stop jobs may`),
    ];
    return messages.map((message): Finding => ({ file, message }));
  },
};
