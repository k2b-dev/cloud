/**
 * The operator's questions, asked of a real database: what ran, why, what is
 * stuck, and how far behind. These are the findings that stayed invisible while
 * each app kept its own runs.
 */
import { expect, test } from "bun:test";
import { migrate } from "../../../../../apps/cloud/services/core/src/migrate/core/workflows";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { createWorkflowIntegrationFixture } from "../../../test/workflows/integration-fixture";
import { sql } from "../../runtime/clients";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import type { WorkflowBoundPlan } from "../contracts";
import { createWorkflow, publishWorkflowVersion } from "./definitions";
import { emitWorkflowEvent } from "./events";
import {
  getWorkflowRun,
  listStrandedWorkflowEffects,
  listWorkflowFamilies,
  listWorkflowRuns,
  listWorkflowRunTimeline,
  workflowHealth,
} from "./observability";
import { expireWorkflowEventPayloads } from "./retention";
import { beginWorkflowEffect, claimWorkflowRun, createChildWorkflowRuns, createWorkflowRuntimeRepository, finishWorkflowRun } from "./runs";

const NOW = new Date("2026-06-15T12:00:00.000Z");

let readiness: Promise<boolean> | null = null;
const ready = (): Promise<boolean> => {
  readiness ??= (async () => {
    await migrate();
    expect(await settleBackgroundIndexBuilds()).toBe(true);
    const [row] = await sql<{ run: string | null }[]>`SELECT to_regclass('workflows.run')::text AS run`;
    return Boolean(row?.run);
  })();
  return readiness;
};

const hex = (seed: string) => new Bun.CryptoHasher("sha256").update(seed).digest("hex");
const PLAN: WorkflowBoundPlan = {
  schemaVersion: 2,
  languageId: "probe",
  languageVersion: 1,
  sourceHash: hex("source"),
  manifestHash: hex("manifest"),
  catalogHash: hex("catalog"),
  actionPolicies: {},
  inputs: [],
  triggers: [],
  steps: [],
  bindings: {},
};
const testData = createWorkflowIntegrationFixture();

const listening = async (appId: string, eventType: string, definition = { key: "wf", name: "Nightly digest" }) => {
  const scopeId = testData.scope(appId);
  const workflow = await createWorkflow({ appId, scopeId, ...definition, author: { kind: "system" } });
  await publishWorkflowVersion({
    workflowId: workflow.id,
    source: "on: probe\nsteps: []",
    plan: PLAN,
    effectBudget: { emails: 10 },
    author: { kind: "system" },
    activations: [{ key: "t0", eventType }],
  });
  return { scopeId, workflowId: workflow.id };
};

const step = (runId: string, generation: number, key: string) => ({
  runId,
  executionGeneration: generation,
  mode: "execute" as const,
  workflowId: "unused",
  sourceHash: "unused",
  idempotencyKey: "unused",
  key,
  sourcePath: ["steps", 0],
  iterationPath: [],
  path: ["steps", 0],
  kind: "action" as const,
  action: "probe.send",
});

