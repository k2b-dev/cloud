import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { navigate, replaceUrl, trackNavigation } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import { Calendar, type CalendarCommand, type CalendarEvent } from "@k2b/ui";
import {
  Bar,
  Canvas,
  Empty,
  Failed,
  Illustration,
  Loading,
  Menu,
  type MenuEntry,
  Notice,
  Pane,
  StatusRow,
  Tabs,
  Workspace,
} from "@k2b/ui/v2";
import { batch, createEffect, createMemo, createSignal, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import SpacesNav, { useSpacesNav } from "../_components/spaces-nav";
import { CalendarItemContent } from "../[id]/_components/calendar/ItemContent";
import { CALENDAR_DAY_HOURS } from "../[id]/_components/calendar/range";
import type { SpacesSidebarData } from "../[id]/_components/sidebar/spaces-navigation";
import AgendaList from "./AgendaList";
import { fetchCalendarEvents, fetchCalendarSources } from "./calendar-client";
import {
  CALENDAR_LIST_DAYS,
  CALENDAR_REFRESH_MS,
  type CalendarRange,
  type CalendarSourceRead,
  type CalendarSourceView,
  CLOUD_CALENDAR_PATH,
  type CloudCalendarRoute,
  calendarKey,
  calendarLookup,
  calendarStatus,
  cloudCalendarHref,
  type DrawnCloudCalendarRoute,
  type DrawnCloudCalendarView,
  defaultSelection,
  extendRange,
  hasDetail,
  itemInRange,
  itemKey,
  itemRange,
  mergeItems,
  nextBlock,
  nextTodayItem,
  normalizeSelection,
  readWindow,
  requestBatches,
  requestRanges,
  SEVERITY,
  type ShownCalendarItem,
  type SourcedCalendarItem,
  shiftDateKey,
  splitCalendarKey,
  toCalendarEvent,
} from "./calendar-model";
import { type CalendarSnapshotItem, restoreItem } from "./calendar-snapshot";
import EventDetail from "./EventDetail";
import { itemDays, omittedRange, remainingOmitted } from "./first-picture";
import { useCalendarViewMessages } from "./messages";

export type CloudCalendarProps = {
  sidebar: SpacesSidebarData;
  route: DrawnCloudCalendarRoute;
  /** `null` when Cloud could not ask the apps which calendars they offer. */
  sources: CalendarSourceView[] | null;
  range: CalendarRange;
  snapshot: CalendarSnapshotItem[];
  /** What the month's first picture left out on its crowded days, counted for their "+N" (#6092). */
  omittedByDay?: Record<string, number>;
  reads: CalendarSourceRead[];
  /** Today in the person's date settings, as the server saw it. */
  today: string;
  /** The server's time of the page, so the first row names the same next entry on the server and in the browser. */
  now: string;
  canCreateSpace: boolean;
  dateConfig?: DateContext;
};

/** Every calendar a person can see in Cloud, in one view: all their Spaces and the calendars other apps offer. */
export default function CloudCalendar(props: CloudCalendarProps) {
  const t = useCalendarViewMessages();
  const [now, setNow] = createSignal(props.now);
  const context = () => ({ weekStartsOn: 1 as const, ...props.dateConfig });
  const [sources, setSources] = createSignal(props.sources ?? []);
  const [catalogFailed, setCatalogFailed] = createSignal(props.sources === null);
  const [selection, setSelection] = createSignal<string[]>(props.route.selection ?? defaultSelection(props.sources ?? []));
  const [items, setItems] = createSignal<ShownCalendarItem[]>(props.snapshot.map(restoreItem));
  const [range, setRange] = createSignal(props.range);
  /** The state of each chosen calendar's last read, by calendar key; the server reports it per app. */
  const [reads, setReads] = createSignal(
    new Map(
      selection().flatMap((key) => {
        const read = props.reads.find((entry) => entry.appId === splitCalendarKey(key)?.appId);
        return read ? [[key, read] as const] : [];
      }),
    ),
  );
  /**
   * What the month's first picture left out on its crowded days, counted in their "+N" until the browser read those days
   * again (#6092). Only calendars the server read were planned; a source it had no time for never counted. A calendar
   * deselected before that read keeps its left-out entries in the count until the read is through.
   */
  const [omitted, setOmitted] = createSignal(props.omittedByDay);
  const planned = new Set(selection().filter((key) => ["ok", "truncated"].includes(reads().get(key)?.state ?? "")));
  /** Whether the person chose calendars; without a choice the page follows what the sources suggest. */
  const [explicit, setExplicit] = createSignal(props.route.selection !== null);
  const [date, setDate] = createSignal(props.route.date);
  const [visible, setVisible] = createSignal<{ first: string; last: string } | null>(null);
  const view = () => props.route.view;
  const lookup = createMemo(() => calendarLookup(sources()));
  const chosen = createMemo(() => new Set(selection()));
  const shownItems = createMemo(() => items().filter((item) => chosen().has(calendarKey(item.appId, item.calendarId))));
  const events = createMemo(() => shownItems().map((item) => toCalendarEvent(item, lookup(), t)));
  const itemsByKey = createMemo(() => new Map(shownItems().map((item) => [itemKey(item), item])));
  const status = createMemo(() => calendarStatus(selection(), sources(), reads()));
  const route = (patch: Partial<CloudCalendarRoute> = {}): CloudCalendarRoute => ({
    view: view(),
    date: date(),
    selection: normalizeSelection(selection(), sources()),
    ...patch,
  });

  // ---------------------------------------------------------------- reading
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const setStates = (states: ReadonlyMap<string, CalendarSourceRead>, onlyWorsen = false) =>
    setReads((current) => {
      const next = new Map(current);
      for (const [key, read] of states) {
        const previous = current.get(key);
        if (!onlyWorsen || !previous || SEVERITY[read.state] > SEVERITY[previous.state]) next.set(key, read);
      }
      return next;
    });
  /**
   * One read at a time, so an older answer never overwrites a newer one; each read decides what it covers when it
   * starts, so a choice made while the view loaded more days still covers those days.
   */
  let queue: Promise<void> = Promise.resolve();
  const enqueue = <T,>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job, job);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const known = (keys: readonly string[]) => keys.filter((key) => lookup().has(key));
  /** Adds what a read brought; an entry the first picture left out leaves the "+N" count of its days as it arrives. */
  const merge = (incoming: readonly SourcedCalendarItem[], read: { range: CalendarRange; calendars: ReadonlySet<string> }) => {
    const current = items();
    const next = mergeItems<ShownCalendarItem>(current, incoming, read, props.dateConfig);
    const left = omitted();
    batch(() => {
      setItems(next);
      if (left)
        setOmitted(
          remainingOmitted(left, current, next, (item) => planned.has(calendarKey(item.appId, item.calendarId)), props.dateConfig),
        );
    });
  };
  const markPending = (keys: readonly string[]) =>
    setStates(new Map(keys.map((key) => [key, { appId: splitCalendarKey(key)?.appId ?? "", state: "pending" as const, error: null }])));
  /**
   * Reads calendars for the given days in requests the route accepts. A source that answers replaces what it showed
   * there; one that fails keeps what it showed, and its calendars are marked. Returns how each calendar answered.
   */
  const runRead = async (
    ranges: readonly CalendarRange[],
    wanted: readonly string[],
    onlyWorsen = false,
  ): Promise<ReadonlyMap<string, CalendarSourceRead>> => {
    // Only calendars a source still offers; a stale key in the URL asks nobody.
    const keys = known(wanted);
    if (keys.length === 0 || ranges.length === 0) return new Map();
    const outcome = new Map<string, CalendarSourceRead>(
      keys.map((key) => [key, { appId: splitCalendarKey(key)?.appId ?? "", state: "ok", error: null }]),
    );
    const worse = (key: string, read: CalendarSourceRead) => {
      const current = outcome.get(key);
      if (!current || SEVERITY[read.state] > SEVERITY[current.state]) outcome.set(key, read);
    };
    for (const part of ranges.flatMap((range) => requestRanges(range, props.dateConfig)))
      for (const group of requestBatches(keys)) {
        const appOf = (key: string) => splitCalendarKey(key)?.appId ?? "";
        try {
          const answer = await fetchCalendarEvents(part, group, controller.signal);
          const byApp = new Map(answer.sources.map((source) => [source.appId, source]));
          for (const key of group) worse(key, byApp.get(appOf(key)) ?? { appId: appOf(key), state: "failed", error: null });
          const covered = new Set(group.filter((key) => ["ok", "truncated"].includes(byApp.get(appOf(key))?.state ?? "")));
          merge(answer.items, { range: part, calendars: covered });
        } catch {
          if (controller.signal.aborted) return outcome;
          for (const key of group) worse(key, { appId: appOf(key), state: "failed", error: { code: "UNAVAILABLE", retryable: true } });
        }
      }
    // A source still pending after the browser's own budget has failed for now; the person can try again.
    for (const [key, value] of outcome)
      if (value.state === "pending") outcome.set(key, { ...value, state: "failed", error: { code: "TIMEOUT", retryable: true } });
    setStates(outcome, onlyWorsen);
    return outcome;
  };
  /** Queues a read; `mark` shows the calendars as loading at once, for a choice or a retry the person waits for. */
  const read = (
    plan: () => { ranges: CalendarRange[]; keys: string[] },
    options: { mark: boolean; keys?: string[]; onlyWorsen?: boolean },
  ) => {
    if (options.mark && options.keys) markPending(known(options.keys));
    return enqueue(async () => {
      const { ranges, keys } = plan();
      await runRead(ranges, keys, options.onlyWorsen);
    });
  };
  const readAll = (keys: () => string[], mark: boolean) =>
    read(() => ({ ranges: [readWindow(range(), view(), props.dateConfig)], keys: keys() }), { mark, keys: mark ? keys() : undefined });
  /**
   * Reads the days the month's first picture cut once more, for the chosen calendars it was cut from (#6092); a read
   * here only worsens what the page says about a calendar, so a month the server read cut short keeps its warning.
   * When each of them answered in full, nothing is left out any more, also what a source deleted meanwhile. A source
   * that cuts this read short keeps the rest of the count: what arrived leaves it, and "+N" lists what is there. Resolves
   * to whether a calendar failed, so the day's list says so and can try again.
   */
  let completion: Promise<boolean> | undefined;
  const complete = (): Promise<boolean> => {
    const days = props.omittedByDay ? omittedRange(props.omittedByDay, props.dateConfig) : null;
    if (!days || !omitted()) return Promise.resolve(false);
    completion ??= enqueue(async () => {
      const keys = known(selection().filter((key) => planned.has(key)));
      const outcome = await runRead([days], keys, true);
      if (keys.every((key) => outcome.get(key)?.state === "ok")) setOmitted(undefined);
      return keys.some((key) => (outcome.get(key)?.state ?? "failed") === "failed");
    }).then((failed) => {
      if (failed) completion = undefined;
      return failed;
    });
    return completion;
  };
  /** A crowded day's whole list, once the first picture's cut days are read. */
  const loadDay = async (key: string) => {
    if (omitted()?.[key] && (await complete())) throw new Error("The day's entries could not be read.");
    return shownItems()
      .filter((item) => {
        const days = itemDays(item, props.dateConfig);
        return days.first <= key && key <= days.last;
      })
      .map((item) => toCalendarEvent(item, lookup(), t));
  };
  /** Calendars whose last read failed or stopped, and chosen ones never read. */
  const unread = () => selection().filter((key) => !["ok", "pending"].includes(reads().get(key)?.state ?? "none"));
  /** New sources: without a choice of their own the person sees what the sources now suggest. */
  const adoptSources = (next: CalendarSourceView[]) => {
    setSources(next);
    if (!explicit()) setSelection(defaultSelection(next));
  };
  /** A retry is under way: the page shows it, so one that fails again does not end without a word. */
  const [retrying, setRetrying] = createSignal(false);
  const retry = async () => {
    setRetrying(true);
    try {
      // A source that could not list its calendars is asked again for them first.
      if (sources().some((source) => source.state === "failed")) {
        try {
          adoptSources(await fetchCalendarSources(controller.signal));
        } catch {
          return;
        }
      }
      // Fixed now: marking them as loading takes them out of what is unread.
      const keys = unread();
      await readAll(() => keys, true);
      await complete();
    } finally {
      setRetrying(false);
    }
  };
  const retryCatalog = async () => {
    setRetrying(true);
    try {
      adoptSources(await fetchCalendarSources(controller.signal));
      setCatalogFailed(false);
      await readAll(() => selection(), true);
    } catch {
      setCatalogFailed(true);
    } finally {
      setRetrying(false);
    }
  };
  const loadBlock = (edge: "earlier" | "later") =>
    enqueue(async () => {
      const block = nextBlock(range(), edge, view(), props.dateConfig);
      if (!block) return;
      await runRead([readWindow(block, view(), props.dateConfig)], selection());
      setRange((current) => extendRange(current, block));
    });
  onMount(() => {
    // Sources the server had no time for load once in the browser; what is still open then counts as failed.
    const pending = selection().filter((key) => reads().get(key)?.state === "pending");
    if (pending.length > 0) void readAll(() => pending, true);
    void complete();
    let last = Date.now();
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      setNow(new Date().toISOString());
      if (Date.now() - last < CALENDAR_REFRESH_MS) return;
      last = Date.now();
      void readAll(() => selection(), false);
    };
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    onCleanup(() => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    });
  });

  // ---------------------------------------------------------------- choosing calendars
  // Only an explicit addition waits on navigation. Scrolling, server catch-up and periodic refreshes are local.
  const [choosing, setChoosing] = createSignal<string[]>([]);
  trackNavigation(() => choosing().some((key) => chosen().has(key)));
  const choose = (next: string[]) => {
    const added = next.filter((key) => !chosen().has(key) && !choosing().includes(key));
    setExplicit(true);
    setSelection(next);
    navigate(cloudCalendarHref(route()), { replace: true, scroll: "manual", viewTransition: false });
    if (!added.length) return;
    setChoosing((keys) => [...keys, ...added]);
    void readAll(() => added, true).finally(() => setChoosing((keys) => keys.filter((key) => !added.includes(key))));
  };
  const defaults = createMemo(() => defaultSelection(sources()));
  const changed = () => normalizeSelection(selection(), sources()) !== null;
  /** What a chosen calendar's row says beside its name: busy times only, loading, or not answering. */
  const chooserNote = (key: string, busy: boolean) => {
    const state = chosen().has(key) ? reads().get(key)?.state : undefined;
    return [busy ? t.busyNote : undefined, state === "failed" ? t.unreachable : state === "pending" ? t.loadingState : undefined]
      .filter(Boolean)
      .join(" · ");
  };
  /**
   * The calendars by app as ticked entries, each app with "All" first; "Restore default" returns to the calendars Cloud
   * starts with. k2b-ui gap: a menu entry has no colour swatch and no "only this one".
   */
  const chooserMenu = createMemo((): MenuEntry[] => [
    ...sources()
      .filter((source) => source.calendars.length > 0)
      .map((source) => {
        const keys = source.calendars.map((calendar) => calendarKey(source.appId, calendar.id));
        const all = keys.every((key) => chosen().has(key));
        return {
          title: source.name,
          items: [
            {
              label: t.allOf({ name: source.name }),
              checked: all,
              onClick: () => choose(all ? selection().filter((key) => !keys.includes(key)) : [...new Set([...selection(), ...keys])]),
            },
            ...source.calendars.map((calendar) => {
              const key = calendarKey(source.appId, calendar.id);
              return {
                label: calendar.name,
                checked: chosen().has(key),
                meta: chooserNote(key, calendar.visibility === "busy") || undefined,
                onClick: () => choose(chosen().has(key) ? selection().filter((entry) => entry !== key) : [...selection(), key]),
              };
            }),
          ],
        };
      }),
    ...(changed() && defaults().length > 0 ? [{ label: t.restoreDefault, icon: "restore", onClick: () => choose(defaults()) }] : []),
  ]);

  // ---------------------------------------------------------------- detail
  /** The open entry, in a dialog (a sheet on the phone); closing it hands the focus back to the entry. */
  const [detail, setDetail] = createSignal<string | null>(null);
  /** The entry whose detail was read on opening, also when that read failed; the status line then names the source. */
  const [detailRead, setDetailRead] = createSignal<string | null>(null);
  const openDetail = (item: ShownCalendarItem) => {
    const key = itemKey(item);
    setDetail(key);
    if (hasDetail(item)) return;
    // The first picture carries only what the calendar draws; the entry's own time, read again, brings the rest.
    void read(() => ({ ranges: [itemRange(item, props.dateConfig)], keys: [calendarKey(item.appId, item.calendarId)] }), {
      mark: false,
      // Reading one entry cannot establish completeness of the whole calendar; failures still need a warning.
      onlyWorsen: true,
    }).then(() => setDetailRead(key));
  };
  /** The dialog opens once the entry is whole, so it never grows under the reader; the entry is selected meanwhile. */
  const detailItem = () => {
    const open = detail();
    const item = open ? itemsByKey().get(open) : undefined;
    return item && (hasDetail(item) || detailRead() === open) ? item : undefined;
  };

  // ---------------------------------------------------------------- what is in view
  const todayKey = () => (now() === props.now ? props.today : dates.formatDateKey(now(), props.dateConfig));
  const shownDays = (): { first: string; last: string } => {
    const reported = visible();
    if (reported && view() !== "list") return reported;
    const key = date();
    if (view() === "list") return { first: key, last: shiftDateKey(key, CALENDAR_LIST_DAYS - 1) };
    if (view() === "day") return { first: key, last: key };
    if (view() === "month") {
      const first = dates.formatDateKey(dates.startOfMonth(dates.parseCalendarDate(key, context()), context()), context());
      const next = dates.formatDateKey(dates.addMonths(dates.parseCalendarDate(first, context()), 1, context()), context());
      return { first, last: shiftDateKey(next, -1) };
    }
    const start = dates.formatDateKey(dates.startOfWeek(dates.parseCalendarDate(key, context()), context()), context());
    return { first: start, last: shiftDateKey(start, 6) };
  };
  const shownCount = () => {
    const days = shownDays();
    const span = {
      from: dates.parseCalendarDate(days.first, props.dateConfig).toISOString(),
      to: dates.parseCalendarDate(shiftDateKey(days.last, 1), props.dateConfig).toISOString(),
    };
    return shownItems().filter((item) => itemInRange(item, span, props.dateConfig)).length;
  };
  /**
   * The statement of the row: the next timed entry of today in the chosen calendars, when the visible day has a complete answer. A count of
   * the days in view tells nothing to act on, so the row has none (review 26.11., "say it once").
   */
  const nextToday = () => nextTodayItem(shownItems(), now(), todayKey(), props.dateConfig);
  // A compact month snapshot explicitly carries the server's next appointment. Its guarantee ends when
  // the selection changes, the day changes or that appointment starts.
  const initialSelection = selection();
  const pinnedNext = omitted()?.[props.today] ? nextToday()?.start : undefined;
  const lead = () => {
    const today = todayKey();
    if (
      today < shownDays().first ||
      today > shownDays().last ||
      !selection().length ||
      catalogFailed() ||
      (omitted()?.[today] &&
        (selection() !== initialSelection || today !== props.today || !pinnedNext || pinnedNext !== nextToday()?.start)) ||
      !selection().every((key) => reads().get(key)?.state === "ok") ||
      status()?.kind === "failed" ||
      Date.parse(range().from) > Date.parse(now()) ||
      Date.parse(range().to) < dates.endOfDay(now(), props.dateConfig).getTime()
    )
      return "";
    const next = nextToday();
    return next
      ? // The entry itself stands in the calendar; the row says only when it starts, so its title is not said twice.
        t.nextAt({ time: dates.formatTime(new Date(next.start), props.dateConfig) })
      : t.nothingLaterToday;
  };
  const loading = () => status()?.kind === "loading";
  const readProblem = createMemo<ReturnType<typeof status>>((failed) => {
    const current = status();
    return current?.kind === "failed" || current?.kind === "truncated" ? current : loading() ? failed : null;
  }, null);
  const empty = (): "sources" | "selection" | "events" | null => {
    // Without any calendar the page says why: none exist yet, or the status line names the apps that failed.
    if (!sources().some((source) => source.calendars.length > 0))
      return sources().some((source) => source.state === "failed") ? null : "sources";
    if (selection().length === 0) return "selection";
    // A source that failed may have events here; the status line says so instead of claiming there are none.
    if (loading() || status()?.kind === "failed" || status()?.kind === "truncated" || shownCount() > 0) return null;
    return "events";
  };
  /**
   * A free day, week or month keeps its days, which page on and say what lies around it. Its sentence stands in the row
   * above them, which is always there, so the days never move. The list has no days to keep: its picture says it.
   */
  const statement = () => {
    if (empty() !== "events") return lead();
    const current = view();
    if (current === "list") return "";
    // The week of a phone shows fewer than its seven days, and only those in view were counted.
    if (current === "week" && shownDays().last < shiftDateKey(shownDays().first, 6)) return t.noEventsDays;
    return { day: t.noEventsDay, week: t.noEventsWeek, month: t.noEventsMonth }[current];
  };
  /** The way out of a free list, where today lies outside it; above the days the calendar's own "Today" is that way. */
  const toToday = () =>
    todayKey() < shownDays().first || todayKey() > shownDays().last ? { label: t.goToday, href: viewHref("list", todayKey()) } : undefined;

  // ---------------------------------------------------------------- navigation
  const viewHref = (next: DrawnCloudCalendarView, day = date()) => cloudCalendarHref(route({ view: next, date: day }));
  const asView = (value: string): DrawnCloudCalendarView =>
    value === "day" || value === "week" || value === "month" || value === "list" ? value : "week";
  const dateHref = (target: Date, next: string) => viewHref(asView(next), dates.formatDateKey(target, props.dateConfig));
  const nav = useSpacesNav({ ...props.sidebar, current: { kind: "calendar" }, canCreate: props.canCreateSpace });

  // The calendar's own shortcuts (Today, Next, Previous, the views, Go to) for the keys, the palette, and the help.
  const [commands, setCommands] = createSignal<readonly CalendarCommand[]>([]);
  createEffect(() => {
    for (const command of commands())
      onCleanup(
        registerContextAwareCommand({
          id: command.id,
          title: command.label,
          description: command.description ?? command.label,
          icon: command.icon,
          shortcut: command.shortcut,
          action: () => command.run(),
        }),
      );
  });

  // ---------------------------------------------------------------- rendering
  const renderEvent = (event: CalendarEvent, renderContext: Parameters<typeof CalendarItemContent>[0]["context"]) => {
    const item = itemsByKey().get(event.id);
    if (!item) return undefined;
    return (
      <CalendarItemContent
        event={event}
        context={renderContext}
        task={item.type === "deadline"}
        flag={null}
        extra={[]}
        busy={item.type === "busy"}
      />
    );
  };
  /** What the status row says beside the count: what still loads, which calendars show busy times only. */
  const statusFacts = () => {
    const current = status();
    if (current?.kind === "loading") return [{ after: t.loading({ count: current.count, total: current.total }) }];
    if (current?.kind === "busy") return [{ after: t.busyOnly({ names: current.names.join(", ") }) }];
    return [];
  };
  /** Apps that did not answer, or a range cut short: the sentence of the warning above the calendar. */
  const problem = (current: NonNullable<ReturnType<typeof status>>) =>
    current.kind === "failed"
      ? `${t.notResponding({ apps: current.apps.join(", "), count: current.count })} ${t.othersCurrent}`
      : t.truncated;
  const viewIcon = { day: "calendar-event", week: "calendar-week", month: "calendar-month", list: "list" } as const;

  return (
    <Workspace
      sidebar={<SpacesNav nav={nav} />}
      head={
        <Bar
          start={
            <Tabs
              label={t.view}
              items={(["day", "week", "month", "list"] as const).map((id) => ({
                label: { day: t.day, week: t.week, month: t.month, list: t.list }[id],
                icon: viewIcon[id],
                href: viewHref(id),
                current: view() === id,
              }))}
            />
          }
          end={
            <>
              <Show when={!catalogFailed() && sources().some((source) => source.calendars.length > 0)}>
                <Menu icon="calendar" items={chooserMenu()}>
                  {t.calendarsChip({ count: selection().length })}
                </Menu>
              </Show>
            </>
          }
        />
      }
    >
      <Pane label={t.calendar} status={<StatusRow lead={statement()} loading={loading() || retrying()} facts={statusFacts()} />}>
        <Show
          when={!catalogFailed()}
          fallback={
            <Show when={!retrying()} fallback={<Loading />}>
              <Failed text={`${t.catalogFailed}.`} onRetry={() => void retryCatalog()} />
            </Show>
          }
        >
          {/* Apps that did not answer are named above every state, also above an empty choice, with their retry. */}
          <Show when={readProblem()}>
            {(current) => (
              <Notice
                tone={current().kind === "failed" ? "bad" : "warn"}
                actions={[{ label: t.retry, icon: "refresh", busy: retrying(), onClick: () => void retry() }]}
              >
                {problem(current())}
              </Notice>
            )}
          </Show>
          {/* No calendar at all, or none chosen: nothing could stand in the days, so the picture takes their place. */}
          <Switch>
            <Match when={empty() === "sources"}>
              <Empty fill illustration={<Illustration name="calendar" />} text={`${t.noSources}.`} />
            </Match>
            <Match when={empty() === "selection"}>
              <Empty
                fill
                illustration={<Illustration name="preview" />}
                text={`${t.noCalendarChosen}.`}
                inlineAction={defaults().length > 0 ? { label: t.restoreDefault, onClick: () => choose(defaults()) } : undefined}
              />
            </Match>
          </Switch>
          <Show when={empty() !== "sources" && empty() !== "selection"}>
            {/* The calendar draws, scrolls and pages its days itself; its list view is the agenda of the next days. */}
            <Canvas label={t.calendar} height="fill">
              {/* the calendar takes the drawing's whole height: its days scroll inside it */}
              <div class="flex h-full min-h-0 flex-col">
                <Calendar
                  class="flex-1"
                  view={view() === "list" ? "list" : view()}
                  views={["day", "week", "month"]}
                  customViews={[{ value: "list", label: t.list, days: CALENDAR_LIST_DAYS }]}
                  viewSwitcher={false}
                  date={date()}
                  events={view() === "list" ? [] : events()}
                  startHour={8}
                  endHour={20}
                  dayHours={CALENDAR_DAY_HOURS}
                  range={view() === "list" ? undefined : range()}
                  omittedByDay={omitted()}
                  loadDay={props.omittedByDay ? loadDay : undefined}
                  onLoadEarlier={() => loadBlock("earlier")}
                  onLoadLater={() => loadBlock("later")}
                  onVisibleDateChange={(first, last, focus) => {
                    setVisible({ first: dates.formatDateKey(first, props.dateConfig), last: dates.formatDateKey(last, props.dateConfig) });
                    const key = dates.formatDateKey(focus, props.dateConfig);
                    if (key === date()) return;
                    setDate(key);
                    if (window.location.pathname === CLOUD_CALENDAR_PATH) replaceUrl(cloudCalendarHref(route()));
                  }}
                  withWeekNumbers
                  onCommandsChange={setCommands}
                  dateConfig={props.dateConfig}
                  getViewHref={(next) => viewHref(asView(next))}
                  getDateHref={dateHref}
                  renderEvent={renderEvent}
                  selectedEventId={detail() ?? undefined}
                  onEventActivate={(event) => {
                    const item = itemsByKey().get(event.id);
                    if (item) openDetail(item);
                  }}
                >
                  <Show when={view() === "list"}>
                    <Show
                      when={empty() !== "events"}
                      fallback={
                        <div class="spaces-calendar-free">
                          <Empty illustration={<Illustration name="calendar" />} text={`${t.noEventsList}.`} inlineAction={toToday()} />
                        </div>
                      }
                    >
                      <AgendaList
                        date={date()}
                        items={shownItems()}
                        lookup={lookup()}
                        today={todayKey()}
                        loading={loading()}
                        selectedKey={detail() ?? undefined}
                        dateConfig={props.dateConfig}
                        onOpen={(item) => openDetail(item)}
                      />
                    </Show>
                  </Show>
                </Calendar>
              </div>
            </Canvas>
          </Show>
        </Show>
      </Pane>
      <Show when={detailItem()}>
        {(item) => {
          const found = () => lookup().get(calendarKey(item().appId, item().calendarId));
          return (
            <EventDetail
              item={item()}
              source={found()?.source}
              calendar={found()?.calendar}
              dateConfig={props.dateConfig}
              onClose={() => setDetail(null)}
            />
          );
        }}
      </Show>
    </Workspace>
  );
}
