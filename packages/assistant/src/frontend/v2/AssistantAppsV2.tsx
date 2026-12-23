import { useLocale } from "@k2b/ui";
import { type Action, Button, Canvas, Failed, Illustration, Loading, Mark, Pane, VirtualTableBody } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, type JSX, onMount, Show } from "solid-js";
import {
  type CodeListDay,
  type CodeListStats,
  type CodeListStatsMap,
  fetchCodeStats,
  fetchManagedCode,
  type ManagedCodePage,
  type ManagedCodeRow,
  runTotals,
} from "../code-list-v4";
import { type CodeCardStatus, type CodeOverviewItem, cardStatus } from "../code-overview";
import { type CodeOverviewProps, cardDescription, codeHref, createCodeOverview, dayOrTime, STATE, viewText } from "../code-overview-view";
import { codeStateLabel } from "../code-status";
import { assistantV2Messages } from "./assistant-v2-messages";

/** The error of a further page that did not load, for the continuation the list hands to `VirtualTableBody`. */
const MORE_FAILED = new Error("More Code could not be loaded.");

type Tone = "ok" | "run" | "warn" | "bad" | undefined;

/**
 * Gustav › Code on v2, ported from the approved mockup cloud-dev/code-ueberall v4, `gustavList()` (`.lbar`,
 * `table.tb.clist` with `colgroup`, group rows, `.mk24`, `.spark`, `.l2.desk`/`.l2.ph`): "Code" and its count with
 * "Create" (in Gustav's plum) in one bar, then the person's own Code and the Code of places they manage, each row with its
 * mark, its schedule or place, its state and why it failed, when it last ran, its runs of 30 days and its pages. One
 * table at every width; the phone hides the head row and the columns after the first, and the first column then says
 * the state, the last run, its failure reason and any page links. Own Code: `createCodeOverview` with live runs as before; Code of places and the runs of
 * every Code: Core's overview reads (`code-list-v4`). Styles: `@k2b/cloud` `styles/code-project.port.css` (`.cp`).
 */
