import {
  type Accessor,
  batch,
  createContext,
  createEffect,
  createMemo,
  createSelector,
  createSignal,
  on,
  onCleanup,
  onMount,
  untrack,
  useContext,
} from "solid-js";
import { useLocale } from "../../intl/locale";
import type { Clock } from "./clock";
import { clamp, DAY_MINUTES, type Day, dayOfMinute, keyOfDay, startOfWeek, type WallMinute, type WeekStart } from "./days";
import { createIndex, type Entry, type EntryIndex } from "./entries";
import { type DayRange, isSettled, keptAround, loadedStates, missingIn, overlaps, rangeKeys, stateOfRange, stockAround } from "./load";
import {
  type BandSize,
  type BandStep,
  bandSize,
  bandSteps,
  columnsOf,
  HEAD_HEIGHT,
  HOUR_HEIGHT,
  openingMinute,
  PHONE_WEEKDAYS_HEIGHT,
  WEEKDAYS_HEIGHT,
} from "./measures";
import { along, dayLookedAt, daysInView, firstDayFor, isNear, type Lens, properFirst, showsMonth, turned } from "./navigate";
import { createRolls, type Rolls } from "./rolls";
import { offeredSteps, PHONE_WIDTH, type Room, SCALE, type ScaleStep, shownStep, type ViewName, viewOf, WEEKS_OF } from "./steps";
import type { TimeCalendarEvent, TimeCalendarPlace, TimeCalendarProps, TimeCalendarStep } from "./types";
import type { ViewHandle } from "./view";
import { type CalendarWindows, createWindows } from "./windows";
import { type Words, wordsFor } from "./words";
import { createZone, readDay, readTime, type Zone } from "./zone";
import type { Point } from "./zoom";

/** The size of the calendar in px. `head` is the height of its head, which wraps on a phone. */
export type Size = Room & { readonly head: number };

/** Before anything was measured, on the server and in the first picture, the calendar counts as this large. */
const UNMEASURED: Size = { width: 1200, height: 784, head: HEAD_HEIGHT };

/** The picture has to rest this long before the address, the counts and loading follow it. */
const REST = 150;
const NOW_TICK = 20_000;

/**
 * The state of one calendar: where it stands and everything that follows from that. All of it changes a few times per
 * movement at most. What changes in every frame, such as a scroll position or a height while it is stretched, stays in
 * the view and goes straight to its elements; the view reports only the result (`arrive`).
 */
