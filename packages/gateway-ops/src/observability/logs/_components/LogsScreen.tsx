import type { AdminAreaGroup } from "@k2b/cloud/ssr";
import { isComposingKey } from "@k2b/stdlib/browser";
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
  Input,
  ListOrder,
  Loading,
  Menu,
  Nav,
  Notice,
  Pane,
  StatusRow,
  Table,
  Tabs,
  Text,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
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
  const pages = () => Math.min(LOG_PAGE_MAX, Math.max(1, Math.ceil(total() / LOGS_PER_PAGE)));
  const live = () => !liveOff() && endsNow(state()) && page() === 1;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);

  // The grouping arranges the rows of the page; it asks for no other rows, so it is no part of the source.
  const sourceFor = (next: LogsState, nextPage: number) => {
    const params = query().serialize({ ...next, group: undefined });
    params.set("per_page", String(LOGS_PER_PAGE));
    if (nextPage > 1) params.set("page", String(nextPage));
    return params.toString();
  };
  const [source, setSource] = createSignal(sourceFor(props.state, props.page));
  // A mode describes why we read, not whether a request is running. The query owns that lifecycle.
  const [readMode, setReadMode] = createSignal<"replace" | "quiet">("replace");
  const snapshot = readQuery.create({
    source,
    initial: { source: source(), data: { source: source(), value: props.data, error: props.error } },
    load: async (source, { abortSignal }) => {
      const response = await apiClient.index.$get(
        { query: Object.fromEntries(new URLSearchParams(source)) },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().storeUnavailable);
      const body = await response.json();
      return { source, value: { entries: body.entries, total: body.pagination.total, levels: body.levels }, error: null };
    },
  });
  const data = () => snapshot.data()?.value;
  const sameSource = () => snapshot.data()?.source === source();
  // A row that a read brings back unchanged keeps its object, so its cells stay mounted and a focused control in them too.
  const rows = createMemo<LogRow[]>((before) => {
    const known = new Map(before.map((row) => [row.id, row]));
    return (data()?.entries ?? []).map((entry) => {
      const row = format().row(entry, props.today);
      const old = known.get(row.id);
      return old && JSON.stringify(old) === JSON.stringify(row) ? old : row;
    });
  }, []);
  const active = () => snapshot.loading() || snapshot.refreshing();
  const readFailed = createMemo<boolean>((failed) => Boolean(snapshot.error()) || (snapshot.refreshing() && failed), false);
  // The failure stays true through its retry, so old summaries return only with the new result.
  const failedSource = () => readFailed() && !sameSource();
  const refreshing = () =>
    readMode() === "replace" && (!readFailed() || !sameSource()) && (active() || (!snapshot.error() && !sameSource()));
  const error = () => (!data() && (snapshot.data()?.error || readFailed())) || (!sameSource() && readFailed() && !active());
  const liveFailed = () => sameSource() && Boolean(data()) && readMode() === "quiet" && readFailed();
  const load = async (next: LogsState, quiet = false): Promise<boolean> => {
    // A timer never interrupts a person's read, and a failed SSR read waits for their retry.
    if (quiet && (active() || !data() || snapshot.data()?.source !== source())) return true;
    setReadMode(quiet ? "quiet" : "replace");
    const nextSource = sourceFor(next, page());
    if (nextSource !== source()) setSource(nextSource);
    else await snapshot.refresh();
    return snapshot.error() === null;
  };

  /** The rows a state asks for: everything but the grouping, which only arranges the rows of the page. */
  const rowsOf = (value: LogsState) =>
    query()
      .serialize({ ...value, group: undefined })
      .toString();
  /** The whole address after a history step (back or forward), read before the bar reports the step. */
  let restoring: ReturnType<typeof parseLogsAddress> | undefined;

  /**
   * A new state from the bar, the search or the order. A history step restores the whole address, page and live
   * included. A new filter starts at page 1; a pure group change keeps the page and its rows.
   */
  const change = (next: LogsState) => {
    const before = state();
    setState(next);
    const restored = restoring;
    restoring = undefined;
    if (restored) {
      setPage(restored.page);
      setLiveOff(restored.liveOff);
      void load(next);
      return;
    }
    if (rowsOf(next) === rowsOf(before)) return;
    if (page() !== 1 && !isServer) {
      setPage(1);
      const params = new URLSearchParams(location.search);
      params.delete("page");
      history.replaceState(history.state, "", `${location.pathname}${params.size ? `?${params}` : ""}${location.hash}`);
    }
    void load(next);
  };

  /** A new state the list itself chose (search, a request): one history entry, then the list loads it. */
  const apply = (next: LogsState) => {
    const params = query().serialize(next, location.search);
    history.pushState(history.state, "", `${location.pathname}${params.size ? `?${params}` : ""}`);
    change(next);
  };

  const search = (text: string) => apply({ ...state(), search: text.trim() || undefined });

  /** Only the entries of one request: the request filter through the declaration, as the filter bar would set it. */
  const showRequest = (id: string) => {
    if (!fitsRequestFilter(id)) return;
    const next = query().set(state(), "request", id);
    if (next) apply(next);
  };

  let poll: { stop: () => void; wake: () => void } | undefined;
  const setLive = (on: boolean) => {
    setLiveOff(!on);
    const params = new URLSearchParams(location.search);
    if (on) params.delete("live");
    else params.set("live", "off");
    history.replaceState(history.state, "", `${location.pathname}${params.size ? `?${params}` : ""}${location.hash}`);
    if (on) poll?.wake();
  };

  onMount(() => {
    // capture: this runs before the bar's own listener reports the step through `change`
    const step = () => {
      restoring = parseLogsAddress(query(), new URLSearchParams(location.search));
    };
    const visible = () => {
      if (document.visibilityState === "visible") poll?.wake();
    };
    const connection = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) poll?.wake();
    };
    addEventListener("popstate", step, { capture: true });
    document.addEventListener("visibilitychange", visible);
    addEventListener("online", connection);
    addEventListener("offline", connection);
    setOnline(navigator.onLine);
    poll = startLivePoll({
      interval: LIVE_INTERVAL_MS,
      maxDelay: LIVE_MAX_DELAY_MS,
      ready: () => live() && online() && document.visibilityState === "visible",
      poll: () => load(state(), true),
    });
    onCleanup(() => {
      poll?.stop();
      removeEventListener("popstate", step, { capture: true });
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
  const groupOf = (row: LogRow) => {
    const all = rows();
    if (state().group === "source") {
      const members = all.filter((other) => other.source === row.source);
      return { key: `source:${row.source}`, head: () => <Text weight="strong">{row.source}</Text>, ...groupFacts(members) };
    }
    const members = all.filter((other) => other.minute === row.minute);
    return {
      key: `minute:${row.minute}`,
      head: () => <Text weight="strong">{t().minuteHead({ time: row.minuteLabel })}</Text>,
      ...groupFacts(members),
    };
  };
  const groupFacts = (members: LogRow[]) => ({
    count: String(members.length),
    meta: t().groupCounts({
      errors: members.filter((member) => member.level === "error").length,
      warnings: members.filter((member) => member.level === "warn").length,
    }),
  });

  const liveLabel = () => (
    <>
      {t().live}
      <Show when={!endsNow(state())}>
        {" "}
        <Text type="meta" muted>
          – {t().liveOnlyUntilNow}
        </Text>
      </Show>
      <Show when={endsNow(state()) && page() > 1}>
        {" "}
        <Text type="meta" muted>
          – {t().liveOnlyFirstPage}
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

  return (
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
            <>
              <Input
                type="search"
                icon="search"
                label={t().search}
                placeholder={t().searchShort}
                value={state().search ?? ""}
                onKeyDown={(event) => {
                  if (isComposingKey(event)) return;
                  const input = event.currentTarget as HTMLInputElement;
                  if (event.key === "Enter") search(input.value);
                  if (event.key === "Escape" && input.value) {
                    input.value = "";
                    search("");
                  }
                }}
              />
              <Menu
                label={t().moreActions}
                items={[
                  { label: t().retention, icon: "archive", href: "/admin/observability/settings/general" },
                  { label: t().cleanup, icon: "trash", danger: true, onClick: () => setCleanupOpen(true) },
                ]}
              />
            </>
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
              <FilterBar
                query={query()}
                state={state()}
                onChange={change}
                base={base()}
                icons={{ time: "clock", level: "alert-triangle", source: "server", request: "id" }}
                names={{ source: (state().filters.source ?? []).map((source) => ({ value: source, label: source })) }}
                results={!failedSource() ? t().entries({ count: number(total()) }) : undefined}
              />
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
                  // The switch says live is on; a sentence only when live cannot refresh (it retries on its own).
                  ...(live() && !online() ? [{ after: t().liveOffline }] : live() && liveFailed() ? [{ after: t().liveRetrying }] : []),
                ]}
                filters={
                  <>
                    <Check switch label={liveLabel()} checked={live()} disabled={!endsNow(state()) || page() > 1} onChange={setLive} />
                    <ListOrder query={query()} state={state()} onChange={change} />
                  </>
                }
              />
            </>
          }
        >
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
          <Show when={!error()} fallback={<Failed text={t().storeUnavailable} onRetry={() => void load(state())} />}>
            <Show when={!(readFailed() && !sameSource() && active() && rows().length === 0)} fallback={<Loading />}>
              <Table
                label={t().logs}
                rows={rows()}
                loading={refreshing() && rows().length > 0 ? { rows: rows().length, lines: 1 } : false}
                rowKey={(row) => row.id}
                sticky
                current={props.entry ?? undefined}
                group={state().group ? groupOf : undefined}
                open={(row) => ({ href: href({ entry: row.id }) })}
                empty={
                  changed()
                    ? {
                        icon: "filter-off",
                        text: t().noMatches,
                        action: { label: t().resetFilters, icon: "filter-off", href: logsHref(query(), base()) },
                      }
                    : { icon: "list-search", text: t().noEntries }
                }
                phone={(row) => ({
                  lines: [row.message, [row.source, row.requestId, row.duration].filter(Boolean).join(" · ")],
                  time: row.time.slice(-12, -4),
                  marks: levelChip(row.level),
                })}
                columns={[
                  { title: t().at, width: { min: 110, default: 120 }, cell: (row) => row.time },
                  { title: t().level, width: { min: 96, default: 110 }, cell: (row) => levelChip(row.level) },
                  { title: t().source, width: { min: 90, default: 120 }, cell: (row) => row.source, drop: true },
                  { title: t().message, width: { min: 240, default: 480 }, cell: (row) => row.message },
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
                  { title: t().duration, width: { min: 80, default: 100 }, align: "end", cell: (row) => row.duration ?? "—", drop: true },
                ]}
              />
              <Show when={pages() > 1}>
                <Bar
                  start={<Text type="meta">{t().pageOf({ page: page(), pages: pages() })}</Text>}
                  end={
                    <>
                      <Button icon="chevron-left" href={href({ page: page() - 1 })} disabled={refreshing() || page() <= 1}>
                        {t().previous}
                      </Button>
                      <Button href={href({ page: page() + 1 })} disabled={refreshing() || page() >= pages()} forward>
                        {t().next}
                      </Button>
                    </>
                  }
                />
              </Show>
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
          <Button icon="trash" mutation={cleanup} failed={false} action={() => void submit()}>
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
