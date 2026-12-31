import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import {
  announce,
  Canvas,
  type MenuEntry,
  Notice,
  Pane,
  TimeCalendar,
  type TimeCalendarController,
  type TimeCalendarEvent,
  type TimeCalendarPlace,
  type TimeCalendarProps,
  type TimeCalendarRange,
  type TimeCalendarTimes,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, untrack } from "solid-js";
import type { CalendarItem, SpaceColumn, SpaceItemTemplate, SpaceTag } from "@/contracts";
import { subscribeToDetailSelection } from "../../../lib/detail";
import { createRetryToasts } from "../../../lib/feedback";
import { useSpaceMessages } from "../../messages";
import { createAnswers } from "../calendar/answers";
import CalendarChoices from "../calendar/CalendarChoices";
import CalendarLine from "../calendar/CalendarLine.port";
import { createCalendarCommands } from "../calendar/commands";
import { countCalendarEvents } from "../calendar/count";
import { createCalendarCreate } from "../calendar/create";
import DayTasks from "../calendar/DayTasks";
import { eventsOf, isOccurrence, openedItem } from "../calendar/events";
import { type CalendarFilter, narrowsCalendar, sameCalendarEntries, writeCalendarFilter } from "../calendar/filter";
import { calendarEventTimes, openingDays } from "../calendar/first-picture";
import { createHeld, rootOf } from "../calendar/held";
import { readCalendarPlace, writeCalendarPlace } from "../calendar/place";
import { calendarStateOf, spaceCalendarQuery } from "../calendar/query";
import { askRecurringScope, askRemovalScope, type RecurringScope } from "../calendar/RecurringScope";
import { type CalendarRange, instantOfDay } from "../calendar/range";
import { createRemovals } from "../calendar/removals";
import { taskTrayFilters, taskTrayListHref } from "../calendar/tray";
import type { CalendarView } from "../calendar/types";
import { createCalendarWrites } from "../calendar/writes";
import { rememberCalendarHourHeight, writeSpaceSettings } from "../settings/SpaceSettingsStore";
import type { CreateMenuChoice } from "../shared/create-menu";
import type { SpaceSign } from "../shared/item-form/types";
import { ownChange } from "../shared/own-changes";
import { addDaysToKey, createCalendarDays, daysOfRange, refreshedDays } from "./calendar-days";
import { useSpacesCalendarQuery } from "./calendar-query";
import { loadSpacesViewSnapshot } from "./view-query";
import { invalidateSpacesData, requestSpacesDetailNavigation } from "./workspace-events";
import type { CalendarFirstPicture, CalendarOverdue, CalendarTray } from "./workspace-types";

type CalendarState = {
  view: CalendarView;
  date: string;
  filter: CalendarFilter;
  range: CalendarRange;
  items: CalendarItem[];
  /** The page's first HTML carried only the days the picture shows (#4487). */
  firstPicture?: CalendarFirstPicture;
  tray: CalendarTray | null;
  overdue?: CalendarOverdue | null;
};

type Props = {
  space: SpaceSign;
  baseUrl: string;
  columns: SpaceColumn[];
  tags: SpaceTag[];
  templates?: SpaceItemTemplate[];
  initialState: CalendarState;
  /** Where the calendar opens: the page's address and what this device remembers. */
  place: TimeCalendarPlace;
  /** The server's clock when it took the snapshot, so that server and browser draw the same today. */
  now: string;
  selectedItemId: string;
  dateConfig?: DateContext;
  canWrite: boolean;
  currentUserId: string;
  /** Hands the page the calendar's create, which knows the day last touched, for the head's create menu. */
  onCreateReady?: (choose: (choice: CreateMenuChoice) => void) => void;
  controller?: (controller: TimeCalendarController) => void;
};

const sameTime = (one: string | null | undefined, other: string | null) => Boolean(one && other && Date.parse(one) === Date.parse(other));
const CREATE_KINDS = ["event", "task"] as const;

/**
 * The calendar of one Space. The calendar moves by itself and asks for the days it needs; the page keeps them
 * (`calendar-days.ts`), the address (`calendar-query.ts`) and everything that is saved (`writes.ts`). A filter loads a
 * new snapshot for the days in view, and the calendar stays where it is.
 */
