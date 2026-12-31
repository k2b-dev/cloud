import {
  type Accessor,
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { type Calendar, useCalendar } from "../calendar";
import { ROW_PITCH } from "../cards";
import { clamp, DAY_MINUTES, type Day, dayOfMinute, keyOfDay, partsOfDay, weekdayOf } from "../days";
import { createEdgeSteps, edgeOf, edgeScroll, PAGE_PACE } from "../edge";
import { EntryLink } from "../entry";
import { isStill } from "../glide";
import { createHourPages, type DrawHow, HOUR_PAGES, type HourPages, MIDDLE_PAGE } from "../hour-pages";
import { hoursMessages } from "../hours-messages";
import {
  besideIn,
  firstTaskStyle,
  fitsStyle,
  type HourItem,
  type HourMore,
  isLow,
  NAMES_HEIGHT,
  planFirstHours,
  planHours,
  planWholeDays,
  sameHourItem,
  sameHourMore,
  spotStyle,
  topHeight,
} from "../hours-plan";
import type { Placed } from "../lanes";
import { openingMinute } from "../measures";
import { createPlaces } from "../places";
import { laidOut, shownAt } from "../scale";
import type { ViewEntry, ViewProps } from "../view";

/** A day or a week that is drawn. */
type Page = {
  readonly start: Day;
  /** For each of its days the height of an hour that its entries are laid out for, or 0 before they are drawn. */
  readonly heights: Accessor<readonly number[]>;
  readonly setHeights: (heights: readonly number[]) => void;
  /** Its days in the order they are drawn. One that was drawn goes to the end, so that none stays behind. */
  readonly order: number[];
};

const createPage = (start: Day, heights: readonly number[], backward = false): Page => {
  const [now, setNow] = createSignal(heights);
  const order = heights.map((_, column) => column);
  return { start, heights: now, setHeights: setNow, order: backward ? order.reverse() : order };
};
/** So many days a frame are drawn, or laid out for another height, because a whole week at once holds up the movement. */
const DAYS_A_FRAME = 2;

/** Pages this far beside the picture are let go. */
const KEEP = 2;
/** Labels of the hours closer than this to the time it is give way to it. */
const NEAR_NOW = 15;
/** How close to the sides something that is carried turns the page. */
const SIDE = 10;
/** From this height of an hour on there is room for the half ones as well. */
const HALVES = 88;
const FIRST_HOUR = 9;
/** Px around the entries for whole days: above the first lane, and beside them. */
const LANES_TOP = 3;
const RIGHT = 3;
const HALF_HOURS = Array.from({ length: 47 }, (_, index) => (index + 1) * 30);

const share = (minute: number) => `${(minute / DAY_MINUTES) * 100}%`;
const omittedOf = (calendar: Calendar, start: Day, days: number) =>
  Array.from({ length: days }, (_, column) => calendar.props.omitted?.[keyOfDay(start + column)] ?? 0);

/** Day and week with their hours: endless pages side by side that one scroller holds. */
const Hours = (props: ViewProps) => {
  const { calendar } = props;
  const days = calendar.step() === "day" ? 1 : 7;
  const words = () => hoursMessages(calendar.words().locale);
  let root!: HTMLDivElement;
  let scroller!: HTMLDivElement;
  let head!: HTMLDivElement;
  let net!: HTMLDivElement;
  let times!: HTMLDivElement;
  let snaps!: HTMLDivElement;
  let headPlaces!: HTMLDivElement;
  let hourPlaces!: HTMLDivElement;

  const firstPage = createPage(calendar.from(), Array<number>(days).fill(calendar.hourHeight()));
  /** The first day of the first page; nothing before the pages stand. */
  const [base, setBase] = createSignal<Day>();
  const pageOf = (start: Day) => (base() === undefined ? 0 : (start - base()!) / days);
  /** What the height of an hour changes beside the entries. Each of them changes a few times in a whole gesture at most. */
  const [scale, setScale] = createSignal<"low" | "halves" | undefined>(scaleOf(calendar.hourHeight()));
  const nowOfDay = () => calendar.now() - calendar.today() * DAY_MINUTES;
  const showsToday = createMemo(() => calendar.today() >= calendar.from() && calendar.today() < calendar.from() + days);
  /** The label that gives way to the time it is. */
  const nearNow = (hourHeight: number) =>
    untrack(showsToday)
      ? HALF_HOURS.find(
          (minute) =>
            minute % (hourHeight >= HALVES ? 30 : isLow(hourHeight) ? 120 : 60) === 0 &&
            (Math.abs(minute - untrack(nowOfDay)) / 60) * hourHeight < NEAR_NOW,
        )
      : undefined;
  const [yielding, setYielding] = createSignal(nearNow(calendar.hourHeight()));
  /** The hour where the keyboard stands, on the chosen day. */
  const [cursor, setCursor] = createSignal(FIRST_HOUR);
  const frontHead = createMemo(() => {
    const start = calendar.from();
    return topHeight(planWholeDays(calendar.index().week(start), start, days, omittedOf(calendar, start, days)).lanes);
  });

  /**
   * A page comes and goes inside of a place that stays. Were the pages beside each other, the browser would work out the
   * styles of all of them again whenever one goes.
   */
  const placesFor = (draw: (page: Page) => JSX.Element) =>
    createPlaces<Page>({
      class: "k2-tcal-page-place",
      count: HOUR_PAGES,
      before: MIDDLE_PAGE,
      first: [firstPage],
      numberOf: (page) => page.start,
      apart: days,
      draw,
    });
  const heads = placesFor((page) => <Heads start={page.start} days={days} page={pageOf(page.start)} />);
  const columns = placesFor((page) => <Columns page={page} days={days} at={pageOf(page.start)} />);

  onMount(() => {
    const snapping = document.createDocumentFragment();
    for (let page = 0; page < HOUR_PAGES; page++) {
      const place = document.createElement("div");
      place.style.left = `calc(var(--tcal-left) + ${page} * var(--tcal-page))`;
      snapping.append(place);
    }
    snaps.replaceChildren(snapping);
    heads.stand(headPlaces);
    columns.stand(hourPlaces);
    for (const places of [heads, columns]) places.complete();

    const toCursor = () => root.querySelector<HTMLElement>("[data-hour]")?.focus({ preventScroll: true });
    const standing = new Map<Day, Page>([[firstPage.start, firstPage]]);
    let cancelFill: (() => void) | undefined;
    let engine: HourPages;
    /** Makes room for a page. The side of it that comes in first is drawn first. */
    const stand = (start: Day): boolean => {
      if (standing.has(start)) return false;
      standing.set(start, createPage(start, Array<number>(days).fill(0), start < untrack(calendar.from)));
      return true;
    };
    /** The first day that the places stand for. */
    let laid: Day | undefined;
    const show = () => {
      laid = untrack(base)!;
      for (const places of [heads, columns]) places.lay(laid, standing.values());
    };
    /** The pages to fill: those in the picture, and at rest the ones beside it. */
    let wanted: readonly Day[] = [];
    const fill = () => {
      cancelFill = undefined;
      const height = engine.hour();
      const isDone = (page: Page | undefined) => page?.heights().every((of) => of === height) ?? false;
      const start = untrack(() => wanted.find((day) => !isDone(standing.get(day))));
      if (start === undefined) return;
      batch(() => {
        if (stand(start)) show();
        const { heights, setHeights, order } = standing.get(start)!;
        const next = [...untrack(heights)];
        for (const column of order.filter((at) => next[at] !== height).slice(0, DAYS_A_FRAME)) {
          next[column] = height;
          order.push(...order.splice(order.indexOf(column), 1));
        }
        setHeights(next);
      });
      cancelFill = calendar.clock.frame(fill);
    };
    const draw = (from: Day, to: Day, how: DrawHow) => {
      const shown: Day[] = [];
      for (let start = from; start <= to; start += days) shown.push(start);
      wanted = how === "moving" ? shown : [...shown, to + days, from - days];
      batch(() => {
        let changed = false;
        for (const start of shown) {
          changed = stand(start) || changed;
          if (how === "now") standing.get(start)!.setHeights(Array<number>(days).fill(engine.hour()));
        }
        for (const start of standing.keys()) {
          if (start < from - KEEP * days || start > to + KEEP * days) changed = standing.delete(start) || changed;
        }
        if (changed || laid !== untrack(base)) show();
      });
      cancelFill ??= calendar.clock.frame(fill);
      // The page that had the focus stands beside the picture now, hidden from everyone.
      if (how !== "moving" && document.activeElement?.closest("[aria-hidden]") && root.contains(document.activeElement)) toCursor();
    };
    engine = createHourPages({
      calendar,
      still: isStill,
      scroller,
      head,
      net,
      days,
      headHeight: () => untrack(frontHead),
      onBase: setBase,
      draw,
      onHour(hourHeight) {
        setScale(scaleOf(hourHeight));
        setYielding(nearNow(hourHeight));
        // The places are shares of the height and go along at once. What fits into a block follows a few frames later, and
        // the pages beside this one once the height rests.
        wanted = [untrack(calendar.from)];
        cancelFill ??= calendar.clock.frame(fill);
      },
    });

    let opened = false;
    let height = 0;
    /** Where the hours open, and where "Today" leads. */
    const opening = () =>
      openingMinute({
        today: showsToday(),
        minute: nowOfDay(),
        room: height - frontHead(),
        hourHeight: clamp(calendar.hourHeight(), Math.floor((height - frontHead()) / 24), Number.POSITIVE_INFINITY),
      });
    /** "Today" leads to where the hours open. The keys go on there, and so does a focus in the hours that would not show. */
    const standAtNow = () => {
      const hour = engine.hour();
      const top = opening() / 60;
      const bottom = top + (height - frontHead()) / hour;
      setCursor(clamp(Math.floor(nowOfDay() / 60), Math.ceil(top), Math.max(Math.ceil(top), Math.floor(bottom) - 1)));
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement) || !net.contains(focused)) return;
      const { offsetTop, offsetHeight } = focused;
      if (offsetTop + offsetHeight <= top * hour || offsetTop >= bottom * hour) toCursor();
    };
    createEffect(
      on([calendar.measured, calendar.columns, calendar.size, calendar.appeared], ([measured, { left, column }], before) => {
        // Hidden nothing has a size and the browser scrolls nowhere, so it finds its place again once it shows.
        if (!measured || calendar.isHidden()) return;
        root.style.setProperty("--tcal-left", `${left}px`);
        root.style.setProperty("--tcal-column", `${column}px`);
        height = scroller.clientHeight;
        const open = calendar.props.open === undefined ? undefined : calendar.index().get(calendar.props.open);
        const minuteOfOpen =
          open && !open.bar && open.first >= calendar.from() && open.first < calendar.from() + days ? open.from % DAY_MINUTES : -1;
        const wasShown = before && opened && minuteOfOpen >= 0 && isShown(minuteOfOpen);
        if (!opened && calendar.minute === undefined) calendar.openAt(opening());
        opened = true;
        engine.resize({ width: days * column, height });
        // The entry that the page has open stays in the picture when it gets smaller.
        if (wasShown) engine.revealHour(minuteOfOpen);
      }),
    );
    const isShown = (minute: number) => {
      const y = engine.yOf(minute);
      return y >= engine.headEnd() && y < engine.box().height;
    };
    createEffect(on(frontHead, () => opened && engine.settle(), { defer: true }));
    createEffect(on([showsToday, nowOfDay], () => setYielding(nearNow(engine.hour())), { defer: true }));

    /* ---- The column with the times: dragging it makes the hours taller or flatter ---- */
    const PULL = 170;
    const LEAST = 2;
    let pull: { id: number; y: number; hour: number; at?: number; frame?: () => void; release?: () => void } | undefined;
    const pullTo = () => {
      if (!pull?.release) return;
      pull.frame = undefined;
      engine.stretchTo(pull.hour * Math.exp((pull.at! - pull.y) / PULL));
    };
    const endPull = () => {
      const ended = pull;
      if (!ended) return;
      ended.frame?.();
      pullTo();
      pull = undefined;
      if (!ended.release) return;
      delete root.dataset.lifting;
      engine.letGo();
      ended.release();
    };
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || !event.isPrimary) return;
      engine.finish();
      pull = { id: event.pointerId, y: event.clientY, hour: engine.hour() };
      times.setPointerCapture(event.pointerId);
    };
    const onPull = (event: PointerEvent) => {
      if (event.pointerId !== pull?.id) return;
      if (!pull.release) {
        if (Math.abs(event.clientY - pull.y) < LEAST) return;
        engine.hold({ x: event.clientX, y: pull.y });
        root.dataset.lifting = "";
        pull.release = calendar.hold();
      }
      pull.at = event.clientY;
      // The time under the pointer goes along with it.
      engine.moveHeld(event.clientY);
      pull.frame ??= calendar.clock.frame(pullTo);
    };
    const onReset = (event: MouseEvent) => engine.reset({ x: event.clientX, y: event.clientY });
    times.addEventListener("pointerdown", onDown);
    times.addEventListener("pointermove", onPull);
    times.addEventListener("pointerup", endPull);
    times.addEventListener("pointercancel", endPull);
    times.addEventListener("lostpointercapture", endPull);
    times.addEventListener("dblclick", onReset);
    // While someone drags, Safari scrolls sideways by itself, and another week would stand there. It does not once the press
    // is taken from it. It then sets no focus either, so that happens here.
    const onPress = (event: MouseEvent) => {
      if (event.button !== 0 || !(event.target instanceof Element) || event.target.closest("[data-entry]")) return;
      event.preventDefault();
      window.focus();
      const pressed = event.target.closest<HTMLElement>("button, [tabindex]");
      if (pressed) return pressed.focus({ preventScroll: true });
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      // Nothing holds the focus while it is pressed. Afterwards the keys go on in the hours.
      const letGo = () => document.activeElement === document.body && root.isConnected && toCursor();
      document.addEventListener("mouseup", letGo, { once: true });
    };
    root.addEventListener("mousedown", onPress);

    const unwatch = [calendar.moves(endPull), calendar.moves(engine.brake)];

    const edge = createEdgeSteps(PAGE_PACE);
    const startOfPage = (day: Day): Day => calendar.from() + Math.floor((day - calendar.from()) / days) * days;
    props.ready({
      // Before it was ever seen it has no place yet, and finds the one of the calendar then.
      show(how, minute) {
        if (!opened) return;
        engine.show(how, minute === "now" ? () => untrack(opening) : minute);
        if (minute === "now") untrack(standAtNow);
      },
      spotAt(at, exact) {
        const { left, column } = calendar.columns();
        const box = engine.box();
        const { x, y } = laidOut(scroller, at);
        const [across, down, width] = [x - box.left - left, y - box.top, days * column];
        if (exact && (across < 0 || across >= width || down < NAMES_HEIGHT || at.y >= box.bottom)) return undefined;
        const inside = engine.at(clamp(across, 0, width - 1), clamp(down, 0, scroller.offsetHeight));
        // While a page glides in, the days of the one it takes the place of are in the picture as well.
        const beside = Math.floor(inside.x / column);
        const day = calendar.from() + (Math.abs(engine.shift()) > 1 ? beside : clamp(beside, 0, days - 1));
        if (down < engine.headEnd()) return { day };
        return { day, minute: clamp(inside.minute, 0, DAY_MINUTES - 1) };
      },
      rectOf({ day, days: count = 1, from, to }) {
        const { left, column } = calendar.columns();
        const end = day + (from === undefined ? count : 1);
        const placeOfPage = (start: Day) => engine.shift() + (start - calendar.from()) * column;
        let start = startOfPage(day);
        while (start < end && Math.abs(placeOfPage(start)) >= days * column) start += days;
        if (start >= end) return undefined;
        const [first, last] = [Math.max(day, start), Math.min(end, start + days)];
        const box = engine.box();
        const [top, bottom] =
          from === undefined ? [NAMES_HEIGHT, engine.headEnd()] : [engine.yOf(from), engine.yOf(to ?? Math.min(DAY_MINUTES, from + 60))];
        const piece = new DOMRect(box.left + left + placeOfPage(first), box.top + top, (last - first) * column, bottom - top);
        return shownAt(scroller, piece);
      },
      layerOf: ({ day, from }) =>
        root.querySelector<HTMLElement>(
          from === undefined
            ? `.k2-tcal-heads[data-start="${keyOfDay(startOfPage(day))}"]`
            : `.k2-tcal-hour-page > [data-day="${keyOfDay(day)}"]`,
        ) ?? undefined,
      rollAt(at, { time, ms }) {
        if (!at) return edge.due(0, time);
        const { x, y } = at;
        const box = engine.box();
        const side = edgeOf(x, box.left + calendar.columns().left, box.right, SIDE);
        const turns = edge.due(side, time);
        if (turns) calendar.turn(side);
        const by = edgeScroll(y, box.top + engine.headEnd(), box.bottom, ms);
        return (by !== 0 && engine.rollBy(by)) || turns;
      },
      reveal({ day, minute }) {
        // A glide that also rolls to a time would take the picture away from this one, so it ends. One to a page goes on.
        calendar.begin(engine.rollsToTime());
        if (day < calendar.from() || day >= calendar.from() + days) calendar.goTo(day);
        if (minute === undefined) return;
        setCursor(clamp(Math.floor(minute / 60), 0, 23));
        engine.revealHour(Math.floor(minute / 60) * 60);
      },
      stand(minute) {
        setCursor(clamp(Math.floor(minute / 60), 0, 23));
        toCursor();
      },
      finish: (there) => engine.finish(there),
      wheel: { pages: { axis: "x", swipe: engine.swipe }, rolls: engine.rolls },
      stretch: {
        hold: (at) => engine.hold("day" in at ? undefined : at),
        size: engine.hour,
        limits: engine.limits,
        to: engine.stretchTo,
        rest() {
          engine.letGo();
          return undefined;
        },
      },
    });
    onCleanup(() => {
      for (const stop of unwatch) stop();
      endPull();
      cancelFill?.();
      engine.dispose();
    });
  });

  /** Only the first picture: where the hours begin, in px for the style sheet, which knows the height. */
  const opens = () => {
    const at = (minute: number) => `${minute / 60} * var(--tcal-hour)`;
    if (calendar.minute !== undefined) return at(calendar.minute);
    const morning = at(openingMinute({ today: false, minute: 0, room: 0, hourHeight: calendar.hourHeight() }));
    return showsToday() ? `max(${morning}, ${at(nowOfDay())} - (var(--tcal-room) - 90px))` : morning;
  };
  return (
    <div
      ref={root}
      class="k2-tcal-hours"
      role="grid"
      aria-label={calendar.props.label ?? calendar.words().messages.calendar}
      data-first={calendar.measured() ? undefined : ""}
      data-scale={scale()}
      data-days={days}
      style={{
        "--tcal-days": days,
        ...(!calendar.measured() && {
          "--tcal-head": `${frontHead()}px`,
          "--tcal-wanted": `${calendar.hourHeight()}px`,
        }),
      }}
    >
      <div ref={scroller} class="k2-tcal-hours-scroll" role="presentation">
        <div class="k2-tcal-hours-pages" role="presentation">
          <div class="k2-tcal-corner" aria-hidden="true" style={{ height: `${frontHead()}px`, "margin-bottom": `${-frontHead()}px` }}>
            <span>{words().wholeDay}</span>
          </div>
          <div ref={head} class="k2-tcal-hours-head" role="rowgroup">
            <div ref={headPlaces} class="k2-tcal-page-places" role="presentation">
              {heads.first()}
            </div>
          </div>
          <div ref={net} class="k2-tcal-net" role="rowgroup" style={{ "--tcal-opens": calendar.measured() ? undefined : opens() }}>
            <div ref={times} class="k2-tcal-times" aria-hidden="true" title={words().stretch}>
              <For each={HALF_HOURS}>
                {(minute) => (
                  <span
                    data-half={minute % 60 ? "" : undefined}
                    data-odd={minute % 120 === 60 ? "" : undefined}
                    data-yields={yielding() === minute ? "" : undefined}
                    style={{ top: share(minute) }}
                  >
                    {minute % 60 ? calendar.words().narrowTime(minute) : calendar.words().time(minute)}
                  </span>
                )}
              </For>
              <b data-shown={showsToday() ? "" : undefined} style={{ top: `clamp(8px, ${share(nowOfDay())}, 100% - 8px)` }}>
                {calendar.words().narrowTime(nowOfDay())}
              </b>
            </div>
            <div class="k2-tcal-lines" role="presentation">
              <For each={HALF_HOURS}>{(minute) => <i data-half={minute % 60 ? "" : undefined} style={{ top: share(minute) }} />}</For>
            </div>
            <div ref={snaps} class="k2-tcal-page-snaps" role="presentation" />
            <div class="k2-tcal-cursor-row" role="row">
              <div
                class="k2-tcal-cursor"
                role="gridcell"
                tabindex="0"
                aria-selected="true"
                aria-label={`${calendar.words().date(calendar.day(), { weekday: "long" })}, ${calendar.words().time(cursor() * 60)}`}
                data-day={keyOfDay(calendar.day())}
                data-hour={cursor()}
                style={{
                  left: `calc(var(--tcal-left) + ${pageOf(calendar.from())} * var(--tcal-page) + ${calendar.day() - calendar.from()} * var(--tcal-column))`,
                  top: share(cursor() * 60),
                }}
              />
            </div>
            <div ref={hourPlaces} class="k2-tcal-page-places" role="presentation">
              {columns.first()}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const scaleOf = (hourHeight: number) => (isLow(hourHeight) ? "low" : hourHeight >= HALVES ? "halves" : undefined);
const leftOfPage = (page: number) => `calc(var(--tcal-left) + ${page} * var(--tcal-page))`;

/** The names of the days and their entries for whole days. */
const Heads = (props: { start: Day; days: number; page: number }) => {
  const calendar = useCalendar();
  const { start, days } = props;
  const list = Array.from({ length: days }, (_, column) => start + column);
  const front = () => calendar.from() === start;
  const words = () => hoursMessages(calendar.words().locale);
  const opens = () => days > 1 && calendar.offered().includes("day");
  const plan = createMemo(() => planWholeDays(calendar.index().week(start), start, days, omittedOf(calendar, start, days)));
  return (
    <div
      class="k2-tcal-heads"
      role="presentation"
      data-start={keyOfDay(start)}
      data-front={front() ? "" : undefined}
      aria-hidden={front() ? undefined : "true"}
      style={{ left: leftOfPage(props.page) }}
    >
      <div class="k2-tcal-names" role="row">
        <For each={list}>
          {(day) => {
            const name = () => calendar.words().date(day, { weekday: "long" });
            const inside = () => (
              <>
                <span>{calendar.words().shortWeekdays[weekdayOf(day)]}</span>
                <span class="k2-tcal-number">{partsOfDay(day)[2]}</span>
              </>
            );
            return (
              <div
                role="columnheader"
                aria-label={name()}
                data-weekend={weekdayOf(day) % 6 === 0 ? "" : undefined}
                data-today={calendar.today() === day ? "" : undefined}
              >
                <Show when={opens()} fallback={<span class="k2-tcal-name">{inside()}</span>}>
                  <button
                    type="button"
                    class="k2-tcal-name"
                    tabindex="-1"
                    data-open-day={keyOfDay(day)}
                    aria-label={`${name()}, ${words().openDay}`}
                    title={words().openDay}
                  >
                    {inside()}
                  </button>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
      <div class="k2-tcal-whole-days" role="row" style={{ height: `${topHeight(plan().lanes) - NAMES_HEIGHT}px` }}>
        <For each={list}>
          {(day, column) => {
            const items = createMemo(
              () => new Map(plan().shown.flatMap((item) => (item.from === column() ? [[item.entry.id, item]] : []))),
            );
            return (
              <div
                class="k2-tcal-whole-day"
                role="gridcell"
                data-day={keyOfDay(day)}
                aria-label={`${calendar.words().date(day, { weekday: "long" })}, ${words().wholeDay}`}
              >
                <Same items={items()} same={samePlaced}>
                  {(item) => (
                    <EntryLink
                      entry={item().entry}
                      look={item().entry.task ? "line" : "bar"}
                      days={item().to - item().from + 1}
                      before={item().before && !item().entry.task}
                      after={item().after && !item().entry.task}
                      tab={front() && calendar.day() >= start + item().from && calendar.day() <= start + item().to}
                      style={{
                        top: `${LANES_TOP + item().lane * ROW_PITCH}px`,
                        left: `${item().before ? 0 : RIGHT}px`,
                        width: `calc(${item().to - item().from + 1} * (100% + 1px) - ${(item().before ? 0 : RIGHT) + 1 + (item().after ? 0 : RIGHT)}px)`,
                      }}
                    />
                  )}
                </Same>
                <Show when={plan().hidden[column()]}>
                  {(count) => (
                    <button
                      type="button"
                      class="k2-tcal-more"
                      data-more={keyOfDay(day)}
                      aria-label={moreName(calendar, count(), day)}
                      tabindex={front() && calendar.day() === day ? 0 : -1}
                      style={{ top: `${LANES_TOP + plan().moreLane * ROW_PITCH}px` }}
                    >
                      <span>{calendar.words().messages.more({ count: count() })}</span>
                      <span aria-hidden="true">+{count()}</span>
                    </button>
                  )}
                </Show>
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
};

const moreName = (calendar: Calendar, count: number, day: Day) =>
  calendar.words().messages.moreOn({ count, day: calendar.words().date(day, { weekday: "long", year: false }) });
const samePlaced = (a: Placed, b: Placed) =>
  a.entry === b.entry && a.from === b.from && a.to === b.to && a.lane === b.lane && a.before === b.before && a.after === b.after;

/** Draws items by their key: one that only changes keeps its element, so that a click or the focus on it stays. */
const Same = <Item,>(props: {
  items: ReadonlyMap<string, Item>;
  same: (a: Item, b: Item) => boolean;
  children: (item: Accessor<NonNullable<Item>>) => ReturnType<typeof EntryLink>;
}) => {
  const keys = createMemo(() => [...props.items.keys()], undefined, {
    equals: (a, b) => a.length === b.length && a.every((key, at) => key === b[at]),
  });
  return (
    <For each={keys()}>
      {(key) => {
        // One that is about to go away keeps what it was.
        const item = createMemo((last: Item | undefined) => props.items.get(key) ?? last, undefined, {
          equals: (a, b) => a === b || (!!a && !!b && props.same(a, b)),
        });
        return <Show when={item()}>{(shown) => props.children(shown)}</Show>;
      }}
    </For>
  );
};

/** The hours of the days of one page. */
const Columns = (props: { page: Page; days: number; at: number }) => {
  const calendar = useCalendar();
  const { page, days } = props;
  const { start } = page;
  const front = () => calendar.from() === start;
  const today = () => calendar.today();
  const nowTop = () => share(calendar.now() - dayOfMinute(calendar.now()) * DAY_MINUTES);
  return (
    <div
      class="k2-tcal-hour-page"
      role="row"
      data-front={front() ? "" : undefined}
      aria-hidden={front() ? undefined : "true"}
      style={{ left: leftOfPage(props.at) }}
    >
      <For each={Array.from({ length: days }, (_, column) => start + column)}>
        {(day, column) => <HourDay day={day} hourHeight={page.heights()[column()]!} front={front()} />}
      </For>
      <Show when={days > 1 && today() >= start && today() < start + days}>
        <div class="k2-tcal-now-week" role="presentation" style={{ top: nowTop() }} />
      </Show>
    </div>
  );
};

const NOTHING = { items: [], more: [] };

const HourDay = (props: { day: Day; hourHeight: number; front: boolean }) => {
  const calendar = useCalendar();
  const { day } = props;
  const key = keyOfDay(day);
  const week = createMemo(() => calendar.index().week(day));
  const room = createMemo(() => besideIn(calendar.columns().column));
  const hourHeight = createMemo(() => props.hourHeight);
  const keep = createMemo(() => {
    const moved = calendar.moved();
    return moved && moved.first <= day && moved.until >= day ? moved.id : undefined;
  });
  const plan = createMemo(() => {
    if (hourHeight() === 0) return NOTHING;
    return calendar.measured()
      ? planHours(week(), day, { hourHeight: hourHeight(), room: room(), keep: keep() })
      : planFirstHours(week(), day, hourHeight());
  });
  const items = createMemo(() => new Map(plan().items.map((item) => [item.entry.id + (item.fits ? ` ${item.fits}` : ""), item])));
  const more = createMemo(() => new Map(plan().more.map((item) => [`${item.from} ${item.fits ?? ""}`, item])));
  const change = createMemo(() => calendar.zone().changeOn(day));
  const today = () => calendar.today() === day;
  const tab = createMemo(() => props.front && calendar.day() === day);
  const name = () => {
    const t = calendar.words();
    return t.date(day, { weekday: "long" }) + (today() ? `, ${t.messages.today.toLowerCase()}` : "");
  };
  return (
    <div class="k2-tcal-hour-day" role="gridcell" data-day={key} aria-label={name()} aria-current={today() ? "date" : undefined}>
      <Show when={change()}>
        {(changed) => {
          const times = () => ({ from: changed().from - day * DAY_MINUTES, to: changed().to - day * DAY_MINUTES });
          const words = () => hoursMessages(calendar.words().locale);
          const missing = () => changed().kind === "missing";
          return (
            <div
              class="k2-tcal-clock-change"
              data-kind={changed().kind}
              title={missing() ? words().forwardHint(times()) : words().backHint(times())}
              style={{ top: `calc(${share(times().from)} + 1px)`, height: `calc(${share(times().to - times().from)} - 1px)` }}
            >
              <span>{missing() ? words().forward : words().back}</span>
            </div>
          );
        }}
      </Show>
      <Same items={items()} same={sameHourItem}>
        {(item: Accessor<HourItem>) => (
          <EntryLink
            entry={item().entry}
            look={item().entry.task ? "due" : "block"}
            lines={item().lines}
            place={item().place}
            before={item().before}
            after={item().after}
            fits={item().fits}
            tiny={item().tiny}
            above={item().above && calendar.measured()}
            tab={tab()}
            style={{
              ...fitsStyle(item().fits),
              ...(item().entry.task && !calendar.measured() ? firstTaskStyle(item()) : spotStyle(item(), item().entry.task)),
              "--tcal-lines": item().lines,
              "--tcal-narrow-lines": item().narrowLines,
            }}
          />
        )}
      </Same>
      <Same items={more()} same={sameHourMore}>
        {(item: Accessor<HourMore>) => (
          <button
            type="button"
            class="k2-tcal-hour-more"
            data-more={key}
            data-fits={item().fits}
            data-flat={item().flat ? "" : undefined}
            aria-label={moreName(calendar, item().count, day)}
            tabindex={tab() ? 0 : -1}
            style={{ ...spotStyle(item(), false), ...fitsStyle(item().fits) }}
          >
            +{item().count}
          </button>
        )}
      </Same>
      <Show when={today()}>
        <div class="k2-tcal-now" role="presentation" style={{ top: share(calendar.now() - day * DAY_MINUTES) }} />
      </Show>
    </div>
  );
};

export const hours: ViewEntry = { name: "hours", view: Hours };
