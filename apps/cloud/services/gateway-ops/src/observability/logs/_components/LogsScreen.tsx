import type { AdminAreaGroup } from "@k2b/cloud/ssr";
import { createNavigation, refreshCurrentPath } from "@k2b/ssr/nav";
import { mutation, query as readQuery } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Check,
  Chip,
  Dialog,
  Failed,
  Field,
  FilterBar,
  Illustration,
  Input,
  ListOrder,
  Loading,
  Menu,
  Nav,
  Notice,
  Pane,
  type RowsHandle,
  StatusRow,
  Table,
  Tabs,
  Text,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { gatewayOpsMessages } from "../../../messages";
import { ListSearch } from "../../_components/ListSearch";
import { apiClient } from "../api-client";
import type { LogEntry, LogLevel } from "../contracts";
import { logsMessages } from "../messages";
import {
  endsNow,
  fitsRequestFilter,
  LOG_PAGE_MAX,
  LOG_TIME_PRESETS,
  LOG_VIEWS,
  LOGS_PAGE_PATH,
  LOGS_PER_PAGE,
  type LogsState,
  logsHref,
  logsQuery,
  parseLogsAddress,
} from "../query";
import { type LogRow, logRowFormatter } from "../rows";
import LogEntryPane from "./LogEntryPane";
import { startLivePoll } from "./live-poll";

export type LogsData = { entries: LogEntry[]; total: number; levels: Record<LogLevel, number> };

export type LogsScreenProps = {
  timeZone: string;
  /** Today in the reader's zone, from the server: entries of other days show their day. */
  today: string;
  /** The area's sections for the sidebar. */
  area: { title: string; groups: AdminAreaGroup[]; markLabel: string };
  state: LogsState;
  page: number;
  entry: string | null;
  liveOff: boolean;
  /** Parameters of the address that did not apply, already worded. */
  ignored: string | null;
  /** The list, or why the log store could not be read. */
  data: LogsData | null;
  error: string | null;
  selected: { entry: LogEntry | null; error: string | null } | null;
};

/** How often a live list asks for new entries while the page is visible, and the longest wait after failures. */
const LIVE_INTERVAL_MS = 5_000;
const LIVE_MAX_DELAY_MS = 60_000;

const levelStatus = { error: "bad", warn: "warn" } as const;

/** v1 icon classes ("ti ti-file-text") to v2 Tabler names ("file-text"). */
const icon = (classes: string) => classes.replace(/^ti\s+(ti-)?/, "").replace(/^ti-/, "");

