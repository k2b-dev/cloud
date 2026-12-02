import { documentNavigate } from "@k2b/ssr/nav";
import { prompts } from "@k2b/ui";
import { Button, useToast } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { openPanel } from "../../../browser/panel";
import { invokeCapabilityWithDataSchema } from "../../../capabilities/client";
import { isCodeOutputLogEntry, isCodeOutputStepEntry } from "../../../code/output-window";
import type { CodeLive } from "../CodeLiveStrip";
import {
  type CodePageData,
  type CodePageReady,
  type CodePageRun,
  type CodePageRunDetail,
  coreQuery,
  RunListSchema,
  StartSchema,
} from "../data";
import { withQuery } from "../page-kit";
import { codeOperationText } from "../targets";
import type { CodeProjectText } from "./CodeProject";
import { CodeRunChart } from "./CodeRunChart";
import { Empty, RunRow, runDuration, runStateWord, runTone, runWhen, triggerWord } from "./parts";

/** Each "Load older runs" asks Core for this many more. */
const MORE = 20;

const failedRun = (run: Pick<CodePageRun, "state">) => run.state === "failed" || run.state === "cancelled";
const triggerOf = (kind: "schedule" | "manual" | "event" | "route" | undefined): CodePageRun["trigger"] =>
  kind === "schedule" ? "schedule" : kind === "event" ? "event" : kind === "route" ? "path" : "manual";

/**
 * Runs (mockup `runsBody()`): all runs on the left as 32 px rows with "All · Only failures", the chosen run on the right
 * with what happened, its calls and its output. The chosen run and the filter live in the address (`?run=`,
 * `?filter=failed`), so reload and Back return to them. On the phone the run is a second step with a way back.
 */
export function CodeProjectRuns(props: { data: CodePageData; state: CodePageReady; text: CodeProjectText; live: CodeLive }) {
  const v = props.text.v;
  const t = props.text.t;
  const filter = () => (props.state.runFilter === "failed" ? "failed" : "all");
  const [extra, setExtra] = createSignal<CodePageRun[]>([]);
  const [cursor, setCursor] = createSignal(props.state.runs?.nextCursor ?? null);
  const [loading, setLoading] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  // Loaded runs with their live state; runs that started after the page loaded come first.
  const all = (): CodePageRun[] => {
    const loaded = [...(props.state.runs?.items ?? []), ...extra()];
    const fresh = props.live
      .runs()
      .filter((run) => !loaded.some((item) => item.id === run.id))
      .map(
        (run): CodePageRun => ({
          id: run.id,
          versionId: "",
          versionNumber: null,
          // A live hint names no trigger; the automation it belongs to says how it starts.
          trigger: triggerOf(props.state.automations?.find((automation) => automation.entrypoint === run.entrypoint)?.kind),
          entrypoint: run.entrypoint ?? "",
          state: run.state,
          outcome: null,
          createdAt: run.createdAt,
          startedAt: run.startedAt ?? null,
          endedAt: null,
        }),
      );
    return [
      ...fresh,
      ...loaded.map((run) => {
        const live = props.live.runs().find((item) => item.id === run.id);
        return live ? { ...run, state: live.state } : run;
      }),
    ];
  };
  const listed = () => all().filter((run) => filter() === "all" || failedRun(run));
  const selected = () => props.state.run?.run.id ?? null;
  /** Counts are exact only when every run is loaded; until then the switch names the filter without a number. */
  const count = (which: "all" | "failed") => (cursor() === null ? all().filter((run) => which === "all" || failedRun(run)).length : null);
  const filterHref = (which: "all" | "failed") =>
    withQuery(props.data.href, { tab: "runs", filter: which === "failed" ? "failed" : undefined });
  const runHref = (run: CodePageRun) =>
    withQuery(props.data.href, { tab: "runs", run: run.id, filter: filter() === "failed" ? "failed" : undefined });
  const more = async () => {
    if (loading() || !cursor()) return;
    setFailed(false);
    setLoading(true);
    const result = await invokeCapabilityWithDataSchema(
      coreQuery("code.run.list", { codeId: props.state.code.id, limit: MORE, cursor: cursor() }),
      RunListSchema,
    ).catch(() => null);
    setLoading(false);
    if (!result?.ok) return setFailed(true);
    const numbers = new Map(props.state.versions.map((version) => [version.id, version.number]));
    setExtra([...extra(), ...result.data.data.items.map((run) => ({ ...run, versionNumber: numbers.get(run.versionId) ?? null }))]);
    setCursor(result.data.data.nextCursor);
  };
  return (
    <Show when={props.state.runs} fallback={<Empty icon="alert-triangle" tone="bad" title={t().runsLoadFailed} text={t().loadKeeps} />}>
      <Show when={all().length > 0} fallback={<Empty icon="clock-play" title={t().runsEmptyTitle} text={t().runsEmptyManual} />}>
        <Show when={props.state.runDays}>{(days) => <CodeRunChart days={days()} text={props.text} />}</Show>
        <div class="cp-runs">
          <div class="cp-rleft">
            <div class="cp-lhead" role="group" aria-label={v().filterLabel}>
              <a href={filterHref("all")} aria-current={filter() === "all" ? "true" : undefined}>
                {v().filterAll}
                <Show when={count("all") !== null}>
                  <span class="cp-c"> {count("all")}</span>
                </Show>
              </a>
              <a href={filterHref("failed")} aria-current={filter() === "failed" ? "true" : undefined}>
                {v().filterFailed}
                <Show when={count("failed") !== null}>
                  <span class="cp-c"> {count("failed")}</span>
                </Show>
              </a>
            </div>
            <div class="cp-rscroll" role="list" aria-label={v().tabRuns}>
              <Show when={listed().length > 0} fallback={<p class="cp-none">{t().runsFilterEmpty}</p>}>
                <For each={listed()}>
                  {(run) => (
                    <div role="listitem">
                      <RunRow run={run} href={runHref(run)} current={run.id === selected()} text={props.text} />
                    </div>
                  )}
                </For>
              </Show>
              <Show when={failed()}>
                <p class="cp-none" role="alert">
                  {t().olderFailed}
                </p>
              </Show>
              <Show when={cursor()}>
                <div class="cp-more">
                  <Button variant="text" icon={failed() ? "refresh" : "chevron-down"} busy={loading()} onClick={() => void more()}>
                    {t().olderRuns}
                  </Button>
                </div>
              </Show>
            </div>
          </div>
          <div class="cp-rright">
            <a class="cp-back" href={filterHref(filter())}>
              <i class="ti ti-chevron-left" aria-hidden="true" />
              {v().backToRuns}
            </a>
            <Show
              when={props.state.run}
              fallback={
                <Show when={props.state.selectionFailed}>
                  <Empty icon="alert-triangle" tone="bad" title={t().runFailedToLoad} text={t().selectionKeeps} />
                </Show>
              }
            >
              {(detail) => <RunDetail data={props.data} state={props.state} detail={detail()} text={props.text} live={props.live} />}
            </Show>
          </div>
        </div>
      </Show>
    </Show>
  );
}

