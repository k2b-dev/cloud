import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { prompts } from "@k2b/ui";
import { Button, Menu, tipText, useToast, VirtualTableBody } from "@k2b/ui/v2";
import { batch, createEffect, createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { openPanel } from "../../../browser/panel";
import { invokeCapabilityWithDataSchema } from "../../../capabilities/client";
import { isCodeOutputLogEntry, isCodeOutputStepEntry } from "../../../code/output-window";
import { CODE_LIST_MAX_ITEMS } from "../../../contracts/code-owner-pages";
import type { CodeLive } from "../CodeLiveStrip";
import { refusalNote } from "../CodeRefusalNotice";
import {
  type CodePageCall,
  type CodePageData,
  type CodePageReady,
  type CodePageRun,
  type CodePageRunDetail,
  coreQuery,
  RunListSchema,
  StartSchema,
} from "../data";
import { personal, withQuery } from "../page-kit";
import { codeOperationText } from "../targets";
import type { CodeProjectText } from "./CodeProject";
import { CodeRunChart } from "./CodeRunChart";
import { Empty, relativeDay, runDuration, runStateWord, runTone, triggerWord } from "./parts";
import { type CodeRunsMessages, codeRunsMessages } from "./runs-messages";

const failedRun = (run: Pick<CodePageRun, "state">) => run.state === "failed" || run.state === "cancelled";
const liveRun = (run: Pick<CodePageRun, "state">) => run.state === "running" || run.state === "queued";
const triggerOf = (kind: "schedule" | "manual" | "event" | "route" | undefined): CodePageRun["trigger"] =>
  kind === "schedule" ? "schedule" : kind === "event" ? "event" : kind === "route" ? "path" : "manual";

/**
 * The runs this document saw running or waiting. Such a run keeps its one-line row when it ends, also after the page
 * reads it again: the open run's end refreshes the page, and the refresh mounts the list anew, so the memory lives
 * beside it. Only the browser writes it (the server renders each request fresh); it holds one document's live runs.
 */
const seenLive = new Set<string>();

/** The error of an older page that did not load, for the continuation the list hands to `VirtualTableBody`. */
const OLDER_FAILED = new Error("Older runs could not be loaded.");

/** A run's local day as `YYYY-MM-DD` in the page's time zone: the key of its group. */
const dayKey = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

/**
 * One entry of the list: a day's head (mockup `.dh`) or a run's 32 px row (`.rr`), with the reason of a failed run as
 * its second line (`.why`).
 */
type Entry =
  | { kind: "day"; key: string; label: string; count: number | null }
  | { kind: "run"; key: string; run: CodePageRun; name: string; day: string; href: string; current: boolean; why: string | null };

/** The mockup's heights: a day's head 41 px, a run 32 px, 52 px with its reason line (2 + 18 px). */
const estimate = (entry: Entry) => (entry.kind === "day" ? 41 : entry.why ? 52 : 32);

/**
 * Runs (mockup cloud-dev/code-ueberall v4 `runs()`): the chart of 30 days on top, then the runs by day on the left as
 * 32 px rows with "Alle · Fehler" and "+ Filter", and the chosen run on the right with what happened, its calls and its
 * log. The list holds pages of Core's 50 and keeps only the rows in view (`VirtualTableBody`); the next page loads
 * when its end comes near. The chosen run and the filters live in the address (`?run=`, `?filter=failed`,
 * `?automation=`), so reload and Back return to them. On the phone the chosen run is its own screen with a way back.
 */
export function CodeProjectRuns(props: { data: CodePageData; state: CodePageReady; text: CodeProjectText; live: CodeLive }) {
  const v = props.text.v;
  const t = props.text.t;
  const r = createMemo(() => codeRunsMessages.resolve([props.text.locale()]).t);
  const timeZone = () => props.data.dates.timeZone ?? "UTC";
  const filter = () => (props.state.runFilter === "failed" ? "failed" : "all");
  const automation = () => props.state.runAutomation;
  const automationOf = (entrypoint: string | undefined) => props.state.automations?.find((entry) => entry.entrypoint === entrypoint);
  // A run that started after the page loaded names no automation until the page reads it again.
  const nameOf = (run: CodePageRun) => automationOf(run.entrypoint)?.title ?? run.title ?? (run.entrypoint || r().newRun);
  const [extra, setExtra] = createSignal<CodePageRun[]>([]);
  const [cursor, setCursor] = createSignal(props.state.runs?.nextCursor ?? null);
  const [loading, setLoading] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  /** Runs as loaded: the server's page and the pages after it. */
  const loaded = createMemo(() => [...(props.state.runs?.items ?? []), ...extra()]);
  // Loaded runs with their live state; runs that started after the page loaded come first.
  const all = createMemo((): { run: CodePageRun; known: boolean }[] => {
    const live = props.live.runs();
    const fresh = live
      .filter((run) => !loaded().some((item) => item.id === run.id))
      .map(
        (run): CodePageRun => ({
          id: run.id,
          versionId: "",
          versionNumber: null,
          // A live hint names no trigger; the automation it belongs to says how it starts.
          trigger: triggerOf(automationOf(run.entrypoint)?.kind),
          entrypoint: run.entrypoint ?? "",
          state: run.state,
          outcome: null,
          createdAt: run.createdAt,
          startedAt: run.startedAt ?? null,
          endedAt: null,
        }),
      );
    return [
      ...fresh.map((run) => ({ run, known: false })),
      ...loaded().map((run) => {
        const now = live.find((item) => item.id === run.id);
        // A run that changed while the page is open keeps its row as it was loaded: no sentence comes or goes under it.
        return now && now.state !== run.state ? { run: { ...run, state: now.state }, known: false } : { run, known: true };
      }),
    ];
  });
  const listed = createMemo(() =>
    all().filter(({ run }) => (filter() === "all" || failedRun(run)) && (automation() === undefined || run.entrypoint === automation())),
  );
  createEffect(() => {
    for (const { run } of all()) if (liveRun(run)) seenLive.add(run.id);
  });
  const selected = () => props.state.run?.run.id ?? null;
  /** The switch's numbers stand once every run is loaded: on the server's page, or after the last page came. */
  const exact = () => cursor() === null;
  const count = (which: "all" | "failed") => (exact() ? all().filter(({ run }) => which === "all" || failedRun(run)).length : null);
  const query = (patch: Record<string, string | undefined>) =>
    withQuery(props.data.href, {
      tab: "runs",
      filter: filter() === "failed" ? "failed" : undefined,
      automation: automation(),
      ...patch,
    });
  const filterHref = (which: "all" | "failed") => query({ filter: which === "failed" ? "failed" : undefined });
  const runHref = (run: CodePageRun) => query({ run: run.id });
  const reason = (run: CodePageRun) =>
    run.outcome && run.outcome !== "failed" && run.outcome !== "succeeded"
      ? t().outcome({ code: run.outcome })
      : run.firstRefusedCallOrdinal
        ? r().refusedReason
        : runStateWord(run.state, v());
  /** "Heute", "Gestern" or "Do., 03.12.": the head of the day a run started on (`key`, its `dayKey`). */
  const dayLabel = (iso: string, key: string) => {
    const near = relativeDay(iso, props.data.dates.now, timeZone());
    if (near === "today") return r().today;
    if (near === "yesterday") return r().yesterday;
    return new Intl.DateTimeFormat(props.text.locale(), { timeZone: "UTC", weekday: "short", day: "2-digit", month: "2-digit" }).format(
      new Date(`${key}T12:00:00Z`),
    );
  };
  const entries = createMemo((): Entry[] => {
    const rows = listed();
    // A day's number stands once every run of it is loaded: an older run is loaded, or no page follows.
    const oldest = loaded().at(-1);
    const closedBefore = cursor() === null ? null : oldest ? dayKey(oldest.createdAt, timeZone()) : "";
    const perDay = new Map<string, number>();
    for (const { run } of rows) {
      const key = dayKey(run.createdAt, timeZone());
      perDay.set(key, (perDay.get(key) ?? 0) + 1);
    }
    const out: Entry[] = [];
    let day: string | undefined;
    for (const { run, known } of rows) {
      const key = dayKey(run.createdAt, timeZone());
      const label = dayLabel(run.createdAt, key);
      if (key !== day) {
        day = key;
        out.push({
          kind: "day",
          key: `day:${key}`,
          label,
          count: closedBefore === null || key > closedBefore ? (perDay.get(key) ?? 0) : null,
        });
      }
      out.push({
        kind: "run",
        key: `run:${run.id}`,
        run,
        name: nameOf(run),
        day: label,
        href: runHref(run),
        current: run.id === selected(),
        why: known && failedRun(run) && !seenLive.has(run.id) ? reason(run) : null,
      });
    }
    return out;
  });
  const more = async () => {
    if (loading() || !cursor()) return;
    setFailed(false);
    setLoading(true);
    const result = await invokeCapabilityWithDataSchema(
      coreQuery("code.run.list", { codeId: props.state.code.id, limit: CODE_LIST_MAX_ITEMS, cursor: cursor() }),
      RunListSchema,
    ).catch(() => null);
    // One step: the list's end sees the page end and its rows together, so a page that adds no listed row counts as one.
    batch(() => {
      setLoading(false);
      if (!result?.ok) return setFailed(true);
      const numbers = new Map(props.state.versions.map((version) => [version.id, version.number]));
      const known = new Set(loaded().map((run) => run.id));
      setExtra([
        ...extra(),
        ...result.data.data.items
          .filter((run) => !known.has(run.id))
          .map((run) => ({ ...run, versionNumber: numbers.get(run.versionId) ?? null })),
      ]);
      setCursor(result.data.data.nextCursor);
    });
  };
  // The list's continuation: the body loads the next page near the end, and after a reload or Back the pages up to
  // the stored place. A filter that matches nothing loaded yet keeps loading too, so an older match stays reachable.
  const paging = {
    hasMore: () => cursor() !== null,
    loadingMore: loading,
    error: () => (failed() ? OLDER_FAILED : null),
    loadMore: more,
  };
  /** The sentence while a filter matches none of the loaded runs and older ones exist. */
  const noneLoaded = () =>
    filter() === "failed"
      ? r().noneLoadedFailed
      : r().noneLoadedAutomation({ name: automationOf(automation())?.title ?? automation() ?? "" });
  const automationItems = () =>
    (props.state.automations ?? [])
      .filter((entry) => !entry.isNew)
      .map((entry) => ({ label: entry.title ?? entry.entrypoint, href: query({ automation: entry.entrypoint }) }));
  return (
    <Show
      when={props.state.runs}
      fallback={
        <Empty
          motif="error"
          title={t().runsLoadFailed}
          text={null}
          retry={{ label: v().tryAgain, onClick: () => void refreshCurrentPath() }}
        />
      }
    >
      <Show when={all().length > 0} fallback={<Empty motif="calendar" title={t().runsEmptyTitle} text={t().runsEmptyManual} />}>
        <div class="cp-runs">
          <Show when={props.state.runDays}>{(days) => <CodeRunChart days={days()} text={props.text} />}</Show>
          <div class="cp-split">
            <div class="cp-rlist">
              <div class="cp-lhead">
                <nav class="cp-seg" aria-label={r().filterLabel}>
                  <a href={filterHref("all")} aria-current={filter() === "all" ? "true" : undefined}>
                    {r().filterAll}
                    <Show when={count("all") !== null}>
                      <span class="cp-c">{count("all")!.toLocaleString(props.text.locale())}</span>
                    </Show>
                  </a>
                  <a href={filterHref("failed")} aria-current={filter() === "failed" ? "true" : undefined}>
                    {r().filterFailed}
                    <Show when={count("failed") !== null}>
                      <span class="cp-c">{count("failed")!.toLocaleString(props.text.locale())}</span>
                    </Show>
                  </a>
                </nav>
                <span class="cp-sp" />
                <Show when={automation() === undefined && automationItems().length > 1}>
                  <Menu variant="ghost" icon="plus" items={automationItems()}>
                    {r().addFilter}
                  </Menu>
                </Show>
              </div>
              <Show when={automation()}>
                {(entrypoint) => (
                  <div class="cp-rfbar">
                    <span class="cp-fchip">
                      {r().filterAutomation({ name: automationOf(entrypoint())?.title ?? entrypoint() })}
                      <a href={query({ automation: undefined })} data-k2-tip={tipText(r().removeFilter)}>
                        <i class="ti ti-x" aria-hidden="true" />
                        <span class="sr-only">{r().removeFilter}</span>
                      </a>
                    </span>
                    <span class="cp-sp" />
                    <a class="cp-reset" href={withQuery(props.data.href, { tab: "runs" })}>
                      {r().resetFilter}
                    </a>
                  </div>
                )}
              </Show>
              <div class="cp-rscroll">
                <Show when={listed().length > 0 || cursor()} fallback={<Empty motif="filter" title={t().runsFilterEmpty} text={null} />}>
                  {/* One column: each run is one link over its whole row (mockup `a.rr`), its reason inside it. */}
                  <table class="cp-rtable" aria-label={r().listLabel} aria-rowcount={cursor() ? -1 : undefined}>
                    <VirtualTableBody
                      items={entries()}
                      rowKey={(entry) => entry.key}
                      columns={1}
                      headRows={0}
                      estimate={estimate}
                      restoreKey={`code-runs:${props.state.code.id}:${filter()}:${automation() ?? ""}`}
                      row={(entry) => <RunEntry entry={entry()} text={props.text} r={r()} />}
                      paging={paging}
                    />
                    <Show when={cursor()}>
                      <tbody>
                        <RunsEdge empty={listed().length === 0}>
                          <Show when={listed().length === 0}>
                            <span class="cp-rnone">{noneLoaded()}</span>
                          </Show>
                          <Show when={failed()}>
                            <span class="cp-rw" role="alert">
                              {t().olderFailed}
                            </span>
                          </Show>
                          <Button variant="text" icon={failed() ? "refresh" : "chevron-down"} busy={loading()} onClick={() => void more()}>
                            {t().olderRuns}
                          </Button>
                        </RunsEdge>
                      </tbody>
                    </Show>
                  </table>
                </Show>
              </div>
            </div>
            <div class="cp-rdet">
              <Show
                when={props.state.run}
                fallback={
                  <Show when={props.state.selectionFailed}>
                    <Empty motif="error" title={t().runFailedToLoad} text={t().selectionKeeps} />
                  </Show>
                }
              >
                {(detail) => (
                  <RunDetail data={props.data} state={props.state} detail={detail()} text={props.text} r={r()} live={props.live} />
                )}
              </Show>
            </div>
          </div>
        </div>
      </Show>
    </Show>
  );
}

/**
 * One entry of the runs table, made once for its key (its kind never changes): a day's head with its number, or a run
 * as one link over its row (dot, time, automation, trigger, duration; "läuft" in the duration's own place while it runs)
 * with a failed run's reason as its second line.
 */
function RunEntry(props: { entry: Entry; text: CodeProjectText; r: CodeRunsMessages }) {
  const v = props.text.v;
  const first = props.entry;
  if (first.kind === "day") {
    const day = createMemo(() => (props.entry.kind === "day" ? props.entry : first));
    return (
      <tr>
        <td class="cp-dh">
          {day().label}
          <Show when={day().count !== null}>
            <span class="cp-c">{day().count}</span>
          </Show>
        </td>
      </tr>
    );
  }
  const row = createMemo(() => (props.entry.kind === "run" ? props.entry : first));
  const run = () => row().run;
  return (
    <tr>
      <td>
        <a
          class="cp-rr"
          href={row().href}
          aria-current={row().current ? "true" : undefined}
          aria-label={[
            row().name,
            `${row().day} ${props.text.time(run().createdAt)}`,
            runStateWord(run().state, v()),
            row().why,
            runDuration(run(), props.text.locale()),
          ]
            .filter(Boolean)
            .join(", ")}
        >
          <span class="cp-dot" data-tone={runTone(run().state)} />
          <span class="cp-t">{props.text.time(run().createdAt)}</span>
          <span class="cp-n">{row().name}</span>
          <span class="cp-g">{triggerWord(run().trigger, v())}</span>
          <span class="cp-d" data-tone={liveRun(run()) ? "run" : undefined}>
            {liveRun(run()) ? props.r.rowRunning : runDuration(run(), props.text.locale()) || "–"}
          </span>
          <Show when={row().why}>
            <span class="cp-why">{row().why}</span>
          </Show>
        </a>
      </td>
    </tr>
  );
}

/**
 * The end of a list that has more pages, with its button and the retry: `VirtualTableBody` loads the next page by
 * itself as the view nears it. `empty`: no loaded run matches the filter, so no line separates it from the head.
 */
function RunsEdge(props: { empty: boolean; children: JSX.Element }) {
  return (
    <tr>
      <td>
        <div class="cp-rmore" data-empty={props.empty ? "" : undefined}>
          {props.children}
        </div>
      </td>
    </tr>
  );
}

/** "+0,11 s": how long after the run's start a call began. */
const offset = (call: Pick<CodePageCall, "startedAt">, run: Pick<CodePageRun, "startedAt" | "createdAt">, locale: string) => {
  const ms = Math.max(0, Date.parse(call.startedAt) - Date.parse(run.startedAt ?? run.createdAt));
  return `+${(ms / 1000).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} s`;
};

/** "08:00:02.004": a log line's moment in the page's time zone, as logs write it. */
const logTime = (iso: string, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("hour")}:${part("minute")}:${part("second")}.${part("fractionalSecond")}`;
};

/** One run (mockup `runDetail()`): its automation, state and deeds; what happened; its calls; its log. */
function RunDetail(props: {
  data: CodePageData;
  state: CodePageReady;
  detail: CodePageRunDetail;
  text: CodeProjectText;
  r: CodeRunsMessages;
  live: CodeLive;
}) {
  const v = props.text.v;
  const t = props.text.t;
  const toast = useToast();
  const timeZone = () => props.data.dates.timeZone ?? "UTC";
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
    await swapPage(withQuery(props.data.href, { tab: "runs", run: result.data.data.runId }));
  };
  const name = () => automation()?.title ?? run().title ?? run().entrypoint;
  const day = () => {
    const at = new Date(run().createdAt);
    const near = relativeDay(run().createdAt, props.data.dates.now, timeZone());
    if (near === "today") return props.r.today;
    if (near === "yesterday") return props.r.yesterday;
    return new Intl.DateTimeFormat(props.text.locale(), {
      timeZone: timeZone(),
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
    }).format(at);
  };
  const stateText = () =>
    liveRun(run()) ? props.r.runningSince({ time: props.text.time(run().startedAt ?? run().createdAt) }) : runStateWord(run().state, v());
  const stateTone = () => (liveRun(run()) ? "run" : failedRun(run()) ? "bad" : run().state === "succeeded" ? "ok" : undefined);
  const cause = () => {
    const trigger = triggerWord(run().trigger, v());
    const timing = automation()?.timingText;
    return timing ? props.r.cause({ trigger, cause: timing }) : trigger;
  };
  /** What happened, in words: the reason of a failure, else the read model's title and what it did until then. */
  const happened = () => {
    const model = words();
    if (failedRun(run())) return model?.reason ?? (run().outcome ? t().outcome({ code: run().outcome! }) : runStateWord(run().state, v()));
    if (liveRun(run())) return run().state === "queued" ? props.r.queuedText : props.r.liveText;
    if (run().state === "skipped") return model?.reason ?? props.r.skippedText;
    return model?.title ?? props.r.doneText;
  };
  /** After a refused call, who can give the right and that the next run tries again, as the refusal notice says it. */
  const next = () => {
    const refusal = props.detail.refusal;
    if (!failedRun(run()) || !refusal) return null;
    return refusalNote(refusal, personal(props.data) ? null : props.data.owner.title, props.state.code.serviceAccountHandle ?? null, t());
  };
  const did = () => (failedRun(run()) || liveRun(run()) ? [] : (words()?.untilThen.items ?? []));
  const log = () => {
    const window = props.detail.consoleOutput;
    if (!window) return [];
    const join = (parts: { type: string; text?: string; name?: string }[] | undefined) =>
      (parts ?? []).map((part) => (part.type === "text" ? (part.text ?? "") : `[Secret: ${part.name ?? ""}]`)).join("");
    return window.entries.flatMap((entry) => {
      if (isCodeOutputLogEntry(entry)) return [{ at: entry.at, text: join(entry.text), error: entry.level === "error" }];
      if (isCodeOutputStepEntry(entry))
        return [
          { at: entry.at, text: [join(entry.label), join(entry.message)].filter(Boolean).join(": "), error: entry.status === "failed" },
        ];
      return [];
    });
  };
  const callWord = (call: CodePageCall) =>
    call.refusal
      ? `${v().callRefused}${call.summary ? `: ${call.summary}` : ""}`
      : call.state === "failed"
        ? `${v().callFailed}${call.summary ? `: ${call.summary}` : ""}`
        : call.state === "running"
          ? v().callRunning
          : call.state === "uncertain"
            ? v().callUncertain
            : (call.summary ?? v().callDone);
  const callTone = (call: CodePageCall) =>
    call.refusal || call.state === "failed" ? "bad" : call.state === "running" ? "run" : call.state === "uncertain" ? "none" : undefined;
  return (
    <>
      <section class="cp-ds" aria-labelledby="cp-run-title">
        <div class="cp-dtop">
          <h2 id="cp-run-title">{name()}</h2>
          <div class="cp-hacts">
            <Show when={failedRun(run()) && props.state.permission === "editor" && props.data.editor}>
              {(panel) => (
                // the assistant's deed (mockup `btn ai`): plum, beside the head's "Edit", the page's one primary action; the
                // plum says whose deed it is, so its words are the verb alone
                <Button variant="ai" icon="sparkles" onClick={() => openPanel(panel().provider)}>
                  {v().investigate}
                </Button>
              )}
            </Show>
            <Show when={canRerun()}>
              <Button icon="refresh" busy={rerunning()} onClick={() => void rerun()}>
                {t().rerun}
              </Button>
            </Show>
          </div>
        </div>
        <p class="cp-dfacts">
          <span class="cp-state" data-tone={stateTone()}>
            {stateText()}
          </span>
          <span>{props.r.dayTime({ day: day(), time: props.text.time(run().createdAt) })}</span>
          <span>{cause()}</span>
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
      <section class="cp-ds">
        <h3>{v().whatHappened}</h3>
        <p class="cp-what">
          <Show when={failedRun(run())} fallback={happened()}>
            <span class="cp-rsn">{happened()}</span>
            <Show when={next()}>
              {(note) => (
                <>
                  {" "}
                  <span class="cp-hn">{note()}</span>
                </>
              )}
            </Show>
          </Show>
        </p>
        <Show when={did().length > 0}>
          <ul class="cp-did">
            <For each={did()}>{(row) => <li>{row.text}</li>}</For>
          </ul>
        </Show>
      </section>
      <Show when={calls()} fallback={<Empty motif="lock" title={v().callsHidden} text={null} />}>
        {(list) => (
          <>
            <section class="cp-ds">
              <h3>
                {v().calls}
                <span class="cp-c">
                  {list().length}
                  {props.detail.nextCallCursor !== null ? "+" : ""}
                </span>
              </h3>
              <For each={list()}>
                {(call) => (
                  <div class="cp-call">
                    <span class="cp-dot" data-tone={callTone(call)} aria-hidden="true" />
                    <span class="cp-t">{offset(call, run(), props.text.locale())}</span>
                    <span>{codeOperationText(call.capability, props.state.operationLabels)}</span>
                    <span class="cp-e" data-tone={callTone(call)}>
                      {callWord(call)}
                    </span>
                  </div>
                )}
              </For>
            </section>
            <section class="cp-ds">
              <h3>{v().output}</h3>
              <Show when={log().length > 0} fallback={<p class="cp-muted">{v().outputNone}</p>}>
                <div class="cp-log">
                  <For each={log()}>
                    {(line) => (
                      <div data-tone={line.error ? "bad" : undefined}>
                        <span class="cp-tm">{logTime(line.at, timeZone())}</span>
                        <span>{line.text || " "}</span>
                      </div>
                    )}
                  </For>
                </div>
                <p class="cp-hint">{v().outputRedacted}</p>
              </Show>
            </section>
          </>
        )}
      </Show>
    </>
  );
}
