/**
 * Cross-app workflow operator console on v2.
 *
 * The page stays SSR-first and URL-backed: operators can share the exact run, finding queue, filter and page they are
 * looking at. Mutations are limited to the two interventions the kernel can perform safely — cancellation and an
 * explicit decision about an ambiguous external effect.
 */

import { type AuthContext, getDateConfig, getLocale } from "@k2b/cloud/server";
import { formatDateTime, formatDurationMs, formatNumber, formatRelative } from "@k2b/cloud/shared";
import { AdminLayout } from "@k2b/cloud/ssr";
import type { WorkflowRunState } from "@k2b/cloud/workflows";
import {
  getWorkflowRun,
  listWorkflowRunTimeline,
  type WorkflowAppHealth,
  type WorkflowRunDetail,
  workflowHealth,
} from "@k2b/cloud/workflows/store";
import { z } from "zod";
import { ssr } from "../../config";
import { type GatewayOpsMessages, gatewayOpsMessages } from "../../messages";
import { observabilityAdminNav } from "../_components/admin-nav";
import type { KeyCell } from "../_components/KeyCells";
import { areaText, readAttention } from "../_components/ObservabilityArea";
import WorkflowsScreen, { type RunDetailView } from "./_components/WorkflowsScreen.island";
import { TIMELINE_SAMPLE, type WindowFilter, type WorkflowView, windowStart } from "./filters";
import { LAG_WARN_MS, runErrorSummary, stepDetail } from "./presentation";
import { findingsQuery, legacyWorkflowsHref, runsQuery, workflowRunsHref, workflowsHref } from "./query";
import { readWorkflowQueue, stateLabel, worded } from "./queue";
import { buildWorkflowTimelineRows } from "./timeline";

const UUID = z.string().uuid();
const uuid = (value: string | null) => (value && UUID.safeParse(value).success ? value : "");

const totalsFor = (health: WorkflowAppHealth[]) =>
  health.reduce(
    (sum, entry) => ({
      runs: sum.runs + Object.values(entry.runs).reduce((count, value) => count + value, 0),
      failed: sum.failed + entry.runs.failed,
      attention: sum.attention + entry.runs.needs_attention,
      active: sum.active + entry.runs.running + entry.runs.queued + entry.runs.waiting,
      queued: sum.queued + entry.runs.queued,
      stranded: sum.stranded + entry.strandedEffects,
      undispatched: sum.undispatched + entry.undispatchedEvents,
      worstLagMs: Math.max(sum.worstLagMs, entry.worstStartLagMs ?? 0),
      oldestQueuedMs: Math.max(sum.oldestQueuedMs, entry.oldestQueuedMs ?? 0),
    }),
    { runs: 0, failed: 0, attention: 0, active: 0, queued: 0, stranded: 0, undispatched: 0, worstLagMs: 0, oldestQueuedMs: 0 },
  );

const TIMELINE_STATES = (t: GatewayOpsMessages) => [
  { state: "queued", label: t.queued, color: "#71717a" },
  { state: "running", label: t.running, color: "#3b82f6" },
  { state: "waiting", label: t.waiting, color: "#8b5cf6" },
  { state: "succeeded", label: t.succeeded, color: "#10b981" },
  { state: "failed", label: t.failed, color: "#ef4444" },
  { state: "needs_attention", label: t.needsAttentionLabel, color: "#f59e0b" },
  { state: "canceled", label: t.canceled, color: "#a1a1aa" },
];

const json = (value: unknown) => JSON.stringify(value, null, 2) ?? "null";

/**
 * Workflows on v2: definitions, the run timeline and the findings queues, with one run open beside them. The runs
 * themselves are listed in Läufe; `?workflow=` and `?parent=` lead there.
 */