export default function AssistantAppsV2(
  props: CodeOverviewProps & {
    /** Code of places the person manages, from the server's first picture; undefined reads it in the browser. */
    managed?: ManagedCodePage | null;
    /** Runs and failures of the first page's own Code, from the server; missing ones load in the browser. */
    stats?: CodeListStatsMap;
    /** The way back to the chat where no sidebar leads there (the side panel). */
    back?: Action;
    /** Stands in front of the panel's tabs, which stay mounted behind it. */
    detail?: boolean;
    /** The side panel's row of "New chat" and "All chats" under the view, as under the chat. */
    end?: JSX.Element;
  },
) {
  const locale = useLocale();
  const t = () => viewText(locale());
  const v2 = () => assistantV2Messages.resolve([locale()]).t;
  const o = createCodeOverview(props, Number.POSITIVE_INFINITY);

  // Code of places the person manages: the pages read so far, or null when the first page could not be read.
  const [managed, setManaged] = createSignal<ManagedCodePage[] | null | undefined>(
    props.managed === undefined ? undefined : props.managed === null ? null : [props.managed],
  );
  const [managedBusy, setManagedBusy] = createSignal<"idle" | "loading" | "failed">("idle");
  const [stats, setStats] = createSignal<CodeListStatsMap>({
    ...props.stats,
    ...(props.managed ? props.managed.stats : {}),
  });
  const addStats = (more: CodeListStatsMap) => setStats((known) => ({ ...known, ...more }));

  // A further page adds to the list; reading from the start replaces it, the only way back from a partial answer.
  const readManaged = async (cursor: string | undefined) => {
    setManagedBusy("loading");
    try {
      const page = await fetchManagedCode(cursor);
      addStats(page.stats);
      setManaged([...(cursor ? (managed() ?? []) : []), page]);
      setManagedBusy("idle");
    } catch {
      if (managed() === undefined) setManaged(null);
      setManagedBusy("failed");
    }
  };
  onMount(() => {
    if (managed() === undefined) void readManaged(undefined);
  });
  const managedRows = () => (managed() ?? []).flatMap((page) => page.items);
  const managedLast = () => managed()?.at(-1);
  // Core skipped the places of a partial page; reading further pages cannot bring them back, so the notice stays.
  const managedPartial = () => (managed() ?? []).some((page) => page.partial);

  // Runs and failures of listed Code the server did not read (further pages, the rest of a long first picture), 50
  // per read. A read that fails marks its Code unavailable: the list says so and offers to read them again.
  const asked = new Set<string>();
  const [statsBusy, setStatsBusy] = createSignal(false);
  const readStats = async (ids: readonly string[]) => {
    for (const id of ids) asked.add(id);
    const batches = Array.from({ length: Math.ceil(ids.length / 50) }, (_, index) => ids.slice(index * 50, (index + 1) * 50));
    await Promise.all(
      batches.map((batch) =>
        fetchCodeStats(batch).then(addStats, () =>
          addStats(Object.fromEntries(batch.map((id) => [id, { days: null, failures: null, unavailable: true as const }]))),
        ),
      ),
    );
  };
  const listedIds = () => [...o.items().map((item) => item.id), ...managedRows().map((row) => row.id)];
  createEffect(() => {
    const missing = listedIds().filter((id) => !(id in stats()) && !asked.has(id));
    if (missing.length) void readStats(missing);
  });
  const statsUnavailable = () => listedIds().filter((id) => stats()[id]?.unavailable);
  const retryStats = async () => {
    setStatsBusy(true);
    await readStats(statsUnavailable());
    setStatsBusy(false);
  };

  const when = (iso: string) => dayOrTime(iso, t(), locale(), props.timeZone, o.now());
  // A date stays on one line; words in its place ("Letzter Lauf unbekannt") wrap in the column.
  const last = (item: CodeOverviewItem) => {
    const run = item.extras?.runs?.[0] ?? item.lastRun;
    if (run === undefined) return { text: t().codeRunUnknown, words: true };
    if (!run) return { text: t().appsNoRun, words: true };
    return { text: when(run.endedAt ?? run.createdAt) };
  };
  const managedLastRun = (row: ManagedCodeRow) => (row.lastRunAt ? { text: when(row.lastRunAt) } : { text: t().appsNoRun, words: true });
  const pages = (item: CodeOverviewItem) =>
    (item.automations ?? [])
      .filter((automation) => automation.kind === "route" && automation.title)
      .map((automation) => automation.title)
      .join(", ");
  const namedPages = (row: ManagedCodeRow) => row.pages.filter((page) => page.title);
  const remainingPages = (row: ManagedCodeRow) => Math.max(0, row.pageCount - namedPages(row).length);
  // Core's newest failure names why only the run the row shows: a newer failure keeps its own reason or none.
  const overviewReason = (item: CodeOverviewItem) => {
    const latest = stats()[item.id]?.failures?.latest;
    const shown = item.extras?.runs?.[0];
    return latest && shown && latest.runId === shown.id ? latest.reason : null;
  };
  // v4's words: "Aktiv", "Fehler" with why below, "Pausiert" with its reason, "Entwurf"; colour only for what needs someone.
  const ownState = (item: CodeOverviewItem): { tone: Tone; word: string; why: string | null } => {
    const status: CodeCardStatus = cardStatus(item);
    if (status === "on") return { tone: "ok", word: v2().codeStateActive, why: null };
    if (status === "running") return { tone: "run", word: t().appsStateRunning, why: null };
    if (status === "draft") return { tone: undefined, word: v2().codeStateDraft, why: null };
    if (status === "failed") return { tone: "bad", word: v2().codeStateFailed, why: item.extras?.failure ?? overviewReason(item) };
    if (status === "paused") return { tone: "warn", word: STATE.paused.word(t(), locale(), item.pauseReason), why: null };
    return { tone: status === "deleting" ? undefined : "bad", word: STATE[status].word(t(), locale(), item.pauseReason), why: null };
  };
  // A place's Code failed when its newest run is its newest failure; Core names why. Without Core's failures it does not
  // say "Aktiv": a Code that ran is "Wird geladen" until they come and "Unbekannt" when they cannot.
  const managedState = (row: ManagedCodeRow): { tone: Tone; word: string; why: string | null } => {
    if (row.state === "paused") return { tone: "warn", word: codeStateLabel("paused", locale(), row.pauseReason), why: null };
    if (row.state === "draft") return { tone: undefined, word: v2().codeStateDraft, why: null };
    if (!row.lastRunAt) return { tone: "ok", word: v2().codeStateActive, why: null };
    const known = stats()[row.id];
    if (!known) return { tone: undefined, word: v2().codeStateLoading, why: null };
    if (known.unavailable || !known.failures) return { tone: undefined, word: v2().codeStateUnknown, why: null };
    const latest = known.failures.latest;
    if (latest && Date.parse(latest.at) >= Date.parse(row.lastRunAt))
      return { tone: "bad", word: v2().codeStateFailed, why: latest.reason };
    return { tone: "ok", word: v2().codeStateActive, why: null };
  };

  // "No Code yet" only after a whole, successful answer without any: an error or a partial answer keeps its notice.
  const managedComplete = () => Array.isArray(managed()) && !managedPartial();
  const managedShown = () => managed() === null || managedRows().length > 0 || managedPartial();
  const count = () => o.items().length + managedRows().length;
  const more = () => Boolean(o.page()?.nextCursor || managedLast()?.nextCursor);
  // Code of places follows the person's own Code once all of it stands, so a further page never comes above the view.
  const managedHere = () => !o.page()?.nextCursor && managedShown();
  /** The rows of the list: each group's head and its Code, own Code first. A group with further pages counts with "+". */
  type GroupEntry = { kind: "group"; key: string; title: string; count: string };
  type OwnEntry = { kind: "own"; key: string; item: CodeOverviewItem; end: boolean };
  type ManagedEntry = { kind: "managed"; key: string; row: ManagedCodeRow };
  type Entry = GroupEntry | OwnEntry | ManagedEntry;
  const entries = createMemo(() => {
    const out: Entry[] = [];
    const own = o.items();
    if (!o.empty()) {
      const count = v2().codeCount({ count: own.length, more: Boolean(o.page()?.nextCursor) });
      out.push({ kind: "group", key: "group:own", title: v2().codeGroupMine, count });
      own.forEach((item, index) => out.push({ kind: "own", key: `own:${item.id}`, item, end: managedHere() && index === own.length - 1 }));
    }
    if (managedHere()) {
      const count = v2().codeCount({ count: managedRows().length, more: Boolean(managedLast()?.nextCursor) });
      out.push({ kind: "group", key: "group:managed", title: v2().codeGroupManaged, count });
      for (const row of managedRows()) out.push({ kind: "managed", key: `managed:${row.id}`, row });
    }
    return out;
  });
  // Both groups page on as one list: own Code first, then the places' Code. The first read of the places failing is
  // said beside its group, not here.
  const codePaging = {
    hasMore: more,
    loadingMore: () => o.more() === "loading" || managedBusy() === "loading",
    error: () => (o.more() === "failed" || (managedBusy() === "failed" && Array.isArray(managed())) ? MORE_FAILED : null),
    loadMore: () => (o.page()?.nextCursor ? o.loadMore() : readManaged(managedLast()?.nextCursor ?? undefined)),
  };
  const createWords = () => (
    <Button variant="ai" icon="sparkles" onClick={() => props.onCreateInChat()}>
      {t().codeCreate}
    </Button>
  );
  return (
    <Pane label={t().myCode} detail={props.detail} back={props.back} wideBack={Boolean(props.back)}>
      <Canvas label={t().myCode} height="fill">
        <div class="cp">
          <Show
            when={o.page() !== null}
            fallback={
              <Failed
                illustration={<Illustration name="error" />}
                text={`${t().codeLoadFailed} ${t().codeLoadFailedHint}`}
                onRetry={() => void o.load()}
              />
            }
          >
            <Show
              when={!(o.empty() && managedComplete() && managedRows().length === 0 && !managedLast()?.nextCursor)}
              fallback={
                // The first project: two example sentences that start a chat, so it is clear how to begin without an IDE.
                <div class="cp-empty">
                  <span class="cp-ic" aria-hidden="true">
                    <i class="ti ti-code" />
                  </span>
                  <p class="cp-t1">{v2().codeEmptyTitle}</p>
                  <p class="cp-t2">{v2().codeEmptyText}</p>
                  <div class="cp-sugg">
                    <For each={[v2().codeExample1, v2().codeExample2]}>
                      {(example) => (
                        <button type="button" onClick={() => props.onCreateInChat(example)}>
                          <i class="ti ti-message" aria-hidden="true" />
                          {locale().startsWith("de") ? `„${example}“` : `“${example}”`}
                        </button>
                      )}
                    </For>
                  </div>
                  {createWords()}
                </div>
              }
            >
              <div class="cp-bar">
                {/* While the list loads it names no number that is not true yet; with further pages it says "+". */}
                <span class="cp-stmt">
                  {t().myCode}
                  <Show when={o.page() && managed() !== undefined}>
                    {" "}
                    <span class="cp-c">{v2().codeCount({ count: count(), more: more() })}</span>
                  </Show>
                </span>
                <span class="cp-sp" />
                {createWords()}
              </div>
              <div class="cp-full">
                <table class="cp-t cp-clist" aria-rowcount={more() ? -1 : undefined}>
                  <colgroup>
                    <col class="cp-ci" />
                    <col class="cp-cz" />
                    <col class="cp-cl" />
                    <col class="cp-cr" />
                    <col class="cp-cs" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col">{v2().codeColumnInfo}</th>
                      <th scope="col">{v2().codeColumnState}</th>
                      <th scope="col">{v2().codeColumnLast}</th>
                      <th scope="col">{v2().codeColumnRuns}</th>
                      <th scope="col">{v2().codeColumnPages}</th>
                    </tr>
                  </thead>
                  <Show
                    when={o.page() !== undefined}
                    fallback={
                      <tbody>
                        <CodeRowsLoading />
                      </tbody>
                    }
                  >
                    <VirtualTableBody
                      items={entries()}
                      rowKey={(entry) => entry.key}
                      columns={5}
                      estimate={(entry) => (entry.kind === "group" ? 37 : 53)}
                      restoreKey="assistant-code-list"
                      paging={codePaging}
                      // One <tr> per entry, chosen when the row is made: a key names its kind, so a row's kind never
                      // changes; its data does, read through the entry as it is now.
                      row={(entry) => {
                        const first = entry();
                        if (first.kind === "group") {
                          const group = createMemo((before: GroupEntry) => {
                            const now = entry();
                            return now.kind === "group" ? now : before;
                          }, first);
                          return <GroupRow title={group().title} count={group().count} />;
                        }
                        if (first.kind === "own") {
                          const own = createMemo((before: OwnEntry) => {
                            const now = entry();
                            return now.kind === "own" ? now : before;
                          }, first);
                          return (
                            <CodeRow
                              href={codeHref(own().item.id)}
                              title={own().item.title}
                              mark={<Mark icon="code" />}
                              meta={cardDescription(own().item, t(), locale())}
                              state={ownState(own().item)}
                              last={last(own().item)}
                              stats={stats()[own().item.id]}
                              pages={() => pages(own().item)}
                              end={own().end}
                            />
                          );
                        }
                        const managed = createMemo((before: ManagedEntry) => {
                          const now = entry();
                          return now.kind === "managed" ? now : before;
                        }, first);
                        return (
                          <CodeRow
                            href={managed().row.href}
                            title={managed().row.title}
                            mark={<Mark icon={managed().row.mark.icon} color={managed().row.mark.color} />}
                            meta={managed().row.place}
                            state={managedState(managed().row)}
                            last={managedLastRun(managed().row)}
                            stats={stats()[managed().row.id]}
                            waitingVersion={managed().row.waitingVersion}
                            linkedPages
                            pages={() =>
                              namedPages(managed().row).length || remainingPages(managed().row) ? (
                                <>
                                  <For each={namedPages(managed().row)}>
                                    {(page, index) => (
                                      <>
                                        <Show when={index() > 0}>, </Show>
                                        <a href={page.href} target="_blank" rel="noopener" title={page.title ?? undefined}>
                                          {page.title}
                                          <i class="ti ti-external-link" aria-hidden="true" />
                                        </a>
                                      </>
                                    )}
                                  </For>
                                  <Show when={remainingPages(managed().row)}>
                                    {(count) => (
                                      <>
                                        <Show when={namedPages(managed().row).length}>, </Show>
                                        <Show
                                          when={managed().row.href}
                                          fallback={<span class="cp-muted">{v2().codeMorePages({ count: count() })}</span>}
                                        >
                                          {(href) => (
                                            <a class="cp-muted" href={href()}>
                                              {v2().codeMorePages({ count: count() })}
                                            </a>
                                          )}
                                        </Show>
                                      </>
                                    )}
                                  </Show>
                                </>
                              ) : null
                            }
                          />
                        );
                      }}
                    />
                    <tbody>
                      {/* Further Code loads before the list's end: rows in the shape of a Code meanwhile; a failed page says so
                          with its retry. */}
                      <Show when={codePaging.hasMore()}>
                        <Show when={codePaging.error()} fallback={<CodeRowsLoading />}>
                          <tr class="cp-gnote">
                            <td colSpan={5}>
                              <Failed text={t().codeLoadMoreFailed} onRetry={() => void codePaging.loadMore()} />
                            </td>
                          </tr>
                        </Show>
                      </Show>
                      <Show when={managedHere() && (managed() === null || managedPartial())}>
                        {/* Places that did not answer: said in words beside the group; "Try again" reads it from the start. */}
                        <tr class="cp-gnote">
                          <td colSpan={5}>
                            <span class="cp-err">{managed() === null ? v2().codeManagedFailed : v2().codeManagedPartial}</span>
                            <Button
                              variant="text"
                              icon="refresh"
                              busy={managedBusy() === "loading"}
                              onClick={() => void readManaged(undefined)}
                            >
                              {v2().codeTryAgain}
                            </Button>
                          </td>
                        </tr>
                      </Show>
                      <Show when={statsUnavailable().length > 0}>
                        {/* Runs and failures Core could not answer: the rows show "–" and "Unbekannt", this line reads them again. */}
                        <tr class="cp-gnote">
                          <td colSpan={5}>
                            <span class="cp-err">{v2().codeStatsFailed}</span>
                            <Button variant="text" icon="refresh" busy={statsBusy()} onClick={() => void retryStats()}>
                              {v2().codeTryAgain}
                            </Button>
                          </td>
                        </tr>
                      </Show>
                    </tbody>
                  </Show>
                </table>
              </div>
            </Show>
          </Show>
        </div>
      </Canvas>
      <Show when={props.end} keyed>
        {(end) => (
          <Canvas label={t().myCode}>
            {/* Quiet buttons with a padding of their own: their symbols stand on the pane's text edge. */}
            <div style={{ padding: "8px 0" }}>{end}</div>
          </Canvas>
        )}
      </Show>
    </Pane>
  );
}