export type Calendar = CalendarWindows & {
  readonly props: TimeCalendarProps;
  readonly clock: Clock;
  readonly words: Accessor<Words>;
  readonly zone: Accessor<Zone>;
  readonly weekStart: Accessor<WeekStart>;
  readonly times: Accessor<boolean>;
  /** All entries by day and week. A week whose entries did not change keeps its array. */
  readonly index: Accessor<EntryIndex>;
  /** Now on the clock of the calendar's zone, twenty seconds exact, and its day. */
  readonly now: Accessor<WallMinute>;
  readonly today: Accessor<Day>;

  readonly size: Accessor<Size>;
  /** False on the server and until the first size is known. */
  readonly measured: Accessor<boolean>;
  readonly phone: Accessor<boolean>;
  /** The width of a day in whole px, and what stands before the first one. */
  readonly columns: Accessor<{ left: number; column: number }>;
  /** The band of weeks at the shown step, the height its weeks share, and the steps it can stretch through. */
  readonly band: Accessor<BandSize>;
  readonly bandRoom: Accessor<number>;
  readonly bandSteps: Accessor<readonly BandStep[]>;

  /** The steps there is room for, the one someone chose and the one that shows instead when there is none for it. */
  readonly offered: Accessor<readonly ScaleStep[]>;
  /** The same for a room of another size, for the first picture, which does not know its own. */
  readonly offeredAt: (room: Room) => readonly ScaleStep[];
  readonly chosen: Accessor<TimeCalendarStep>;
  readonly step: Accessor<TimeCalendarStep>;
  /** The step the list goes back to. */
  readonly before: Accessor<ScaleStep>;
  readonly view: Accessor<ViewName>;
  /** Changes whenever one picture gives way to another, between which nothing is kept. */
  readonly picture: Accessor<string>;
  readonly lens: Accessor<Lens>;
  /** Weeks in the picture right now, also while the rows are stretched. */
  readonly weeks: Accessor<number>;
  readonly wholeMonth: Accessor<boolean>;

  /** The first day in the picture, or the one it glides to: the title says it from the click on. */
  readonly from: Accessor<Day>;
  /** The chosen day: where the keyboard stands and what stays in the picture when the step changes. */
  readonly day: Accessor<Day>;
  /** The day someone looks at right now, which stays in the picture when the step changes. */
  readonly lookedAt: Accessor<Day>;
  readonly hourHeight: Accessor<number>;
  /** The time at the upper edge of the hours; nothing before they were ever shown. Not a signal, it changes in every frame. */
  minute: number | undefined;
  /** The hours show for the first time and begin at this minute. Where they open is no change to tell the application about. */
  openAt: (minute: number) => void;

  /**
   * Every jump begins with it: what still stretches comes to rest first, so that it does not bring back the old place
   * afterwards. With `there` a glide to another page ends as well.
   */
  begin: (there?: boolean) => void;
  /** Ends zooming that nobody has let go of yet. The frame holds it and sets this. */
  endZoom: () => void;
  /** One page on or back. Quick clicks add up. */
  turn: (by: number) => void;
  /** Some weeks on or back in the band, without choosing another day. */
  roll: (weeks: number) => void;
  /** Shows a day and chooses it. In the hours `minute` is the time to show as well. */
  goTo: (day: Day, options?: { glide?: boolean; minute?: number }) => void;
  /** What "Today" does: today, and in the hours the time it is. */
  goToNow: () => void;
  /**
   * Shows another step. The day under the pointer stays below it, else the given one, else the one someone looks at.
   * Nothing is asked twice: a step that shows already only goes to the day.
   */
  open: (step: TimeCalendarStep, options?: { at?: Point; day?: Day }) => void;
  /** Chooses a day where it stands. */
  choose: (day: Day) => void;
  setHourHeight: (height: number) => void;
  /** Weeks while the rows are stretched, or nothing once they rest. */
  setStretched: (weeks: number | undefined) => void;
  /** The band comes to rest at a step after it was stretched. */
  restBand: (step: ScaleStep) => void;

  /**
   * The view is somewhere else, because someone scrolled or swiped. Ignored while the calendar glides to a target of its
   * own, unless the view stands still again (`resting`).
   */
  arrive: (from: Day, resting?: boolean) => void;
  /** Fingers or the wheel took the picture over in the middle of a glide: from now on it counts where they take it. */
  take: () => void;
  /** Something else the address or loading depends on changed, such as the minute at the upper edge. */
  touch: () => void;
  /** Nothing is reported or loaded until the returned function runs, such as during a gesture. */
  hold: () => () => void;

  /**
   * Text was typed into a small window and must not get lost, or something is carried. Until the returned function runs,
   * another step, "Today" and zooming do nothing, and only the hours still turn their pages. Rolling goes on, and the
   * window goes along. The address and a new width can change the view all the same, so what was typed belongs beside the
   * views and not into one of them.
   */
  keep: () => () => void;
  readonly kept: Accessor<boolean>;
  /**
   * A small window lies on the picture: swiping sideways and zooming over it go to the picture below, and nothing scrolls
   * up or down there. Until the returned function runs.
   */
  cover: (window: HTMLElement) => () => void;
  /** Every view says with it that its picture moved, and a small window says that a new movement closes it (`rolls.ts`). */
  readonly rolled: Rolls["rolled"];
  readonly closeOnRoll: Rolls["closeOnRoll"];

  /**
   * Whether the page hides the calendar, such as in a closed tab of it, until `appeared` says that it shows again. Then
   * nothing has a size, the browser scrolls nowhere, and every place that is read is 0: a view draws nothing and believes
   * nothing it reads. Reads the layout, so ask before something is drawn. The frame knows and sets this.
   */
  isHidden: () => boolean;
  /** Grows whenever the calendar shows again after it was hidden: a view then finds its place anew. */
  readonly appeared: Accessor<number>;
  /** The frame says with it that the calendar shows again. */
  appear: () => void;

  /** Shows events differently before the application does, such as while it saves: another version, or a new one. */
  setChanged: (events: ReadonlyMap<string, TimeCalendarEvent>) => void;
  readonly changed: Accessor<ReadonlyMap<string, TimeCalendarEvent>>;
  /** The entry that someone holds right now: it stands back while it moves, and gives way to its preview while its length changes. */
  setCarried: (entry: { id: string; as: "move" | "size" } | undefined) => void;
  readonly carried: (id: string) => "move" | "size" | undefined;
  /** The entry that was moved last. The hours never count it behind "+n", until the person goes on to something else. */
  setMoved: (id: string | undefined) => void;
  readonly moved: Accessor<Entry | undefined>;
  /** Whether this is the entry that the page has open (`open`). */
  readonly isOpen: (id: string) => boolean;
  /** An id for an entry that the application has not given yet, such as a copy that is still being saved. */
  makeId: (name: string) => string;
  /**
   * The calendar made this id up. The application does not know it, so such an entry only shows: nobody can move, check
   * or open it until the application's own one is there.
   */
  isMade: (id: string) => boolean;
  /**
   * The entry with this id. Where the application's own event took the place of one that the calendar made up, that is the
   * one: a card, a press or the focus that began on the made-up one goes on with it.
   */
  entry: (id: string) => Entry | undefined;
  /** Says which of the application's events stand for made-up ones now. */
  setOwnEvents: (own: ReadonlyMap<string, string>) => void;

  /** Whether there is a picture of this kind. */
  readonly draws: (view: ViewName) => boolean;
  readonly handle: Accessor<ViewHandle | undefined>;
  attach: (handle: ViewHandle | undefined) => void;
  /** Whether the last step led to less time or to more, and the point it came from: the next picture comes in from there. */
  readonly entrance: Accessor<{ inwards: -1 | 0 | 1; at?: Point }>;

  /** The days in the picture. A list tells with `setListEnd` how far it reaches. */
  readonly visible: Accessor<DayRange>;
  setListEnd: (to: Day | undefined) => void;
  /** Whether the days in the picture are there. A day that is not claims nothing, such as that it is free. */
  readonly loading: Accessor<"loaded" | "loading" | "failed" | "unknown">;
  readonly isLoaded: (day: Day) => boolean;
  retry: () => void;
};