export default ssr<AuthContext>(async (c) => {
  const url = new URL(c.req.url);
  const legacy = legacyWorkflowsHref(url.searchParams);
  if (legacy) return c.redirect(legacy);
  const locale = getLocale(c);
  const dateConfig = getDateConfig(c);
  const { t } = gatewayOpsMessages.resolve([locale]);
  const params = url.searchParams;
  const view: WorkflowView = params.get("view") === "effects" ? "effects" : params.get("view") === "events" ? "events" : "runs";
  const selectedApp = params.get("app") ?? undefined;
  // The app the address names stays a value of its filter, so the address reads the same before the apps are known.
  const runsAddress = runsQuery(locale, [], selectedApp).parse(params);
  const findingsAddress = findingsQuery(locale, [], selectedApp).parse(params);
  const filters = view === "runs" ? runsAddress.state.filters : { ...runsAddress.state.filters, app: findingsAddress.state.filters.app };
  const range = runsAddress.state.filters.window;
  const window: WindowFilter = range.kind === "preset" ? range.preset : "24h";
  const workflow = uuid(params.get("workflow"));
  const run = uuid(params.get("run"));
  const parent = uuid(params.get("parent"));
  const pageValue = Number(params.get("page") ?? "1");
  const page = Number.isSafeInteger(pageValue) && pageValue > 0 ? pageValue : 1;
  const since = windowStart(window);
  // The runs of one workflow and a run's children are listed in Läufe, with the same filters.
  if (view === "runs" && !run && (workflow || parent))
    return c.redirect(
      workflowRunsHref({
        workflow: workflow || undefined,
        parent: parent || undefined,
        app: filters.app,
        state: filters.state as WorkflowRunState | undefined,
        window,
      }),
    );
  const runFilter = {
    appId: filters.app || undefined,
    state: view === "runs" ? (filters.state as WorkflowRunState | undefined) : undefined,
    mode: view === "runs" ? (filters.mode as "execute" | "dryRun" | undefined) : undefined,
    since,
  };

  const [detail, health, initial, timelineResult, attention] = await Promise.all([
    run ? getWorkflowRun(run) : Promise.resolve(null),
    workflowHealth({ since }),
    readWorkflowQueue({ view, page, app: filters.app, window, locale, since, state: runFilter.state, mode: runFilter.mode }),
    view === "runs" ? listWorkflowRunTimeline(runFilter, { limit: TIMELINE_SAMPLE }) : Promise.resolve({ runs: [], total: 0 }),
    readAttention(),
  ]);

  const apps = [...new Set(health.map((entry) => entry.appId))].sort();
  const runs = runsQuery(locale, apps, selectedApp);
  const findings = findingsQuery(locale, apps, selectedApp);
  const totals = totalsFor(filters.app ? health.filter((entry) => entry.appId === filters.app) : health);
  const number = (value: number) => formatNumber(value, { locale });
  const duration = (value: number | null) => formatDurationMs(value, { locale });
  const relative = (value: Date) => formatRelative(value, { locale });
  const nowMs = Date.now();
  const listParams = view === "runs" ? runs.serialize(runsAddress.state) : findings.serialize(findingsAddress.state);
  if (view !== "runs") listParams.set("view", view);
  const href = (extra: Parameters<typeof workflowsHref>[1]) =>
    workflowsHref(listParams, { page: page > 1 ? String(page) : "", run, ...extra });
  // A queue can shrink while an operator has a link open. With no anchor the table cannot scroll backwards.
  if (page > 1 && initial.items.length === 0) return c.redirect(href({ page: "" }));
  const viewHref = (next: WorkflowView) => {
    const base =
      next === "runs" ? runs.serialize(runsAddress.state) : findings.serialize({ ...findingsAddress.state, filters: { app: filters.app } });
    if (next !== "runs") base.set("view", next);
    return workflowsHref(base);
  };
  const cells: KeyCell[] = [
    { icon: "player-play", label: t.runs, value: number(totals.runs), meta: t.lastWindow({ window }) },
    {
      icon: "hourglass",
      label: t.inFlight,
      value: number(totals.active),
      meta:
        totals.queued === 0
          ? t.runningOrWaiting
          : t.queuedOldest({ count: number(totals.queued), duration: duration(totals.oldestQueuedMs) }),
      tone: totals.oldestQueuedMs > LAG_WARN_MS ? "warn" : undefined,
    },
    { icon: "alert-circle", label: t.failed, value: number(totals.failed), tone: totals.failed > 0 ? "bad" : undefined },
    {
      icon: "hand-stop",
      label: t.needsAttentionLabel,
      value: number(totals.attention),
      meta: t.humanDecisionRequired,
      tone: totals.attention > 0 ? "warn" : undefined,
    },
    {
      icon: "clock-exclamation",
      label: t.worstStartLag,
      value: totals.worstLagMs > 0 ? duration(totals.worstLagMs) : "—",
      meta: t.causeToFirstAttempt,
      tone: totals.worstLagMs > LAG_WARN_MS ? "warn" : undefined,
    },
    {
      icon: "flag",
      label: t.openFindings,
      value: number(totals.stranded + totals.undispatched),
      meta: t.findingsSummary({ effects: number(totals.stranded), events: number(totals.undispatched) }),
      tone: totals.stranded + totals.undispatched > 0 ? "warn" : undefined,
    },
  ];

  const timelineWindow = { fromMs: since.getTime(), toMs: nowMs };
  const timeline =
    !detail && view === "runs"
      ? {
          domain: [timelineWindow.fromMs, timelineWindow.toMs] as [number, number],
          states: TIMELINE_STATES(t),
          sample:
            timelineResult.total > timelineResult.runs.length
              ? t.timelineSample({ count: number(timelineResult.runs.length), total: number(timelineResult.total) })
              : null,
          rows: buildWorkflowTimelineRows(timelineResult.runs, timelineWindow).map((row) => ({
            label: row.label,
            href: workflowRunsHref({ workflow: row.workflowId, window }),
            tooltip: `${row.label} · ${row.appId}`,
            intervals: row.intervals.map(({ run: item, ...interval }) => {
              const timing =
                item.state === "queued"
                  ? t.queuedDuration({ duration: duration(nowMs - item.createdAt.getTime()) })
                  : item.durationMs !== null
                    ? duration(item.durationMs)
                    : item.startedAt
                      ? t.activeDuration({ duration: duration(nowMs - item.startedAt.getTime()) })
                      : t.notStarted;
              return {
                ...interval,
                label: timing,
                href: href({ run: item.id, page: "" }),
                tooltip: [
                  item.workflowName,
                  stateLabel(item.state, t),
                  item.eventType ?? t.directInvocation,
                  formatDateTime(item.createdAt, dateConfig),
                  timing,
                  item.attempt === 0 ? t.notAttempted : t.attemptNumber({ count: item.attempt }),
                ].join(" · "),
              };
            }),
          })),
        }
      : null;

  const findingsNotices =
    !detail && view === "runs"
      ? [
          ...(totals.stranded > 0
            ? [
                {
                  tone: "warn" as const,
                  title: t.effectsRequireEvidence({ count: number(totals.stranded) }),
                  text: t.effectReplayWarning,
                  action: { label: t.reviewEffectsQueue, href: viewHref("effects") },
                },
              ]
            : []),
          ...(totals.undispatched > 0
            ? [
                {
                  tone: "warn" as const,
                  title: t.eventsWithoutRun({ count: number(totals.undispatched) }),
                  text: t.unmatchedEventsWarning,
                  action: { label: t.reviewEventsQueue, href: viewHref("events") },
                },
              ]
            : []),
        ]
      : [];

  const missing =
    run && !detail ? { title: t.workflowRunNotFound, action: { label: t.returnToView({ view }), href: href({ run: "" }) } } : null;
  const runDetail = (value: WorkflowRunDetail): RunDetailView => {
    const attentionStep = value.steps.find(
      (step) => step.state === "needs_attention" && (step.effectState === "executing" || step.effectState === "ambiguous"),
    );
    const error = runErrorSummary(value.error);
    return {
      title: `${value.workflowName} · ${t.revision({ revision: value.revision })}`,
      state: worded(value.state, t),
      meta: `${value.appId} · ${value.mode} · ${t.attemptNumber({ count: value.attempt })} · ${relative(value.createdAt)}`,
      outcome: attentionStep
        ? {
            tone: "warn",
            title: t.needsOperatorDecision({ name: attentionStep.action ?? attentionStep.stepKey }),
            text: t.operatorDecisionDetail,
          }
        : error
          ? {
              tone: "bad",
              title: error.message,
              text: [error.code, error.retryable === null ? null : error.retryable ? t.runCanRetry : t.runWillNotRetry]
                .filter(Boolean)
                .join(" · "),
            }
          : null,
      facts: [
        { label: t.trigger, value: value.eventType ?? t.directInvocation },
        { label: t.occurred, value: relative(value.occurredAt) },
        { label: t.startLag, value: duration(value.startLagMs) },
        { label: t.duration, value: duration(value.durationMs) },
        ...(value.parentRunId ? [{ label: t.parentRun, value: value.parentRunId, href: href({ run: value.parentRunId }) }] : []),
      ],
      children: (Object.entries(value.children) as [WorkflowRunState, number][])
        .filter(([, count]) => count > 0)
        .map(([state, count]) => {
          const { label, status } = worded(state, t);
          return {
            label: `${number(count)} ${label.toLocaleLowerCase(locale)}`,
            status,
            href: workflowRunsHref({ parent: value.id, state }),
          };
        }),
      steps: value.steps.map((step) => ({
        key: step.stepKey,
        step: step.stepKey,
        action: step.action ?? step.kind,
        state: worded(step.state, t),
        effect: step.effectState ? worded(step.effectState, t) : null,
        detail: stepDetail(step, t.waitingOn),
        attempts: t.attemptNumber({ count: step.attempt + 1 }),
        duration: duration(step.durationMs),
      })),
      payloads: [
        { title: t.inputs, json: json(value.inputs) },
        {
          title: t.result,
          json: value.result === null || value.result === undefined ? json(value.resultMessage ?? null) : json(value.result),
        },
        ...(value.eventPayloadExpired
          ? [{ title: t.eventPayload, json: json(t.eventPayloadExpired) }]
          : value.eventData
            ? [{ title: t.eventPayload, json: json(value.eventData) }]
            : []),
      ],
      technical: [
        {
          title: t.identity,
          json: json({ runId: value.id, scopeId: value.scopeId, parentRunId: value.parentRunId, revision: value.revision }),
        },
        ...(value.error ? [{ title: t.error, json: json(value.error) }] : []),
        ...(Object.keys(value.effectBudget).length > 0
          ? [
              {
                title: t.effectBudget,
                json: json(
                  Object.fromEntries(
                    Object.entries(value.effectBudget).map(([dimension, limit]) => [
                      dimension,
                      { used: value.effectsUsed[dimension] ?? 0, limit },
                    ]),
                  ),
                ),
              },
            ]
          : []),
        {
          title: t.stepJournal,
          json: json(
            value.steps.map((step) => ({
              stepKey: step.stepKey,
              sourcePath: step.sourcePath,
              iterationPath: step.iterationPath,
              outcome: step.outcome,
              dependency: step.dependency,
              effectKey: step.effectKey,
              effectState: step.effectState,
            })),
          ),
        },
        { title: t.pinnedDefinition, json: json({ source: value.source }) },
      ],
      actions: {
        runId: value.id,
        cancelable: ["queued", "running", "waiting"].includes(value.state),
        attentionStep: attentionStep ? { stepKey: attentionStep.stepKey, action: attentionStep.action } : null,
      },
      closeHref: href({ run: "" }),
    };
  };

  const issues = [...(view === "runs" ? runsAddress.issues : findingsAddress.issues)];
  const ignored = issues.length > 0 ? issues.map((issue) => `${issue.param}=${issue.value}`).join(", ") : null;
  const area = areaText(locale);

  return () => (
    <AdminLayout c={c} ui="v2" title={area.workflows}>
      <WorkflowsScreen
        nav={observabilityAdminNav(c, locale, attention, "workflows")}
        apps={apps}
        initial={initial}
        runsState={runsAddress.state}
        findingsState={findingsAddress.state}
        search={url.search}
        ignored={ignored}
        tabs={{
          runs: viewHref("runs"),
          effects: viewHref("effects"),
          events: viewHref("events"),
          effectsCount: totals.stranded ? number(totals.stranded) : "",
          eventsCount: totals.undispatched ? number(totals.undispatched) : "",
        }}
        cells={cells}
        findings={findingsNotices}
        timeline={timeline}
        missing={missing}
        detail={detail ? runDetail(detail) : null}
      />
    </AdminLayout>
  );
});
