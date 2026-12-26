import type { DateContext } from "@k2b/stdlib";
import { dates as calendar } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Canvas, Notice, Pane, pageAccent, usePhone, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, untrack } from "solid-js";
import type { CalendarItem, SpaceColumn, SpaceItemTemplate, SpaceTag } from "@/contracts";
import { subscribeToDetailSelection } from "../../../lib/detail";
import { createRetryToasts } from "../../../lib/feedback";
import { useSpaceMessages } from "../../messages";
import Calendar, { countOfRoute, startsBusy } from "../calendar/Calendar.port";
import CalendarToolbar from "../calendar/CalendarToolbar.port";
import {
  type CalendarFilter,
  defaultCalendarFilter,
  drawnCalendarView,
  narrowsCalendar,
  parseCalendarRoute,
  parseCalendarView,
  sameCalendarEntries,
} from "../calendar/filter";
import { buildCalendarHref, calendarCheckable } from "../calendar/links";
import PhoneAgenda from "../calendar/PhoneAgenda.port";
import {
  type BlockLoadingCalendarView,
  type CalendarRange,
  calendarBlock,
  calendarBlockDays,
  calendarWindow,
  holdCalendarDays,
  isBlockLoadingCalendarView,
  mergeCalendarItems,
  touchesCalendarRange,
} from "../calendar/range";
import { taskTrayFilters, taskTrayListHref } from "../calendar/tray";
import type { CalendarProps, CalendarView } from "../calendar/types";
import { readSpaceSettings, writeSpaceSettings } from "../settings/SpaceSettingsStore";
import type { CreateMenuChoice } from "../shared/create-menu";
import type { SpaceSign } from "../shared/item-form/types";
import { calendarViewSource, useSpacesCalendarQuery } from "./calendar-query";
import { loadSpacesViewSnapshot } from "./view-query";
import { requestSpacesDetailNavigation } from "./workspace-events";
import type { CalendarFirstPicture, CalendarOverdue, CalendarTray } from "./workspace-types";

type CalendarState = {
  view: CalendarView;
  date: string;
  filter: CalendarFilter;
  range: CalendarRange;
  items: CalendarItem[];
  /** The page's first HTML carried only the days the view shows (#4487). */
  firstPicture?: CalendarFirstPicture;
  tray: CalendarTray | null;
  overdue?: CalendarOverdue | null;
};

/**
 * The days a view that loads in blocks holds: the first window of its snapshot plus every block loaded since while the reader
 * scrolled. The tray and the overdue line come with each snapshot, so a refresh or another filter renews them; the weeks
 * loaded while scrolling leave them as they are.
 */
type StreamState = CalendarRange & {
  source: string;
  view: BlockLoadingCalendarView;
  anchor: string;
  filter: CalendarFilter;
  items: CalendarItem[];
};

type Props = {
  space: SpaceSign;
  baseUrl: string;
  /** The Space's colour: today, the now line and the chosen day carry it (approved mockup v7). */
  columns: SpaceColumn[];
  tags: SpaceTag[];
  templates?: SpaceItemTemplate[];
  initialState: CalendarState;
  selectedItemId: string;
  dateConfig?: DateContext;
  canWrite: boolean;
  currentUserId: string;
  /** Hands the page the calendar's create, which knows the selected days, for the head's create menu. */
  onCreateReady?: (choose: (choice: CreateMenuChoice) => void) => void;
  controller?: CalendarProps["controller"];
};

