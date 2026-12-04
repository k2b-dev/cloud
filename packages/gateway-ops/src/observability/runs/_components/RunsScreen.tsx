import { api } from "@k2b/cloud/browser";
import type { TraceSuccessMinutes } from "@k2b/cloud/services";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { isComposingKey } from "@k2b/stdlib/browser";
import { query as readQuery } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Canvas,
  Chip,
  Empty,
  Failed,
  FilterBar,
  HeadSearch,
  Icon,
  ListOrder,
  Loading,
  Menu,
  type NavProps,
  Notice,
  Pane,
  StatusRow,
  Table,
  Tabs,
  Text,
} from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import type { JobTimelineInterval } from "../../jobs/service";
import RunNow from "../../sync/_components/RunNow";
import type { SyncScheduleRow } from "../../sync/service";
import type { RunsApi } from "../api";
import { runsMessages } from "../messages";
import {
  kindsOf,
  parseRunsAddress,
  RUN_WINDOW_HOURS,
  RUNS_PAGE_MAX,
  RUNS_PATH,
  RUNS_PER_PAGE,
  type RunKind,
  type RunRef,
  type RunStatus,
  type RunsState,
  type RunsTab,
  runsHref,
  runsQuery,
} from "../query";
import type { JobTimeline, RunRecord, RunRow, RunsList } from "../service";
import { runDurationFormatter } from "./duration";
import RunRecordPane from "./RunRecordPane";

export type RunsScreenProps = {
  nav: NavProps;
  apps: { id: string; label: string; icon?: string; color?: string }[];
  timeZone: string;
  /** The server's clock when it read the list, for "running for …" and the schedules' next run. */
  now: string;
  state: RunsState;
  page: number;
  run: RunRef | null;
  tab: RunsTab;
  ignored: string | null;
  /** Names of the workflow definition and parent run the address names, read by the server for the first picture. */
  names?: { workflow?: LookupItem[]; parent?: LookupItem[] };
  /** The runs view: its parts, key figures and job lanes; null in the other views. */
  list: RunsList | null;
  /** The successful job runs per minute, in the minutes view. */
  minutes: { minutes: TraceSuccessMinutes | null; error: string | null } | null;
  record: { record: RunRecord | null; error: string | null } | null;
  schedules: { schedules: SyncScheduleRow[]; warnings: string[]; error: string | null } | null;
};

const client = api.create<RunsApi>({ baseUrl: "/api/gateway/runs" });

type Tone = "bad" | "warn" | "run" | undefined;
/** The slices of a job lane over the window, and which run a slice shows when several fall into it. */
const LANE_TICKS = 48;
const LANE_RANK: Record<JobTimelineInterval["state"], number> = { ok: 1, running: 2, stuck: 3, error: 4 };

