import { formatDurationMs, formatNumber, formatPercent, formatRelative } from "@k2b/cloud/shared";
import type { WorkflowRunState } from "@k2b/cloud/workflows";
import { listStrandedWorkflowEffects, listUndispatchedWorkflowEvents, listWorkflowFamilies } from "@k2b/cloud/workflows/store";
import { type GatewayOpsMessages, gatewayOpsMessages } from "../../messages";
import { FINDINGS_PER_PAGE, RUNS_PER_PAGE, type WindowFilter, type WorkflowView } from "./filters";
import { eventState, LAG_WARN_MS } from "./presentation";
import { workflowRunsHref, workflowsHref } from "./query";

export type Worded = { label: string; status: "ok" | "warn" | "bad" | null };
export type FamilyView = {
  key: string;
  name: string;
  meta: string;
  latest: Worded;
  runs: string;
  failed: string;
  failedBad: boolean;
  runtime: string;
  backlog: string;
  backlogWarn: boolean;
  activity: string;
  href: string;
};
export type EffectView = {
  key: string;
  workflow: string;
  app: string;
  step: string;
  action: string;
  state: Worded;
  age: string;
  href: string;
};
export type EventView = {
  key: string;
  type: string;
  app: string;
  scope: string;
  state: Worded;
  attempts: string;
  occurred: string;
  error: string;
};
const STATUS: Record<string, Worded["status"]> = {
  succeeded: "ok",
  completed: "ok",
  planned: "ok",
  terminal: "ok",
  failed: "bad",
  needs_attention: "warn",
  waiting: "warn",
  unsupported: "warn",
  indeterminate: "warn",
  ambiguous: "warn",
};

export const stateLabel = (state: string, t: GatewayOpsMessages): string => {
  if (state === "queued") return t.queued;
  if (state === "running") return t.running;
  if (state === "waiting") return t.waiting;
  if (state === "succeeded" || state === "completed" || state === "planned" || state === "terminal") return t.succeeded;
  if (state === "failed") return t.failed;
  if (state === "canceled") return t.canceled;
  if (state === "needs_attention") return t.needsAttentionLabel;
  if (state === "executing") return t.executing;
  if (state === "ambiguous") return t.ambiguous;
  return state;
};
export const worded = (state: string, t: GatewayOpsMessages): Worded => ({ label: stateLabel(state, t), status: STATUS[state] ?? null });

export type WorkflowQueue = { page: number; hasMore: boolean } & (
  | { view: "runs"; items: FamilyView[] }
  | { view: "effects"; items: EffectView[] }
  | { view: "events"; items: EventView[] }
);

/** A queue read has the same columns and links on first render and on either side of a deep link. */
export const readWorkflowQueue = async ({
  view,
  page,
  app,
  window,
  since,
  state,
  mode,
  locale,
}: {
  view: WorkflowView;
  page: number;
  app?: string;
  window: WindowFilter;
  since: Date;
  state?: WorkflowRunState;
  mode?: "execute" | "dryRun";
  locale: string;
}): Promise<WorkflowQueue> => {
  const size = view === "runs" ? RUNS_PER_PAGE : FINDINGS_PER_PAGE;
  const filter = { appId: app || undefined, limit: size + 1, offset: (page - 1) * size };
  const { t } = gatewayOpsMessages.resolve([locale]);
  const number = (value: number) => formatNumber(value, { locale });
  const duration = (value: number | null) => formatDurationMs(value, { locale });
  const relative = (value: Date) => formatRelative(value, { locale });
  if (view === "runs") {
    const rows = await listWorkflowFamilies({ ...filter, since, state, mode });
    const nowMs = Date.now();
    return {
      view,
      page,
      hasMore: rows.length > size,
      items: rows.slice(0, size).map((row) => {
        const queuedAge = row.oldestQueuedAt ? nowMs - row.oldestQueuedAt.getTime() : null;
        return {
          key: row.workflowId,
          name: row.workflowName,
          meta: `${row.appId} · ${row.eventTypes.length === 0 ? t.directInvocation : row.eventTypes.join(", ")} · r${row.latestRevision}`,
          latest: worded(row.latestState, t),
          runs: number(row.runs),
          failed: `${number(row.failed)} · ${formatPercent(row.runs === 0 ? 0 : row.failed / row.runs, { locale })}`,
          failedBad: row.failed > 0,
          runtime: `${duration(row.avgDurationMs)} / ${duration(row.p99DurationMs)}`,
          backlog: `${number(row.active)} / ${queuedAge === null ? "—" : duration(queuedAge)}`,
          backlogWarn: row.needsAttention > 0 || (queuedAge ?? 0) > LAG_WARN_MS,
          activity: relative(row.latestRunAt),
          href: workflowRunsHref({ workflow: row.workflowId, window }),
        };
      }),
    };
  }
  if (view === "effects") {
    const rows = await listStrandedWorkflowEffects(filter);
    const params = new URLSearchParams({ view });
    if (app) params.set("app", app);
    if (page > 1) params.set("page", String(page));
    return {
      view,
      page,
      hasMore: rows.length > size,
      items: rows.slice(0, size).map((row) => ({
        key: `${row.runId}:${row.stepKey}`,
        workflow: row.workflowName,
        app: row.appId,
        step: row.stepKey,
        action: row.action ?? "—",
        state: worded(row.effectState, t),
        age: duration(row.ageMs),
        href: workflowsHref(params, { run: row.runId }),
      })),
    };
  }
  const rows = await listUndispatchedWorkflowEvents(filter);
  return {
    view,
    page,
    hasMore: rows.length > size,
    items: rows.slice(0, size).map((row) => {
      const state = eventState(row);
      return {
        key: row.id,
        type: row.type,
        app: row.appId,
        scope: row.scopeId,
        state: {
          label: state.label === "No activation" ? t.noActivation : state.label === "Dead letter" ? t.deadLetter : t.retrying,
          status: state.tone === "error" ? ("bad" as const) : ("warn" as const),
        },
        attempts: number(row.attempts),
        occurred: relative(row.occurredAt),
        error: row.lastError ?? "",
      };
    }),
  };
};