/** Code on its way at the list's end: three rows in a Code's shape, its mark, its name and its line, so nothing moves. */
function CodeRowsLoading() {
  return (
    <For each={[0, 1, 2]}>
      {(index) => (
        <tr class="cp-loading" aria-hidden={index > 0 ? "true" : undefined}>
          <td>
            <div class="cp-lead">
              <span class="cp-mk24">
                <Loading.Lead />
              </span>
              <div class="cp-lt">
                <Loading.Text width={140} said={index === 0} />
                <div class="cp-l2 cp-desk">
                  <Loading.Text width={90} />
                </div>
                {/* the phone's line says the state, its dot's place kept */}
                <div class="cp-l2 cp-ph">
                  <span class="cp-state">
                    <Loading.Text width={90} />
                  </span>
                </div>
              </div>
            </div>
          </td>
          <td class="cp-hp">
            <Loading.Text width={56} />
          </td>
          <td class="cp-hp">
            <Loading.Text width={48} />
          </td>
          <td class="cp-hp" />
          <td class="cp-hp" />
        </tr>
      )}
    </For>
  );
}

function GroupRow(props: { title: string; count: string }) {
  return (
    <tr class="cp-grp">
      <td colSpan={5}>
        {props.title} <span class="cp-c">{props.count}</span>
      </td>
    </tr>
  );
}

