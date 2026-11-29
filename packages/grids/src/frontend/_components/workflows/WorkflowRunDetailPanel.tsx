import { liveConnection } from "@k2b/cloud/browser/live";
import type { WorkflowJsonValue } from "@k2b/cloud/workflows";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { dialogCore, panelDialogWorkspaceOptions, prompts, toast, useLocale } from "@k2b/ui";
import { type Action, Bar, Button, Canvas, Failed, Icon, Loading, Menu, type MenuEntry, Notice, Pane, RecordHead } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "../../../api/client";
import type { PublicTable } from "../../../api/public-dto";
import { GridsRunLiveEventSchema } from "../../../live-events";
import { downloadPdfResponse } from "../documents/document-download";
import { requestDocumentDownload, requestWorkflowDocumentsDownload } from "../documents/document-transfer-client";
import type { PublicDocument } from "../documents/public-document-types";
import { errorMessage } from "../utils/api-helpers";
import type {
  PublicWorkflow,
  PublicWorkflowRun,
  PublicWorkflowStepRun,
  PublicWorkspaceWorkflowRunDetail,
} from "../workspace/workspace-public-state-model";
import { openFinancialExportDialog } from "./FinancialExportDialog";
import { financialExportMessages } from "./financial-export-messages";
import { workflowMessages } from "./messages";
import { WorkflowRevisionHistory } from "./WorkflowRevisionHistory";
import {
  runStartedBy,
  stepsCount,
  WorkflowRunDocumentsSection,
  type WorkflowRunInputRow,
  WorkflowRunTechnicalSection,
  workflowStepFace,
} from "./WorkflowRunDetailSections";
import { requestWorkflowRunInput } from "./WorkflowRunInputDialog";
import { isTerminalWorkflowRunStatus, workflowChannelLabel, workflowRunStatusLabel, workflowStepOutcomeSummary } from "./workflow-display";
import { mergeRefreshedWorkflowRunDocuments, type WorkflowRunDocumentsState } from "./workflow-run-documents";
import { durationText, runDurationMs, runStateMark } from "./workflow-run-face";

const workflowRunDetailApi = apiClient.workspace["workflow-run-detail"] as unknown as {
  $get: (input: { query: { runId: string } }, options?: { init?: RequestInit }) => Promise<Response>;
};

const workflowRunDocumentsApi = apiClient.workflows.runs as unknown as {
  [":runId"]: {
    documents: {
      $get: (
        input: { param: { runId: string }; query: { limit: string; offset: string } },
        options?: { init?: RequestInit },
      ) => Promise<Response>;
    };
  };
};

const workflowRunLifecycleApi = apiClient.workflows as unknown as {
  runs: {
    [":runId"]: {
      cancel: { $post: (input: { param: { runId: string } }, options?: { init?: RequestInit }) => Promise<Response> };
    };
  };
  [":workflowId"]: {
    invoke: {
      manual: {
        $post: (
          input: {
            param: { workflowId: string };
            json: {
              mode: "execute" | "dryRun";
              inputs: Record<string, WorkflowJsonValue>;
              idempotencyKey: string;
              expectedRevision: number;
            };
          },
          options?: { init?: RequestInit },
        ) => Promise<Response>;
      };
    };
  };
};

const RUN_DOCUMENT_PAGE_SIZE = 100;

