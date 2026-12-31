import { listenPopState, navigate, trackNavigation } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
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
  TimeCalendar,
  type TimeCalendarLoad,
  type TimeCalendarPlace,
  type TimeCalendarPlaceChange,
  type TimeCalendarRange,
  type TimeCalendarStep,
  Workspace,
} from "@k2b/ui/v2";
import { batch, createMemo, createSignal, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import SpacesNav, { useSpacesNav } from "../_components/spaces-nav";
import { createCalendarCommands } from "../[id]/_components/calendar/commands";
import { rememberCalendarHourHeight } from "../[id]/_components/settings/SpaceSettingsStore";
import type { SpacesSidebarData } from "../[id]/_components/sidebar/spaces-navigation";
import {
  addDaysToKey,
  clippedDays,
  daysOfRange,
  heldDays,
  joinedDays,
  missingDays,
  refreshedDays,
} from "../[id]/_components/workspace/calendar-days";
import { fetchCalendarEvents, fetchCalendarSources } from "./calendar-client";
import {
  CALENDAR_REFRESH_MS,
  type CalendarGap,
  type CalendarRange,
  type CalendarSourceRead,
  type CalendarSourceView,
  CLOUD_CALENDAR_PATH,
  CLOUD_CALENDAR_VIEWS,
  type CloudCalendarRoute,
  calendarKey,
  calendarLookup,
  calendarStatus,
  cloudCalendarHref,
  defaultSelection,
  gapsAfter,
  hasDetail,
  instantsOf,
  itemInRange,
  itemKey,
  itemRange,
  mergeItems,
  nextTodayItem,
  normalizeSelection,
  parseCloudCalendarRoute,
  placeOf,
  readsFor,
  requestBatches,
  requestRanges,
  routeAt,
  SEVERITY,
  type ShownCalendarItem,
  type SourcedCalendarItem,
  splitCalendarKey,
  toCalendarEvent,
  worstIn,
} from "./calendar-model";
import { type CalendarSnapshotItem, restoreItem } from "./calendar-snapshot";
import EventDetail from "./EventDetail";
import { omittedRange, remainingOmitted } from "./first-picture";
import { useCalendarViewMessages } from "./messages";

export type CloudCalendarProps = {
  sidebar: SpacesSidebarData;
  route: CloudCalendarRoute;
  /** How tall this device draws an hour. */
  hourHeight?: number;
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

/** The steps the calendar offers. A year would take nine requests for each batch of calendars, so there is none. */
const STEPS: readonly TimeCalendarStep[] = CLOUD_CALENDAR_VIEWS;
/** Days this far from the ones just read stay in memory, in each direction. */
const HELD_DAYS = 366;

/** Every calendar a person can see in Cloud, in one view: all their Spaces and the calendars other apps offer. */
export default function CloudCalendar(props: CloudCalendarProps) {
  const t = useCalendarViewMessages();
  const [now, setNow] = createSignal(props.now);
  const [sources, setSources] = createSignal(props.sources ?? []);
  const [catalogFailed, setCatalogFailed] = createSignal(props.sources === null);
  const [selection, setSelection] = createSignal<string[]>(props.route.selection ?? defaultSelection(props.sources ?? []));
  const chosen = createMemo(() => new Set(selection()));
  const [visible, setVisible] = createSignal<TimeCalendarRange>(daysOfRange(props.range, props.dateConfig));
  const [items, setItems] = createSignal<ShownCalendarItem[]>(props.snapshot.map(restoreItem));
  /** The days that at least one chosen calendar gave, and those on their way. */
  const [loaded, setLoaded] = createSignal<readonly TimeCalendarRange[]>([daysOfRange(props.range, props.dateConfig)]);
  const [asked, setAsked] = createSignal<readonly TimeCalendarRange[]>([]);
  /** How the server read each chosen calendar, by calendar key; it reports that per app. */
  const firstReads = new Map(
    selection().flatMap((key) => {
      const read = props.reads.find((entry) => entry.appId === splitCalendarKey(key)?.appId);
      return read ? [[key, read] as const] : [];
    }),
  );
  /**
   * What is missing, by calendar and time. It alone decides about the warning above the calendar and about "Not loaded" in
   * its head, so an answer for those days ends both, whoever asked for them.
   */
  const [gaps, setGaps] = createSignal<readonly CalendarGap[]>(gapsAfter([], props.range, firstReads));
  /** Calendars that have answered at all. */
  const [answered, setAnswered] = createSignal<ReadonlySet<string>>(new Set(firstReads.keys()));
  /** Calendars that a choice or a retry waits for, one list for each. */
  const [waiting, setWaiting] = createSignal<readonly (readonly string[])[]>([]);
  /** Days that no calendar gave. */
  const failedDays = createMemo(() => {
    const known = joinedDays([...loaded(), ...asked()]);
    return joinedDays(
      gaps().flatMap((gap) => (gap.read.state === "failed" && chosen().has(gap.key) ? [daysOfRange(gap, props.dateConfig)] : [])),
    ).flatMap((days) => missingDays(days, known));
  });
  const load = createMemo((): readonly TimeCalendarLoad[] => [
    ...loaded().map((days): TimeCalendarLoad => ({ ...days, state: "loaded" })),
    ...asked().map((days): TimeCalendarLoad => ({ ...days, state: "loading" })),
    ...failedDays().map((days): TimeCalendarLoad => ({ ...days, state: "failed" })),
  ]);
  /** How each chosen calendar answered for the days in view, by calendar key. */
  const reads = createMemo((): ReadonlyMap<string, CalendarSourceRead> => {
    const worst = worstIn(gaps(), instantsOf(visible(), props.dateConfig));
    const waits = new Set(waiting().flat());
    return new Map(
      selection().flatMap((key) => {
        const appId = splitCalendarKey(key)?.appId ?? "";
        if (waits.has(key)) return [[key, { appId, state: "pending", error: null }] as const];
        const read = worst.get(key) ?? (answered().has(key) ? { appId, state: "ok" as const, error: null } : undefined);
        return read ? [[key, read] as const] : [];
      }),
    );
  });
  /**
   * What the month's first picture left out on its crowded days, counted in their "+N" until the browser read those days
   * again (#6092). Only calendars the server read were planned; a source it had no time for never counted. A calendar
   * deselected before that read keeps its left-out entries in the count until the read is through.
   */
  const [omitted, setOmitted] = createSignal(props.omittedByDay);
  const planned = new Set(selection().filter((key) => ["ok", "truncated"].includes(firstReads.get(key)?.state ?? "")));
  /** Whether the person chose calendars; without a choice the page follows what the sources suggest. */
  const [explicit, setExplicit] = createSignal(props.route.selection !== null);
  const [place, setPlace] = createSignal<TimeCalendarPlace>(placeOf(props.route, props.hourHeight));
  /** Only a place with a new, higher number moves the calendar. One it told itself has none. */
  let go = 0;
  const lookup = createMemo(() => calendarLookup(sources()));
  const shownItems = createMemo(() => items().filter((item) => chosen().has(calendarKey(item.appId, item.calendarId))));
  const events = createMemo(() => shownItems().map((item) => toCalendarEvent(item, lookup(), t)));
  const itemsByKey = createMemo(() => new Map(shownItems().map((item) => [itemKey(item), item])));
  const status = createMemo(() => calendarStatus(selection(), sources(), reads()));
  const route = () => routeAt(place(), normalizeSelection(selection(), sources()));

  // ---------------------------------------------------------------- reading
  const controller = new AbortController();
  onCleanup(() => controller.abort());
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
  /** Lets go of the days outside of `days`, also of what is missing there: they are read again once someone looks at them. */
  const keep = (days: TimeCalendarRange) => {
    const { from, to } = instantsOf(days, props.dateConfig);
    batch(() => {
      setLoaded((current) => clippedDays(current, days));
      setGaps((current) =>
        current
          .map((gap) => ({ ...gap, from: gap.from > from ? gap.from : from, to: gap.to < to ? gap.to : to }))
          .filter((gap) => gap.from < gap.to),
      );
    });
  };
  /**
   * Reads calendars for the given days in requests the route accepts. A source that answers replaces what it showed
   * there; one that fails keeps what it showed, and the days count as missing. Returns how each calendar answered.
   */
  const runRead = async (
    ranges: readonly CalendarRange[],
    wanted: readonly string[],
    signal: AbortSignal = controller.signal,
  ): Promise<ReadonlyMap<string, CalendarSourceRead>> => {
    // Only calendars a source still offers; a stale key in the URL asks nobody.
    const keys = known(wanted);
    if (keys.length === 0 || ranges.length === 0) return new Map();
    const appOf = (key: string) => splitCalendarKey(key)?.appId ?? "";
    const outcome = new Map<string, CalendarSourceRead>(keys.map((key) => [key, { appId: appOf(key), state: "ok", error: null }]));
    const answer = (range: CalendarRange, group: readonly string[], readOf: (key: string) => CalendarSourceRead) => {
      const answers = new Map(group.map((key) => [key, readOf(key)]));
      for (const [key, read] of answers) if (SEVERITY[read.state] > SEVERITY[outcome.get(key)?.state ?? "ok"]) outcome.set(key, read);
      setGaps((current) => gapsAfter(current, range, answers));
      setAnswered((current) => new Set([...current, ...group]));
    };
    for (const part of ranges.flatMap((range) => requestRanges(range, props.dateConfig)))
      for (const group of requestBatches(keys)) {
        try {
          const { items: incoming, sources: said } = await fetchCalendarEvents(part, group, signal);
          if (signal.aborted) return new Map();
          const byApp = new Map(said.map((source) => [source.appId, source]));
          const covered = new Set(group.filter((key) => ["ok", "truncated"].includes(byApp.get(appOf(key))?.state ?? "")));
          batch(() => {
            merge(incoming, { range: part, calendars: covered });
            answer(part, group, (key) => {
              const read = byApp.get(appOf(key)) ?? { appId: appOf(key), state: "failed", error: null };
              // One still pending after the browser's own budget has failed for now; the person can try again.
              return read.state === "pending" ? { ...read, state: "failed", error: { code: "TIMEOUT", retryable: true } } : read;
            });
          });
        } catch {
          if (signal.aborted) return new Map();
          batch(() =>
            answer(part, group, (key) => ({ appId: appOf(key), state: "failed", error: { code: "UNAVAILABLE", retryable: true } })),
          );
        }
      }
    return outcome;
  };
  /**
   * Reads calendars again for the days around the picture, and every chosen one for the days there that none gave. `mark`
   * shows the calendars as loading until then, for a choice or a retry the person waits for.
   */
  const readAll = async (keys: () => string[], mark: boolean): Promise<void> => {
    const marked = mark ? known(keys()) : [];
    if (mark) setWaiting((current) => [...current, marked]);
    try {
      await enqueue(async () => {
        keep(refreshedDays(visible()));
        await runRead(
          loaded().map((days) => instantsOf(days, props.dateConfig)),
          keys(),
        );
      });
      await Promise.all(failedDays().map((days) => need(days, controller.signal)));
    } finally {
      setWaiting((current) => current.filter((entry) => entry !== marked));
    }
  };
  /**
   * Reads the days the month's first picture cut once more, for the chosen calendars it was cut from (#6092).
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
      const outcome = await runRead([days], keys);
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
    const range = instantsOf({ from: key, to: addDaysToKey(key, 1) }, props.dateConfig);
    return shownItems()
      .filter((item) => itemInRange(item, range, props.dateConfig))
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
    if (retrying()) return;
    setRetrying(true);
    try {
      // A source that could not list its calendars is asked again for them first.
      if (sources().some((source) => source.state === "failed")) {
        try {
          adoptSources(await fetchCalendarSources(controller.signal));
        } catch {
          // It stays named in the warning. The days of the others are read all the same.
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
  /** Reads days the calendar asks for, those in view first. A source that fails is named above the calendar. */
  const need = async (range: TimeCalendarRange, signal: AbortSignal): Promise<void> => {
    const until = AbortSignal.any([signal, controller.signal]);
    // The calendar asks before this page has mounted. The days in view that the first picture cut come first.
    void complete();
    const parts = readsFor(range, visible(), loaded());
    setAsked((current) => [...current, ...parts]);
    const settle = (part: TimeCalendarRange) => setAsked((current) => current.filter((entry) => entry !== part));
    until.addEventListener("abort", () => batch(() => parts.forEach((part) => settle(part))), { once: true });
    for (const part of parts)
      await enqueue(async () => {
        if (until.aborted) return;
        const outcome = await runRead([instantsOf(part, props.dateConfig)], selection(), until);
        if (until.aborted) return;
        const failed = outcome.size > 0 && [...outcome.values()].every((entry) => entry.state === "failed");
        batch(() => {
          settle(part);
          if (failed) return;
          const held = heldDays(part, visible(), HELD_DAYS);
          setLoaded((current) => joinedDays([...current, part]));
          keep(held);
          const near = instantsOf(held, props.dateConfig);
          setItems((current) =>
            current.every((item) => itemInRange(item, near, props.dateConfig))
              ? current
              : current.filter((item) => itemInRange(item, near, props.dateConfig)),
          );
        });
      });
  };
  /** What the calendar asks for. "Retry" in its head asks for days that failed, and does what the warning's own does. */
  const ask = (range: TimeCalendarRange, signal: AbortSignal) => {
    if (failedDays().some(({ from, to }) => from < range.to && to > range.from)) void retry();
    else void need(range, signal);
  };
  onMount(() => {
    // Back and Forward move the calendar, and choose the calendars that address names.
    onCleanup(
      listenPopState(({ url }) => {
        if (url.pathname !== CLOUD_CALENDAR_PATH) return;
        const next = parseCloudCalendarRoute(url, props.dateConfig);
        const chosenThen = next.selection ?? defaultSelection(sources());
        const added = chosenThen.filter((key) => !chosen().has(key));
        batch(() => {
          setPlace({ ...placeOf(next, place().hourHeight), go: ++go });
          setExplicit(next.selection !== null);
          setSelection(chosenThen);
        });
        if (added.length > 0) void readAll(() => added, true);
      }),
    );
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

  // ---------------------------------------------------------------- the address
  const showAddress = (replace: boolean) => navigate(cloudCalendarHref(route()), { replace, scroll: "manual", viewTransition: false });
  const moved = (next: TimeCalendarPlace, { history }: TimeCalendarPlaceChange) => {
    if (next.hourHeight !== undefined && next.hourHeight !== place().hourHeight) rememberCalendarHourHeight(next.hourHeight);
    setPlace(next);
    if (window.location.pathname === CLOUD_CALENDAR_PATH) showAddress(history === "replace");
  };

  // ---------------------------------------------------------------- choosing calendars
  // Only an explicit addition waits on navigation. Scrolling, server catch-up and periodic refreshes are local.
  const [choosing, setChoosing] = createSignal<string[]>([]);
  trackNavigation(() => choosing().some((key) => chosen().has(key)));
  const choose = (next: string[]) => {
    const added = next.filter((key) => !chosen().has(key) && !choosing().includes(key));
    setExplicit(true);
    setSelection(next);
    showAddress(true);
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
    void enqueue(() => runRead([itemRange(item, props.dateConfig)], [calendarKey(item.appId, item.calendarId)])).then(() =>
      setDetailRead(key),
    );
  };
  /** The dialog opens once the entry is whole, so it never grows under the reader; the entry is selected meanwhile. */
  const detailItem = () => {
    const open = detail();
    const item = open ? itemsByKey().get(open) : undefined;
    return item && (hasDetail(item) || detailRead() === open) ? item : undefined;
  };

  // ---------------------------------------------------------------- what is in view
  const todayKey = () => (now() === props.now ? props.today : dates.formatDateKey(now(), props.dateConfig));
  const isLoaded = (days: TimeCalendarRange) => loaded().some(({ from, to }) => from <= days.from && to >= days.to);
  /** Whether the days in view are known to be free. */
  const free = () => {
    if (!isLoaded(visible())) return false;
    const range = instantsOf(visible(), props.dateConfig);
    return !shownItems().some((item) => itemInRange(item, range, props.dateConfig));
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
      today < visible().from ||
      today >= visible().to ||
      !isLoaded({ from: today, to: addDaysToKey(today, 1) }) ||
      !selection().length ||
      catalogFailed() ||
      (omitted()?.[today] &&
        (selection() !== initialSelection || today !== props.today || !pinnedNext || pinnedNext !== nextToday()?.start)) ||
      !selection().every((key) => reads().get(key)?.state === "ok") ||
      status()?.kind === "failed"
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
    if (loading() || status()?.kind === "failed" || status()?.kind === "truncated" || !free()) return null;
    return "events";
  };
  /**
   * Free days keep their place, which goes on in every direction. Their sentence stands in the row above them, which is
   * always there, so the days never move. The list says by itself that nothing is ahead.
   */
  const statement = () => {
    const { step } = place();
    if (step === "list" || empty() !== "events") return lead();
    if (step === "day") return t.noEventsDay;
    if (step === "week") return t.noEventsWeek;
    // A month rolled on is no month: only the days in view were counted.
    return step === "month" && !place().from ? t.noEventsMonth : t.noEventsDays;
  };

  // ---------------------------------------------------------------- navigation
  const nav = useSpacesNav({ ...props.sidebar, current: { kind: "calendar" }, canCreate: props.canCreateSpace });

  const setCommands = createCalendarCommands();

  // ---------------------------------------------------------------- rendering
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

  return (
    <Workspace
      sidebar={<SpacesNav nav={nav} />}
      head={
        <Bar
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
            <Canvas label={t.calendar} height="fill">
              <TimeCalendar
                label={t.calendar}
                events={events()}
                steps={STEPS}
                timeZone={props.dateConfig?.timeZone ?? "UTC"}
                weekStart={props.dateConfig?.firstDayOfWeek ?? props.dateConfig?.weekStartsOn}
                now={props.now}
                place={place()}
                onPlaceChange={moved}
                onVisibleChange={setVisible}
                load={load()}
                onNeed={ask}
                omitted={omitted()}
                loadDay={loadDay}
                open={detail() ?? undefined}
                onOpen={(event) => {
                  const item = itemsByKey().get(event.id);
                  if (item) openDetail(item);
                }}
                onCommandsChange={setCommands}
              />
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