export default function SpacesCalendarRoute(props: Props) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const retryToast = createRetryToasts(useToast());
  const [selectedItemId, setSelectedItemId] = createSignal(props.selectedItemId);
  const streamOf = (source: string, snapshot: CalendarState): StreamState | null =>
    isBlockLoadingCalendarView(snapshot.view)
      ? { source, view: snapshot.view, anchor: snapshot.date, filter: snapshot.filter, ...snapshot.range, items: snapshot.items }
      : null;
  const [stream, setStream] = createSignal(streamOf(calendarViewSource(props.baseUrl), props.initialState));
  /**
   * The first HTML carries only the days the view shows, and of a crowded month day only what it draws (#4487). Right after
   * the browser took over, it loads the whole window the view scrolls through; until then a cut day counts what it left
   * out, and its "+N" waits for that load. Every snapshot loaded later is whole.
   */
  let firstPicture = Boolean(props.initialState.firstPicture && stream());
  const [omittedByDay, setOmittedByDay] = createSignal(props.initialState.firstPicture?.omittedByDay);
  const firstPictureDone = () => {
    firstPicture = false;
    setOmittedByDay(undefined);
  };
  const [loadingBlocks, setLoadingBlocks] = createSignal(0);
  /** Counts the snapshots that started to load: a week loaded meanwhile may predate a change they bring. */
  let snapshotsStarted = 0;
  const navigation = useSpacesCalendarQuery({
    spaceId: props.space.id,
    initialSource: props.baseUrl,
    initialSnapshot: (({ firstPicture: _, ...snapshot }) => ({ kind: "calendar" as const, ...snapshot }))(props.initialState),
    dateConfig: props.dateConfig,
    retryToast,
    // A refresh or another filter from any loaded day covers every day the view already shows.
    rangeFor: (source) => {
      snapshotsStarted += 1;
      const current = stream();
      if (!current) return undefined;
      const route = parseCalendarRoute(new URL(source, "http://spaces.local"), props.dateConfig);
      const date = Date.parse(route.date);
      return route.view === current.view && Date.parse(current.from) <= date && date < Date.parse(current.to)
        ? { from: current.from, to: current.to }
        : undefined;
    },
  });
  const state = navigation.current;
  const drawnView = () => drawnCalendarView(state().view);
  // The Space opens its calendar in the view it was left in (#1177): the view of the days on screen, once they loaded,
  // so a switch that failed leaves the remembered view as it was. A month that only stands in for a step this calendar
  // does not draw is not a choice: what is remembered stays until the person picks another view.
  let standsIn = false;
  createEffect(
    on(
      () => navigation.loaded()?.snapshot.view,
      (view) => {
        if (!view) return;
        const named = new URL(window.location.href).searchParams.get("cv");
        const asked = named === null ? readSpaceSettings(props.space.id).calendarView : parseCalendarView(named);
        standsIn = view === "month" && (standsIn || (asked !== undefined && drawnCalendarView(asked) !== asked));
        if (!standsIn) writeSpaceSettings(props.space.id, { calendarView: view });
      },
    ),
  );
  const readFailed = createMemo<boolean>((failed) => Boolean(navigation.error()) || (navigation.pending() && failed), false);

  // A refresh of the same days merges into the loaded ones; another view, filter, or date replaces them.
  createEffect(
    on(
      navigation.loaded,
      (loaded) => {
        const incoming = loaded ? streamOf(loaded.source, loaded.snapshot) : null;
        const current = untrack(stream);
        // A snapshot covers every day the view held, or replaces them: the first picture's days are whole again.
        if (loaded) firstPictureDone();
        setStream(
          incoming && current && current.source === incoming.source && current.anchor === incoming.anchor
            ? { ...current, ...mergeCalendarItems(current, incoming, props.dateConfig) }
            : incoming,
        );
      },
      { defer: true },
    ),
  );

  /** Weeks wait for a snapshot that is loading: it decides the days it covers, and the weeks add to them. */
  let waiting: Array<() => void> = [];
  createEffect(() => {
    if (navigation.pending()) return;
    const resume = waiting;
    waiting = [];
    for (const next of resume) next();
  });
  const settled = () => (untrack(navigation.pending) ? new Promise<void>((resume) => waiting.push(resume)) : Promise.resolve());

  const loads = new Set<AbortController>();
  onCleanup(() => {
    for (const load of loads) load.abort();
  });
  /**
   * The stream still shows the same days: the same view, and its date lies in the days loaded before, which `rangeFor`
   * keeps for it.
   */
  const sameDays = (previous: StreamState, next: StreamState) => {
    const anchor = Date.parse(next.anchor);
    return (
      next.view === previous.view &&
      (next.anchor === previous.anchor || (Date.parse(previous.from) <= anchor && anchor < Date.parse(previous.to)))
    );
  };
  /**
   * The source a block loads from names the view it fills: a link without a view or an old timeline link opens the
   * month, and the server loads the days a block asks for only for a view that scrolls.
   */
  const blockSource = (current: StreamState) => {
    const url = new URL(current.source, "http://spaces.local");
    url.searchParams.set("cv", current.view);
    return `${url.pathname}${url.search}`;
  };
  /**
   * Loads the week before or after the loaded days. A snapshot that started meanwhile, such as a refresh after a change
   * or another filter, may bring something the week predates; such a week never joins. It loads again once that
   * snapshot is in, against the days it brings, so the reader still gets the week they scrolled to. Another anchor
   * inside the same view's loaded days keeps the load; an anchor outside them or another view ends it.
   */
  const loadBlock = async (edge: "earlier" | "later"): Promise<void> => {
    let previous = stream();
    const load = new AbortController();
    loads.add(load);
    setLoadingBlocks((count) => count + 1);
    try {
      for (;;) {
        await settled();
        const current = stream();
        // Another view or a date outside the loaded days asks for its own weeks.
        if (load.signal.aborted || !previous || !current || !sameDays(previous, current)) return;
        previous = current;
        const days = calendarBlockDays(current.view);
        const block = calendarBlock(current, edge, days, props.dateConfig);
        const started = snapshotsStarted;
        // The tray stays with the snapshot of the days, so a week loads without it.
        const snapshot = await loadSpacesViewSnapshot(blockSource(current), load.signal, locale(), { ...block, includeTray: "false" });
        const latest = stream();
        if (snapshot.kind !== "calendar" || !latest || !sameDays(previous, latest)) return;
        previous = latest;
        const moved = edge === "earlier" ? latest.from !== block.to : latest.to !== block.from;
        if (snapshotsStarted !== started || latest.source !== current.source || moved) continue;
        // Past the widest range a refresh may ask for, the far edge lets go of as many days as the block brings.
        const merged = mergeCalendarItems(latest, { ...block, items: snapshot.items }, props.dateConfig);
        setStream({ ...latest, ...holdCalendarDays(merged, edge, days, props.dateConfig) });
        return;
      }
    } catch {
      if (!load.signal.aborted) retryToast(t.calendarDaysLoadFailed, () => loadBlock(edge));
    } finally {
      loads.delete(load);
      setLoadingBlocks((count) => count - 1);
    }
  };

  /**
   * Loads the whole window behind the first picture, once; a snapshot that started meanwhile ends it, as it brings the
   * same days whole. A failed load may run again.
   */
  let completion: Promise<void> | undefined;
  const completeFirstPicture = (): Promise<void> => {
    completion ??= (async () => {
      const load = new AbortController();
      loads.add(load);
      try {
        for (;;) {
          await settled();
          const current = stream();
          if (load.signal.aborted || !firstPicture || !current) return;
          const started = snapshotsStarted;
          const range = { from: current.from, to: current.to };
          const snapshot = await loadSpacesViewSnapshot(blockSource(current), load.signal, locale(), { ...range, includeTray: "false" });
          const latest = stream();
          if (snapshot.kind !== "calendar" || !firstPicture || !latest) return;
          if (snapshotsStarted !== started || latest.source !== current.source || latest.anchor !== current.anchor) continue;
          setStream({ ...latest, ...mergeCalendarItems(latest, { ...range, items: snapshot.items }, props.dateConfig) });
          firstPictureDone();
          return;
        }
      } catch (error) {
        completion = undefined;
        if (!load.signal.aborted) throw error;
      } finally {
        loads.delete(load);
      }
    })();
    return completion;
  };
  const completeOrRetry = (): Promise<void> => completeFirstPicture().catch(() => retryToast(t.calendarDaysLoadFailed, completeOrRetry));
  /** A cut day's whole list for its "+N": the day's entries once the window is in. */
  const loadDay = async (day: string): Promise<CalendarItem[]> => {
    await completeFirstPicture();
    const start = calendar.parseCalendarDate(day, props.dateConfig);
    const range = { from: start.toISOString(), to: calendar.addDays(start, 1, props.dateConfig).toISOString() };
    return (stream()?.items ?? []).filter((item) => touchesCalendarRange(item, range, props.dateConfig));
  };

  /**
   * A preview inside the loaded days keeps their range and items while its own load; another view or date opens at the
   * days of its own first window. `filter` is the one the entries were read with; without `held` days none is read yet
   * while the view loads.
   */
  const shown = () => {
    const current = stream();
    const snapshot = state();
    if (current && current.view === snapshot.view && current.anchor === snapshot.date) {
      return { range: { from: current.from, to: current.to }, items: current.items, filter: current.filter, held: true };
    }
    const date = Date.parse(snapshot.date);
    if (current && current.view === snapshot.view && Date.parse(current.from) <= date && date < Date.parse(current.to))
      return { range: { from: current.from, to: current.to }, items: current.items, filter: current.filter, held: true };
    // A view that scrolls opens at the days its own snapshot will cover, not at those of the view it replaces, so the
    // month sets its first week on top at once and stays there when the items arrive.
    return {
      range: isBlockLoadingCalendarView(snapshot.view)
        ? calendarWindow(snapshot.view, new Date(snapshot.date), props.dateConfig)
        : snapshot.range,
      items: snapshot.items,
      filter: snapshot.filter,
      held: false,
    };
  };
  /** The entries of the view, day and filter the reader asked for are still on their way. */
  const unread = () => navigation.pending() && (!shown().held || !sameCalendarEntries(shown().filter, state().filter));

  // The task pane and sidebar can leave the calendar narrow on an otherwise wide window.
  const phone = usePhone();
  let pane!: HTMLDivElement;
  const [width, setWidth] = createSignal<number>();
  const compact = createMemo(() => {
    const available = width();
    return available !== undefined && (phone() || available < 780);
  });
  onMount(() => {
    setWidth(pane.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(pane);
    onCleanup(() => observer.disconnect());
    const unsubscribe = subscribeToDetailSelection(({ selectionId }) => setSelectedItemId(selectionId ?? ""));
    onCleanup(unsubscribe);
    if (firstPicture) void completeOrRetry();
  });

  const [controls, setControls] = createSignal<Parameters<NonNullable<CalendarProps["onControls"]>>[0]>();
  // The first picture counts what the calendar counts before it lays out its days, on the server as in the browser;
  // then the calendar reports the days in view.
  const opened = {
    items: shown().items,
    columns: props.columns,
    baseUrl: props.baseUrl,
    view: drawnView(),
    date: new Date(state().date),
    filter: state().filter,
    dateConfig: props.dateConfig,
    omittedByDay: omittedByDay(),
  };
  const [inView, setInView] = createSignal({ count: countOfRoute(opened), busyBefore: startsBusy(opened) });
  // The Space's colour on the calendar only: today, the now line and the chosen day; the primary stays the app's blue.
  const accent = createMemo(() => {
    const vars = pageAccent(props.space.color)?.vars;
    if (!vars) return undefined;
    return Object.fromEntries(Object.entries(vars).filter(([name]) => !name.startsWith("--k2-primary") && !name.includes("-edge-")));
  });
  const overdueHref = () => {
    const query = taskTrayFilters(state().filter)?.overdue;
    return query ? taskTrayListHref(new URL(props.baseUrl, "http://spaces.local").pathname, query) : undefined;
  };
  const href = (view: CalendarView, date: Date, item?: CalendarItem) =>
    buildCalendarHref(
      props.baseUrl,
      view,
      date,
      state().filter,
      item ? (item.isRecurringInstance ? (item.recurringEventId ?? item.id) : item.id) : undefined,
      item?.recurrenceId ?? undefined,
      props.dateConfig,
    );
  const phoneView = (): "month" | "week" | null => {
    const view = drawnView();
    return view === "month" || view === "week" ? view : null;
  };

  return (
    <Pane label={t.calendar}>
      <Show when={readFailed()}>
        <Notice tone="bad" actions={[{ label: t.retry, icon: "refresh", onClick: () => void navigation.refresh() }]}>
          {t.workspaceRefreshFailed}
        </Notice>
      </Show>
      {/* The calendar draws its days, drags and resizes entries, creates in place and keeps its tray below the day. */}
      <Canvas label={t.calendar} height="fill">
        {/* the calendar takes the drawing's whole height: its days scroll inside it; the look is the port of the approved
            mockup v7 ("6 · Calendar"), in styles/calendar.port.css */}
        <div
          ref={pane}
          class="sp-cal"
          data-port
          data-compact={compact() ? "" : undefined}
          data-view={drawnView()}
          data-k2-accent={accent() ? "" : undefined}
          style={accent()}
        >
          <Calendar
            space={props.space}
            items={shown().items}
            range={shown().range}
            omittedByDay={omittedByDay()}
            loadDay={omittedByDay() ? loadDay : undefined}
            columns={props.columns}
            tags={props.tags}
            templates={props.templates}
            filter={state().filter}
            selectedItemId={selectedItemId()}
            view={drawnView()}
            date={new Date(state().date)}
            baseUrl={props.baseUrl}
            dateConfig={props.dateConfig}
            canWrite={props.canWrite}
            currentUserId={props.currentUserId}
            onNavigateHref={navigation.navigateHref}
            onRouteChange={navigation.open}
            onFollowHref={navigation.follow}
            navigationPending={navigation.pending() || loadingBlocks() > 0}
            onLoadEarlier={stream() ? () => loadBlock("earlier") : undefined}
            onLoadLater={stream() ? () => loadBlock("later") : undefined}
            tray={state().tray}
            onControls={(next) => {
              setControls(next);
              props.onCreateReady?.(next.choose);
            }}
            onShownCount={(count, busyBefore) => setInView({ count, busyBefore })}
            controller={props.controller}
            toolbarContent={(toolbar) => (
              <CalendarToolbar
                compact={compact()}
                weekLabel={toolbar.weekLabel}
                view={drawnView()}
                date={new Date(state().date)}
                filter={state().filter}
                columns={props.columns}
                tags={props.tags}
                dateConfig={props.dateConfig}
                count={inView().count}
                busyBefore={inView().busyBefore}
                overdue={state().overdue}
                overdueHref={overdueHref()}
                controls={controls()}
                dayHref={(view, day) => href(view, day)}
                onOpen={(target) => void navigation.open(target)}
              />
            )}
          />
          <Show when={phoneView()}>
            {(view) => (
              <PhoneAgenda
                view={view()}
                date={new Date(state().date)}
                items={shown().items}
                loading={unread()}
                onClearFilter={
                  narrowsCalendar(shown().filter)
                    ? () => controls()?.setFilter({ ...defaultCalendarFilter, colorBy: state().filter.colorBy })
                    : undefined
                }
                columns={props.columns}
                colorBy={state().filter.colorBy}
                dateConfig={props.dateConfig}
                overdue={state().overdue ?? null}
                overdueHref={overdueHref()}
                dayHref={(day) => href(view(), calendar.parseCalendarDate(day, props.dateConfig))}
                itemHref={(item) => href(view(), new Date(state().date), item)}
                canTick={(item) => props.canWrite && calendarCheckable(item)}
                onTick={props.canWrite ? (item, done) => controls()?.complete(item.id, done) ?? Promise.reject() : undefined}
                onOpen={(target, kind) =>
                  kind === "item" ? requestSpacesDetailNavigation(target, { scroll: "preserve" }) : void navigation.open(target)
                }
              />
            )}
          </Show>
        </div>
      </Canvas>
    </Pane>
  );
}
