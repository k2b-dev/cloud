import type { WorkflowJsonValue } from "@k2b/cloud/workflows";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { dialogCore, PanelDialog, Placeholder, panelDialogWorkspaceOptions, prompts, useLocale } from "@k2b/ui";
import { Button, Canvas, Dialog, Empty, FilterBar, Icon, Loading, Menu, type MenuEntry, Notice, Pane } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, lazy, onCleanup, onMount, Show, Suspense } from "solid-js";
import type { z } from "zod";
import { apiClient } from "../../../api/client";
import type { PublicTable } from "../../../api/public-dto";
import {
  PublicGridsWorkflowEmailDeliveryListSchema,
  PublicGridsWorkflowLauncherListSchema,
  PublicGridsWorkflowRunListSchema,
  PublicGridsWorkflowRunStatsSchema,
  PublicWorkflowInvocationReceiptSchema,
  PublicWorkflowTriggerRuntimeStateSchema,
} from "../../../api/workflow-public-contracts";
import type { WorkspaceRevision } from "../../../service/workspace-revision";
import { scannerLauncherPromptInputSources } from "../../../workflows/contracts";
import GridsFrame, { LiveNotice } from "../frame/GridsFrame";
import { kindMark } from "../frame/kind-marks";
import { errorMessage } from "../utils/api-helpers";
import type { NavigationState } from "../workspace/navigation-catalog";
import type {
  PublicWorkflow,
  PublicWorkflowLauncher,
  PublicWorkflowRun,
  PublicWorkflowRunStats,
  PublicWorkflowTriggerRuntimeState,
  PublicWorkspaceWorkflowOverview,
  PublicWorkspaceWorkflowRunDetail,
} from "../workspace/workspace-public-state-model";
import { workflowMessages } from "./messages";
import { WorkflowAutomaticTriggerState } from "./WorkflowAutomaticTriggerState";
import { WorkflowEditor } from "./WorkflowEditor";
import { openWorkflowEmailActivity } from "./WorkflowEmailActivity";
import { WorkflowLauncherManager } from "./WorkflowLauncherManager";
import { WorkflowRevisionHistory } from "./WorkflowRevisionHistory";
import { WorkflowRunDetailPanel } from "./WorkflowRunDetailPanel";
import { requestWorkflowRunInput } from "./WorkflowRunInputDialog";
import type { WorkflowScannerState } from "./WorkflowScannerSurface";
import { isTerminalWorkflowRunStatus, workflowChannelLabel, workflowRunStatusLabel } from "./workflow-display";
import { durationText, runDurationMs, runTimeText, runTone, workflowSentence } from "./workflow-run-face";
import { reconcileWorkflowRunList, type WorkflowRunListFilter } from "./workflow-run-list";
import { runsListState, urlStateOf, type WorkflowRunsListState, workflowRunsQuery } from "./workflow-runs-query";
import {
  parseWorkflowUrlState,
  type WorkflowRunChannelFilter,
  type WorkflowRunStatusFilter,
  type WorkflowUrlState,
  workflowUrlStateHref,
} from "./workflow-url-state";

const WorkflowScannerSurface = lazy(() => import("./WorkflowScannerSurface"));

type WorkflowRunStatsWindow = PublicWorkflowRunStats["window"];

export type WorkflowScreenProps = {
  frame: NavigationState;
  revision?: WorkspaceRevision;
  baseId: string;
  tables: PublicTable[];
  activeWorkflow: PublicWorkflow | null;
  /** The address of the workflow without its filters, such as `/app/grids/<base>/workflows/<workflow>`. */
  workflowHref: string;
  /** The run the address opens (`?run=`), and its detail as the server read it. */
  selectedRunId: string | null;
  initialSelectedRun: PublicWorkspaceWorkflowRunDetail | null;
  workflows: PublicWorkflow[];
  workflowLevels: Record<string, "none" | "read" | "write" | "admin">;
  canRunActiveWorkflow: boolean;
  canManageActiveWorkflow: boolean;
  editMode: boolean;
  initialOverview: PublicWorkspaceWorkflowOverview;
  /** The page's live cursor, for the scanner's and the run's updates. */
  liveCursor: string | null;
};

type WorkflowRunPage = {
  items: PublicWorkflowRun[];
  nextCursor?: string | null;
};

type WorkflowEmailDeliveryPage = z.infer<typeof PublicGridsWorkflowEmailDeliveryListSchema>;