/** One Code: mark, name and its line, then state, last run, runs of 30 days and pages; the phone keeps the first cell. */
function CodeRow(props: {
  href: string | null;
  title: string;
  mark: JSX.Element;
  meta: string;
  state: { tone: Tone; word: string; why: string | null };
  /** The last run: a date, or `words` that say there is none or it is unknown. */
  last: { text: string; words?: boolean };
  stats: CodeListStats | undefined;
  pages: () => JSX.Element;
  waitingVersion?: number | null;
  linkedPages?: boolean;
  /** The row before the next group draws that group's section line. */
  end?: boolean;
}) {
  const locale = useLocale();
  const v2 = () => assistantV2Messages.resolve([locale()]).t;
  const state = () => (
    <span
      class="cp-state"
      data-tone={props.waitingVersion ? "warn" : props.state.tone}
      data-waiting={props.waitingVersion ? "" : undefined}
    >
      {props.waitingVersion ? v2().codeWaitingVersion({ number: props.waitingVersion }) : props.state.word}
    </span>
  );
  return (
    <tr data-end={props.end ? "" : undefined}>
      <td>
        <div class="cp-lead">
          {props.mark}
          <div class="cp-lt">
            <Show when={props.href} fallback={<span class="cp-ttl">{props.title}</span>}>
              {(href) => (
                <a class="cp-ttl" href={href()}>
                  {props.title}
                </a>
              )}
            </Show>
            <div class="cp-l2 cp-desk">{props.meta}</div>
            <div class="cp-l2 cp-ph" data-waiting={props.waitingVersion ? "" : undefined}>
              {state()}
              <span class="cp-muted"> · {props.last.text}</span>
            </div>
            <Show when={props.state.why}>{(why) => <div class="cp-l2 cp-ph cp-why cp-pages">{why()}</div>}</Show>
            <Show when={props.linkedPages && props.pages()}>{(pages) => <div class="cp-l2 cp-ph cp-pages">{pages()}</div>}</Show>
          </div>
        </div>
      </td>
      <td class="cp-hp">
        {state()}
        <Show when={props.state.why}>{(why) => <div class="cp-l2 cp-why">{why()}</div>}</Show>
      </td>
      <td class={props.last.words ? "cp-hp cp-last" : "cp-hp"}>{props.last.text}</td>
      <td class="cp-hp">
        <Show when={props.stats?.days} fallback={<span class="cp-muted">–</span>}>
          {(days) => <Spark days={days()} label={v2().codeRunsLabel} runs={v2().codeRuns} failures={v2().codeRunFailures} />}
        </Show>
      </td>
      <td class={props.linkedPages ? "cp-hp cp-pages" : "cp-hp cp-ell"}>
        <Show when={props.pages()} fallback={<span class="cp-muted">–</span>}>
          {(pages) => pages()}
        </Show>
      </td>
    </tr>
  );
}

/** Runs of 30 days as bars (failed red, none a hairline) and their numbers below, as v4's `.spark` draws them. */
function Spark(props: {
  days: CodeListDay[];
  label: (counts: { runs: number; failed: number }) => string;
  runs: (counts: { count: number }) => string;
  failures: (counts: { count: number }) => string;
}) {
  const totals = () => runTotals(props.days);
  const top = () => Math.max(1, ...props.days.map((day) => day.succeeded + day.failed));
  return (
    <>
      <span class="cp-spark" role="img" aria-label={props.label({ runs: totals().runs, failed: totals().failed })}>
        <For each={props.days}>
          {(day) => {
            const all = day.succeeded + day.failed;
            return (
              <i
                data-tone={day.failed ? "bad" : all ? undefined : "none"}
                style={{ height: `${all ? Math.max(Math.round((all / top()) * 14), 3) : 1}px` }}
              />
            );
          }}
        </For>
      </span>
      <div class="cp-l2">
        {props.runs({ count: totals().runs })}
        <Show when={totals().failed}>
          {" · "}
          <span class="cp-why">{props.failures({ count: totals().failed })}</span>
        </Show>
      </div>
    </>
  );
}