export function WorkflowRunDetailPanel(props: {
  runId: string;
  initialDetail: PublicWorkspaceWorkflowRunDetail | null;
  workflows: PublicWorkflow[];
  workflowLevels: Record<string, "none" | "read" | "write" | "admin">;
  tables: PublicTable[];
  /** The page's live cursor: updates since the page was rendered replay, so none is lost before the panel listens. */
  liveCursor: string | null;
  onRunUpdated: (run: PublicWorkflowRun) => void;
  onSelectRun: (runId: string) => void;
  onClose: () => void;
  /** The way back to the runs on the phone, where the run is a page of its own. */
  back?: Action;
  /** The run's main deed (run again, or cancel while it runs) for the phone's primary action; none for a reader. */
  onPrimary?: (action: Action | undefined) => void;
}) {
  const locale = useLocale();
  const t = () => workflowMessages.resolve([locale()]).t;
  let exportReviewController: AbortController | undefined;
  const [run, setRun] = createSignal<PublicWorkflowRun | null>(props.initialDetail?.run ?? null);
  const [inputLabels, setInputLabels] = createSignal(props.initialDetail?.inputLabels ?? {});
  const [steps, setSteps] = createSignal<PublicWorkflowStepRun[]>(props.initialDetail?.steps ?? []);
  const [stepsTruncated, setStepsTruncated] = createSignal(props.initialDetail?.stepsTruncated ?? false);
  const [documents, setDocuments] = createSignal<WorkflowRunDocumentsState>({
    items: props.initialDetail?.documents.items ?? [],
    total: props.initialDetail?.documents.total ?? 0,
    hasMore: props.initialDetail?.documents.hasMore ?? false,
    nextOffset: props.initialDetail?.documents.nextOffset ?? null,
  });
  const [downloadingDocumentId, setDownloadingDocumentId] = createSignal<string | null>(null);
  const [downloadingAll, setDownloadingAll] = createSignal(false);
  const [provenance, setProvenance] = createSignal(props.initialDetail?.provenance ?? null);
  const activeWorkflow = createMemo(() => props.workflows.find((workflow) => workflow.id === run()?.workflowId) ?? null);
  const revisionWorkflow = createMemo(() => {
    const active = activeWorkflow();
    if (active) return active;
    const current = run();
    if (!current?.workflowId) return null;
    return {
      id: current.workflowId,
      name: provenance()?.workflowName ?? t().deletedWorkflow,
      revision: current.workflowRevision,
    };
  });
  const latestProgressAt = createMemo(() => {
    const values = [
      run()?.createdAt,
      run()?.startedAt,
      run()?.finishedAt,
      ...steps().flatMap((step) => [step.startedAt, step.finishedAt]),
    ].filter((value): value is string => Boolean(value));
    return values.sort((left, right) => new Date(right).getTime() - new Date(left).getTime())[0] ?? null;
  });
  const waitingFor = createMemo(() => {
    if (run()?.status !== "waiting") return null;
    return (
      steps()
        .map((step) => workflowStepOutcomeSummary(step.outcome, locale()))
        .find((summary) => summary?.startsWith(t().waiting)) ?? t().waiting
    );
  });
  const inputRows = createMemo(() => {
    const workflow = activeWorkflow();
    return Object.entries(run()?.inputs ?? {}).map(([name, value]) => {
      const definition = workflow?.plan.inputs.find((input) => input.name === name);
      const label = typeof definition?.config.label === "string" ? definition.config.label : name;
      const tableId = workflow?.plan.bindings[`inputs.${name}.table`];
      const table = typeof tableId === "string" ? props.tables.find((candidate) => candidate.id === tableId) : null;
      const formatValue = (value: unknown) => JSON.stringify(value) ?? String(value);
      const formatRecordId = (recordId: unknown) =>
        typeof recordId === "string" ? `${table?.name ?? t().record} ${recordId.slice(0, 8)}` : formatValue(recordId);
      const display =
        definition?.type === "record"
          ? typeof value === "string"
            ? (inputLabels()[value] ?? formatRecordId(value))
            : formatRecordId(value)
          : definition?.type === "recordList" && Array.isArray(value)
            ? value
                .map((recordId) =>
                  typeof recordId === "string" ? (inputLabels()[recordId] ?? formatRecordId(recordId)) : formatRecordId(recordId),
                )
                .join(", ")
            : typeof value === "string"
              ? value
              : formatValue(value);
      // a record whose table is known opens from its name
      const href =
        definition?.type === "record" && typeof value === "string" && table
          ? `/app/grids/${encodeURIComponent(run()?.baseId ?? "")}/table/${encodeURIComponent(table.id)}?record=${encodeURIComponent(value)}`
          : undefined;
      return { name, label, display, href } satisfies WorkflowRunInputRow;
    });
  });
  /** The way out of a problem that names a record: open the first record the run read. */
  const recordWayOut = createMemo((): Action | undefined => {
    const input = inputRows().find((row) => row.href);
    return input?.href ? { label: t().openNamed({ name: input.label }), icon: "external-link", href: input.href } : undefined;
  });
  /** The one line at the top of an open run: what went wrong or waits, or what it did. */
  const runLine = (current: PublicWorkflowRun): { tone: "bad" | "warn" | "ok"; icon: string; lead: string; rest?: string } | null => {
    if ((current.status === "failed" || current.status === "canceled") && current.error)
      return { tone: "bad", icon: "alert-circle", lead: current.error.message, rest: canWrite() ? t().fixAndRunAgain : undefined };
    if (current.status === "needs_attention" || current.status === "waiting")
      return {
        tone: "warn",
        icon: "alert-triangle",
        lead: current.error?.message ?? waitingFor() ?? t().needsAttention,
        rest: t().waitsForReview,
      };
    return current.resultMessage ? { tone: "ok", icon: "circle-check", lead: current.resultMessage } : null;
  };
  const canWrite = createMemo(() => {
    const workflowId = run()?.workflowId;
    return workflowId ? ["write", "admin"].includes(props.workflowLevels[workflowId] ?? "none") : false;
  });

  const loadMoreDocumentsMut = mutations.create<
    PublicWorkspaceWorkflowRunDetail["documents"],
    { runId: string; offset: number },
    { runId: string; offset: number }
  >({
    onBefore: (request) => request,
    mutation: async ({ runId, offset }, { abortSignal }) => {
      const response = await workflowRunDocumentsApi[":runId"].documents.$get(
        {
          param: { runId },
          query: { limit: String(RUN_DOCUMENT_PAGE_SIZE), offset: String(offset) },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await errorMessage(response, t().loadMoreGeneratedDocumentsFailed));
      return response.json();
    },
    onSuccess: (page, request) => {
      if (!request || request.runId !== props.runId) return;
      setDocuments((current) => {
        if (current.nextOffset !== request.offset) return current;
        const seen = new Set(current.items.map((document) => document.id));
        return {
          items: [...current.items, ...page.items.filter((document) => !seen.has(document.id))],
          total: page.total ?? current.total,
          hasMore: page.hasMore ?? false,
          nextOffset: page.nextOffset ?? null,
        };
      });
    },
  });

  const loadMut = mutations.create<PublicWorkspaceWorkflowRunDetail, string, { runId: string }>({
    // Selecting another run replaces the read in flight.
    concurrency: "replace",
    onBefore: (runId) => ({ runId }),
    mutation: async (runId, { abortSignal }) => {
      const response = await workflowRunDetailApi.$get({ query: { runId } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await errorMessage(response, t().loadRunFailed));
      return response.json() as Promise<PublicWorkspaceWorkflowRunDetail>;
    },
    onSuccess: (detail, context) => {
      if (context?.runId !== props.runId || detail.run.id !== context.runId) return;
      setRun(detail.run);
      setInputLabels(detail.inputLabels);
      setProvenance(detail.provenance);
      setSteps(detail.steps);
      setStepsTruncated(detail.stepsTruncated);
      setDocuments((current) => mergeRefreshedWorkflowRunDocuments(current, detail.documents));
    },
  });

  onCleanup(() => {
    exportReviewController?.abort();
    loadMut.abort();
    loadMoreDocumentsMut.abort();
  });

  /** The latest detail read; a read that starts later replaces its result. */
  let reading: Promise<unknown> = Promise.resolve();
  const load = (runId: string) => (reading = loadMut.mutate(runId));
  const refresh = (runId = props.runId) => {
    if (!loadMut.loading()) void load(runId);
  };
  /**
   * Reads the run once the read in flight, which may predate the update that asks for it, has finished, and
   * settles when the result is shown. A failed read rejects, so live updates retry it. A run that is no longer
   * selected is not read: its read would replace the one of the selected run.
   */
  const readAgain = async (runId: string) => {
    await reading;
    if (runId !== props.runId) return;
    const outcome = await load(runId);
    if (outcome === "error") throw loadMut.error();
  };

  createEffect(() => {
    const current = run();
    if (current) props.onRunUpdated(current);
  });

  let loadedRunId = props.initialDetail?.run.id ?? null;
  createEffect(() => {
    const runId = props.runId;
    if (loadedRunId === runId) return;
    exportReviewController?.abort();
    loadedRunId = runId;
    setRun(null);
    setInputLabels({});
    setProvenance(null);
    setSteps([]);
    setDocuments({ items: [], total: 0, hasMore: false, nextOffset: null });
    void load(runId);
  });

  const liveRunId = createMemo(() => {
    const current = run();
    return current && !isTerminalWorkflowRunStatus(current.status) ? current.id : null;
  });
  const liveWorkflowId = createMemo(() => {
    const current = run();
    return current && !isTerminalWorkflowRunStatus(current.status) ? current.workflowId : null;
  });

  createEffect(() => {
    const runId = liveRunId();
    const workflowId = liveWorkflowId();
    if (!runId || !workflowId) return;
    let fallbackTimer: ReturnType<typeof setInterval> | null = null;
    // A failed read shows its error in the panel.
    const readSelectedRun = () => void readAgain(runId).catch(() => undefined);
    const stopFallback = () => {
      if (fallbackTimer) clearInterval(fallbackTimer);
      fallbackTimer = null;
    };
    // Once live updates stopped, the panel reads the run until it ends.
    const startFallback = () => {
      fallbackTimer ??= setInterval(() => {
        if (run() && isTerminalWorkflowRunStatus(run()!.status)) stopFallback();
        else if (document.visibilityState === "visible") readSelectedRun();
      }, 10_000);
    };
    // A run update is written after the workflow runtime committed the transition, so it can be lost; a return
    // to the tab reads the run once.
    const readOnReturn = () => {
      if (document.visibilityState === "visible") readSelectedRun();
    };
    document.addEventListener("visibilitychange", readOnReturn);
    const subscription = liveConnection("/api/grids/live").subscribe(
      "runs",
      { workflow: workflowId },
      {
        cursor: props.liveCursor,
        parse: (data) => GridsRunLiveEventSchema.parse(data),
        apply: async (events) => {
          // A read still in flight may predate these updates; they apply after it.
          await reading;
          let readAfter = false;
          for (const { data: event } of events) {
            if (event.run.id !== runId) continue;
            setRun((current) => (current?.id === runId ? { ...current, ...event.run } : current));
            if (event.steps.length > 0) {
              setSteps((current) => {
                const next = new Map(current.map((step) => [step.key, step]));
                for (const step of event.steps) next.set(step.key, step);
                return [...next.values()].sort(
                  (left, right) =>
                    Date.parse(left.startedAt ?? "") - Date.parse(right.startedAt ?? "") || left.key.localeCompare(right.key),
                );
              });
            }
            // Updates do not carry permission-checked confirmation details or the final result: a parked or
            // finished run is read again.
            if (isTerminalWorkflowRunStatus(event.run.status) || event.run.status === "waiting") readAfter = true;
          }
          if (readAfter) await readAgain(runId);
        },
        resync: () => readAgain(runId),
        unavailable: startFallback,
      },
    );
    // Without the page's cursor the subscription starts at the current position, so the run is read once.
    if (props.liveCursor === null) readSelectedRun();
    onCleanup(() => {
      document.removeEventListener("visibilitychange", readOnReturn);
      stopFallback();
      subscription.close();
    });
  });

  const downloadDocument = async (document: PublicDocument) => {
    // One download at a time, whether it started from the row or its download button.
    if (downloadingDocumentId() !== null) return;
    setDownloadingDocumentId(document.id);
    try {
      const res = await requestDocumentDownload(document.id);
      await downloadPdfResponse(res, document.filename);
    } catch (error) {
      prompts.error(error instanceof Error ? error.message : t().downloadDocumentFailed);
    } finally {
      setDownloadingDocumentId(null);
    }
  };

  /** A step's financial export opens its review; a confirmed review reads the run again. */
  const inspectExport = async (receiptId: string) => {
    const runId = props.runId;
    exportReviewController?.abort();
    const controller = new AbortController();
    exportReviewController = controller;
    try {
      const confirmed = await openFinancialExportDialog({ runId, receiptId }, controller.signal);
      if (confirmed && !controller.signal.aborted && props.runId === runId) refresh(runId);
    } finally {
      if (exportReviewController === controller) exportReviewController = undefined;
    }
  };

  const cancelMut = mutations.create<PublicWorkflowRun, void>({
    mutation: async (_, { abortSignal }) => {
      const response = await workflowRunLifecycleApi.runs[":runId"].cancel.$post(
        { param: { runId: props.runId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await errorMessage(response, t().cancelRunFailed));
      return response.json();
    },
    onSuccess: (canceled) => {
      setRun(canceled);
      toast.success(t().runCanceled);
      refresh(canceled.id);
    },
    onError: (error) => prompts.error(error.message),
  });

  const rerunMut = mutations.create<{ runId: string }, { inputs: Record<string, WorkflowJsonValue>; mode: "execute" | "dryRun" }>({
    mutation: async ({ inputs, mode }, { abortSignal }) => {
      const workflow = activeWorkflow();
      if (!workflow) throw new Error(t().workflowDefinitionUnavailable);
      const response = await workflowRunLifecycleApi[":workflowId"].invoke.manual.$post(
        {
          param: { workflowId: workflow.id },
          json: {
            mode,
            inputs,
            idempotencyKey: crypto.randomUUID(),
            expectedRevision: workflow.revision,
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await errorMessage(response, t().rerunFailed));
      return response.json();
    },
    onSuccess: (receipt) => {
      toast.success(t().newRunStarted);
      props.onSelectRun(receipt.runId);
    },
    onError: (error) => prompts.error(error.message),
  });

  const cancelRun = async () => {
    const confirmed = await prompts.confirm(t().cancelRunConfirm, {
      title: t().cancelWorkflowRun,
      icon: "ti ti-player-stop",
      confirmText: t().cancelRun,
      variant: "danger",
    });
    if (confirmed) cancelMut.mutate();
  };

  const runAgain = async () => {
    const workflow = activeWorkflow();
    const current = run();
    // A run that is still being started cannot be started a second time from the menu or the main action.
    if (!workflow || !current || rerunMut.loading()) return;
    const inputs = await requestWorkflowRunInput({
      workflow,
      tables: props.tables,
      mode: current.mode,
      initialValues: current.inputs,
    });
    if (inputs !== undefined) rerunMut.mutate({ inputs, mode: current.mode });
  };

  const inspectRevision = async () => {
    const workflow = revisionWorkflow();
    const current = run();
    if (!workflow || !current) return;
    await dialogCore.open<void>(
      (close) => (
        <WorkflowRevisionHistory
          workflow={workflow}
          initialRevision={current.workflowRevision}
          canRestore={false}
          onChanged={() => undefined}
          onClose={close}
        />
      ),
      panelDialogWorkspaceOptions,
    );
  };

  const downloadAllDocuments = async () => {
    setDownloadingAll(true);
    try {
      const res = await requestWorkflowDocumentsDownload(props.runId);
      await downloadPdfResponse(res, `workflow-run-${props.runId.slice(0, 8)}`);
    } catch (error) {
      prompts.error(error instanceof Error ? error.message : t().downloadGeneratedDocumentsFailed);
    } finally {
      setDownloadingAll(false);
    }
  };

  const running = () => {
    const current = run();
    return Boolean(current && !isTerminalWorkflowRunStatus(current.status));
  };
  /** Rarer commands on the run; the main action stands beside them. */
  const runMenu = (): MenuEntry[] => [
    ...(run() && canWrite() && running()
      ? [{ label: t().rerunWithInputs, icon: "repeat", onClick: () => void runAgain(), disabled: rerunMut.loading() }]
      : []),
    { label: t().refreshRunDetails, icon: "refresh", onClick: () => refresh() },
  ];
  createEffect(() => {
    const current = run();
    props.onPrimary?.(
      !current || !canWrite()
        ? undefined
        : running()
          ? { label: t().cancelRun, icon: "player-stop", onClick: () => void cancelRun() }
          : { label: t().runAgain, icon: "refresh", onClick: () => void runAgain() },
    );
  });
  onCleanup(() => props.onPrimary?.(undefined));

  return (
    <Pane
      label={t().workflowRun}
      detail
      back={props.back}
      scrollKey={`grids-workflow-run-detail-${props.runId}`}
      head={
        <Bar
          start={
            // the run's sign is its state (the same as its row's dot), its name when it started, its line how it went
            <Show when={run()} fallback={<RecordHead name={t().workflowRun} />}>
              {(current) => (
                <RecordHead
                  name={runName(current().createdAt, locale())}
                  mark={runStateMark(current().status, locale())}
                  meta={runSentence(current(), provenance(), locale())}
                />
              )}
            </Show>
          }
          end={
            <>
              <Show when={run() && canWrite()}>
                <Show
                  when={running()}
                  fallback={
                    <Button icon="refresh" busy={rerunMut.loading()} onClick={() => void runAgain()}>
                      {t().runAgain}
                    </Button>
                  }
                >
                  <Button icon="player-stop" busy={cancelMut.loading()} onClick={() => void cancelRun()}>
                    {t().cancelRun}
                  </Button>
                </Show>
              </Show>
              <Menu label={t().moreRunActions} items={runMenu()} />
              <Button icon="x" variant="ghost" label={t().closeRunDetails} onClick={props.onClose} closes />
            </>
          }
        />
      }
    >
      {/* k2b-ui gap: v1 announced a change of the run's state (aria-live); v2 has no primitive for a polite announcement */}
      <Show when={!run()}>
        <Show when={loadMut.error()} fallback={<Loading rows={6} lines={2} />}>
          {(error) => <Failed text={`${t().couldNotLoadRun} ${error().message}`} onRetry={() => refresh()} />}
        </Show>
      </Show>
      <Show when={run() && loadMut.error()}>
        {(error) => (
          <Notice tone="bad" title={t().couldNotRefreshRun} actions={[{ label: t().retry, icon: "refresh", onClick: () => refresh() }]}>
            {error().message}
          </Notice>
        )}
      </Show>

      <Show when={run()}>
        {(current) => (
          <>
            {/* The open run is the approved mockup's markup and CSS ported nearly 1:1 (cloud-dev/w4-grids-home v3,
                p-flow; styles in styles/workflow.port.css): its one problem with a way out, its steps, its inputs. */}
            <Canvas label={t().workflowRun}>
              <div class="gp-flow">
                {/* the one problem as a sentence with its way out, on the head's tint; a run that went well says what it did */}
                <Show when={runLine(current())}>
                  {(line) => (
                    <div class="gf-dhead">
                      <p class="gf-dsays">{runSentence(current(), provenance(), locale())}</p>
                      <p class="gf-dwarn" data-tone={line().tone}>
                        <Icon name={line().icon} />
                        <span>
                          <b>{line().lead}</b>
                          <Show when={line().rest}>{(rest) => <span class="gf-rest"> {rest()}</span>}</Show>
                        </span>
                        <Show when={line().tone !== "ok" ? recordWayOut()?.href : undefined}>
                          {(href) => (
                            <span class="gf-way">
                              <Button href={href()}>{recordWayOut()?.label}</Button>
                            </span>
                          )}
                        </Show>
                      </p>
                    </div>
                  )}
                </Show>
                <div class="gf-dmain">
                  {/* the run's way as a timeline: each step's sign, what it did or what went wrong, how long and where */}
                  <Show when={steps().length > 0 || loadMut.loading()}>
                    <section class="gf-dsec" aria-labelledby="gf-steps">
                      <h2 id="gf-steps">
                        {t().steps}
                        <Show when={steps().length > 0}>
                          <em>{stepsCount(steps(), locale())}</em>
                        </Show>
                      </h2>
                      <Show when={stepsTruncated()}>
                        <p class="gf-note">{t().stepsTruncated}</p>
                      </Show>
                      <Show when={steps().length > 0} fallback={<Loading rows={3} lines={2} />}>
                        <ol class="gf-tl">
                          <For each={steps()}>
                            {(step) => {
                              const face = () => workflowStepFace(step, locale());
                              return (
                                <li class="gf-tli">
                                  <span class="gf-sys" data-tone={face().tone} role="img" aria-label={face().label}>
                                    <Icon name={face().icon} />
                                  </span>
                                  <div>
                                    {/* a failed step names itself and what went wrong; a done one what it did */}
                                    <p classList={{ "gf-off": face().tone === "skip" }}>
                                      <Show when={face().error} fallback={face().text}>
                                        {(error) => (
                                          <>
                                            <b>{face().name}</b>: {error()}
                                          </>
                                        )}
                                      </Show>
                                    </p>
                                    <Show when={face().where}>
                                      <small>{face().where}</small>
                                    </Show>
                                    <Show when={step.documentConfirmation}>
                                      {(confirmation) => (
                                        <span class="gf-stepact">
                                          <Button icon="file-check" onClick={() => void inspectExport(confirmation().receiptId)}>
                                            {financialExportMessages.resolve([locale()]).t.title}
                                          </Button>
                                        </span>
                                      )}
                                    </Show>
                                  </div>
                                </li>
                              );
                            }}
                          </For>
                        </ol>
                      </Show>
                    </section>
                  </Show>
                  {/* the inputs label-left; a record the run read opens from its name; no inputs, no section */}
                  <Show when={inputRows().length > 0}>
                    <section class="gf-dsec" aria-labelledby="gf-inputs">
                      <h2 id="gf-inputs">{t().input}</h2>
                      <dl class="gf-fl">
                        <For each={inputRows()}>
                          {(input) => (
                            <>
                              <dt>{input.label}</dt>
                              <dd>
                                <Show when={input.href} fallback={input.display}>
                                  {(href) => (
                                    <a class="gf-lnk" href={href()}>
                                      {input.display}
                                    </a>
                                  )}
                                </Show>
                              </dd>
                            </>
                          )}
                        </For>
                      </dl>
                    </section>
                  </Show>
                </div>
              </div>
            </Canvas>
            <WorkflowRunDocumentsSection
              documents={documents()}
              downloadingDocumentId={downloadingDocumentId()}
              downloadingAll={downloadingAll()}
              loadingMore={loadMoreDocumentsMut.loading()}
              loadMoreError={loadMoreDocumentsMut.error()?.message}
              onDownload={(document) => void downloadDocument(document)}
              onDownloadAll={() => void downloadAllDocuments()}
              onLoadMore={(offset) => loadMoreDocumentsMut.mutate({ runId: props.runId, offset })}
            />
            <WorkflowRunTechnicalSection
              run={current()}
              provenance={provenance()}
              latestProgressAt={latestProgressAt()}
              waitingFor={waitingFor()}
              canInspectRevision={revisionWorkflow() !== null}
              onInspectRevision={() => void inspectRevision()}
            />
          </>
        )}
      </Show>
    </Pane>
  );
}

/** A run is named by when it started: "Lauf von 09:57" today, "Lauf vom 25.11., 07:43" before. */
const runName = (value: string, locale: string) => {
  const { t } = workflowMessages.resolve([locale]);
  const date = new Date(value);
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? t.runAtTime({ time: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(date) })
    : t.runAt({
        value: new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(date),
      });
};

/** How the run went and who started it, in one line: "Fehlgeschlagen nach 2,6 s · ausgelöst von Jonas Kern über …". */
const runSentence = (run: PublicWorkflowRun, provenance: PublicWorkspaceWorkflowRunDetail["provenance"] | null, locale: string) => {
  const { t } = workflowMessages.resolve([locale]);
  const how = isTerminalWorkflowRunStatus(run.status)
    ? t.runFinishedAfter({ state: workflowRunStatusLabel(run.status, locale), duration: durationText(runDurationMs(run), locale) })
    : run.status === "running" && run.startedAt
      ? t.runRunningSince({ time: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(new Date(run.startedAt)) })
      : workflowRunStatusLabel(run.status, locale);
  return `${how} · ${t.runStartedByVia({ who: runStartedBy(run, provenance, locale), channel: workflowChannelLabel(run.channel, locale) })}`;
};