/** The log list of Observability on v2: views, filter statements, status row, table, and the open entry beside it. */
export default function LogsScreen(props: LogsScreenProps) {
  const locale = useLocale();
  const t = () => logsMessages.resolve([locale()]).t;
  const toast = useToast();
  const query = createMemo(() =>
    logsQuery(locale(), {
      load: async (text, context) => {
        const hours = Math.min(24 * 31, Math.max(24, Math.ceil(windowHours(state()))));
        const response = await apiClient.sources.$get({ query: { since_hours: String(hours) } }, { init: { signal: context.signal } });
        if (!response.ok) throw new Error(t().storeUnavailable);
        const { sources } = await response.json();
        const needle = text.trim().toLowerCase();
        return {
          items: sources
            .filter((source) => source.toLowerCase().includes(needle))
            .slice(0, context.limit)
            .map((source) => ({ value: source, label: source })),
        };
      },
    }),
  );
  const [state, setState] = createSignal<LogsState>(props.state);
  const [liveOff, setLiveOff] = createSignal(props.liveOff);
  const [online, setOnline] = createSignal(true);
  const [ignored, setIgnored] = createSignal(props.ignored);
  const [cleanupOpen, setCleanupOpen] = createSignal(false);
  const [page, setPage] = createSignal(props.page);
  const format = createMemo(() => logRowFormatter(locale(), props.timeZone));
  const total = () => data()?.total ?? 0;
  const older = () => page() > 1 || snapshot.pages().length > 1 || (readMode() === "more" && Boolean(snapshot.error()));
  const live = () => !liveOff() && endsNow(state()) && !older() && !denied();
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);

  // The grouping arranges the rows of the page; it asks for no other rows, so it is no part of the source.
  const sourceFor = (next: LogsState, nextPage: number) => {
    const params = query().serialize({ ...next, group: undefined });
    params.set("per_page", String(LOGS_PER_PAGE));
    if (nextPage > 1) params.set("page", String(nextPage));
    return params;
  };
  const [source, setSource] = createSignal(sourceFor(props.state, props.page));
  // A mode describes why we read, not whether a request is running. The query owns that lifecycle.
  const [readMode, setReadMode] = createSignal<"replace" | "quiet" | "more">("replace");
  const [denied, setDenied] = createSignal(false);
  type LogPage = { source: URLSearchParams; page: number; value: LogsData | null; error: string | null };
  const navigation = createNavigation({
    source: () => ({ state: state(), page: page(), liveOff: liveOff() }),
    setSource: (next) => {
      setState(next.state);
      setPage(next.page);
      setLiveOff(next.liveOff);
      const requested = sourceFor(next.state, next.page);
      if (requested.toString() !== source().toString()) {
        setReadMode("replace");
        setSource(requested);
      }
    },
    href: (next) => logsHref(query(), next.state, { page: next.page, entry: props.entry, liveOff: next.liveOff }),
    ready: (): boolean => snapshot.pages()[0]?.source === source(),
    error: (): Error | null => snapshot.error(),
  });
  navigation.follow((url) => parseLogsAddress(query(), url.searchParams));
  const snapshot = readQuery.createInfinite<URLSearchParams, LogPage, number>({
    source,
    enabled: () => !navigation.failed(),
    initial: { source: source(), pages: [{ source: source(), page: props.page, value: props.data, error: props.error }] },
    getNextCursor: (last) =>
      last.value && last.page < LOG_PAGE_MAX && last.page * LOGS_PER_PAGE < last.value.total ? last.page + 1 : null,
    loadPage: async (source, { cursor, abortSignal, cause }) => {
      if (cause.type === "load-more") setReadMode("more");
      const params = new URLSearchParams(source);
      if (cursor) params.set("page", String(cursor));
      const response = await apiClient.index.$get({ query: Object.fromEntries(params) }, { init: { signal: abortSignal } });
      if (!abortSignal.aborted && [401, 403].includes(response.status)) setDenied(true);
      if (!response.ok) throw new Error(t().storeUnavailable);
      const body = await response.json();
      const page = cursor ?? Number(source.get("page") ?? 1);
      if (body.pagination.page !== page) throw new Error(t().storeUnavailable);
      return { source, page, value: { entries: body.entries, total: body.pagination.total, levels: body.levels }, error: null };
    },
  });
  // Only a failed continuation needs a retry at the bottom of the table.
  const paging = { ...snapshot, error: () => (readMode() === "more" ? snapshot.error() : null) };
  const first = () => snapshot.pages()[0];
  const data = () => snapshot.pages().at(-1)?.value;
  const sameSource = () => !navigation.failed() && first()?.source === source();
  let table: RowsHandle | undefined;
  const newest = () => {
    const row = rows()[0];
    if (row) table?.reveal(row.id);
    // A fresh source starts at the head without polling every page of the history.
    setReadMode("replace");
    setSource(sourceFor(state(), 1));
  };
  type Row = LogRow & { page: number };
  const formatted = new WeakMap<LogEntry, Row>();
  // Keep the focus on an unchanged row through live reads. An append formats only the new entries.
  const rows = createMemo<Row[]>((before) => {
    const known = new Map(before.map((row) => [row.id, row]));
    const seen = new Set<string>();
    const result: Row[] = [];
    for (const part of snapshot.pages()) {
      for (const entry of part.value?.entries ?? []) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        const old = known.get(entry.id);
        if (old && formatted.get(entry) === old && old.page === part.page) result.push(old);
        else {
          const row = { ...format().row(entry, props.today), page: part.page };
          const stable = old && JSON.stringify(old) === JSON.stringify(row) ? old : row;
          formatted.set(entry, stable);
          result.push(stable);
        }
      }
    }
    return result;
  }, []);
  const active = () => snapshot.loading() || snapshot.refreshing();
  const readFailed = createMemo<boolean>(
    (failed) =>
      !!navigation.failed() || (readMode() !== "more" && !!snapshot.error()) || (failed && (!sameSource() || snapshot.refreshing())),
    false,
  );
  // The failure stays true through its retry, so old summaries return only with the new result.
  const failedSource = () => readFailed() && !sameSource();
  const refreshing = () =>
    !navigation.failed() &&
    readMode() === "replace" &&
    (!readFailed() || !sameSource()) &&
    (active() || (!snapshot.error() && !sameSource()));
  const error = () =>
    !!navigation.failed() || (!data() && (first()?.error || readFailed())) || (!sameSource() && readFailed() && !active());
  const liveFailed = () => sameSource() && Boolean(data()) && readMode() === "quiet" && readFailed();
  const load = async (next: LogsState, quiet = false): Promise<boolean> => {
    // A timer never interrupts a person's read, and a failed SSR read waits for their retry.
    if (quiet && (active() || snapshot.loadingMore() || !data() || !sameSource())) return true;
    setReadMode(quiet ? "quiet" : "replace");
    const nextSource = sourceFor(next, page());
    if (nextSource.toString() !== source().toString()) setSource(nextSource);
    else await snapshot.refresh();
    return snapshot.error() === null;
  };

  /** The rows a state asks for: everything but the grouping, which only arranges the rows of the page. */
  const rowsOf = (value: LogsState) =>
    query()
      .serialize({ ...value, group: undefined })
      .toString();
  // Page and live state belong to the same entry as the filters.
  const change = (next: LogsState) =>
    navigation.navigate(
      {
        state: next,
        page: rowsOf(next) === rowsOf(state()) ? page() : 1,
        liveOff: liveOff(),
      },
      { replace: true },
    );
  const search = (text: string) => {
    const next = { ...state(), search: text.trim() || undefined };
    if (!navigation.failed() && sourceFor(next, 1).toString() === source().toString()) {
      void load(next);
      return;
    }
    change(next);
  };

  /** Only the entries of one request: the request filter through the declaration, as the filter bar would set it. */
  const showRequest = (id: string) => {
    if (!fitsRequestFilter(id)) return;
    const next = query().set(state(), "request", id);
    if (next) change(next);
  };

  let poll: { stop: () => void; wake: () => void } | undefined;
  const setLive = (on: boolean) => {
    navigation.navigate({ state: state(), page: page(), liveOff: !on }, { replace: true });
    if (on) poll?.wake();
  };

  onMount(() => {
    const visible = () => {
      if (document.visibilityState === "visible") poll?.wake();
    };
    const connection = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) poll?.wake();
    };
    document.addEventListener("visibilitychange", visible);
    addEventListener("online", connection);
    addEventListener("offline", connection);
    setOnline(navigator.onLine);
    poll = startLivePoll({
      interval: LIVE_INTERVAL_MS,
      maxDelay: LIVE_MAX_DELAY_MS,
      ready: () => !navigation.failed() && live() && online() && document.visibilityState === "visible",
      poll: () => load(state(), true),
    });
    onCleanup(() => {
      poll?.stop();
      document.removeEventListener("visibilitychange", visible);
      removeEventListener("online", connection);
      removeEventListener("offline", connection);
    });
  });

  const href = (extra: { page?: number; entry?: string | null } = {}) =>
    logsHref(query(), state(), { page: extra.page ?? page(), entry: extra.entry, liveOff: liveOff() });
  const errorsView = (): LogsState => LOG_VIEWS.errors(query());
  const base = () => (state().view === "errors" ? errorsView() : query().reset());
  const changed = () => query().serialize(state()).toString() !== query().serialize(base()).toString();

  const levelWord = (level: LogLevel) => ({ debug: t().debug, info: t().info, warn: t().warn, error: t().error })[level];
  const levelChip = (level: LogLevel) => {
    const status = levelStatus[level as keyof typeof levelStatus];
    return status ? <Chip status={status}>{levelWord(level)}</Chip> : <Chip>{levelWord(level)}</Chip>;
  };
  const groupKey = (row: LogRow) => (state().group === "source" ? `source:${row.source}` : `minute:${row.minute}`);
  const totals = createMemo(() => {
    const groups = new Map<string, { count: number; errors: number; warnings: number }>();
    if (state().group)
      for (const row of rows()) {
        const key = groupKey(row);
        const counts = groups.get(key) ?? { count: 0, errors: 0, warnings: 0 };
        counts.count++;
        if (row.level === "error") counts.errors++;
        if (row.level === "warn") counts.warnings++;
        groups.set(key, counts);
      }
    return groups;
  });
  const groupOf = (row: LogRow) => {
    const key = groupKey(row);
    const counts = totals().get(key)!;
    return {
      key,
      head: () => <Text weight="strong">{state().group === "source" ? row.source : t().minuteHead({ time: row.minuteLabel })}</Text>,
      count: String(counts.count),
      meta: t().groupCounts(counts),
    };
  };

  const liveLabel = () => (
    <>
      {t().live}
      <Show when={!endsNow(state())}>
        {" "}
        <Text type="meta" muted>
          – {t().liveOnlyUntilNow}
        </Text>
      </Show>
    </>
  );

  const nav = () => (
    <Nav
      title={props.area.title}
      icon="activity"
      groups={props.area.groups.map((group) => ({
        label: group.title,
        items: group.items.map((item) => ({
          label: item.label,
          icon: icon(item.icon),
          href: item.href,
          current: item.id === "logs",
          dot: item.mark === "error" ? ("bad" as const) : item.mark === "warning" ? ("warn" as const) : undefined,
        })),
      }))}
    />
  );

  const content = () => (
    <Workspace
      sidebar={nav()}
      detail={props.entry ? 420 : undefined}
      head={
        <Bar
          start={
            <Tabs
              label={t().views}
              items={[
                { label: t().viewAll, href: LOGS_PAGE_PATH, current: state().view !== "errors" },
                { label: t().viewErrors, icon: "alert-circle", href: logsHref(query(), errorsView()), current: state().view === "errors" },
              ]}
            />
          }
          end={
            <Menu
              label={t().moreActions}
              items={[
                { label: t().retention, icon: "archive", href: "/admin/observability/settings/general" },
                { label: t().cleanup, icon: "trash", danger: true, onClick: () => setCleanupOpen(true) },
              ]}
            />
          }
        />
      }
    >
      <Pane.Split>
        <Pane
          label={t().logs}
          scrollKey="gateway-ops-logs"
          status={
            <>
              <StatusRow
                lead={!failedSource() && data() ? t().entriesOf({ count: number(rows().length), total: number(total()) }) : t().unavailable}
                loading={refreshing()}
                facts={[
                  ...(failedSource() || !data()
                    ? []
                    : [
                        { value: number(data()?.levels.error ?? 0), after: t().errors },
                        { value: number(data()?.levels.warn ?? 0), after: t().warnings },
                      ]),
                  ...(older() && endsNow(state()) && !liveOff() ? [{ after: `${t().live} – ${t().livePaused}` }] : []),
                  // The switch says live is on; a sentence only when live cannot refresh (it retries on its own).
                  ...(live() && !online() ? [{ after: t().liveOffline }] : live() && liveFailed() ? [{ after: t().liveRetrying }] : []),
                ]}
                filters={
                  <>
                    <Show
                      when={older() && !error()}
                      fallback={
                        <Check switch label={liveLabel()} checked={live()} disabled={!endsNow(state()) || older()} onChange={setLive} />
                      }
                    >
                      <Show
                        when={page() > 1}
                        fallback={
                          <Button icon="chevrons-up" variant="ghost" disabled={refreshing()} onClick={newest}>
                            {t().newest}
                          </Button>
                        }
                      >
                        <Button icon="chevrons-up" variant="ghost" href={href({ page: 1 })} disabled={refreshing()}>
                          {t().newest}
                        </Button>
                      </Show>
                    </Show>
                    <ListOrder history="manual" query={query()} state={state()} onChange={change} />
                  </>
                }
              />
              <FilterBar
                history="manual"
                statements="below"
                search={<ListSearch label={t().search} placeholder={t().searchShort} href={href({ page: 1 })} onSearch={search} />}
                query={query()}
                state={state()}
                onChange={change}
                base={base()}
                icons={{ time: "clock", level: "alert-triangle", source: "server", request: "id" }}
                names={{ source: (state().filters.source ?? []).map((source) => ({ value: source, label: source })) }}
                sheetResults={!refreshing() && !failedSource() && data() ? t().entries({ count: number(total()) }) : undefined}
              />
            </>
          }
          above={
            <>
              <Show when={ignored()}>
                {(text) => (
                  <Notice tone="warn" title={t().ignoredParts} actions={[{ label: t().hide, onClick: () => setIgnored(null) }]}>
                    {text()}
                  </Notice>
                )}
              </Show>
              <Show when={sameSource() && data() && readFailed() && (readMode() !== "quiet" || !live())}>
                <Notice tone="bad" actions={[{ label: t().retry, icon: "refresh", onClick: () => void snapshot.refresh() }]}>
                  {t().storeUnavailable}
                </Notice>
              </Show>
            </>
          }
        >
          <Show
            when={!error()}
            fallback={
              <Failed
                illustration={<Illustration name="error" />}
                text={t().storeUnavailable}
                onRetry={() => (navigation.failed() ? navigation.failed()?.retry() : void load(state()))}
              />
            }
          >
            <Show when={!(readFailed() && !sameSource() && active() && rows().length === 0)} fallback={<Loading />}>
              <Table
                virtual={{ lines: 1 }}
                label={t().logs}
                ref={(handle) => {
                  table = handle;
                }}
                rows={rows()}
                paging={paging}
                loading={refreshing() && rows().length > 0 ? { rows: rows().length, lines: 1 } : false}
                rowKey={(row) => row.id}
                sticky
                current={props.entry ?? undefined}
                group={state().group ? groupOf : undefined}
                open={(row) => ({ href: href({ page: row.page, entry: row.id }) })}
                empty={
                  changed()
                    ? {
                        illustration: <Illustration name="filter" />,
                        text: t().noMatches,
                        inlineAction: {
                          label: t().resetFilters,
                          href: logsHref(query(), base(), { entry: props.entry, liveOff: liveOff() }),
                          onNavigate: () => change(base()),
                        },
                      }
                    : { illustration: <Illustration name="welcome" />, text: t().noEntries }
                }
                phone={(row) => ({
                  lines: [row.message, [row.source, row.requestId, row.duration].filter(Boolean).join(" · ")],
                  time: row.time.slice(-12, -4),
                  marks: levelChip(row.level),
                })}
                columns={[
                  { title: t().at, width: { min: 110, default: 126 }, cell: (row) => row.time },
                  { title: t().level, width: { min: 96, default: 106 }, cell: (row) => levelChip(row.level) },
                  { title: t().source, width: { min: 90, default: 136 }, cell: (row) => row.source, drop: true },
                  { title: t().message, width: { min: 240, default: 449 }, rest: true, cell: (row) => row.message },
                  {
                    title: t().request,
                    width: { min: 90, default: 120 },
                    cell: (row) => {
                      const id = row.requestId;
                      // an ID longer than the request filter allows stays text: the list could not keep that filter
                      return id && fitsRequestFilter(id) ? (
                        <Button variant="text" title={t().onlyThisRequest} onClick={() => showRequest(id)}>
                          {id}
                        </Button>
                      ) : (
                        (id ?? "—")
                      );
                    },
                    drop: true,
                  },
                  { title: t().duration, width: { min: 80, default: 113 }, align: "end", cell: (row) => row.duration ?? "—", drop: true },
                ]}
              />
            </Show>
          </Show>
        </Pane>
        <Show when={props.entry}>
          <LogEntryPane
            selected={props.selected}
            timeZone={props.timeZone}
            closeHref={href({ entry: null })}
            listLabel={t().logs}
            onRequest={showRequest}
          />
        </Show>
      </Pane.Split>
      <CleanupDialog
        open={cleanupOpen()}
        onOpenChange={setCleanupOpen}
        onDone={(deleted) => {
          toast(t().deleted({ count: deleted }), { status: "ok" });
          setReadMode(sameSource() && data() ? "quiet" : "replace");
          // A confirming read must start after the deletion, even when an older read is already running.
          void snapshot.invalidate().catch(() => {});
        }}
      />
    </Workspace>
  );
  return (
    <Show
      when={!denied()}
      fallback={
        <Workspace sidebar={nav()}>
          <Pane label={t().logs}>
            <Failed text={gatewayOpsMessages.resolve([locale()]).t.apiAccessDenied} onRetry={() => void refreshCurrentPath()} />
          </Pane>
        </Workspace>
      }
    >
      {content()}
    </Show>
  );
}