type WorkflowsPageApi = {
  "by-base": {
    ":baseId": {
      "run-stats": {
        $get: (input: { param: { baseId: string }; query: { window: string } }, options?: { init?: RequestInit }) => Promise<Response>;
      };
      runs: {
        $get: (input: { param: { baseId: string }; query: Record<string, string> }, options?: { init?: RequestInit }) => Promise<Response>;
      };
      "email-deliveries": {
        $get: (input: { param: { baseId: string }; query: Record<string, string> }, options?: { init?: RequestInit }) => Promise<Response>;
      };
    };
  };
  ":workflowId": {
    launchers: { $get: (input: { param: { workflowId: string } }, options?: { init?: RequestInit }) => Promise<Response> };
    "trigger-state": { $get: (input: { param: { workflowId: string } }, options?: { init?: RequestInit }) => Promise<Response> };
    invoke: {
      manual: {
        $post: (input: { param: { workflowId: string }; json: unknown }, options?: { init?: RequestInit }) => Promise<Response>;
      };
    };
  };
};

const workflowsPageApi = apiClient.workflows as unknown as WorkflowsPageApi;

const STATS_WINDOWS: WorkflowRunStatsWindow[] = ["10m", "1h", "12h", "24h", "7d", "30d"];

const statsWindowLabel = (value: WorkflowRunStatsWindow, locale: string): string => {
  const t = workflowMessages.resolve([locale]).t;
  return { "10m": t.tenMinutes, "1h": t.oneHour, "12h": t.twelveHours, "24h": t.twentyFourHours, "7d": t.sevenDays, "30d": t.thirtyDays }[
    value
  ];
};

type WorkflowLoadArea = "stats" | "runs" | "launchers" | "triggers";

/** A share of a whole, such as "17 %"; no runs is no share. */
const formatShare = (part: number, whole: number, locale: string): string | null =>
  whole > 0 ? new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(part / whole) : null;

/**
 * A workflow of a base on v2 (mockup w4-grids-home p-flow): its sign, name and state in the head with its deeds; when
 * it starts and what it does in one sentence; its health as four facts; its runs as rows, filtered in the address,
 * with the open run beside them. The triggers' details stand behind "…" (Auslöser).
 */