const CalendarContext = createContext<Calendar>();
export const CalendarProvider = CalendarContext.Provider;

export const useCalendar = (): Calendar => {
  const calendar = useContext(CalendarContext);
  if (!calendar) throw new Error("A part of TimeCalendar was used outside of it");
  return calendar;
};

const FIELDS = ["step", "date", "from", "hourHeight", "minute"] as const;
const samePlace = (a: TimeCalendarPlace, b: TimeCalendarPlace, fields: readonly (typeof FIELDS)[number][] = FIELDS) =>
  fields.every((field) => a[field] === b[field]);

/** `draws` tells which pictures there are. A step whose picture is missing is not offered. */
export const createCalendar = (props: TimeCalendarProps, clock: Clock, draws: (view: ViewName) => boolean = () => true): Calendar => {
  const locale = useLocale();
  const words = createMemo(() => wordsFor(locale()));
  // By its name, because every new zone makes all events be read again.
  const zoneName = createMemo(() => props.timeZone);
  const zone = createMemo(() => createZone(zoneName()));
  /** What the application says about the picture. It changes together with the first day, so that no view is built between the two. */
  const shapeOf = () => ({
    weekStart: (props.weekStart ?? 1) as WeekStart,
    times: props.times ?? true,
    steps: props.steps && [...props.steps],
  });
  type Shape = ReturnType<typeof shapeOf>;
  const sameShape = (a: Shape, b: Shape) => a.weekStart === b.weekStart && a.times === b.times && a.steps?.join() === b.steps?.join();
  const [shape, setShape] = createSignal(untrack(shapeOf));
  const weekStart = createMemo(() => shape().weekStart);
  const times = createMemo(() => shape().times);

  /* ---- Time ---- */
  // From the server's clock on, so that both draw the same first picture and a wrong clock of the device does not matter.
  const givenNow = createMemo(() => props.now, undefined, {
    equals: (a, b) => a === b || (a instanceof Date && b instanceof Date && +a === +b),
  });
  const serverNow = createMemo(() => readTime(givenNow(), zone())?.instant ?? zone().instantOf(readTime(givenNow(), zone())?.minute ?? 0));
  /** When that time came, so that a newer one does not count what passed before it. */
  const since = createMemo(() => {
    givenNow();
    return clock.wall();
  });
  const [ticked, setTicked] = createSignal(0);
  const now = createMemo(() => zone().wallOf(serverNow() + Math.max(0, ticked() - since())));
  const today = createMemo(() => dayOfMinute(now()));
  onMount(() => {
    let cancel = () => {};
    const tick = () => {
      setTicked(clock.wall());
      cancel();
      cancel = clock.after(NOW_TICK, tick);
    };
    cancel = clock.after(NOW_TICK, tick);
    // A hidden page gets its timers late or never.
    const shown = () => document.visibilityState === "visible" && tick();
    document.addEventListener("visibilitychange", shown);
    onCleanup(() => {
      cancel();
      document.removeEventListener("visibilitychange", shown);
    });
  });

  /* ---- Events ---- */
  const [changed, setChanged] = createSignal<ReadonlyMap<string, TimeCalendarEvent>>(new Map());
  const [appeared, setAppeared] = createSignal(0);
  const index = createMemo((last: EntryIndex | undefined) => {
    // Nobody sees them, so they are read once when the calendar shows again and not with every change.
    if (last && calendar.isHidden()) {
      appeared();
      return last;
    }
    const instead = changed();
    let events = props.events;
    if (instead.size > 0) {
      const known = new Set(events.map((event) => event.id));
      events = [...events.map((event) => instead.get(event.id) ?? event), ...[...instead.values()].filter((event) => !known.has(event.id))];
    }
    return createIndex(events, { zone: zone(), weekStart: weekStart(), locale: words().locale }, last);
  });

  /* ---- Size and steps ---- */
  const [size, setSizeSignal] = createSignal<Size>();
  const sizeNow = () => size() ?? UNMEASURED;
  const isNarrow = (room: Room) => room.width < PHONE_WIDTH;
  const phone = createMemo(() => draws("phone") && isNarrow(sizeNow()));
  const offeredAt = (room: Room) =>
    offeredSteps(room, shape()).filter((step) => {
      const view = viewOf(step, { phone: draws("phone") && isNarrow(room), times: times() });
      // Seven days with their hours have no room on a phone, whatever it shows instead.
      return draws(view) && !(view === "hours" && isNarrow(room));
    });
  const offered = createMemo(() => offeredAt(sizeNow()), undefined, { equals: (a, b) => a.join() === b.join() });
  // A copy, because an application can change its own object in place.
  const first = untrack(() => ({ ...props.place }));
  const [chosen, setChosen] = createSignal<TimeCalendarStep>(first.step);
  const [before, setBefore] = createSignal<ScaleStep>(first.step === "list" ? "month" : first.step);
  const step = createMemo(() => shownStep(chosen() === "list" && !draws("list") ? "month" : chosen(), offered()));
  const view = createMemo(() => viewOf(step(), { phone: phone(), times: times() }));
  const picture = createMemo(
    () => `${view()}${view() === "hours" ? ` ${step()}` : ""}${phone() ? " phone" : ""}${weekStart() === 0 ? " sunday" : ""}`,
  );
  const bandRoom = createMemo(() => {
    const { height, head } = sizeNow();
    return Math.max(1, height - head - (phone() ? PHONE_WEEKDAYS_HEIGHT : WEEKDAYS_HEIGHT));
  });
  const band = createMemo(() => bandSize(step(), bandRoom(), phone()), undefined, {
    equals: (a, b) => a.weeks === b.weeks && a.rowHeight === b.rowHeight && a.rest === b.rest,
  });
  const bandStepsNow = createMemo(() => (view() === "weeks" ? bandSteps(offered(), bandRoom(), times()) : []));
  const [stretched, setStretched] = createSignal<number>();
  const weeks = createMemo(() => stretched() ?? band().weeks);
  const lens = createMemo(
    // While its rows are stretched the band shows some weeks, until there are enough of them for a month.
    (): Lens => ({
      view: view(),
      step: stretched() === undefined ? step() : "4weeks",
      weeks: weeks(),
      weekStart: weekStart(),
      today: today(),
    }),
    undefined,
    {
      equals: (a, b) => a.view === b.view && a.step === b.step && a.weeks === b.weeks && a.weekStart === b.weekStart && a.today === b.today,
    },
  );
  const wholeMonth = createMemo(() => showsMonth(lens()));
  const columns = createMemo(
    () => {
      const kind = view() === "hours" ? "hours" : phone() ? "phone" : "weeks";
      return columnsOf(sizeNow().width, kind, view() === "hours" && step() === "day" ? 1 : 7);
    },
    undefined,
    { equals: (a, b) => a.left === b.left && a.column === b.column },
  );

  /* ---- Where it stands ---- */
  const standOf = (place: TimeCalendarPlace) => {
    const day = readDay(place.date) ?? today();
    const from = readDay(place.from);
    return { day, from: from === undefined ? firstDayFor(lens(), day) : properFirst(lens(), from) };
  };
  const start = untrack(() => standOf(first));
  const [from, setFrom] = createSignal(start.from);
  const [day, setDay] = createSignal(start.day);
  const [hourHeight, setHourHeightSignal] = createSignal(first.hourHeight ?? HOUR_HEIGHT);
  const stand = () => ({ from: from(), day: day() });
  const [handle, setHandle] = createSignal<ViewHandle>();
  const [entrance, setEntrance] = createSignal<{ inwards: -1 | 0 | 1; at?: Point }>({ inwards: 0 });
  const [listEnd, setListEnd] = createSignal<Day>();
  const [carried, setCarried] = createSignal<{ id: string; as: "move" | "size" }>();
  const isCarried = createSelector(() => carried()?.id);
  const [moved, setMoved] = createSignal<string>();
  const [keeps, setKeeps] = createSignal(0);
  /** The first day the calendar glides to by itself. What passes by on the way there is not where it stands. */
  let target: Day | undefined;

  const visible = createMemo(
    (): DayRange => {
      const begin = from();
      return { from: begin, to: (view() === "list" ? listEnd() : undefined) ?? begin + daysInView(lens(), begin) };
    },
    undefined,
    { equals: (a, b) => a.from === b.from && a.to === b.to },
  );

  /* ---- Reporting and loading, once the picture rests ---- */
  let holds = 0;
  let cancelRest = () => {};
  let given = first;
  let reported = first;
  let shownRange = "";
  /** What the calendar asked for and has not got yet. `again` is a retry the application has not said anything about. */
  type Request = { readonly range: DayRange; readonly abort: AbortController; readonly again: boolean };
  const [requests, setRequests] = createSignal<readonly Request[]>([]);

  const placeNow = (): TimeCalendarPlace => {
    const natural = firstDayFor(lens(), day());
    const hours = view() === "hours";
    return {
      step: chosen(),
      date: keyOfDay(day()),
      ...(from() !== natural && view() !== "list" && { from: keyOfDay(from()) }),
      ...(hours && { hourHeight: hourHeight() }),
      ...(hours && calendar.minute !== undefined && { minute: Math.round(calendar.minute) }),
    };
  };
  const stateOf = createMemo(() => {
    const known = loadedStates(props.load);
    const waiting = requests();
    return (at: Day) => {
      const state = known(at);
      if (state === "loaded" || state === "loading") return state;
      const asked = waiting.some(({ range, again }) => at >= range.from && at < range.to && (again || !state));
      return asked ? "loading" : state;
    };
  });
  const ask = (range: DayRange, again = false) => {
    const abort = new AbortController();
    setRequests((before) => [...before, { range, abort, again }]);
    props.onNeed?.(rangeKeys(range), abort.signal);
  };
  const need = () => {
    if (!props.load || !props.onNeed) return;
    const shown = visible();
    const stock = stockAround(view(), shown);
    const kept = keptAround(view(), shown);
    const left = requests().filter(({ range }) => !overlaps(range, kept));
    if (left.length > 0) setRequests((before) => before.filter((request) => !left.includes(request)));
    for (const { abort } of left) abort.abort();
    const missing = missingIn(stateOf(), stock);
    if (missing) return ask(missing);
    // The years beside this one only once it is complete, because each of them is a lot.
    if (view() !== "year" || stateOfRange(stateOf(), shown) !== "loaded") return;
    const beside = missingIn(stateOf(), { from: shown.to, to: kept.to }) ?? missingIn(stateOf(), { from: kept.from, to: shown.from });
    if (beside) ask(beside);
  };
  const rest = () => {
    // Hidden it reports and asks for nothing. `appear` makes up for it.
    if (holds > 0 || calendar.isHidden()) return;
    const place = placeNow();
    if (!samePlace(place, reported)) {
      const history = place.step === reported.step ? "replace" : "push";
      reported = place;
      props.onPlaceChange?.(place, { history });
    }
    const range = rangeKeys(visible());
    if (`${range.from} ${range.to}` !== shownRange) {
      shownRange = `${range.from} ${range.to}`;
      props.onVisibleChange?.(range);
    }
    need();
  };
  let gone = false;
  const touch = () => {
    cancelRest();
    // A gesture can end after the calendar has left the page.
    if (gone) return;
    cancelRest = clock.after(REST, () => untrack(rest));
  };

  /* ---- Moving ---- */
  const move = (next: { from: Day; day: Day }, glide: boolean, minute?: number) => {
    const near = glide && isNear(lens(), from(), next.from);
    batch(() => {
      setFrom(next.from);
      setDay(next.day);
    });
    target = next.from;
    handle()?.show(near ? "glide" : "jump", minute);
    if (!near) target = undefined;
    touch();
  };

  const made = new Set<string>();
  const ownOf = new Map<string, string>();
  const calendar: Calendar = {
    props,
    clock,
    words,
    zone,
    weekStart,
    times,
    index,
    now,
    today,
    size: sizeNow,
    measured: () => size() !== undefined,
    phone,
    columns,
    band,
    bandRoom,
    bandSteps: bandStepsNow,
    offered,
    offeredAt,
    chosen,
    step,
    before,
    view,
    picture,
    lens,
    weeks,
    wholeMonth,
    from,
    day,
    lookedAt: () => dayLookedAt(lens(), stand()),
    hourHeight,
    minute: first.minute === undefined ? undefined : clamp(first.minute, 0, DAY_MINUTES),
    openAt: (minute) => {
      calendar.minute = minute;
      if (reported.step === untrack(chosen)) reported = { ...reported, minute: Math.round(minute) };
    },
    begin: (there) =>
      untrack(() => {
        calendar.endZoom();
        handle()?.finish(there);
      }),
    // The frame holds the gestures and sets this.
    endZoom: () => {},
    turn: (by) =>
      untrack(() => {
        if (keeps() > 0 && view() !== "hours") return;
        calendar.begin();
        move(turned(lens(), stand(), by), true);
      }),
    roll: (count) =>
      untrack(() => {
        calendar.begin();
        move({ from: from() + 7 * count, day: day() }, true);
      }),
    goTo: (to, { glide = false, minute } = {}) =>
      untrack(() => {
        calendar.begin();
        if (view() === "list") return handle()?.show(glide ? "glide" : "jump");
        move({ from: firstDayFor(lens(), to), day: to }, glide, minute);
      }),
    goToNow: () => {
      if (untrack(keeps) > 0) return;
      calendar.begin();
      const { height, head } = sizeNow();
      // The heads of the days take about this much of the height; the view knows its own height better, but not by much.
      const room = height - head - 62;
      const minute = openingMinute({ today: true, minute: now() - today() * DAY_MINUTES, room, hourHeight: hourHeight() });
      calendar.goTo(today(), { glide: true, ...(view() === "hours" && { minute }) });
    },
    open: (next, { at, day: wanted } = {}) =>
      untrack(() => {
        if (keeps() > 0 || (next === "list" && !draws(next))) return;
        calendar.begin(true);
        const wish = next === "list" ? next : shownStep(next, offered());
        if (wish === step() && stretched() === undefined) {
          setChosen(wish);
          if (wanted !== undefined) calendar.goTo(wanted);
          return touch();
        }
        const spot = at && handle()?.spotAt(at, true);
        const looked = wanted ?? spot?.day ?? calendar.lookedAt();
        if (wish === "list" && step() !== "list") setBefore(step() as ScaleStep);
        const stretch = handle()?.stretch;
        if (stretch && view() === "weeks" && bandStepsNow().some((other) => other.step === wish)) {
          setDay(looked);
          stretch.hold(at ?? { day: looked });
          return calendar.restBand(wish as ScaleStep);
        }
        const [old, new_] = [SCALE.indexOf(step() as ScaleStep), SCALE.indexOf(wish as ScaleStep)];
        batch(() => {
          setStretched(undefined);
          setEntrance({ inwards: old < 0 || new_ < 0 ? 0 : new_ < old ? -1 : 1, at });
          setChosen(wish);
          let top = firstDayFor(lens(), looked);
          // Some weeks put the week of that day below the pointer; a month always begins with its first week.
          if (at && WEEKS_OF[wish] && spot) {
            const row = Math.floor(clamp(at.y - areaTop() - WEEKDAYS_HEIGHT, 0, bandRoom() - 1) / band().rowHeight);
            top = startOfWeek(looked, weekStart()) - 7 * row;
          }
          setDay(looked);
          setFrom(top);
        });
        target = undefined;
        touch();
      }),
    choose: (next) => {
      setDay(next);
      touch();
    },
    setHourHeight: (height) => {
      setHourHeightSignal(height);
      touch();
    },
    setStretched: (count) => setStretched(count === undefined ? undefined : Math.max(1, Math.round(count))),
    restBand: (next) =>
      untrack(() => {
        const top = handle()?.stretch?.rest(next);
        batch(() => {
          setStretched(undefined);
          setChosen(next);
          setFrom(top ?? firstDayFor(lens(), day()));
        });
        target = top;
        touch();
      }),
    arrive: (next, resting = false) =>
      untrack(() => {
        if (target !== undefined && target !== next && !resting) return;
        if (resting) target = undefined;
        if (next !== from()) {
          const moved = along(lens(), stand(), next);
          batch(() => {
            setFrom(moved.from);
            setDay(moved.day);
          });
        }
        touch();
      }),
    take: () => {
      target = undefined;
    },
    touch,
    hold: () => {
      holds++;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        holds--;
        touch();
      };
    },
    kept: () => keeps() > 0,
    keep: () => {
      setKeeps((count) => count + 1);
      let kept = true;
      return () => {
        if (kept) setKeeps((count) => count - 1);
        kept = false;
      };
    },
    // The frame holds the wheel and sets this.
    cover: () => () => {},
    ...createRolls(clock),
    // The frame holds the element and sets this.
    isHidden: () => false,
    appeared,
    appear: () => {
      setAppeared((count) => count + 1);
      touch();
    },
    changed,
    setChanged,
    setCarried,
    setMoved,
    moved: () => {
      const id = moved();
      return id === undefined ? undefined : calendar.entry(id);
    },
    carried: (id) => (isCarried(id) ? carried()?.as : undefined),
    isOpen: createSelector(() => props.open),
    makeId: (name) => {
      // Nothing an application would give: one that counts "new 1" itself would never get its own event back otherwise.
      const id = `k2-tcal:${name} ${made.size + 1}`;
      made.add(id);
      return id;
    },
    isMade: (id) => made.has(id),
    entry: (id) => index().get(id) ?? index().get(ownOf.get(id) ?? id),
    setOwnEvents: (own) => {
      for (const [id, event] of own) ownOf.set(id, event);
    },
    ...createWindows(() => calendar.endZoom()),
    draws,
    handle,
    attach: setHandle,
    entrance,
    visible,
    setListEnd: (to) => {
      setListEnd(to);
      touch();
    },
    loading: createMemo(() => stateOfRange(stateOf(), visible())),
    isLoaded: (at) => stateOf()(at) === "loaded",
    retry: () =>
      untrack(() => {
        const missing = missingIn(stateOf(), visible(), true);
        if (missing) ask(missing, true);
      }),
  };
  let areaTop = () => 0;

  /** The first day for a picture of another shape. The same week, hour or year stays at the top; another picture finds its place anew. */
  const refitted = (old: Lens): Day => {
    const next = lens();
    const same = next.view === old.view && next.step === old.step && next.weekStart === old.weekStart;
    return same ? properFirst(next, from()) : firstDayFor(next, dayLookedAt(old, stand()));
  };
  /** Another size. */
  const measure = (next: Size, top: () => number) => {
    areaTop = top;
    untrack(() => {
      const old = size();
      if (old && old.width === next.width && old.height === next.height && old.head === next.head && old.touch === next.touch) return;
      const [oldLens, wasFirst] = [lens(), old === undefined];
      batch(() => {
        setSizeSignal(next);
        if (!wasFirst) setFrom(refitted(oldLens));
        else setFrom(readDay(first.from) === undefined ? firstDayFor(lens(), day()) : properFirst(lens(), from()));
      });
      // Where it opens is no change to tell the application about.
      if (wasFirst) reported = placeNow();
      touch();
    });
  };
  sizes.set(calendar, measure);

  // Midnight, or another time from the server: the list begins with the new day, and that is another range to load.
  createEffect(
    on(
      today,
      () => {
        if (view() !== "list") return;
        setFrom(today());
        touch();
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      () => ({ place: { ...props.place }, shape: shapeOf() }),
      ({ place, shape: nextShape }) => {
        const fields = FIELDS.filter((field) => place[field] !== undefined || given[field] !== undefined);
        const moved = !samePlace(place, given) && !samePlace(place, reported, fields);
        given = place;
        const reshaped = !sameShape(nextShape, shape());
        if (!moved && !reshaped) return;
        // An open zoom comes to rest in the picture it began in.
        calendar.begin();
        if (!moved) {
          const old = lens();
          batch(() => {
            setShape(nextShape);
            setFrom(refitted(old));
          });
          // The same shape again: a glide goes on to its target, and what is told does not wait any longer.
          if (lens() === old) return;
          target = undefined;
          return touch();
        }
        batch(() => {
          setStretched(undefined);
          setEntrance({ inwards: 0 });
          if (place.step === "list" && step() !== "list") setBefore(step() as ScaleStep);
          setShape(nextShape);
          setChosen(place.step);
          const next = standOf(place);
          setDay(next.day);
          setFrom(next.from);
          if (place.hourHeight !== undefined) setHourHeightSignal(place.hourHeight);
        });
        if (place.minute !== undefined) calendar.minute = place.minute;
        target = undefined;
        // It came from outside, so it is not reported back.
        reported = placeNow();
        handle()?.show("jump", place.minute);
        touch();
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      // Reads every range, so that a store the application changes in place counts as well.
      () => loadedStates(props.load),
      (known) => {
        // From now on the application's own word on a retry counts, and what has arrived or failed is done.
        setRequests((before) =>
          before.filter(({ range }) => !isSettled(known, range)).map((request) => (request.again ? { ...request, again: false } : request)),
        );
        touch();
      },
      { defer: true },
    ),
  );
  onMount(touch);
  onCleanup(() => {
    gone = true;
    cancelRest();
    for (const { abort } of untrack(requests)) abort.abort();
  });
  return calendar;
};

/** Only the frame knows the size, so this is not part of what the views see. */
const sizes = new WeakMap<Calendar, (size: Size, top: () => number) => void>();
export const measureCalendar = (calendar: Calendar, size: Size, top: () => number): void => sizes.get(calendar)?.(size, top);