/** Hours from the start of the state's window until now, for the sources the source filter offers. */
const windowHours = (state: LogsState): number => {
  const time = state.filters.time;
  if (time.kind === "preset") return LOG_TIME_PRESETS[time.preset] / 60;
  return time.from ? (Date.now() - Date.parse(time.from)) / 3_600_000 : 24 * 31;
};

/** "Alte Einträge löschen …": the number of days to keep, then one deed that deletes what is older. */
function CleanupDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; onDone: (deleted: number) => void }) {
  const locale = useLocale();
  const t = () => logsMessages.resolve([locale()]).t;
  const [days, setDays] = createSignal("30");
  const [failure, setFailure] = createSignal<string | null>(null);
  const valid = () => /^[1-9]\d{0,4}$/.test(days());
  const cleanup = mutation.create({
    mutation: async (days: string, { abortSignal }) => {
      const response = await apiClient.cleanup.$delete({ query: { days } }, { init: { signal: abortSignal } });
      const body = await response.json();
      if (!response.ok || !("deleted" in body)) throw new Error(t().cleanupFailed);
      return body.deleted;
    },
    onError: (error) => setFailure(error.message),
  });
  const submit = async () => {
    if (!valid()) return setFailure(t().cleanupDaysInvalid);
    setFailure(null);
    if ((await cleanup.mutate(days())) === "success") {
      props.onOpenChange(false);
      props.onDone(cleanup.data() ?? 0);
    }
  };
  return (
    <Dialog
      title={t().cleanupTitle}
      open={props.open}
      onOpenChange={props.onOpenChange}
      foot={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t().cancel}</Button>
          <Button variant="primary" danger icon="trash" mutation={cleanup} failed={false} action={() => void submit()}>
            {t().cleanupConfirm}
          </Button>
        </>
      }
    >
      <Field label={t().cleanupDays} optional={t().days} hint={t().cleanupHint} error={failure() ?? undefined}>
        <Input type="number" min={1} value={days()} onInput={setDays} />
      </Field>
    </Dialog>
  );
}