/** Runs on v2: one list of every kind of run, each kind paging on its own, and the schedules that start jobs. */
export default function RunsScreen(props: RunsScreenProps) {
  const locale = useLocale();
  const t = () => runsMessages.resolve([locale()]).t;
  const query = createMemo(() =>
    runsQuery(locale(), props.apps, props.state.filters.app, async (text, context) => {
      const time = state().filters.time;
      const response = await client.workflows.$get(
        {
          query: {
            q: text,
            limit: String(context.limit),
            time: time.kind === "preset" ? time.preset : "last-24h",
            ...(state().filters.app ? { app: state().filters.app } : {}),
          },
        },
        { init: { signal: context.signal } },
      );
      if (!response.ok) throw new Error(response.statusText);
      return response.json();
    }),
  );
  const [state, setState] = createSignal<RunsState>(props.state);
  const [page, setPage] = createSignal(props.page);
  const [ignored, setIgnored] = createSignal(props.ignored);
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const kindLabel = (kind: RunKind, plural = true) =>
    plural
      ? { job: t().jobs, workflow: t().workflows, delivery: t().deliveries, deadLetter: t().deadLetters }[kind]
      : { job: t().job, workflow: t().workflow, delivery: t().delivery, deadLetter: t().deadLetter }[kind];
  const statusLabel = (status: RunStatus) =>
    ({ failed: t().failed, running: t().running, waiting: t().waiting, succeeded: t().succeeded, canceled: t().canceled })[status];
  const clock = createMemo(
    () =>
      new Intl.DateTimeFormat(locale(), {
        timeZone: props.timeZone,
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
  );
  const shortClock = createMemo(
    () => new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit" }),
  );
  const dayOf = createMemo(() => new Intl.DateTimeFormat("en-CA", { timeZone: props.timeZone }));
  /** When a run started: the time alone on the day the server read the list, else the day with it. */
  const startedAt = (iso: string) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return dayOf().format(date) === dayOf().format(new Date(props.now)) ? shortClock().format(date) : clock().format(date);
  };
  const at = (iso: string | null) => {
    if (!iso) return "—";
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : clock().format(date);
  };
  const duration = createMemo(() => runDurationFormatter(locale()));

  const sourceFor = (next: RunsState, nextPage: number) => {
    const params = query().serialize(next);
    if (nextPage > 1) params.set("page", String(nextPage));
    return params.toString();
  };
  const [source, setSource] = createSignal(sourceFor(props.state, props.page));
  const snapshot = readQuery.create<string, { source: string; list: RunsList | null; minutes: RunsScreenProps["minutes"] }>({
    source,
    initial: { source: source(), data: { source: source(), list: props.list, minutes: props.minutes } },
    load: async (source, { abortSignal }) => {
      const params = Object.fromEntries(new URLSearchParams(source));
      if (props.tab === "minutes") {
        const response = await client.minutes.$get({ query: params }, { init: { signal: abortSignal } });
        if (!response.ok) throw new Error(t().minutesUnavailable);
        const body = await response.json();
        return { source, list: null, minutes: { minutes: body.minutes, error: null } };
      }
      const response = await client.index.$get({ query: params }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(t().runsUnavailable);
      return { source, list: await response.json(), minutes: null };
    },
  });
  const parts = () => snapshot.data()?.list?.parts ?? [];
  const figures = () => snapshot.data()?.list?.figures ?? {};
  const timeline = () => snapshot.data()?.list?.timeline ?? null;
  const minutes = () => snapshot.data()?.minutes;
  const sameSource = () => snapshot.data()?.source === source();
  const loading = () => snapshot.loading() || snapshot.refreshing() || (!snapshot.error() && snapshot.data()?.source !== source());
  const failed = createMemo<boolean>((failed) => Boolean(snapshot.error()) || (snapshot.refreshing() && failed), false);
  // Keep the summary during the first read; a failed source's retry waits for fresh data before restoring it.
  const failedSource = () => failed() && !sameSource();
  const replacing = () => loading() && !sameSource();
  const load = (next: RunsState) => {
    const nextSource = sourceFor(next, page());
    if (source() === nextSource) return snapshot.refresh();
    setSource(nextSource);
  };
  const kinds = () => kindsOf(state());
  const single = () => kinds().length === 1;
  const rows = createMemo(() => parts().flatMap((part) => part.rows));
  const unreadList = () => parts().length > 0 && parts().every((part) => part.error !== null);

  /** The page of the address after a history step (back or forward), read before the bar reports the step. */
  let restoring: number | undefined;
  onMount(() => {
    // This must run before the bar's own popstate listener reports the step through `change`. It does because this
    // onMount registers first (window listeners run in registration order; capture changes nothing on window).
    // k2b-ui gap: FilterBar.onChange should say whether a change came from history; switch to that when it lands.
    const step = () => {
      restoring = parseRunsAddress(query(), new URLSearchParams(location.search)).page;
    };
    addEventListener("popstate", step, { capture: true });
    onCleanup(() => removeEventListener("popstate", step, { capture: true }));
  });

  /**
   * A new state from the bar, the search or the order starts the list at its first page. A history step restores the
   * address as it was, its page included, and writes no history.
   */
  const change = (next: RunsState) => {
    setState(next);
    const restored = restoring;
    restoring = undefined;
    if (restored !== undefined) {
      setPage(restored);
      void load(next);
      return;
    }
    setPage(1);
    if (!isServer) {
      const params = new URLSearchParams(location.search);
      if (params.has("page")) {
        params.delete("page");
        history.replaceState(history.state, "", `${location.pathname}${params.size ? `?${params}` : ""}`);
      }
    }
    void load(next);
  };
  const search = (text: string) => {
    const next = { ...state(), search: text.trim() || undefined };
    const params = query().serialize(next, location.search);
    params.delete("page");
    history.pushState(history.state, "", `${location.pathname}${params.size ? `?${params}` : ""}`);
    change(next);
  };

  const base = () => query().reset();
  const changed = () => query().serialize(state()).toString() !== query().serialize(base()).toString();
  const onlyKind = (kind: RunKind): RunsState => ({ ...state(), filters: { ...state().filters, kind: [kind] } });
  const href = (extra: { page?: number; run?: RunRef | null } = {}) =>
    runsHref(query(), state(), {
      page: extra.page ?? page(),
      run: extra.run === undefined ? props.run : extra.run,
      tab: props.tab === "runs" ? undefined : props.tab,
    });
  const openOf = (row: RunRow) => ({ href: row.recordHref ?? href({ run: row.ref }) });

  // What the filters do not apply to, said once above the list.
  const notes = createMemo(() => {
    const result: string[] = [];
    const shown = kinds();
    if (state().search && shown.includes("workflow")) result.push(t().searchNotFor({ kinds: t().workflows }));
    if (
      shown.includes("deadLetter") &&
      (() => {
        const time = state().filters.time;
        return time.kind === "preset" && time.preset !== "last-24h";
      })()
    )
      result.push(t().timeNotFor({ kinds: t().deadLetters }));
    return result;
  });

  const total = () => {
    const counted = parts().every((part) => part.total !== null);
    return counted ? parts().reduce((sum, part) => sum + (part.total ?? 0), 0) : null;
  };
  const lead = () => {
    const all = total();
    if (single() && all !== null) return t().runsOf({ count: number(rows().length), total: number(all) });
    const shown = rows().length;
    const more = all === null || parts().some((part) => part.more);
    // "1+" is more than one: the plural
    return t().runsCount({ count: more ? `${number(shown)}+` : number(shown), n: more ? shown + 1 : shown });
  };
  const singlePart = () => (parts().length === 1 ? parts()[0] : undefined);
  const pages = () => {
    const part = singlePart();
    if (!part) return 1;
    if (part.total !== null) return Math.min(RUNS_PAGE_MAX, Math.max(1, Math.ceil(part.total / RUNS_PER_PAGE)));
    return part.more ? page() + 1 : page();
  };

  /** A delivery's mail, when its state says more than the delivery's own (a delivered notification can bounce later). */
  const mailLine = (row: RunRow) => (row.mail ? t().mailStatus({ status: row.mail }) : "");
  const appLabel = (appId: string | null) => (appId ? (props.apps.find((app) => app.id === appId)?.label ?? appId) : "");
  /** The app a run belongs to, with the app's own symbol. */
  const appChip = (appId: string | null) => {
    if (!appId) return "—";
    const app = props.apps.find((candidate) => candidate.id === appId);
    // k2b-ui gap: a table cell has no mark (object symbol in its colour) beside text that may be cut; the symbol
    // stands before the name, which a narrow column cuts with "…" (a chip may not cut its word).
    return (
      <>
        <Icon name={app?.icon ?? "apps"} /> {app?.label ?? appId}
      </>
    );
  };

  const percent = (value: number) => new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 1 }).format(value);
  const unreadFigures = () => figures().job === null || figures().delivery === null;

  // a state in a dot and a word: neutral when good, colour only for a problem or a run in flight
  const toneOf = (status: RunStatus): Tone =>
    status === "failed" ? "bad" : status === "running" ? "run" : status === "waiting" ? "warn" : undefined;
  const appOf = (appId: string | null) => {
    const app = appId ? props.apps.find((candidate) => candidate.id === appId) : undefined;
    return { label: app?.label ?? appId ?? "—", icon: app?.icon ?? "apps", color: app?.color };
  };
  /** The app of the open run: from its record, else from its row in the list. */
  const recordApp = () => {
    const record = props.record?.record;
    if (record) return record.kind === "job" ? record.span.appId : record.item.appId;
    return rows().find((row) => current(row))?.appId ?? null;
  };
  const current = (row: RunRow) => !!props.run && props.run.kind === row.ref.kind && props.run.id === row.ref.id;
  const windowWords = () => {
    const time = state().filters.time;
    return t().windowShort({ window: time.kind === "preset" ? time.preset : "last-24h" });
  };
  /** The hero: the failed runs of the window, what a person acts on, against all runs of the kinds shown. */
  const hero = createMemo(() => {
    const { job, delivery } = figures();
    if (!job && !delivery) return null;
    const count = (job?.failed ?? 0) + (delivery?.failed ?? 0);
    const all = total();
    return {
      value: number(count),
      label: t().failedIn({ count, window: windowWords() }),
      meta: t().ofKinds({
        total: all === null ? `${number(rows().length)}+` : number(all),
        kinds: kinds()
          .map((kind) => kindLabel(kind))
          .join(", "),
      }),
    };
  });
  /** The figures a person reads the hero against: what runs now, what succeeded and how long it took, what was delivered. */
  const keyFigures = createMemo(() => {
    const { job, delivery } = figures();
    const out: { label: string; value: string; note?: string }[] = [];
    if (job) {
      out.push({ label: t().runningNow, value: number(job.running) });
      out.push({
        label: t().succeeded,
        value: number(job.succeeded),
        note: job.p95DurationMs === null ? undefined : `p95 ${duration()(job.p95DurationMs) ?? "—"}`,
      });
    }
    if (delivery)
      out.push({
        label: t().deliveredShort,
        value: delivery.total ? percent(delivery.delivered / delivery.total) : "—",
        note: t().deliveredOf({ count: number(delivery.total) }),
      });
    // deliveries alone: what still waits to be sent and what was held back
    if (delivery && !job)
      out.push(
        { label: t().deliveriesOpen, value: number(delivery.active), note: t().waitingToSend },
        { label: t().deliveriesSuppressed, value: number(delivery.suppressed) },
      );
    return out;
  });
  /** The exceptions under the hero, one link each to the runs it names: "● 9 fehlgeschlagen · Jobs ›". */
  const exceptions = createMemo(() => {
    const { job, delivery } = figures();
    const of = (kind: RunKind, status?: RunStatus) =>
      runsHref(query(), {
        ...query().reset(),
        filters: { ...query().reset().filters, time: state().filters.time, kind: [kind], ...(status ? { status } : {}) },
      });
    // who: the names of the failed runs the list holds, the two most frequent, else the kind
    const namesOf = (kind: RunKind, status: RunStatus, fallback: string) => {
      const counts = new Map<string, number>();
      for (const row of parts().find((part) => part.kind === kind)?.rows ?? [])
        if (row.status === status) counts.set(row.name, (counts.get(row.name) ?? 0) + 1);
      const names = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
      return names.length === 0 ? fallback : names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", ");
    };
    const out: { tone: Tone; title: string; who: string; href: string }[] = [];
    if (job?.failed)
      out.push({
        tone: "bad",
        title: t().failedCount({ count: number(job.failed) }),
        who: namesOf("job", "failed", t().jobs),
        href: of("job", "failed"),
      });
    if (delivery?.failed)
      out.push({
        tone: "bad",
        title: t().failedCount({ count: number(delivery.failed) }),
        who: t().deliveries,
        href: of("delivery", "failed"),
      });
    if (job?.stuck)
      out.push({
        tone: "warn",
        title: t().stuckShort({ count: number(job.stuck) }),
        who: namesOf("job", "running", t().jobs),
        href: of("job", "running"),
      });
    const dead = parts().find((part) => part.kind === "deadLetter");
    const deadCount = dead ? (dead.total ?? dead.rows.length) : 0;
    if (deadCount > 0) {
      const apps = [...new Set((dead?.rows ?? []).map((row) => appOf(row.appId).label))].slice(0, 2).join(", ");
      out.push({
        tone: "warn",
        title: `${number(deadCount)} ${t().deadLetters}`,
        who: apps || t().waitingCount({ count: number(deadCount) }),
        href: of("deadLetter"),
      });
    }
    return out;
  });
  /** The kinds as the list shows them, each with its rows and its count. */
  const groups = createMemo(() =>
    parts()
      .filter((part) => part.rows.length > 0)
      .map((part) => ({
        kind: part.kind,
        rows: part.rows,
        count: part.total === null ? `${number(part.rows.length)}+` : number(part.total),
      })),
  );
  /**
   * The job lanes' runs: the page's own timeline when only jobs show; beside other kinds, the newest job runs the list
   * already holds (its preview), drawn by source from the oldest of them to now, so the default view shows its lanes
   * with no read of its own.
   */
  const shownTimeline = createMemo((): JobTimeline | null => {
    const own = timeline();
    if (own) return own;
    const part = parts().find((candidate) => candidate.kind === "job");
    if (!part || part.rows.length === 0) return null;
    // the lanes span the runs they draw ("the newest 20"), from the oldest of them to now, within the window
    const toMs = Date.parse(props.now);
    const time = state().filters.time;
    const windowFrom = toMs - (time.kind === "preset" ? RUN_WINDOW_HOURS[time.preset] : 24) * 3_600_000;
    const oldest = Math.min(...part.rows.map((row) => Date.parse(row.at)).filter(Number.isFinite));
    const fromMs = Math.max(windowFrom, Number.isFinite(oldest) ? oldest - (toMs - oldest) / 48 : windowFrom);
    const bySource = new Map<string, JobTimeline["rows"][number]>();
    for (const row of part.rows) {
      const from = Date.parse(row.at);
      if (!Number.isFinite(from)) continue;
      const [traceId = row.ref.id, spanId = ""] = row.ref.id.split(":");
      const source = row.detail || row.name;
      const lane = bySource.get(source) ?? { source, label: row.name, intervals: [] };
      lane.intervals.push({
        from,
        to: row.status === "running" || row.status === "waiting" ? toMs : from + (row.durationMs ?? 0),
        state: row.status === "failed" ? "error" : row.status === "running" || row.status === "waiting" ? "running" : "ok",
        traceId,
        spanId,
        name: row.name,
        startedAt: row.at,
        durationMs: row.durationMs,
        statusMessage: null,
      });
      bySource.set(source, lane);
    }
    return { rows: [...bySource.values()], fromMs, toMs, shown: part.rows.length, total: part.total ?? part.rows.length };
  });
  /** The job lanes: per source its runs over the window in 48 slices, a slice showing its worst run and opening it. */
  const lanes = createMemo(() => {
    const shown = shownTimeline();
    if (!shown) return [];
    const span = Math.max(1, shown.toMs - shown.fromMs);
    return shown.rows.map((row) => {
      const ticks: (JobTimelineInterval | null)[] = Array.from({ length: LANE_TICKS }, () => null);
      for (const interval of row.intervals) {
        const index = Math.min(LANE_TICKS - 1, Math.max(0, Math.floor(((interval.from - shown.fromMs) / span) * LANE_TICKS)));
        const held = ticks[index];
        if (
          !held ||
          LANE_RANK[interval.state] > LANE_RANK[held.state] ||
          (LANE_RANK[interval.state] === LANE_RANK[held.state] && interval.from > held.from)
        )
          ticks[index] = interval;
      }
      const app = appOf(row.source.split(":")[0] ?? null);
      return {
        source: row.source,
        label: row.label,
        icon: app.icon,
        color: app.color,
        count: row.intervals.length,
        href: runsHref(query(), { ...state(), filters: { ...state().filters, source: row.source } }),
        ticks: ticks.map((interval) =>
          interval
            ? {
                state: interval.state,
                href: href({ run: { kind: "job", id: `${interval.traceId}:${interval.spanId}` } }),
                title: [
                  interval.name,
                  at(interval.startedAt),
                  interval.durationMs === null ? null : duration()(interval.durationMs),
                  interval.statusMessage?.trim().slice(0, 160) || null,
                ]
                  .filter(Boolean)
                  .join(" · "),
              }
            : { state: "none" as const, href: undefined, title: undefined },
        ),
      };
    });
  });
  /** Times on the timeline's axis: days only when the window is longer than one. */
  const timelineFormat = (value: number) => {
    const shown = shownTimeline();
    return new Intl.DateTimeFormat(locale(), {
      timeZone: props.timeZone,
      ...(shown && shown.toMs - shown.fromMs > 86_400_000 ? { day: "2-digit", month: "short" } : {}),
      hour: "2-digit",
      minute: "2-digit",
    }).format(value);
  };

  const axis = createMemo(() => {
    const shown = shownTimeline();
    if (!shown) return [];
    return [...[0, 0.25, 0.5, 0.75].map((share) => timelineFormat(shown.fromMs + (shown.toMs - shown.fromMs) * share)), t().now];
  });

  const runsPane = () => (
    <Pane
      label={t().runs}
      scrollKey="gateway-ops-runs"
      status={
        <>
          <FilterBar
            query={query()}
            state={state()}
            onChange={change}
            base={base()}
            icons={{
              kind: "list",
              status: "circle-dashed",
              app: "apps",
              time: "clock",
              category: "tag",
              duration: "hourglass",
              source: "code",
              channel: "send",
            }}
            results={!failedSource() ? lead() : undefined}
            names={props.names}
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
      <For each={notes()}>{(note) => <Notice tone="note">{note}</Notice>}</For>
      <For each={!failedSource() ? parts().filter((part) => part.error) : []}>
        {(part) => (
          <Notice tone="bad" actions={[{ label: t().retry, icon: "refresh", onClick: () => void load(state()) }]}>
            {parts().some((other) => other.kind !== part.kind && other.rows.length > 0)
              ? t().unavailable({ kind: kindLabel(part.kind) })
              : t().kindUnavailable({ kind: kindLabel(part.kind) })}
          </Notice>
        )}
      </For>
      <Show when={sameSource() && failed() && snapshot.data()?.list}>
        <Notice tone="bad" actions={[{ label: t().retry, icon: "refresh", onClick: () => void load(state()) }]}>
          {t().runsUnavailable}
        </Notice>
      </Show>
      <Show when={!failedSource() && unreadFigures()}>
        <Notice tone="bad">{t().figuresUnavailable}</Notice>
      </Show>
      <Canvas label={t().runs}>
        <div class="gw-rn" data-open={props.run ? "" : undefined}>
          {/* the hero band: the failed runs of the window free, the figures beside them, the exceptions in one line */}
          <Show when={!failedSource() && !props.run && hero()}>
            {(shown) => (
              <div class="gw-rn-band">
                <div class="gw-rn-hrow">
                  <div class="gw-rn-hfig">
                    <span class="gw-rn-hero">{shown().value}</span>
                    <span class="gw-rn-what">{shown().label}</span>
                    <span class="gw-rn-hmeta">{shown().meta}</span>
                  </div>
                  <dl class="gw-rn-kfig">
                    <For each={keyFigures()}>
                      {(figure) => (
                        <div>
                          <dt>{figure.label}</dt>
                          <dd>
                            {figure.value}
                            <Show when={figure.note}>
                              <small>{figure.note}</small>
                            </Show>
                          </dd>
                        </div>
                      )}
                    </For>
                  </dl>
                </div>
                <Show when={exceptions().length > 0}>
                  <ul class="gw-rn-exc" aria-label={t().exceptions}>
                    <For each={exceptions()}>
                      {(exception) => (
                        <li>
                          <a href={exception.href} data-tone={exception.tone}>
                            <span class="gw-dot" data-tone={exception.tone} />
                            <b>{exception.title}</b>
                            <span class="gw-rn-who">· {exception.who}</span>
                            <span class="gw-chev" aria-hidden="true">
                              <Icon name="chevron-right" />
                            </span>
                          </a>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </div>
            )}
          </Show>

          {/* the job lanes while only jobs show and no run is open beside them: a lane opens its source, a tick its run */}
          <Show when={!failedSource() && !props.run && shownTimeline()}>
            {(shown) => (
              <section class="gw-rn-cs" aria-label={t().timelineTitle}>
                <div class="gw-rn-cshead">
                  <h2>{t().timelineTitle}</h2>
                  <em>{t().timelineNote({ shown: number(shown().shown), total: number(shown().total) })}</em>
                </div>
                <Show when={shown().rows.length > 0} fallback={<p class="gw-rr-empty">{t().noTimeline}</p>}>
                  <div class="gw-rn-lanes">
                    <For each={lanes()}>
                      {(lane) => (
                        <>
                          <a class="gw-rn-ln" href={lane.href} title={lane.source}>
                            <span class="gw-mark" style={{ "--gw-c": lane.color }} aria-hidden="true">
                              <Icon name={lane.icon} />
                            </span>
                            <span>{lane.label}</span>
                          </a>
                          <span class="gw-rn-tk" style={{ "--gw-c": lane.color }}>
                            <For each={lane.ticks}>
                              {(tick) =>
                                tick.href ? (
                                  <a href={tick.href} title={tick.title} data-state={tick.state}>
                                    <span class="gw-sr">{tick.title}</span>
                                  </a>
                                ) : (
                                  <i data-state="none" />
                                )
                              }
                            </For>
                          </span>
                          <span class="gw-rn-n">{number(lane.count)}</span>
                        </>
                      )}
                    </For>
                    <span />
                    <span class="gw-rn-axis" aria-hidden="true">
                      <For each={axis()}>{(label) => <span>{label}</span>}</For>
                    </span>
                    <span />
                  </div>
                </Show>
              </section>
            )}
          </Show>

          {/* A run opens beside the list; loaded groups keep their places while another result is read. */}
          {/* the count and the order of the list, quiet above it: the tab and the hero already say what matters */}
          <div class="gw-rn-listhead" aria-busy={loading() ? "true" : undefined}>
            <span>{!failedSource() ? lead() : null}</span>
            <ListOrder query={query()} state={state()} onChange={change} />
          </div>
          {/* Another source uses blank cells in this same port; quiet refreshes keep the mounted rows. */}
          <Show
            when={snapshot.data()?.list && (sameSource() || (loading() && (rows().length > 0 || !failed())))}
            fallback={
              <Show when={loading()} fallback={<Failed text={t().runsUnavailable} onRetry={() => void load(state())} />}>
                <Loading />
              </Show>
            }
          >
            <Show
              when={rows().length > 0}
              fallback={
                unreadList() ? null : changed() ? (
                  <Empty
                    icon="filter-off"
                    text={t().noMatches}
                    action={{ label: t().resetFilters, icon: "filter-off", href: runsHref(query(), base()) }}
                  />
                ) : (
                  <Empty icon="player-play" text={t().noRuns} />
                )
              }
            >
              <table class="gw-rn-tbl gw-rn-hide-p" aria-label={t().runs} aria-busy={replacing() || undefined}>
                <thead>
                  <tr>
                    <th>{t().run}</th>
                    <th style={{ width: "160px" }}>{t().status}</th>
                    <th class="gw-rn-wide gw-rn-hide-m" style={{ width: "140px" }}>
                      {t().app}
                    </th>
                    <th style={{ width: "150px" }}>{t().started}</th>
                    <th class="gw-rn-wide gw-rn-num" style={{ width: "112px" }}>
                      {t().duration}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <For each={groups()}>
                    {(group) => (
                      <>
                        <Show when={parts().length > 1}>
                          <tr class="gw-rn-grp" data-loading={replacing() ? "" : undefined} aria-hidden={replacing() || undefined}>
                            <td colSpan={props.run ? 3 : 5}>
                              <Show
                                when={!replacing()}
                                fallback={
                                  <b>
                                    <span class="gw-rn-skel" />
                                  </b>
                                }
                              >
                                <b>{kindLabel(group.kind)}</b>
                                {group.count}
                              </Show>
                            </td>
                          </tr>
                        </Show>
                        <For each={group.rows}>
                          {(row) => {
                            const app = appOf(row.appId);
                            const tone = toneOf(row.status);
                            return (
                              <tr
                                data-loading={replacing() ? "" : undefined}
                                aria-hidden={replacing() || undefined}
                                aria-current={!replacing() && current(row) ? "true" : undefined}
                              >
                                <td>
                                  <Show
                                    when={!replacing()}
                                    fallback={
                                      <span class="gw-rn-cellnm">
                                        <span class="gw-mark gw-rn-blank-mark" />
                                        <span class="gw-rn-skel" />
                                      </span>
                                    }
                                  >
                                    <a class="gw-rn-cellnm" href={openOf(row).href}>
                                      <span class="gw-mark" style={{ "--gw-c": app.color }} aria-hidden="true">
                                        <Icon name={app.icon} />
                                      </span>
                                      <b>{row.name}</b>
                                      <span class="gw-rn-meta gw-rn-wide">{[row.detail, mailLine(row)].filter(Boolean).join(" · ")}</span>
                                    </a>
                                  </Show>
                                </td>
                                <td>
                                  <Show when={!replacing()} fallback={<span class="gw-rn-skel" />}>
                                    <span class="gw-state" data-tone={tone}>
                                      <span class="gw-dot" data-tone={tone} />
                                      {statusLabel(row.status)}
                                    </span>
                                  </Show>
                                </td>
                                <td class="gw-rn-wide gw-rn-hide-m">
                                  <Show when={!replacing()} fallback={<span class="gw-rn-skel" />}>
                                    {app.label}
                                  </Show>
                                </td>
                                <td class="gw-mono gw-rn-at">
                                  <Show when={!replacing()} fallback={<span class="gw-rn-skel" />}>
                                    {startedAt(row.at)}
                                  </Show>
                                </td>
                                <td class="gw-rn-wide gw-rn-num">
                                  <Show when={!replacing()} fallback={<span class="gw-rn-skel" />}>
                                    {row.durationMs === null ? "—" : (duration()(row.durationMs) ?? "—")}
                                  </Show>
                                </td>
                              </tr>
                            );
                          }}
                        </For>
                      </>
                    )}
                  </For>
                </tbody>
              </table>
              <ul class="gw-rn-rows" aria-label={t().runs} aria-busy={replacing() || undefined}>
                <For each={groups()}>
                  {(group) => (
                    <>
                      <Show when={parts().length > 1}>
                        <li class="gw-rn-rgrp" data-loading={replacing() ? "" : undefined} aria-hidden={replacing() || undefined}>
                          <Show
                            when={!replacing()}
                            fallback={
                              <b>
                                <span class="gw-rn-skel" />
                              </b>
                            }
                          >
                            <b>{kindLabel(group.kind)}</b>
                            {group.count}
                          </Show>
                        </li>
                      </Show>
                      <For each={group.rows}>
                        {(row) => {
                          const app = appOf(row.appId);
                          const tone = toneOf(row.status);
                          return (
                            <li data-loading={replacing() ? "" : undefined} aria-hidden={replacing() || undefined}>
                              <Show
                                when={!replacing()}
                                fallback={
                                  <div class="gw-rn-r">
                                    <span class="gw-mark gw-rn-blank-mark" data-size="28" />
                                    <span class="gw-rn-r-main">
                                      <b>
                                        <span class="gw-rn-skel" />
                                      </b>
                                      <span class="gw-rn-r-meta">
                                        <span class="gw-rn-skel" />
                                      </span>
                                    </span>
                                    <span class="gw-state">
                                      <span class="gw-rn-skel" />
                                    </span>
                                  </div>
                                }
                              >
                                <a class="gw-rn-r" href={openOf(row).href} aria-current={current(row) ? "true" : undefined}>
                                  <span class="gw-mark" data-size="28" style={{ "--gw-c": app.color }} aria-hidden="true">
                                    <Icon name={app.icon} />
                                  </span>
                                  <span class="gw-rn-r-main">
                                    <b>{row.name}</b>
                                    <span class="gw-rn-r-meta">
                                      {[app.label, startedAt(row.at), row.detail].filter(Boolean).join(" · ")}
                                    </span>
                                  </span>
                                  <span class="gw-state" data-tone={tone}>
                                    <span class="gw-dot" data-tone={tone} />
                                    {statusLabel(row.status)}
                                  </span>
                                </a>
                              </Show>
                            </li>
                          );
                        }}
                      </For>
                    </>
                  )}
                </For>
              </ul>
            </Show>
          </Show>
        </div>
      </Canvas>
      <Show when={sameSource() || (loading() && !failed())}>
        {/* each kind beside others shows its newest; its own list pages through all of it */}
        <Show when={parts().length > 1 && parts().some((part) => part.more)}>
          <Bar
            end={
              <For each={parts().filter((part) => part.more)}>
                {(part) => (
                  <Button variant="text" href={runsHref(query(), onlyKind(part.kind))} disabled={loading()} forward>
                    {part.total === null
                      ? t().showMore({ kind: kindLabel(part.kind) })
                      : t().showAll({ count: number(part.total), kind: kindLabel(part.kind) })}
                  </Button>
                )}
              </For>
            }
          />
        </Show>
        <Show when={parts().length === 1 && pages() > 1}>
          <Bar
            start={<Text type="meta">{t().pageOf({ page: page(), pages: pages() })}</Text>}
            end={
              <>
                <Button icon="chevron-left" href={href({ page: page() - 1, run: null })} disabled={loading() || page() <= 1}>
                  {t().previous}
                </Button>
                <Button href={href({ page: page() + 1, run: null })} disabled={loading() || page() >= pages()} forward>
                  {t().next}
                </Button>
              </>
            }
          />
        </Show>
      </Show>
    </Pane>
  );

  /** Successful job runs counted per minute and job: what the runs list cannot show one by one. */
  const minutesPane = () => {
    const data = () => minutes()?.minutes ?? null;
    const minutePages = () => Math.min(RUNS_PAGE_MAX, Math.max(1, Math.ceil((data()?.total ?? 0) / RUNS_PER_PAGE)));
    const minuteClock = createMemo(
      () =>
        new Intl.DateTimeFormat(locale(), {
          timeZone: props.timeZone,
          day: "2-digit",
          month: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        }),
    );
    const minuteAt = (iso: string) => {
      const date = new Date(iso);
      return Number.isNaN(date.getTime()) ? iso : minuteClock().format(date);
    };
    const ms = (value: number | null) => (value === null ? "—" : (duration()(value) ?? "—"));
    return (
      <Pane
        label={t().minutesTab}
        scrollKey="gateway-ops-run-minutes"
        status={
          <>
            <FilterBar
              query={query()}
              state={state()}
              onChange={change}
              base={base()}
              icons={{
                kind: "list",
                status: "circle-dashed",
                app: "apps",
                time: "clock",
                category: "tag",
                duration: "hourglass",
                source: "code",
              }}
              names={props.names}
            />
            <StatusRow
              lead={
                !failedSource() ? t().minutesLead({ count: number(data()?.count ?? 0), n: data()?.count ?? 0 }) : t().minutesUnavailable
              }
              loading={loading()}
              facts={
                !failedSource() && data()?.p95DurationMs != null
                  ? [
                      { before: "P95", value: ms(data()?.p95DurationMs ?? null) },
                      { before: t().longest, value: ms(data()?.maxDurationMs ?? null) },
                    ]
                  : []
              }
            />
          </>
        }
      >
        <Notice tone="note">{t().minutesNote}</Notice>
        <Show when={sameSource() && failed() && data() !== null}>
          <Notice tone="bad" actions={[{ label: t().retry, icon: "refresh", onClick: () => void load(state()) }]}>
            {t().minutesUnavailable}
          </Notice>
        </Show>
        <Show
          // an empty result stays empty while another is read; a failed source's retry claims no result
          when={data() !== null && (sameSource() || (loading() && ((data()?.minutes.length ?? 0) > 0 || !failed())))}
          fallback={
            <Show
              when={loading() && data() !== null}
              fallback={<Failed text={t().minutesUnavailable} onRetry={() => void load(state())} />}
            >
              <Loading />
            </Show>
          }
        >
          <Table
            label={t().minutesTab}
            rows={data()?.minutes ?? []}
            loading={loading() && !sameSource() && (data()?.minutes.length ?? 0) > 0 ? { rows: data()!.minutes.length, lines: 2 } : false}
            rowKey={(row) => `${row.at}:${row.appId}:${row.source}:${row.category}:${row.name}`}
            sticky
            empty={
              changed()
                ? {
                    icon: "filter-off",
                    text: t().noMatches,
                    action: { label: t().resetFilters, icon: "filter-off", href: runsHref(query(), base(), { tab: "minutes" }) },
                  }
                : { icon: "check", text: t().noMinutes }
            }
            phone={(row) => ({
              lines: [row.name, [appLabel(row.appId), row.source].filter(Boolean).join(" · ")],
              time: minuteAt(row.at),
              marks: <Chip status="ok">{number(row.count)}</Chip>,
            })}
            columns={[
              { title: t().minute, width: { min: 110, default: 120 }, cell: (row) => minuteAt(row.at) },
              { title: t().name, width: { min: 220, default: 340 }, cell: (row) => ({ lines: [row.name, row.source] }) },
              { title: t().app, width: { min: 100, default: 130 }, cell: (row) => appChip(row.appId), drop: true },
              { title: t().count, width: { min: 80, default: 90 }, align: "end", cell: (row) => number(row.count) },
              { title: t().average, width: { min: 100, default: 110 }, align: "end", cell: (row) => ms(row.avgDurationMs), drop: true },
              { title: "P95", width: { min: 90, default: 100 }, align: "end", cell: (row) => ms(row.p95DurationMs), drop: true },
              { title: t().longest, width: { min: 100, default: 110 }, align: "end", cell: (row) => ms(row.maxDurationMs), drop: true },
            ]}
          />
          <Show when={minutePages() > 1 && (sameSource() || !failed())}>
            <Bar
              start={<Text type="meta">{t().pageOf({ page: page(), pages: minutePages() })}</Text>}
              end={
                <>
                  <Button icon="chevron-left" href={href({ page: page() - 1, run: null })} disabled={loading() || page() <= 1}>
                    {t().previous}
                  </Button>
                  <Button href={href({ page: page() + 1, run: null })} disabled={loading() || page() >= minutePages()} forward>
                    {t().next}
                  </Button>
                </>
              }
            />
          </Show>
        </Show>
      </Pane>
    );
  };

  const schedulesPane = () => {
    const data = props.schedules;
    const list = data?.schedules ?? [];
    return (
      <Pane
        label={t().schedules}
        scrollKey="gateway-ops-schedules"
        status={<StatusRow lead={t().schedulesCount({ count: number(list.length), n: list.length })} />}
      >
        <For each={data?.warnings ?? []}>{(warning) => <Notice tone="warn">{warning}</Notice>}</For>
        <Show when={!data?.error} fallback={<Failed text={t().schedulesUnavailable} onRetry={() => location.reload()} />}>
          <Table
            label={t().schedules}
            rows={list}
            rowKey={(row) => `${row.appId}:${row.schedulerId}:${row.id}`}
            empty={{ icon: "calendar-time", text: t().noSchedules }}
            phone={(row) => ({
              lines: [
                row.id,
                [row.appName, row.cron, row.configurationError ?? (row.lastError ? t().lastFailed : "")].filter(Boolean).join(" · "),
              ],
              time: at(row.nextRunAt),
            })}
            columns={[
              { title: t().schedule, width: { min: 200, default: 300 }, cell: (row) => ({ lines: [row.id, row.schedulerId] }) },
              { title: t().app, width: { min: 90, default: 120 }, cell: (row) => row.appName, drop: true },
              { title: t().cron, width: { min: 110, default: 140 }, cell: (row) => ({ lines: [row.cron, row.timezone] }), drop: true },
              {
                title: t().nextRun,
                width: { min: 120, default: 140 },
                cell: (row) => ({ lines: [at(row.nextRunAt), row.configurationError ?? ""] }),
              },
              {
                title: t().lastResult,
                width: { min: 120, default: 160 },
                cell: (row) =>
                  row.lastError ? (
                    <Chip status="bad">{t().lastFailed}</Chip>
                  ) : row.lastCompletedAt ? (
                    <Chip status="ok">{t().succeeded}</Chip>
                  ) : (
                    "—"
                  ),
                drop: true,
              },
              {
                title: t().runNow,
                cell: (row) =>
                  row.handlerAvailable ? (
                    <RunNow appId={row.appId} schedulerId={row.schedulerId} scheduleId={row.id} lastRunId={row.lastRunId} />
                  ) : (
                    <Text type="meta" muted>
                      {t().handlerUnavailable}
                    </Text>
                  ),
              },
            ]}
          />
        </Show>
      </Pane>
    );
  };

  return (
    <AdminWorkspace
      nav={props.nav}
      detail={props.run && props.tab === "runs" ? 440 : undefined}
      head={
        <Bar
          start={
            <Tabs
              label={t().views}
              items={[
                // the failed runs are a filter of this list: its exceptions line leads there
                {
                  label: t().runs,
                  icon: "list",
                  // all runs where every kind counts them, else what the list holds with "+" (as its group heads say)
                  count: props.tab === "runs" && !failedSource() ? (total() ?? `${number(rows().length)}+`) : undefined,
                  href: runsHref(query(), state()),
                  current: props.tab === "runs",
                },
                {
                  label: t().minutesTab,
                  icon: "chart-bar",
                  href: runsHref(query(), state(), { tab: "minutes" }),
                  current: props.tab === "minutes",
                },
                { label: t().schedules, icon: "calendar-time", href: `${RUNS_PATH}?tab=schedules`, current: props.tab === "schedules" },
              ]}
            />
          }
          end={
            <>
              <Show when={props.tab !== "schedules"}>
                <HeadSearch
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
              </Show>
              <Menu
                label={t().moreActions}
                items={[
                  { label: t().workflowDefinitions, icon: "binary-tree", href: "/admin/observability/workflows" },
                  { label: t().notificationDefinitions, icon: "bell-cog", href: "/admin/observability/deliveries?tab=registry" },
                  { label: t().earlierNotifications, icon: "mail", href: "/admin/observability/deliveries?tab=legacy" },
                ]}
              />
            </>
          }
        />
      }
    >
      <Show when={props.tab === "runs"} fallback={props.tab === "minutes" ? minutesPane() : schedulesPane()}>
        <Pane.Split>
          {runsPane()}
          <Show when={props.run}>
            {(ref) => (
              <RunRecordPane
                ref={ref()}
                record={props.record}
                timeZone={props.timeZone}
                closeHref={href({ run: null })}
                kindLabel={kindLabel(ref().kind, false)}
                app={appOf(recordApp())}
              />
            )}
          </Show>
        </Pane.Split>
      </Show>
    </AdminWorkspace>
  );
}
