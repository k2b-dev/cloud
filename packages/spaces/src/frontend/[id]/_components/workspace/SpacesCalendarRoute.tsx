import type { DateContext } from "@k2b/stdlib";
import { dates as calendar } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Canvas, Failed, FilterBar, Menu, Pane, pageAccent } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import type { CalendarItem, SpaceColumn, SpaceItemTemplate, SpaceTag } from "@/contracts";
import { subscribeToDetailSelection } from "../../../lib/detail";
import { createRetryToasts } from "../../../lib/feedback";
import { useSpaceMessages } from "../../messages";
import Calendar, { countOfRoute } from "../calendar";
import { type CalendarColorBy, type CalendarFilter, parseCalendarRoute } from "../calendar/filter";
import { buildCalendarHref, calendarCheckable } from "../calendar/links";
import PhoneAgenda, { PhoneNav } from "../calendar/PhoneAgenda.port";
import { calendarFilterOf, calendarStateOf, type SpaceCalendarState, spaceCalendarQuery } from "../calendar/query";
import {
  CALENDAR_MAX_DAYS,
  type CalendarRange,
  calendarBlock,
  calendarBlockDays,
  calendarWindow,
  isBlockLoadingCalendarView,
  mergeCalendarItems,
} from "../calendar/range";
import { taskTrayFilters, taskTrayListHref } from "../calendar/tray";
import type { CalendarProps, CalendarView, DayWeather } from "../calendar/types";
import type { CreateMenuChoice } from "../shared/create-menu";
import { calendarViewSource, useSpacesCalendarQuery } from "./calendar-query";
import { loadSpacesViewSnapshot } from "./view-query";
import { requestSpacesDetailNavigation } from "./workspace-events";
import type { CalendarOverdue, CalendarTray } from "./workspace-types";

const DAY_MS = 24 * 60 * 60 * 1000;
const COLOR_CHOICES = ["tag", "status", "priority", "person"] as const;
const CALENDAR_VIEWS = ["day", "week", "month", "year"] as const;

type CalendarState = {
  view: CalendarView;
  date: string;
  filter: CalendarFilter;
  range: CalendarRange;
  items: CalendarItem[];
  weather: Record<string, DayWeather>;
  tray: CalendarTray | null;
  overdue?: CalendarOverdue | null;
};

/**
 * The days a day, week, or month view holds: the first window of its snapshot plus every block loaded since while the reader
 * scrolled. The tray and the weather come with each snapshot, so a refresh or another filter renews them; the weeks
 * loaded while scrolling leave them as they are.
 */
type StreamState = CalendarRange & {
  source: string;
  view: "day" | "week" | "month";
  anchor: string;
  filter: CalendarFilter;
  items: CalendarItem[];
};

type Props = {
  spaceId: string;
  baseUrl: string;
  /** The Space's colour: today, the now line and the chosen day carry it (approved mockup v7). */
  spaceColor: string;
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
};