/** One run (mockup `runDetail()`): when, state and actions; what happened; its calls; its output. */
function RunDetail(props: { data: CodePageData; state: CodePageReady; detail: CodePageRunDetail; text: CodeProjectText; live: CodeLive }) {
  const v = props.text.v;
  const t = props.text.t;
  const toast = useToast();
  const run = () => ({
    ...props.detail.run,
    state: props.live.runs().find((item) => item.id === props.detail.run.id)?.state ?? props.detail.run.state,
  });
  const words = () => props.state.words?.runs[run().id];
  const automation = () => props.state.automations?.find((entry) => entry.entrypoint === run().entrypoint);
  const calls = () => props.detail.calls;
  const [rerunning, setRerunning] = createSignal(false);
  // As on the v1 page: a failed run after an action, or a started event run, may run again for an editor.
  const canRerun = () =>
    failedRun(run()) &&
    run().state === "failed" &&
    (run().trigger === "event"
      ? run().startedAt !== null
      : run().trigger !== "path" && (calls() ?? []).some((call) => call.kind === "action")) &&
    props.state.permission === "editor" &&
    props.state.code.state === "active";
  const rerun = async () => {
    if (props.detail.inputTooLarge) return toast(t().rerunNeedsInputTitle, { status: "bad" });
    const did = words()?.untilThen.items ?? [];
    const confirmed = await prompts.confirm(
      <div class="cloud-code__dialog">
        <Show when={did.length > 0} fallback={<p>{t().rerunNoEffect}</p>}>
          <p>{t().rerunAlready}</p>
          <ul class="cloud-code__confirm-list">
            <For each={did}>{(row) => <li>{row.text}</li>}</For>
          </ul>
        </Show>
        <p class="cloud-code__meta">{t().rerunNote}</p>
      </div>,
      { title: t().rerunTitle, confirmText: t().rerun, icon: "ti ti-refresh" },
    );
    if (!confirmed) return;
    setRerunning(true);
    const result = await invokeCapabilityWithDataSchema(
      {
        appId: "core",
        capabilityId: "code.run",
        kind: "action",
        target: { type: "core.code", id: props.state.code.id },
        input: { entrypoint: run().entrypoint, input: props.detail.input ?? null, rerunOf: run().id },
        // One rerun per failed run, also after a lost response or a double click.
        idempotencyKey: `rerun:${run().id}`,
      },
      StartSchema,
    ).catch(() => null);
    setRerunning(false);
    if (!result?.ok) return toast(t().rerunFailed, { status: "bad" });
    toast(t().rerunStarted, { status: "ok" });
    documentNavigate(withQuery(props.data.href, { tab: "runs", run: result.data.data.runId }));
  };
  /** What happened, in words: the reason of a failure, else the read model's title and what it did until then. */
  const happened = () => {
    const model = words();
    if (failedRun(run())) return model?.reason ?? (run().outcome ? t().outcome({ code: run().outcome! }) : null);
    return model?.title ?? null;
  };
  const did = () => (failedRun(run()) ? [] : (words()?.untilThen.items ?? []));
  const output = () => {
    const window = props.detail.consoleOutput;
    if (!window) return null;
    return window.entries.flatMap((entry) => {
      const join = (parts: { type: string; text?: string; name?: string }[] | undefined) =>
        (parts ?? []).map((part) => (part.type === "text" ? (part.text ?? "") : `[Secret: ${part.name ?? ""}]`)).join("");
      if (isCodeOutputLogEntry(entry)) return [join(entry.text)];
      if (isCodeOutputStepEntry(entry)) return [[join(entry.label), join(entry.message)].filter(Boolean).join(": ")];
      return [];
    });
  };
  const callWord = (call: NonNullable<CodePageRunDetail["calls"]>[number]) =>
    call.refusal
      ? `${v().callRefused}${call.summary ? `: ${call.summary}` : ""}`
      : call.state === "failed"
        ? `${v().callFailed}${call.summary ? `: ${call.summary}` : ""}`
        : call.state === "running"
          ? v().callRunning
          : call.state === "uncertain"
            ? v().callUncertain
            : (call.summary ?? v().callDone);
  const callTone = (call: NonNullable<CodePageRunDetail["calls"]>[number]) =>
    call.refusal || call.state === "failed" ? "bad" : call.state === "succeeded" ? undefined : "none";
  return (
    <>
      <section class="cp-dsec" aria-labelledby="cp-run-title">
        <div class="cp-dtop">
          <h3 id="cp-run-title">{v().runOf({ when: runWhen(run().createdAt, props.text) })}</h3>
          <span class="cp-sp" />
          <Show when={failedRun(run()) && props.state.permission === "editor" && props.data.editor}>
            {(panel) => (
              // Secondary: the head's "Edit with Gustav" stays the page's one primary action. k2b-ui gap: v2 Button has no quiet AI
              // variant (plum sign and words, no fill), which this action would take.
              <Button icon="sparkles" onClick={() => openPanel(panel().provider)}>
                {v().clarifyWith({ name: panel().label })}
              </Button>
            )}
          </Show>
          <Show when={canRerun()}>
            <Button icon="refresh" busy={rerunning()} onClick={() => void rerun()}>
              {t().rerun}
            </Button>
          </Show>
        </div>
        <p class="cp-dfacts">
          <span class="cp-state" data-tone={runTone(run().state) === "bad" ? "bad" : runTone(run().state) === undefined ? "ok" : undefined}>
            {runStateWord(run().state, v())}
          </span>
          <span>
            {triggerWord(run().trigger, v())} <b>{automation()?.title ?? run().title ?? ""}</b>
          </span>
          <Show when={runDuration(run(), props.text.locale())}>
            <span>
              {v().duration} <b>{runDuration(run(), props.text.locale())}</b>
            </span>
          </Show>
          <Show when={run().versionNumber}>
            <span>
              {v().versionLabel} <b>{run().versionNumber}</b>
            </span>
          </Show>
          <Show when={run().rerunOf}>
            {(original) => (
              <a class="cp-link" href={withQuery(props.data.href, { tab: "runs", run: original() })}>
                {t().rerunOfRun}
              </a>
            )}
          </Show>
        </p>
      </section>
      <Show when={happened() || did().length > 0}>
        <section class="cp-dsec">
          <h3>{v().whatHappened}</h3>
          <Show when={happened()}>
            <p>{happened()}</p>
          </Show>
          <Show when={did().length > 0}>
            <ul class="cp-did">
              <For each={did()}>{(row) => <li>{row.text}</li>}</For>
            </ul>
          </Show>
        </section>
      </Show>
      <Show when={calls()} fallback={<p class="cp-none">{v().callsHidden}</p>}>
        {(list) => (
          <>
            <section class="cp-dsec cp-calls">
              <h3>
                {v().calls}{" "}
                <span class="cp-c">
                  {list().length}
                  {props.detail.nextCallCursor !== null ? "+" : ""}
                </span>
              </h3>
              <For each={list()}>
                {(call) => (
                  <div class="cp-rrow">
                    <span class="cp-dot" data-tone={callTone(call)} aria-hidden="true" />
                    <span class="cp-rt">{call.ordinal}</span>
                    <span class="cp-rg">{codeOperationText(call.capability, props.state.operationLabels)}</span>
                    <span class={callTone(call) === "bad" ? "cp-rw" : "cp-rd"}>{callWord(call)}</span>
                  </div>
                )}
              </For>
            </section>
            <section class="cp-dsec">
              <h3>{v().output}</h3>
              <Show when={(output() ?? []).length > 0} fallback={<p class="cp-muted">{v().outputNone}</p>}>
                <pre class="cp-code">
                  <For each={output()}>{(line) => <div>{line || " "}</div>}</For>
                </pre>
                <p class="cp-hint">{v().outputRedacted}</p>
              </Show>
            </section>
          </>
        )}
      </Show>
    </>
  );
}