export default function WorkflowScreen(props: WorkflowScreenProps) {
  const locale = useLocale();
  const t = () => workflowMessages.resolve([locale()]).t;
  const [selectedRunId, setSelectedRunId] = createSignal(props.selectedRunId);
  const [runUpdate, setRunUpdate] = createSignal<PublicWorkflowRun | null>(null);
  /** Opens a run (or closes it with `null`) as a step in the address, so Back closes it again. */
  const selectRun = (runId: string | null) => {
    const url = new URL(window.location.href);
    if (runId) url.searchParams.set("run", runId);
    else url.searchParams.delete("run");
    window.history.pushState(null, "", `${url.pathname}${url.search}`);
    setRunUpdate(null);
    setSelectedRunId(runId);
  };
  onMount(() => {
    const step = () => {
      setRunUpdate(null);
      setSelectedRunId(new URL(window.location.href).searchParams.get("run"));
    };
    window.addEventListener("popstate", step);
    onCleanup(() => window.removeEventListener("popstate", step));
  });
  const workflowChanged = () => window.location.reload();
  const [statsWindow, setStatsWindow] = createSignal<WorkflowRunStatsWindow>(props.initialOverview.filters.window);
  const [runStatus, setRunStatus] = createSignal<WorkflowRunStatusFilter>(props.initialOverview.filters.status);
  const [runChannel, setRunChannel] = createSignal<WorkflowRunChannelFilter>(props.initialOverview.filters.channel);
  const [launchers, setLaunchers] = createSignal<PublicWorkflowLauncher[]>(props.initialOverview.launchers);
  const [triggerState, setTriggerState] = createSignal<PublicWorkflowTriggerRuntimeState | null>(props.initialOverview.triggerState);
  const [stats, setStats] = createSignal<PublicWorkflowRunStats | null>(props.initialOverview.stats);
  const [runs, setRuns] = createSignal<PublicWorkflowRun[]>(props.initialOverview.runs.items);
  const [nextCursor, setNextCursor] = createSignal<string | null>(props.initialOverview.runs.nextCursor);
  // counts finished runs, so an open e-mail activity reads again
  const [emailRefresh, setEmailRefresh] = createSignal(0);
  const [loadErrors, setLoadErrors] = createSignal<Partial<Record<WorkflowLoadArea, string>>>({});

  const activeStats = createMemo(() => {
    const workflow = props.activeWorkflow;
    return workflow ? (stats()?.byWorkflow.find((row) => row.workflowId === workflow.id) ?? null) : null;
  });
  const loadError = createMemo(() => Object.values(loadErrors())[0] ?? null);
  const setLoadFailure = (area: WorkflowLoadArea, message?: string) => {
    setLoadErrors((current) => {
      const next = { ...current };
      if (message) next[area] = message;
      else delete next[area];
      return next;
    });
  };
  const currentRunFilter = (): WorkflowRunListFilter => {
    const status = runStatus();
    const channel = runChannel();
    return {
      workflowId: props.activeWorkflow?.id ?? null,
      status: status === "all" ? null : status,
      channel: channel === "all" ? null : channel,
    };
  };

  const statsMut = mutations.create<void, void>({
    // Filter changes and live updates replace a read in flight.
    concurrency: "replace",
    mutation: async (_, { abortSignal }) => {
      const res = await workflowsPageApi["by-base"][":baseId"]["run-stats"].$get(
        { param: { baseId: props.baseId }, query: { window: statsWindow() } },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) throw new Error(await errorMessage(res, t().loadStatsFailed));
      setStats(PublicGridsWorkflowRunStatsSchema.parse(await res.json()));
    },
    onSuccess: () => setLoadFailure("stats"),
    onError: (error) => setLoadFailure("stats", error.message),
  });

  const fetchRuns = async (cursor?: string | null, signal?: AbortSignal): Promise<WorkflowRunPage> => {
    const res = await workflowsPageApi["by-base"][":baseId"].runs.$get(
      {
        param: { baseId: props.baseId },
        query: {
          limit: "50",
          ...(props.activeWorkflow ? { workflowId: props.activeWorkflow.id } : {}),
          ...(runStatus() !== "all" ? { status: runStatus() } : {}),
          ...(runChannel() !== "all" ? { channel: runChannel() } : {}),
          ...(cursor ? { cursor } : {}),
        },
      },
      { init: { signal } },
    );
    if (!res.ok) throw new Error(await errorMessage(res, t().loadRunsFailed));
    return PublicGridsWorkflowRunListSchema.parse(await res.json());
  };

  const runsMut = mutations.create<WorkflowRunPage, void>({
    // Filter changes and live updates replace a read in flight.
    concurrency: "replace",
    mutation: async (_, { abortSignal }) => {
      return fetchRuns(null, abortSignal);
    },
    onSuccess: (page) => {
      setRuns(reconcileWorkflowRunList(page.items, runUpdate(), currentRunFilter(), true));
      setNextCursor(page.nextCursor ?? null);
      setLoadFailure("runs");
    },
    onError: (error) => setLoadFailure("runs", error.message),
  });

  const loadMoreRunsMut = mutations.create<WorkflowRunPage | null, void>({
    mutation: async (_, { abortSignal }) => {
      const cursor = nextCursor();
      return cursor ? fetchRuns(cursor, abortSignal) : null;
    },
    onSuccess: (page) => {
      if (!page) return;
      setRuns((current) => reconcileWorkflowRunList([...current, ...page.items], runUpdate(), currentRunFilter(), true));
      setNextCursor(page.nextCursor ?? null);
      setLoadFailure("runs");
    },
    onError: (error) => setLoadFailure("runs", error.message),
  });

  const fetchEmailDeliveries = async (cursor?: string | null, signal?: AbortSignal): Promise<WorkflowEmailDeliveryPage> => {
    const res = await workflowsPageApi["by-base"][":baseId"]["email-deliveries"].$get(
      {
        param: { baseId: props.baseId },
        query: {
          limit: "50",
          ...(props.activeWorkflow ? { workflowId: props.activeWorkflow.id } : {}),
          ...(cursor ? { cursor } : {}),
        },
      },
      { init: { signal } },
    );
    if (!res.ok) throw new Error(await errorMessage(res, t().loadEmailDeliveriesFailed));
    return PublicGridsWorkflowEmailDeliveryListSchema.parse(await res.json());
  };

  let statsRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleStatsRefresh = () => {
    if (statsRefreshTimer) clearTimeout(statsRefreshTimer);
    statsRefreshTimer = setTimeout(() => {
      statsRefreshTimer = undefined;
      statsMut.mutate();
    }, 250);
  };

  let appliedRunUpdate = "";
  createEffect(() => {
    const update = runUpdate();
    if (!update) return;
    const signature = `${update.id}:${update.status}:${update.finishedAt ?? ""}:${update.error?.message ?? ""}`;
    if (signature === appliedRunUpdate) return;
    appliedRunUpdate = signature;

    setRuns((current) => reconcileWorkflowRunList(current, update, currentRunFilter(), true));

    if (isTerminalWorkflowRunStatus(update.status)) {
      scheduleStatsRefresh();
      setEmailRefresh((count) => count + 1);
    }
  });

  onCleanup(() => {
    if (statsRefreshTimer) clearTimeout(statsRefreshTimer);
  });

  const launchersMut = mutations.create<void, void>({
    mutation: async (_, { abortSignal }) => {
      const workflow = props.activeWorkflow;
      if (!workflow) {
        setLaunchers([]);
        return;
      }
      const res = await workflowsPageApi[":workflowId"].launchers.$get(
        { param: { workflowId: workflow.id } },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) throw new Error(await errorMessage(res, t().loadLaunchersFailed));
      setLaunchers(PublicGridsWorkflowLauncherListSchema.parse(await res.json()).items);
    },
    onSuccess: () => setLoadFailure("launchers"),
    onError: (error) => setLoadFailure("launchers", error.message),
  });

  const triggerStateMut = mutations.create<void, void>({
    mutation: async (_, { abortSignal }) => {
      const workflow = props.activeWorkflow;
      if (!workflow) {
        setTriggerState(null);
        return;
      }
      const response = await workflowsPageApi[":workflowId"]["trigger-state"].$get(
        { param: { workflowId: workflow.id } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await errorMessage(response, t().loadTriggerStateFailed));
      setTriggerState(PublicWorkflowTriggerRuntimeStateSchema.parse(await response.json()));
    },
    onSuccess: () => setLoadFailure("triggers"),
    onError: (error) => setLoadFailure("triggers", error.message),
  });

  const reloadAll = () => {
    setLoadErrors({});
    statsMut.mutate();
    runsMut.mutate();
    launchersMut.mutate();
    triggerStateMut.mutate();
  };

  const currentUrlState = (): WorkflowUrlState => ({
    window: statsWindow(),
    status: runStatus(),
    channel: runChannel(),
  });

  const replaceUrlState = (state: WorkflowUrlState) => {
    const href = workflowUrlStateHref(new URL(window.location.href), state);
    window.history.replaceState(window.history.state, "", href);
  };

  const changeStatsWindow = (value: string[]) => {
    const next = (value[0] as WorkflowRunStatsWindow | undefined) ?? "24h";
    if (next === statsWindow()) return;
    setStatsWindow(next);
    replaceUrlState(currentUrlState());
    statsMut.mutate();
  };

  onMount(() => {
    const onPopState = () => {
      const next = parseWorkflowUrlState(new URL(window.location.href).searchParams);
      const refreshStats = next.window !== statsWindow();
      const refreshRuns = next.status !== runStatus() || next.channel !== runChannel();

      setStatsWindow(next.window);
      setRunStatus(next.status);
      setRunChannel(next.channel);
      if (refreshStats) statsMut.mutate();
      if (refreshRuns) runsMut.mutate();
    };

    window.addEventListener("popstate", onPopState);
    onCleanup(() => window.removeEventListener("popstate", onPopState));
  });

  const openEditor = async (workflow: PublicWorkflow) => {
    await dialogCore.open<void>(
      (close, context) => (
        <WorkflowEditor
          baseId={props.baseId}
          tables={props.tables}
          workflow={workflow}
          setDismissHandler={context.setDismissHandler}
          onChanged={workflowChanged}
          onClose={close}
        />
      ),
      panelDialogWorkspaceOptions,
    );
  };

  const openLaunchers = async (workflow: PublicWorkflow) => {
    await dialogCore.open<void>(
      (close, context) => (
        <WorkflowLauncherManager
          workflow={workflow}
          tables={props.tables}
          onChanged={workflowChanged}
          onClose={close}
          setDismissHandler={context.setDismissHandler}
        />
      ),
      panelDialogWorkspaceOptions,
    );
  };

  const openHistory = async (workflow: PublicWorkflow) => {
    await dialogCore.open<void>(
      (close) => (
        <WorkflowRevisionHistory
          workflow={workflow}
          canRestore={props.canManageActiveWorkflow}
          onChanged={workflowChanged}
          onClose={close}
        />
      ),
      panelDialogWorkspaceOptions,
    );
  };

  const scannerReturnHref = (workflow: PublicWorkflow) =>
    `/app/grids/${encodeURIComponent(props.baseId)}/workflows/${encodeURIComponent(workflow.id)}`;

  const openScanner = async (workflow: PublicWorkflow, launcher: PublicWorkflowLauncher) => {
    if (launcher.config.kind !== "scanner" || !props.canRunActiveWorkflow) return;
    const scannerConfig = launcher.config;
    await dialogCore.open<void>(
      (close) => (
        <PanelDialog surface="floating">
          <PanelDialog.Header
            title={t().scannerNamed({ name: workflow.name })}
            subtitle={workflow.description ?? t().workflowScanner}
            icon="ti ti-barcode"
            close={() => close()}
          />
          <PanelDialog.Body>
            <Suspense fallback={<Placeholder state="loading" title={t().loadingScanner} />}>
              <WorkflowScannerSurface
                mode="dialog"
                state={
                  {
                    baseId: props.baseId,
                    launcherId: launcher.id,
                    expectedRevision: workflow.revision,
                    workflowId: workflow.id,
                    workflowName: workflow.name,
                    workflowDescription: workflow.description,
                    initialCode: null,
                    returnHref: scannerReturnHref(workflow),
                    liveCursor: props.liveCursor,
                    inputContract: {
                      workflow: { id: workflow.id, name: workflow.name, plan: workflow.plan },
                      tables: props.tables,
                      inputSources: scannerLauncherPromptInputSources(scannerConfig),
                    },
                  } satisfies WorkflowScannerState
                }
              />
            </Suspense>
          </PanelDialog.Body>
        </PanelDialog>
      ),
      panelDialogWorkspaceOptions,
    );
  };

  const runMut = mutations.create<
    { runId: string; status: PublicWorkflowRun["status"] },
    { input: Record<string, unknown>; mode: "execute" | "dryRun" }
  >({
    mutation: async ({ input, mode }, { abortSignal }) => {
      const workflow = props.activeWorkflow;
      if (!workflow) throw new Error(t().chooseWorkflow);
      const res = await workflowsPageApi[":workflowId"].invoke.manual.$post(
        {
          param: { workflowId: workflow.id },
          json: {
            mode,
            inputs: input as Record<string, WorkflowJsonValue>,
            idempotencyKey: crypto.randomUUID(),
            expectedRevision: workflow.revision,
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) throw new Error(await errorMessage(res, t().runFailed));
      const receipt = PublicWorkflowInvocationReceiptSchema.parse(await res.json());
      return { runId: receipt.runId, status: receipt.status };
    },
    onSuccess: (receipt) => {
      selectRun(receipt.runId);
      runsMut.mutate();
      statsMut.mutate();
    },
    onError: (error) => prompts.error(error.message),
  });

  const activeWorkflow = () => props.activeWorkflow;
  const scannerLaunchers = createMemo(() => launchers().filter((launcher) => launcher.enabled && launcher.config.kind === "scanner"));
  const runWorkflow = async (mode: "execute" | "dryRun" = "execute") => {
    const workflow = activeWorkflow();
    if (!workflow) return;
    const input = await requestWorkflowRunInput({ workflow, tables: props.tables, mode });
    if (input === undefined) return;
    runMut.mutate({ input, mode });
  };

  // k2b-ui gap: the e-mail activity stays its v1 dialog (a table of deliveries) until a v2 dialog with a table exists
  const openEmailActivity = () => {
    const workflow = activeWorkflow();
    if (!workflow) return;
    void openWorkflowEmailActivity({
      title: t().emailActivity,
      subtitle: t().messagesSentBy({ name: workflow.name }),
      load: fetchEmailDeliveries,
      refresh: emailRefresh,
    });
  };

  const runsQuery = createMemo(() => workflowRunsQuery(locale()));
  const changeRuns = (next: WorkflowRunsListState) => applyRunFilters(urlStateOf(next, currentUrlState()));
  const applyRunFilters = (state: WorkflowUrlState) => {
    if (state.status === runStatus() && state.channel === runChannel()) return;
    setRunStatus(state.status);
    setRunChannel(state.channel);
    replaceUrlState(state);
    runsMut.mutate();
  };
  const windowChoice = (): MenuEntry[] => [
    {
      title: t().metricsWindow,
      choice: statsWindow(),
      onChoose: (value) => changeStatsWindow([value]),
      items: STATS_WINDOWS.map((value) => ({ label: statsWindowLabel(value, locale()), value })),
    },
  ];
  const number = (value: number) => value.toLocaleString(locale());
  /** The workflow's health in the window as four facts: runs, failed with their share, to review, the usual duration. */
  const health = () => {
    const counts = activeStats();
    if (!counts) return null;
    return {
      total: number(counts.total),
      failed: counts.failed,
      share: formatShare(counts.failed, counts.total, locale()),
      review: counts.needsAttention,
      duration: durationText(counts.avgDurationMs, locale()),
    };
  };
  /** A run's title is what it did or what went wrong; its state alone where it says neither yet. */
  const runTitle = (run: PublicWorkflowRun) => run.error?.message ?? run.resultMessage ?? workflowRunStatusLabel(run.status, locale());
  /** How the run started: the trigger, and a test run says so. */
  const runOrigin = (run: PublicWorkflowRun) =>
    [workflowChannelLabel(run.channel, locale()), ...(run.mode === "dryRun" ? [t().dryRun] : [])].join(" · ");
  const filtered = () => runStatus() !== "all" || runChannel() !== "all";
  /** "+ Filter" in the head while no filter is set: a choice of state or trigger starts the filter bar under the facts. */
  const filterChoices = (): MenuEntry[] => {
    const query = runsQuery();
    // the chosen value read as the address reads it, so only a declared state or trigger becomes a filter
    const choose = (field: "status" | "channel") => (value: string) => {
      const chosen = parseWorkflowUrlState(new URLSearchParams({ [field]: value }));
      applyRunFilters({ ...currentUrlState(), [field]: chosen[field] });
    };
    return [
      {
        title: t().status,
        items: query.fields.status.options.map((option) => ({ label: option.label, onClick: () => choose("status")(option.value) })),
      },
      {
        title: t().channel,
        items: query.fields.channel.options.map((option) => ({ label: option.label, onClick: () => choose("channel")(option.value) })),
      },
    ];
  };
  const [triggersOpen, setTriggersOpen] = createSignal(false);
  const hasTriggers = () => Boolean(triggerState()?.schedule || (triggerState()?.recordEvents.length ?? 0) > 0);
  /** A trigger that does not fire as it should: a schedule with a problem or out of step, a paused record event. */
  const triggerTrouble = () => {
    const state = triggerState();
    if (!state) return null;
    if (state.schedule?.problem) return state.schedule.problem;
    if (state.schedule?.state === "degraded" || state.recordEvents.some((trigger) => trigger.state === "paused")) return t().triggerProblem;
    return null;
  };
  /** The workflow's address with its filters, and the run it opens. */
  const runHref = (runId: string | null) => {
    const filtered = workflowUrlStateHref(new URL(props.workflowHref, "https://grids.invalid"), currentUrlState());
    const url = new URL(filtered, "https://grids.invalid");
    if (runId) url.searchParams.set("run", runId);
    return `${url.pathname}${url.search}`;
  };

  const more = (workflow: PublicWorkflow): MenuEntry[] => [
    // the triggers' details (schedule, next run, tables, filter, paused): the head's sentence sums them up
    ...(hasTriggers() ? [{ label: t().triggerDetails, icon: "bolt", onClick: () => setTriggersOpen(true) }] : []),
    { label: t().emailActivity, icon: "mail", onClick: openEmailActivity },
    { label: t().refresh, icon: "refresh", onClick: reloadAll },
    ...(props.canManageActiveWorkflow
      ? [
          {
            title: t().manage,
            items: [
              { label: t().runOptions, icon: "rocket", onClick: () => void openLaunchers(workflow) },
              { label: t().history, icon: "history", onClick: () => void openHistory(workflow) },
              { label: t().manage, icon: "settings", onClick: () => void openEditor(workflow) },
            ],
          },
        ]
      : []),
  ];

  const sentence = (workflow: PublicWorkflow) => workflowSentence(workflow, triggerState(), props.tables, locale());
  const mark = kindMark("workflow");

  return (
    <GridsFrame
      state={props.frame}
      activeKeys={props.activeWorkflow ? [`workflow:${props.activeWorkflow.id}`] : []}
      revision={props.revision}
      // a run opens beside the runs with room for its steps; that room stays while none is open, so a tablet's sidebar
      // is a drawer from the start and opening a run moves nothing
      detail={activeWorkflow() ? 480 : undefined}
      detailEmpty={{ icon: "player-play", text: t().noRunOpen }}
      // the workflow's head stands in its body (identity, state, when it starts, health): no head across the column
      head={undefined}
      // "Ausführen" is the workflow's main action on every width, also while a run is open: at the top of the sidebar,
      // floating on the phone. "Erneut ausführen" belongs to the open run.
      primary={() =>
        props.canRunActiveWorkflow && activeWorkflow()?.enabled
          ? { label: t().runShort, icon: "player-play", onClick: () => void runWorkflow() }
          : undefined
      }
    >
      <Show
        when={activeWorkflow()}
        fallback={
          <Pane label={t().workflowRuns}>
            <Empty icon="route" text={props.editMode ? t().createWorkflowSidebar : t().enableEditMode} />
          </Pane>
        }
      >
        {(workflow) => (
          <Pane.Split>
            <Pane label={t().workflowRuns} width={{ min: 320, default: 600 }} scrollKey={`grids-workflow-runs-${workflow().id}`}>
              <LiveNotice />
              <Show when={loadError()}>
                {(message) => (
                  <Notice tone="bad" actions={[{ label: t().retry, icon: "refresh", onClick: reloadAll }]}>
                    {message()}
                  </Notice>
                )}
              </Show>
              {/* a trigger that does not fire as it should is the one problem of the workflow, with its way to the details */}
              <Show when={triggerTrouble()}>
                {(problem) => (
                  <Notice tone="bad" actions={[{ label: t().triggerDetails, icon: "bolt", onClick: () => setTriggersOpen(true) }]}>
                    {problem()}
                  </Notice>
                )}
              </Show>
              {/* The body is the approved mockup's markup and CSS ported nearly 1:1 (cloud-dev/w4-grids-home v3, p-flow;
                styles in styles/workflow.port.css). The head (.ohead) is one block on the app's tint with the sign, the
                name and its state, when it starts, "Testlauf" and "…", and the health as four facts; it stays (head
                rule): it carries identity and facts, while search and "Ausführen" live at the top of the sidebar. It
                leads the runs' column, so the column scrolls on its own beside the open run. Then the filter row and the
                runs. */}
              <Canvas label={workflow().name}>
                <div class="gp-flow">
                  <div class="gf-ohead">
                    <div class="gf-orow">
                      <span class="gf-mark gf-m40" style={{ "--c": mark.color }}>
                        <Icon name={mark.icon} />
                      </span>
                      <div class="gf-oname">
                        <h1>
                          <span class="gf-title">{workflow().name}</span>
                          <span class="gf-state" data-tone={workflow().enabled ? "ok" : undefined}>
                            <span class="gf-dot" data-tone={workflow().enabled ? "ok" : undefined} />
                            {workflow().enabled ? t().workflowActive : t().workflowOff}
                          </span>
                        </h1>
                        <p class="gf-ometa">{sentence(workflow())}</p>
                      </div>
                      <div class="gf-acts2">
                        <Show when={props.canRunActiveWorkflow}>
                          <For each={scannerLaunchers()}>
                            {(launcher) => (
                              <Button icon="barcode" onClick={() => void openScanner(workflow(), launcher)}>
                                {launcher.name}
                              </Button>
                            )}
                          </For>
                          <Button icon="flask" disabled={runMut.loading()} onClick={() => void runWorkflow("dryRun")}>
                            {t().dryRun}
                          </Button>
                        </Show>
                        <Menu items={more(workflow())} />
                      </div>
                    </div>
                    {/* the health in the window as four facts, on the name's edge */}
                    <dl class="gf-facts" aria-busy={health() ? undefined : "true"}>
                      <div>
                        <dt>{t().runsFact({ window: statsWindowLabel(statsWindow(), locale()) })}</dt>
                        <dd class="gf-num">{health()?.total}</dd>
                      </div>
                      <div>
                        <dt>{t().failed}</dt>
                        <dd>
                          <Show when={health()}>
                            {(counts) => (
                              <Show when={counts().failed > 0} fallback={number(0)}>
                                <span class="gf-bad">{number(counts().failed)}</span>
                                <Show when={counts().share}>{(share) => <span class="gf-quiet">· {share()}</span>}</Show>
                              </Show>
                            )}
                          </Show>
                        </dd>
                      </div>
                      <div>
                        <dt>{t().toReview}</dt>
                        <dd>
                          <Show when={health()}>
                            {(counts) => (
                              <Show when={counts().review > 0} fallback={number(0)}>
                                <span class="gf-warn">
                                  <span class="gf-dot" data-tone="warn" />
                                  {number(counts().review)}
                                </span>
                              </Show>
                            )}
                          </Show>
                        </dd>
                      </div>
                      <div class="gf-usual">
                        <dt>{t().usualDuration}</dt>
                        <dd class="gf-num">{health()?.duration}</dd>
                      </div>
                    </dl>
                  </div>
                  {/* the filter's statements with an active filter (FilterBar), else "+ Filter"; the runs' count and window */}
                  <div class="gf-tool">
                    <Show
                      when={filtered()}
                      fallback={
                        <Menu variant="ghost" icon="plus" items={filterChoices()}>
                          {t().filter}
                        </Menu>
                      }
                    >
                      <div class="gf-fbar">
                        <FilterBar
                          query={runsQuery()}
                          state={runsListState(runsQuery(), currentUrlState())}
                          onChange={changeRuns}
                          icons={{ status: "circle-dashed", channel: "route" }}
                          results={t().runCount({ count: runs().length, more: Boolean(nextCursor()) })}
                        />
                      </div>
                    </Show>
                    <span class="gf-sp" />
                    <span class="gf-count">{t().runCount({ count: runs().length, more: Boolean(nextCursor()) })}</span>
                    <span class="gf-tsep" />
                    <Menu variant="ghost" icon="calendar" items={windowChoice()}>
                      {statsWindowLabel(statsWindow(), locale())}
                    </Menu>
                  </div>
                  {/* a run: its state's dot, what it did or what went wrong, how it started; when and how long at the end */}
                  <div>
                    <Show
                      when={runs().length > 0}
                      fallback={
                        <Show when={!(runsMut.loading() && runs().length === 0)} fallback={<Loading rows={6} lines={2} />}>
                          <Empty icon="player-play" text={filtered() ? t().noMatchingRuns : t().noRunsYet} />
                        </Show>
                      }
                    >
                      <ol class="gf-runs" aria-label={t().workflowRuns}>
                        <For each={runs()}>
                          {(run) => (
                            <li>
                              <a
                                class="gf-r"
                                href={runHref(run.id)}
                                aria-current={run.id === selectedRunId() ? "true" : undefined}
                                onClick={(event) => {
                                  if (
                                    event.defaultPrevented ||
                                    event.button !== 0 ||
                                    event.metaKey ||
                                    event.ctrlKey ||
                                    event.shiftKey ||
                                    event.altKey
                                  )
                                    return;
                                  event.preventDefault();
                                  selectRun(run.id);
                                }}
                              >
                                <span
                                  class="gf-dot"
                                  data-tone={runTone(run.status)}
                                  role="img"
                                  aria-label={workflowRunStatusLabel(run.status, locale())}
                                />
                                <span class="gf-main">
                                  <span class="gf-nm">{runTitle(run)}</span>
                                  <span class="gf-meta">{runOrigin(run)}</span>
                                </span>
                                <span class="gf-end">
                                  <span>{runTimeText(run.createdAt, locale())}</span>
                                  <span>{durationText(runDurationMs(run), locale())}</span>
                                </span>
                              </a>
                            </li>
                          )}
                        </For>
                      </ol>
                    </Show>
                    {/* the runs come in pages of 50: the next page on demand */}
                    <Show when={nextCursor()}>
                      <div class="gf-more">
                        <Button icon="chevrons-down" busy={loadMoreRunsMut.loading()} onClick={() => loadMoreRunsMut.mutate()}>
                          {t().moreRuns}
                        </Button>
                      </div>
                    </Show>
                  </div>
                </div>
              </Canvas>
              <Show when={triggerState()}>
                {(state) => (
                  <Dialog
                    title={t().automaticTriggers}
                    open={triggersOpen()}
                    onOpenChange={setTriggersOpen}
                    foot={<Button onClick={() => setTriggersOpen(false)}>{t().close}</Button>}
                  >
                    <WorkflowAutomaticTriggerState state={state()} tables={props.tables} />
                  </Dialog>
                )}
              </Show>
            </Pane>
            <Show keyed when={selectedRunId()}>
              {(runId) => (
                <WorkflowRunDetailPanel
                  runId={runId}
                  initialDetail={props.initialSelectedRun?.run.id === runId ? props.initialSelectedRun : null}
                  workflows={props.workflows}
                  workflowLevels={props.workflowLevels}
                  tables={props.tables}
                  liveCursor={props.liveCursor}
                  onRunUpdated={setRunUpdate}
                  onSelectRun={selectRun}
                  onClose={() => selectRun(null)}
                  back={{ label: t().runs, href: runHref(null) }}
                />
              )}
            </Show>
          </Pane.Split>
        )}
      </Show>
    </GridsFrame>
  );
}