export default function SpacesCalendarRoute(props: Props) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const retryToast = createRetryToasts();
  const [selectedItemId, setSelectedItemId] = createSignal(props.selectedItemId);
  const streamOf = (source: string, snapshot: CalendarState): StreamState | null =>
    isBlockLoadingCalendarView(snapshot.view)
      ? { source, view: snapshot.view, anchor: snapshot.date, filter: snapshot.filter, ...snapshot.range, items: snapshot.items }
      : null;
  const [stream, setStream] = createSignal(streamOf(calendarViewSource(props.baseUrl), props.initialState));
  const [loadingBlocks, setLoadingBlocks] = createSignal(0);
  /** Counts the snapshots that started to load: a week loaded meanwhile may predate a change they bring. */
  let snapshotsStarted = 0;
  const navigation = useSpacesCalendarQuery({
    spaceId: props.spaceId,
    initialSource: props.baseUrl,
    initialSnapshot: { kind: "calendar", ...props.initialState },
    dateConfig: props.dateConfig,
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

  // A refresh of the same days merges into the loaded ones; another view, filter, or date replaces them.
  createEffect(
    on(
      navigation.loaded,
      (loaded) => {
        const incoming = loaded ? streamOf(loaded.source, loaded.snapshot) : null;
        const current = untrack(stream);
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
        const block = calendarBlock(current, edge, calendarBlockDays(current.view), props.dateConfig);
        if (!block) return;
        const started = snapshotsStarted;
        // The tray stays with the snapshot of the days, so a week loads without it.
        const snapshot = await loadSpacesViewSnapshot(blockSource(current), load.signal, locale(), { ...block, includeTray: "false" });
        const latest = stream();
        if (snapshot.kind !== "calendar" || !latest || !sameDays(previous, latest)) return;
        previous = latest;
        const moved = edge === "earlier" ? latest.from !== block.to : latest.to !== block.from;
        if (snapshotsStarted !== started || latest.source !== current.source || moved) continue;
        const merged = mergeCalendarItems(latest, { ...block, items: snapshot.items }, props.dateConfig);
        // Weeks at both ends load at once; together they must stay within the range a refresh may ask for.
        if (Date.parse(merged.to) - Date.parse(merged.from) > CALENDAR_MAX_DAYS * DAY_MS) return;
        setStream({ ...latest, ...merged });
        return;
      }
    } catch {
      if (!load.signal.aborted) retryToast(t.calendarDaysLoadFailed, t.retry, () => loadBlock(edge));
    } finally {
      loads.delete(load);
      setLoadingBlocks((count) => count - 1);
    }
  };

  /**
   * A preview inside the loaded days keeps their range and items while its own load; another view or date opens at the
   * days of its own first window.
   */
  const shown = () => {
    const current = stream();
    const snapshot = state();
    if (current && current.view === snapshot.view && current.anchor === snapshot.date) {
      return { range: { from: current.from, to: current.to }, items: current.items };
    }
    const date = Date.parse(snapshot.date);
    if (current && current.view === snapshot.view && Date.parse(current.from) <= date && date < Date.parse(current.to))
      return { range: { from: current.from, to: current.to }, items: current.items };
    // A view that scrolls opens at the days its own snapshot will cover, not at those of the view it replaces, so the
    // month sets its first week on top at once and stays there when the items arrive.
    return {
      range: isBlockLoadingCalendarView(snapshot.view)
        ? calendarWindow(snapshot.view, new Date(snapshot.date), props.dateConfig)
        : snapshot.range,
      items: snapshot.items,
    };
  };

  onMount(() => {
    const unsubscribe = subscribeToDetailSelection(({ selectionId }) => setSelectedItemId(selectionId ?? ""));
    onCleanup(unsubscribe);
  });

  const query = createMemo(() => spaceCalendarQuery(locale(), { columns: props.columns, tags: props.tags }));
  const [controls, setControls] = createSignal<Parameters<NonNullable<CalendarProps["onControls"]>>[0]>();
  // The first picture counts what the calendar counts before it lays out its days, on the server as in the browser;
  // then the calendar reports the days in view.
  const [shownCount, setShownCount] = createSignal(
    countOfRoute({
      items: shown().items,
      columns: props.columns,
      baseUrl: props.baseUrl,
      view: state().view,
      date: new Date(state().date),
      filter: state().filter,
      dateConfig: props.dateConfig,
    }),
  );
  const barState = () => calendarStateOf(state().filter, "calendar");
  const base = (): SpaceCalendarState => ({ ...query().reset(), view: "calendar" });
  const colorLabel = (colorBy: CalendarColorBy) => ({ tag: t.tag, status: t.status, priority: t.priority, person: t.person })[colorBy];
  const viewLabel = (view: CalendarView) =>
    ({ day: t.calendarDayView, week: t.calendarWeekView, month: t.calendarMonthView, year: t.calendarYearView })[view];
  // The Space's colour on the calendar only: today, the now line and the chosen day; the primary stays the app's blue.
  const accent = createMemo(() => {
    const vars = pageAccent(props.spaceColor)?.vars;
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
  const viewIcon = (view: CalendarView) => (view === "day" ? "calendar-event" : view === "week" ? "calendar-week" : "calendar-month");
  const viewSection = () => ({
    title: t.calendarView,
    choice: state().view,
    onChoose: (value: string) => {
      const view = (["day", "week", "month", "year"] as const).find((entry) => entry === value);
      if (view) controls()?.setView(view);
    },
    items: (["day", "week", "month", "year"] as const).map((view) => ({ label: viewLabel(view), value: view, icon: viewIcon(view) })),
  });
  const phoneView = (): "month" | "week" | null => {
    const view = state().view;
    return view === "month" || view === "week" ? view : null;
  };

  return (
    <Pane label={t.calendar}>
      <Show when={navigation.error()}>{(error) => <Failed text={error().message} onRetry={() => void navigation.refresh()} />}</Show>
      {/* The calendar draws its days, drags and resizes entries, creates in place and keeps its tray below the day. */}
      <Canvas label={t.calendar} height="fill">
        {/* the calendar takes the drawing's whole height: its days scroll inside it; the look is the port of the approved
            mockup v7 ("6 · Calendar"), in styles/calendar.port.css */}
        <div class="sp-cal" data-port data-view={state().view} data-k2-accent={accent() ? "" : undefined} style={accent()}>
          <Calendar
            spaceId={props.spaceId}
            items={shown().items}
            range={shown().range}
            columns={props.columns}
            tags={props.tags}
            templates={props.templates}
            filter={state().filter}
            selectedItemId={selectedItemId()}
            view={state().view}
            date={new Date(state().date)}
            baseUrl={props.baseUrl}
            weather={state().weather}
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
            onShownCount={setShownCount}
            // Row 2 under the head is the calendar's own, as the mockup v7 draws it: "Today ‹ › period", then the overdue
            // line, the filters, the count and the two menus "Month ▾" and "Tags ▾", so the page head has two rows.
            // k2b-ui gap: the calendar's header puts Today after the period; the port CSS moves it first (visual order only).
            toolbarContent={
              // The bar takes the header's free width, so a count of other digits never moves the menus.
              <>
                <Show when={phoneView()}>
                  {(view) => (
                    <PhoneNav
                      view={view()}
                      date={new Date(state().date)}
                      dateConfig={props.dateConfig}
                      dayHref={(day) => href(view(), day)}
                      onOpen={(target) => void navigation.open(target)}
                    />
                  )}
                </Show>
                <div class="sp-cal-tools">
                  <FilterBar
                    query={query()}
                    state={barState()}
                    base={base()}
                    onChange={(next) => controls()?.setFilter(calendarFilterOf(next, state().filter.colorBy))}
                    icons={{ ctype: "category", cassigned: "user", cpriority: "flag", ccolumns: "layout-kanban", ctags: "tag" }}
                    quick={
                      <Show when={state().overdue && state().overdue!.total > 0 ? state().overdue : null}>
                        {(overdue) => (
                          <a class="sp-cal-exc" href={overdueHref()} title={t.calendarOverdueOpen}>
                            <span class="sp-cal-bad-dot" />
                            {t.calendarOverdue({ count: overdue().total })}
                            <i class="ti ti-chevron-right" aria-hidden="true" />
                          </a>
                        )}
                      </Show>
                    }
                    // The count is quiet words beside the filters, gone on the phone as in the mockup's toolbar; no entry in the days
                    // shown says so, and picking a time or New event plans one.
                    note={shownCount() > 0 ? `${shownCount()} ${t.calendarEntries({ count: shownCount() })}` : t.emptyCalendarHint}
                    end={
                      // The colour choice in words, as the mockup v7 draws it ("Tags ▾"). Its place keeps the width of the
                      // widest choice (hidden copies of every word under it), so another colour never moves the row.
                      <span class="sp-cal-color sp-cal-sized">
                        <Menu
                          variant="ghost"
                          icon="palette"
                          label={`${t.colorBy}: ${colorLabel(state().filter.colorBy)}`}
                          items={[
                            {
                              title: t.colorBy,
                              choice: state().filter.colorBy,
                              onChoose: (value) => {
                                const colorBy = COLOR_CHOICES.find((entry) => entry === value);
                                if (colorBy) controls()?.setColorBy(colorBy);
                              },
                              items: COLOR_CHOICES.map((colorBy) => ({ label: colorLabel(colorBy), value: colorBy })),
                            },
                          ]}
                        >
                          {colorLabel(state().filter.colorBy)}
                          {/* the name starts with the word it shows and says what it chooses: "Tag (color by)"; the browser puts a
                            space before the hidden part, so it is a bracket, not a comma */}
                          <span class="sr-only">{` (${t.calendarColorPurpose})`}</span>
                        </Menu>
                        <For each={COLOR_CHOICES}>
                          {(colorBy) => (
                            <span class="sp-cal-size" aria-hidden="true">
                              {colorLabel(colorBy)}
                            </span>
                          )}
                        </For>
                      </span>
                    }
                  />
                </div>
                {/* The view (mockup v7: "Monat ▾"): in words on wider screens, a named symbol on the phone, where the whole
                  period title needs the row's room. */}
                <span class="sp-cal-view sp-cal-wide">
                  <span class="sp-cal-sized">
                    <Menu variant="ghost" icon={viewIcon(state().view)} label={t.calendarView} items={[viewSection()]}>
                      {viewLabel(state().view)}
                    </Menu>
                    <For each={CALENDAR_VIEWS}>
                      {(view) => (
                        <span class="sp-cal-size" aria-hidden="true">
                          {viewLabel(view)}
                        </span>
                      )}
                    </For>
                  </span>
                </span>
                <span class="sp-cal-view sp-cal-narrow">
                  <Menu
                    variant="ghost"
                    icon={viewIcon(state().view)}
                    label={`${t.calendarView}: ${viewLabel(state().view)}`}
                    items={[viewSection()]}
                  />
                </span>
              </>
            }
          />
          <Show when={phoneView()}>
            {(view) => (
              <PhoneAgenda
                view={view()}
                date={new Date(state().date)}
                items={shown().items}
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