suiteFor("database")("workflow observability", () => {
  test("a run detail says what caused it, what it did and what it spent", async () => {
    expect(await ready()).toBe(true);
    const { scopeId } = await listening("probe", "probe.detail");
    const emission = await emitWorkflowEvent(
      { appId: "probe", scopeId, type: "probe.detail", data: { rowId: "r-7" } },
      { dispatch: "now" },
    );
    const runId = emission.runIds[0]!;

    const claim = await claimWorkflowRun({ worker: "w1", runId });
    const journal = createWorkflowRuntimeRepository();
    const sending = step(runId, claim!.executionGeneration, "send");
    await journal.startStep(sending);
    await journal.finishStep(sending, { mode: "execute", outcome: { state: "completed", output: { id: "m-1" } } });
    await finishWorkflowRun(claim!, { state: "succeeded", result: { sent: 1 } });

    const detail = await getWorkflowRun(runId);
    expect(detail?.state).toBe("succeeded");
    expect(detail?.workflowName).toBe("Nightly digest");
    // The cause, not a channel enum — this is what "why did this run" reads.
    expect(detail?.eventType).toBe("probe.detail");
    expect(detail?.eventData).toEqual({ rowId: "r-7" });
    expect(detail?.eventPayloadExpired).toBe(false);
    expect(detail?.revision).toBe(1);
    expect(detail?.effectBudget).toEqual({ emails: 10 });
    expect(detail?.steps.map((s) => [s.stepKey, s.state])).toEqual([["send", "completed"]]);
    expect(detail?.steps[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });

  test("children stay out of the list until you open their parent", async () => {
    expect(await ready()).toBe(true);
    const { scopeId, workflowId } = await listening("probe", "probe.fanout");
    const emission = await emitWorkflowEvent({ appId: "probe", scopeId, type: "probe.fanout" }, { dispatch: "now" });
    const parentId = emission.runIds[0]!;
    const [version] = await sql<{ id: string }[]>`SELECT id FROM workflows.version WHERE workflow_id = ${workflowId}::uuid`;

    await createChildWorkflowRuns(
      { runId: parentId, stepKey: "each" },
      Array.from({ length: 5 }, (_, index) => ({
        appId: "probe",
        scopeId,
        workflowId,
        workflowVersionId: version!.id,
        mode: "execute" as const,
        authorization: {},
        idempotencyKey: `child-${index}`,
        occurredAt: new Date(),
      })),
    );

    // Five thousand children would drown a run list; the parent carries them
    // as a count instead.
    const listed = await listWorkflowRuns({ scopeId });
    expect(listed.map((run) => run.id)).toEqual([parentId]);
    expect((await getWorkflowRun(parentId))?.children.queued).toBe(5);
    expect(await listWorkflowRuns({ scopeId, includeChildren: true })).toHaveLength(6);
  });

  test("an effect that escaped is listed with its age", async () => {
    expect(await ready()).toBe(true);
    const appId = `stranded-${crypto.randomUUID().slice(0, 8)}`;
    const { scopeId } = await listening(appId, "probe.stranded");
    const emission = await emitWorkflowEvent({ appId, scopeId, type: "probe.stranded" }, { dispatch: "now" });
    const runId = emission.runIds[0]!;

    const claim = await claimWorkflowRun({ worker: "w1", runId });
    const journal = createWorkflowRuntimeRepository();
    const sending = step(runId, claim!.executionGeneration, "send");
    await journal.startStep(sending);
    await beginWorkflowEffect(sending, `workflow:${runId}:step:send`);

    const stranded = await listStrandedWorkflowEffects({ appId });
    expect(stranded).toHaveLength(1);
    expect(stranded[0]).toMatchObject({ runId, stepKey: "send", effectState: "executing", action: "probe.send" });
    expect(stranded[0]?.ageMs).toBeGreaterThanOrEqual(0);

    // Two effects in one run can share a timestamp across a page boundary.
    const other = step(runId, claim!.executionGeneration, "archive");
    await journal.startStep(other);
    await beginWorkflowEffect(other, `workflow:${runId}:step:archive`);
    await sql`UPDATE workflows.step_outcome SET effect_started_at = ${NOW} WHERE run_id = ${runId}`;
    const keys = [];
    for (const offset of [0, 1]) {
      const [effect] = await listStrandedWorkflowEffects({ appId, limit: 1, offset });
      keys.push(effect?.stepKey);
    }
    expect(keys).toEqual(["archive", "send"]);
  });

  test("health answers 'is anything broken' per app in one pass", async () => {
    expect(await ready()).toBe(true);
    const appId = `health-${crypto.randomUUID().slice(0, 8)}`;
    const { scopeId } = await listening(appId, "probe.health");

    const failed = await emitWorkflowEvent({ appId, scopeId, type: "probe.health", dedupeKey: "a" }, { dispatch: "now" });
    const claim = await claimWorkflowRun({ worker: "w1", runId: failed.runIds[0]! });
    await finishWorkflowRun(claim!, { state: "failed", error: { message: "provider refused" } });

    // An event nobody listens for, left undispatched: the silent failure.
    await emitWorkflowEvent({ appId, scopeId, type: "probe.unheard" });

    const health = (await workflowHealth()).find((entry) => entry.appId === appId);
    expect(health?.runs.failed).toBe(1);
    expect(health?.undispatchedEvents).toBe(1);
    expect(health?.oldestUndispatchedMs).toBeGreaterThanOrEqual(0);
  });

  test("a run that started long after its cause reports the lag", async () => {
    expect(await ready()).toBe(true);
    const appId = `lag-${crypto.randomUUID().slice(0, 8)}`;
    const { scopeId } = await listening(appId, "probe.lag");

    // The occurrence is an hour old by the time anything picks it up — the
    // schedule drift an operator is trying to see.
    const emission = await emitWorkflowEvent(
      { appId, scopeId, type: "probe.lag", occurredAt: new Date(Date.now() - 3_600_000) },
      { dispatch: "now" },
    );
    await claimWorkflowRun({ worker: "w1", runId: emission.runIds[0]! });

    const [run] = await listWorkflowRuns({ appId });
    expect(run?.startLagMs).toBeGreaterThan(3_500_000);
    expect((await workflowHealth()).find((entry) => entry.appId === appId)?.worstStartLagMs).toBeGreaterThan(3_500_000);
  });

  test("families summarize runs while the timeline stays bounded and honest", async () => {
    expect(await ready()).toBe(true);
    const appId = `families-${crypto.randomUUID().slice(0, 8)}`;
    const { scopeId, workflowId } = await listening(appId, "probe.family");

    const succeeded = await emitWorkflowEvent({ appId, scopeId, type: "probe.family", dedupeKey: "succeeded" }, { dispatch: "now" });
    const succeededClaim = await claimWorkflowRun({ worker: "w1", runId: succeeded.runIds[0]! });
    await finishWorkflowRun(succeededClaim!, { state: "succeeded", result: { ok: true } });

    const failed = await emitWorkflowEvent({ appId, scopeId, type: "probe.family", dedupeKey: "failed" }, { dispatch: "now" });
    const failedClaim = await claimWorkflowRun({ worker: "w1", runId: failed.runIds[0]! });
    await finishWorkflowRun(failedClaim!, { state: "failed", error: { message: "provider refused" } });

    const queued = await emitWorkflowEvent(
      {
        appId,
        scopeId,
        type: "probe.family",
        dedupeKey: "queued",
        occurredAt: new Date(Date.now() - 600_000),
      },
      { dispatch: "now" },
    );
    await sql`
      UPDATE workflows.run
      SET created_at = CASE
        WHEN id = ${succeeded.runIds[0]!}::uuid THEN now() - INTERVAL '20 minutes'
        WHEN id = ${queued.runIds[0]!}::uuid THEN now() - INTERVAL '10 minutes'
        ELSE now()
      END
      WHERE id IN (${succeeded.runIds[0]!}::uuid, ${failed.runIds[0]!}::uuid, ${queued.runIds[0]!}::uuid)
    `;

    expect(await getWorkflowRun(queued.runIds[0]!)).toMatchObject({ appId, workflowId, state: "queued" });
    expect(await listWorkflowRuns({ appId, workflowId })).toHaveLength(3);
    const [family] = await listWorkflowFamilies({ appId, workflowId });
    expect(family).toMatchObject({
      appId,
      workflowId,
      workflowName: "Nightly digest",
      runs: 3,
      failed: 1,
      active: 1,
      needsAttention: 0,
      latestState: "failed",
      eventTypes: ["probe.family"],
    });
    expect(family?.avgDurationMs).toBeGreaterThanOrEqual(0);
    expect(family?.p99DurationMs).toBeGreaterThanOrEqual(0);
    expect(family?.oldestQueuedAt).toBeInstanceOf(Date);

    const timeline = await listWorkflowRunTimeline({ appId, workflowId }, { limit: 2 });
    expect(timeline.total).toBe(3);
    expect(timeline.runs).toHaveLength(2);

    const health = (await workflowHealth()).find((entry) => entry.appId === appId);
    expect(health?.oldestQueuedMs).toBeGreaterThan(500_000);
  });

  test("valid recent-run indexes support ordered top-level timelines in two statements", async () => {
    expect(await ready()).toBe(true);
    // Migration starts these builds in the background. Check the completed schema, not the planner's choice.
    const indexes = await sql<{ indexname: string; valid: boolean; indexdef: string }[]>`
      SELECT indexes.indexname, state.indisvalid AND state.indisready AND state.indislive AS valid, indexes.indexdef
      FROM pg_catalog.pg_indexes indexes
      JOIN pg_catalog.pg_index state ON state.indexrelid = to_regclass(format('%I.%I', indexes.schemaname, indexes.indexname))
      WHERE indexes.schemaname = 'workflows' AND indexes.tablename = 'run'
        AND indexes.indexname IN ('idx_workflows_run_recent', 'idx_workflows_run_app_recent')
      ORDER BY indexes.indexname
    `;
    expect(indexes).toEqual([
      {
        indexname: "idx_workflows_run_app_recent",
        valid: true,
        indexdef:
          "CREATE INDEX idx_workflows_run_app_recent ON workflows.run USING btree (app_id, created_at DESC, id DESC) WHERE (parent_run_id IS NULL)",
      },
      {
        indexname: "idx_workflows_run_recent",
        valid: true,
        indexdef:
          "CREATE INDEX idx_workflows_run_recent ON workflows.run USING btree (created_at DESC, id DESC) WHERE (parent_run_id IS NULL)",
      },
    ]);
    const appId = `recent-${crypto.randomUUID()}`;
    const otherAppId = `recent-other-${crypto.randomUUID()}`;
    const runIds: string[] = [];
    for (const owner of [appId, otherAppId]) {
      const { scopeId } = await listening(owner, "probe.recent");
      for (const key of ["older", "newer"]) {
        const emission = await emitWorkflowEvent({ appId: owner, scopeId, type: "probe.recent", dedupeKey: key }, { dispatch: "now" });
        const runId = emission.runIds[0]!;
        await sql`UPDATE workflows.run SET created_at = ${new Date(NOW.getTime() + runIds.length * 1_000)} WHERE id = ${runId}::uuid`;
        runIds.push(runId);
      }
    }

    const meter = await meterSql();
    try {
      // Guard the public result and SQL budget, not a planner choice on a tiny table.
      // The sample and the count of the window cost two statements, nothing per run.
      for (const filter of [{}, { appId }]) {
        expect(
          await meter.during(async () => {
            const timeline = await listWorkflowRunTimeline(filter, { limit: 500 });
            const expected = filter.appId ? runIds.slice(0, 2).reverse() : [...runIds].reverse();
            expect(timeline.runs.filter((run) => runIds.includes(run.id)).map((run) => run.id)).toEqual(expected);
            expect(timeline.runs.every((run) => run.parentRunId === null)).toBe(true);
            if (filter.appId) {
              expect(timeline.total).toBe(2);
              expect(timeline.runs).toHaveLength(2);
            } else {
              expect(timeline.total).toBeGreaterThanOrEqual(runIds.length);
            }
          }),
        ).toHaveLength(2);
      }
    } finally {
      await meter.close();
    }
  });

  test("run details distinguish expired event data from a missing event", async () => {
    expect(await ready()).toBe(true);
    const appId = `expired-detail-${crypto.randomUUID()}`;
    const { scopeId } = await listening(appId, "probe.expired-detail");
    const emission = await emitWorkflowEvent(
      { appId, scopeId, type: "probe.expired-detail", data: { body: "original" } },
      { dispatch: "now" },
    );
    const runId = emission.runIds[0]!;
    expect(await getWorkflowRun(runId)).toMatchObject({ eventData: { body: "original" }, eventPayloadExpired: false });
    const finishedAt = new Date(NOW.getTime() - 31 * 86_400_000);
    const occurredAt = new Date(NOW.getTime() - 90 * 86_400_000);
    const claim = await claimWorkflowRun({ worker: "w1", runId });
    await finishWorkflowRun(claim!, { state: "succeeded" });
    await sql`UPDATE workflows.event SET dispatched_at = ${finishedAt}, occurred_at = ${occurredAt}, created_at = ${occurredAt}
      WHERE id = ${emission.eventId}::uuid`;

    await expireWorkflowEventPayloads({ now: NOW });
    expect(await getWorkflowRun(runId)).toMatchObject({ eventData: null, eventPayloadExpired: true, inputs: { body: "original" } });

    await sql`UPDATE workflows.run SET event_id = NULL WHERE id = ${runId}::uuid`;
    expect(await getWorkflowRun(runId)).toMatchObject({ eventId: null, eventData: null, eventPayloadExpired: false });
  });

  test("a set of states and a name search filter before the page, in one statement each", async () => {
    expect(await ready()).toBe(true);
    const appId = `states-${crypto.randomUUID().slice(0, 8)}`;
    const { scopeId, workflowId } = await listening(appId, "probe.states");
    const runIds: string[] = [];
    for (const key of ["failed", "attention", "queued", "waiting", "done"]) {
      const emission = await emitWorkflowEvent({ appId, scopeId, type: "probe.states", dedupeKey: key }, { dispatch: "now" });
      runIds.push(emission.runIds[0]!);
    }
    const [failedRun, attentionRun, queuedRun, waitingRun, doneRun] = runIds;
    await sql`
      UPDATE workflows.run
      SET state = CASE id
        WHEN ${failedRun!}::uuid THEN 'failed'
        WHEN ${attentionRun!}::uuid THEN 'needs_attention'
        WHEN ${queuedRun!}::uuid THEN 'queued'
        WHEN ${waitingRun!}::uuid THEN 'waiting'
        ELSE 'succeeded'
      END
      WHERE workflow_id = ${workflowId}::uuid
    `;
    expect(doneRun).toBeDefined();

    // Two pages of one: both states that need someone arrive, none is lost to a page of other states.
    const needSomeone = [
      ...(await listWorkflowRuns({ appId, states: ["failed", "needs_attention"], limit: 1, offset: 0 })),
      ...(await listWorkflowRuns({ appId, states: ["failed", "needs_attention"], limit: 1, offset: 1 })),
    ];
    expect(needSomeone.map((run) => run.id).sort()).toEqual([failedRun!, attentionRun!].sort());
    // an empty set names no state, so no run matches it
    expect(await listWorkflowRuns({ appId, states: [] })).toEqual([]);
    expect((await listWorkflowRuns({ appId, states: ["queued", "waiting"] })).map((run) => run.id).sort()).toEqual(
      [queuedRun!, waitingRun!].sort(),
    );

    // A name the search asks for is found even when other definitions fill the limit first.
    for (const index of [1, 2, 3]) {
      const other = await listening(appId, `probe.other${index}`, { key: `other-${index}`, name: `Other digest ${index}` });
      await emitWorkflowEvent({ appId, scopeId: other.scopeId, type: `probe.other${index}` }, { dispatch: "now" });
    }
    // the others need someone, so they sort first and fill a limit of one without the search
    await sql`UPDATE workflows.run SET state = 'needs_attention' WHERE app_id = ${appId} AND workflow_id <> ${workflowId}::uuid`;
    expect((await listWorkflowFamilies({ appId, limit: 1 })).map((family) => family.workflowId)).not.toEqual([workflowId]);
    const searched = await listWorkflowFamilies({ appId, search: "NIGHTLY", limit: 1 });
    expect(searched.map((family) => family.workflowId)).toEqual([workflowId]);
    expect(await listWorkflowFamilies({ appId, search: "100%_", limit: 5 })).toEqual([]);

    const meter = await meterSql();
    try {
      expect(await meter.during(() => listWorkflowRuns({ appId, states: ["failed", "needs_attention"], limit: 20 }))).toHaveLength(1);
      expect(await meter.during(() => listWorkflowFamilies({ appId, search: "digest", limit: 20 }))).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });
});