export default function SpacesCalendarRoute(props: Props) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const toast = useToast();
  const retryToast = createRetryToasts(toast);
  const spaceHref = new URL(props.baseUrl, "http://spaces.local").pathname;
  const [selectedItemId, setSelectedItemId] = createSignal(props.selectedItemId);

  /* ---- Where it stands ---- */
  const [place, setPlace] = createSignal(props.place);
  /** Only a place with a new, higher number moves the calendar. One it told itself has none. */
  let go = 0;
  const picture = props.initialState.firstPicture;
  const opened = daysOfRange(picture?.range ?? props.initialState.range, props.dateConfig);
  const [visible, setVisible] = createSignal<TimeCalendarRange>(
    picture ? opened : daysOfRange(openingDays(props.place, props.initialState.range, props.dateConfig), props.dateConfig),
  );

  /* ---- What it shows ---- */
  const answers = createAnswers();
  /** The entries asked for last, for the days `range` or, without it, those the month of `day` loads by itself. */
  const read = async (href: string, day: string, range: CalendarRange, signal: AbortSignal) => {
    const url = new URL(href, "http://spaces.local");
    // A month is what gives any range of days with everything in it, done tasks too.
    url.searchParams.set("cv", "month");
    url.searchParams.set("cd", day);
    const snapshot = await loadSpacesViewSnapshot(`${url.pathname}${url.search}`, signal, locale(), { ...range, includeTray: "false" });
    if (snapshot.kind !== "calendar") throw new Error(t.workspaceViewChanged);
    return snapshot.items;
  };
  const days = createCalendarDays({
    dateConfig: props.dateConfig,
    initial: { items: props.initialState.items, days: opened, omitted: picture?.omittedByDay },
    load: (range, signal) => read(navigation.loaded()?.source ?? props.baseUrl, place().date, range, signal),
    read: answers.read,
    visible,
  });
  /** What the days held when the last refresh began. */
  let began = 0;
  const navigation = useSpacesCalendarQuery({
    spaceId: props.space.id,
    initialSource: props.baseUrl,
    initialSnapshot: {
      kind: "calendar",
      view: props.initialState.view,
      date: props.initialState.date,
      filter: props.initialState.filter,
      range: props.initialState.range,
      items: props.initialState.items,
      tray: null,
      overdue: props.initialState.overdue,
    },
    dateConfig: props.dateConfig,
    retryToast,
    read: answers.read,
    rangeFor: () => {
      began = days.version();
      const { from, to } = refreshedDays(visible());
      return { from: instantOfDay(from, props.dateConfig), to: instantOfDay(to, props.dateConfig) };
    },
    onPlace: (href) =>
      setPlace((current) => ({
        ...readCalendarPlace(
          new URL(href, "http://spaces.local"),
          { step: props.initialState.view, hourHeight: current.hourHeight },
          props.dateConfig,
        ),
        go: ++go,
      })),
  });
  const filter = () => navigation.current().filter;
  createEffect(
    on(
      navigation.loaded,
      (loaded, before) => {
        if (!loaded) return;
        const fresh = { items: loaded.snapshot.items, days: daysOfRange(loaded.snapshot.range, props.dateConfig) };
        if (before && before.source !== loaded.source) days.replace(fresh);
        else days.refresh(fresh, began);
      },
      { defer: true },
    ),
  );
  const readFailed = createMemo<boolean>((failed) => Boolean(navigation.error()) || (navigation.pending() && failed), false);
  const refresh = (): Promise<void> =>
    ownChange(invalidateSpacesData()).catch(() => void toast(t.calendarRefreshFailed, { status: "bad", retry: refresh }));

  const held = createHeld(() => untrack(days.items), props.dateConfig);
  const removals = createRemovals({ t, toast, settled: refresh });
  const shown = createMemo(() => (removals.isAny() ? days.items().filter((item) => !removals.isHidden(item)) : days.items()));
  const itemsById = createMemo(() => new Map(shown().map((item) => [held.idOf(item), item])));
  const toEvent = createMemo(() =>
    eventsOf({
      idOf: held.idOf,
      spaceHref,
      filter: filter(),
      columns: props.columns,
      canWrite: props.canWrite,
      dateConfig: props.dateConfig,
      words: { urgent: t.urgent, high: t.high },
    }),
  );
  const events = createMemo(() => shown().map(toEvent()));
  const openEvent = createMemo(() => {
    const open = shown().find((item) => item.id === selectedItemId());
    return open && held.idOf(open);
  });

  /* ---- The address ---- */
  /** The address as it is, with another place or filter. */
  const addressWith = (change: { place?: TimeCalendarPlace; filter?: CalendarFilter }) => {
    const url = new URL(window.location.href);
    if (change.place) writeCalendarPlace(url, change.place);
    if (change.filter) writeCalendarFilter(url, change.filter);
    return url;
  };
  const moved = (next: TimeCalendarPlace, history: "push" | "replace") => {
    const before = place();
    setPlace(next);
    if (next.step !== before.step) writeSpaceSettings(props.space.id, { calendarView: next.step });
    if (next.hourHeight !== undefined && next.hourHeight !== before.hourHeight) rememberCalendarHourHeight(next.hourHeight);
    const url = addressWith({ place: next });
    navigation.follow(`${url.pathname}${url.search}`, { push: history === "push" });
  };
  const setFilter = (next: CalendarFilter) => {
    const url = addressWith({ filter: next });
    // Another color re-colors the same entries, so an open item stays open; another filter starts without one.
    if (!sameCalendarEntries(next, filter())) for (const key of ["item", "occurrence"]) url.searchParams.delete(key);
    navigation.open(`${url.pathname}${url.search}`);
  };
  onMount(() => {
    onCleanup(subscribeToDetailSelection(({ selectionId }) => setSelectedItemId(selectionId ?? "")));
    // An address that names a step is a choice as well; what is remembered otherwise stays.
    if (new URL(window.location.href).searchParams.has("cv")) writeSpaceSettings(props.space.id, { calendarView: place().step });
    // The days the first picture cut come whole now, without a word: what it counts in "+n" is right until then.
    if (days.omitted()) {
      const load = new AbortController();
      onCleanup(() => load.abort());
      void days.readWhole(opened, load.signal).catch(() => {});
    }
  });

  /* ---- Changes ---- */
  const writes = createCalendarWrites({
    spaceId: props.space.id,
    currentUserId: props.currentUserId,
    dateConfig: props.dateConfig,
    t,
    toast,
    retryToast,
    held,
    answers,
    askScope: () => askRecurringScope(locale()),
    settleRemovals: removals.flush,
    patch: days.patch,
    outdated: days.outdated,
    refresh,
  });
  const [controller, setController] = createSignal<TimeCalendarController>();
  const create = createCalendarCreate({
    space: props.space,
    columns: props.columns,
    tags: props.tags,
    templates: () => props.templates ?? [],
    filter,
    dateConfig: props.dateConfig,
    locale,
    t,
    toast,
    window: (kind) => {
      const calendar = controller();
      calendar?.create(kind);
      return calendar !== undefined;
    },
    times: (): TimeCalendarTimes =>
      controller()?.createTimes() ?? {
        start: new Date(instantOfDay(place().date, props.dateConfig)),
        end: new Date(instantOfDay(addDaysToKey(place().date, 1), props.dateConfig)),
        allDay: true,
      },
    refresh,
  });
  props.onCreateReady?.(create.choose);
  /** The pointer is pressed in the calendar. */
  const [holding, setHolding] = createSignal(false);
  /** What shows at a key or a press is what the person changes with it. A key that comes while something is held changes nothing. */
  const watchHands = (element: HTMLElement) => {
    let pressed = false;
    /** The event of a series below the pointer. */
    let inHand: string | undefined;
    const take = () => {
      if (!pressed) held.take();
    };
    const letGo = () => {
      pressed = false;
      inHand = undefined;
      // The calendar reads after this where an event was let go, so nothing may move before.
      setTimeout(() => setHolding(pressed));
    };
    element.addEventListener(
      "pointerdown",
      ({ target }) => {
        held.take();
        pressed = true;
        setHolding(true);
        const id = target instanceof Element ? target.closest<HTMLElement>("[data-entry]")?.dataset.entry : undefined;
        const item = id !== undefined && itemsById().get(id);
        inHand = item && isOccurrence(item) ? id : undefined;
      },
      true,
    );
    // The calendar lets go of an event that is none any more. When someone else moved its series, this says why.
    createEffect(
      on(
        itemsById,
        (now) => {
          if (inHand === undefined || now.has(inHand) || !element.querySelector("[data-carrying]")) return;
          inHand = undefined;
          toast(t.repetitionChangedNotMoved, { status: "bad" });
        },
        { defer: true },
      ),
    );
    for (const type of ["keydown", "contextmenu"]) element.addEventListener(type, take, true);
    for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, letGo, true);
    onCleanup(() => {
      for (const type of ["pointerup", "pointercancel"]) window.removeEventListener(type, letGo, true);
    });
  };
  /** The item of an entry; one that someone else took away meanwhile cannot change any more. */
  const itemOf = (event: { id: string }): CalendarItem => {
    const item = itemsById().get(event.id);
    if (!item) throw new Error(t.entryNotFound);
    return item;
  };
  const openItem = (item: CalendarItem) => {
    const url = new URL(toEvent()(item).href ?? spaceHref, window.location.origin);
    requestSpacesDetailNavigation(url.href, { scroll: "preserve" });
  };
  /** Closes the detail beside the calendar when what it shows goes away. */
  const closeDetailOf = (takes: (item: CalendarItem) => boolean, seriesId?: string) => {
    const url = new URL(window.location.href);
    const open = { itemId: url.searchParams.get("item"), occurrence: url.searchParams.get("occurrence") };
    if (!open.itemId) return;
    const shows = (item: CalendarItem) => {
      const { itemId, occurrenceId } = openedItem(item);
      return itemId === open.itemId && (!item.isRecurringInstance || sameTime(occurrenceId, open.occurrence)) && takes(item);
    };
    if (open.itemId !== seriesId && !days.items().some(shows)) return;
    for (const key of ["item", "occurrence"]) url.searchParams.delete(key);
    requestSpacesDetailNavigation(url.href, { scroll: "preserve" });
  };
  /** `startsAt`: where the calendar shows it, also while its move is being saved. */
  const removeItem = async (item: CalendarItem, startsAt: string): Promise<void> => {
    const event = held.idOf(item);
    const entry = held.find(event);
    if (!entry) return void toast(t.entryNotFound, { status: "bad" });
    let scope: RecurringScope | null = null;
    const unseen = isOccurrence(item) ? writes.unseenRepetition(entry) : undefined;
    if (unseen) {
      scope = await askRemovalScope(locale(), { title: item.title, startsAt, dateConfig: props.dateConfig });
      if (!scope) return;
      if (scope !== "series" && (!itemsById().has(event) || held.isMoved(entry)))
        return void toast(t.repetitionChangedNotMoved, { status: "bad" });
    }
    /** Which entries go. Their series can still move, so this asks again where the event is now. */
    const takes = (other: CalendarItem): boolean => {
      if (scope === null) return other.id === item.id;
      const now = held.current(entry);
      if (!other.recurrenceId || rootOf(other) !== now.seriesId) return false;
      if (scope === "series") return true;
      const [one, chosen] = [Date.parse(other.recurrenceId), Date.parse(now.recurrenceId ?? "")];
      return scope === "future" ? one >= chosen : one === chosen;
    };
    closeDetailOf(takes, scope === "series" ? rootOf(item) : undefined);
    removals.start({ rootId: rootOf(item), takes, remove: () => writes.remove(entry, scope, unseen) });
  };
  const eventMenu = (event: TimeCalendarEvent): MenuEntry[] => {
    const item = itemsById().get(event.id);
    if (!item) return [];
    const open: MenuEntry[] = [
      { label: t.openItem, icon: "arrow-right", onClick: () => openItem(item) },
      { label: t.calendarOpenTab, icon: "external-link", onClick: () => void window.open(event.href, "_blank", "noopener") },
    ];
    if (!props.canWrite) return open;
    return [
      ...open,
      "separator",
      {
        label: t.duplicate,
        icon: "copy",
        onClick: () => void writes.copy(event.id),
      },
      {
        label: t.delete,
        icon: "trash",
        danger: true,
        onClick: () => void ownChange(removeItem(item, new Date(event.start).toISOString())),
      },
    ];
  };

  /** What someone who may only read does not get. */
  const changing: Partial<TimeCalendarProps> = props.canWrite
    ? {
        onCreate: create.draft,
        onCreateMore: create.more,
        onMove: async (event, next) => ownChange(writes.change(event.id, next)),
        onResize: async (event, next) => ownChange(writes.change(event.id, next)),
        onCopy: async (event, next) => writes.copy(event.id, next),
        onCheck: async (event, done) => writes.check(event.id, itemOf(event), done),
        freeMenu: create.menu,
      }
    : {};
  const setCommands = createCalendarCommands();

  /* ---- The line above the calendar ---- */
  const times = createMemo(() =>
    shown().map((item) => ({ id: item.id, title: item.title, ...calendarEventTimes(item, props.dateConfig) })),
  );
  /** The entries in the picture, or nothing while some of its days are not there: they would count as free. */
  const count = createMemo(() => {
    const { from, to } = visible();
    const loaded = navigation.loaded();
    // Another filter is on its way.
    if (loaded && !sameCalendarEntries(loaded.snapshot.filter, filter())) return undefined;
    if (!days.load().some((range) => range.state === "loaded" && range.from <= from && range.to >= to)) return undefined;
    const left = Object.entries(days.omitted() ?? {}).reduce((sum, [day, more]) => (day >= from && day < to ? sum + more : sum), 0);
    return countCalendarEvents(times(), from, to, props.dateConfig) + left;
  });
  const overdueHref = () => {
    const overdue = taskTrayFilters(filter())?.overdue;
    return overdue ? taskTrayListHref(spaceHref, overdue) : undefined;
  };
  const overdue = () => {
    const known = navigation.loaded()?.snapshot.overdue;
    return known && known.total > 0 && overdueHref() ? known : null;
  };
  const query = createMemo(() => spaceCalendarQuery(locale(), { columns: props.columns, tags: props.tags }));
  const narrowed = () => narrowsCalendar(filter());
  /** A menu in the head is open, or a statement of the line is being changed. */
  const [choosing, setChoosing] = createSignal(false);
  const [editing, setEditing] = createSignal(false);
  /** The line takes its room from the calendar, so it comes and goes only while nothing is open or in the hand. */
  const hasLine = createMemo<boolean>(
    (before) => (choosing() || editing() || holding() ? before : narrowed() || overdue() !== null),
    narrowed() || overdue() !== null,
  );
  /** The filter stays in the line while its last statement is being changed. */
  const filtered = () => narrowed() || editing();
  let time!: HTMLElement;
  let line: HTMLElement | undefined;
  /** What the person did last was in the line. */
  let atLine = false;
  onMount(() => {
    const follow = ({ target }: Event) => {
      atLine = editing() || (target instanceof Node && line !== undefined && line.contains(target));
    };
    for (const type of ["focusin", "pointerdown"]) document.addEventListener(type, follow, true);
    onCleanup(() => {
      for (const type of ["focusin", "pointerdown"]) document.removeEventListener(type, follow, true);
    });
    // What goes from the line takes the focus with it. The filter in the head is the nearest place that stays.
    createEffect(
      on(
        () => [hasLine(), filtered(), overdue() !== null],
        () =>
          setTimeout(() => {
            if (!atLine || editing() || document.activeElement !== document.body) return;
            const name = t.calendarFilterBy({ count: Object.keys(calendarStateOf(filter()).filters).length });
            [...time.querySelectorAll("button")].find((button) => button.getAttribute("aria-label") === name)?.focus();
          }),
        { defer: true },
      ),
    );
  });
  /**
   * What a screen reader hears once the picture rests: that nothing is there, and with a filter how much is. The list of
   * days without entries says so by itself.
   */
  const heard = createMemo(
    () => {
      const entries = count();
      if (entries === undefined) return undefined;
      const { from, to } = visible();
      if (narrowed()) {
        const text = entries === 0 ? t.calendarNothingFiltered : `${entries} ${t.calendarEntries({ count: entries })}`;
        return { text, of: `${from} ${to} ${text}` };
      }
      return entries === 0 && place().step !== "list" ? { text: t.calendarFree, of: `${from} ${to}` } : undefined;
    },
    undefined,
    { equals: (one, other) => one?.of === other?.of },
  );
  onMount(() =>
    createEffect(() => {
      const words = heard();
      if (!words) return;
      // The calendar tells of its days once it rests, and reads its new title out after that. This comes behind the title.
      const timer = window.setTimeout(() => announce(words.text), 1_000);
      onCleanup(() => window.clearTimeout(timer));
    }),
  );

  /* ---- Tasks without a place in the day ---- */
  const onDay = () => place().step === "day" && taskTrayFilters(filter()) !== null;
  /** The page brings the first ones; a day opened later reads its own. */
  let firstTray = props.initialState.tray;
  const takeFirstTray = () => {
    const tray = firstTray;
    firstTray = null;
    return tray;
  };

  return (
    <Pane label={t.calendar}>
      <Show when={readFailed()}>
        <Notice tone="bad" actions={[{ label: t.retry, icon: "refresh", onClick: () => void navigation.refresh() }]}>
          {t.workspaceRefreshFailed}
        </Notice>
      </Show>
      <Canvas label={t.calendar} height="fill">
        <div class="sp-cal">
          <Show when={hasLine()}>
            <CalendarLine
              ref={(element) => {
                line = element;
              }}
              filter={filter()}
              query={query()}
              filtered={filtered()}
              count={count()}
              overdue={overdue()}
              overdueHref={overdueHref()}
              onFilter={setFilter}
              onEditing={setEditing}
            />
          </Show>
          <div
            class="sp-cal-time"
            ref={(element) => {
              time = element;
              watchHands(element);
            }}
          >
            <TimeCalendar
              label={t.calendar}
              accent={props.space.color}
              events={events()}
              timeZone={props.dateConfig?.timeZone ?? "UTC"}
              weekStart={props.dateConfig?.firstDayOfWeek ?? props.dateConfig?.weekStartsOn}
              now={props.now}
              place={place()}
              onPlaceChange={(next, { history }) => moved(next, history)}
              onVisibleChange={setVisible}
              load={days.load()}
              onNeed={(range, signal) => {
                const isRetry = days.load().some(({ from, to, state }) => state === "failed" && from < range.to && to > range.from);
                // "Retry" beside the title and in the notice are one: when the days are there, both messages go.
                if (isRetry && readFailed()) void navigation.refresh();
                void days.need(range, signal);
              }}
              omitted={days.omitted()}
              loadDay={async (day, signal) => {
                const next = addDaysToKey(day, 1);
                const items = await days.readWhole({ from: day, to: next }, signal);
                return items
                  .filter(
                    (item) =>
                      countCalendarEvents(
                        [{ id: item.id, title: "", ...calendarEventTimes(item, props.dateConfig) }],
                        day,
                        next,
                        props.dateConfig,
                      ) > 0,
                  )
                  .map(toEvent());
              }}
              open={openEvent()}
              onOpen={(event) => {
                const item = itemsById().get(event.id);
                if (item) openItem(item);
              }}
              createKinds={CREATE_KINDS}
              eventMenu={eventMenu}
              {...changing}
              headControls={<CalendarChoices filter={filter()} query={query()} onFilter={setFilter} onOpenChange={setChoosing} />}
              onCommandsChange={setCommands}
              controller={(next) => {
                setController(next);
                props.controller?.(next);
              }}
            />
          </div>
          <Show when={onDay()}>
            <DayTasks
              space={props.space}
              spaceHref={spaceHref}
              source={navigation.loaded()?.source ?? props.baseUrl}
              day={place().date}
              first={takeFirstTray()}
              filter={filter()}
              columns={props.columns}
              items={shown()}
              canWrite={props.canWrite}
              currentUserId={props.currentUserId}
              dateConfig={props.dateConfig}
              writes={writes}
              refresh={refresh}
              dragIn={(event, item, onDrop) => controller()?.dragIn(event, item, onDrop)}
            />
          </Show>
        </div>
      </Canvas>
    </Pane>
  );
}
