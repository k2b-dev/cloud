import { batch, createComputed, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { BAND_ROWS, type Band, createBand } from "../band";
import type { Calendar } from "../calendar";
import { type Day, firstOfMonth, keyOfDay, monthOfDay, partsOfDay, startOfWeek, weekdayOf } from "../days";
import type { Entry } from "../entries";
import { entryMessages } from "../entry-messages";
import { EntryRows, timeWidths } from "../entry-rows";
import { isStill } from "../glide";
import { focusMonth, PHONE_WEEKDAYS_HEIGHT } from "../measures";
import { eventTone, toneOf, toneStyle } from "../tones";
import type { ViewEntry, ViewProps } from "../view";
import { dayWhen } from "../words";

/** Weeks ready on each side of the picture, and how far away they are let go. */
const STOCK = 6;
const KEEP = 16;
const MOST_DOTS = 3;
const COLUMNS = [0, 1, 2, 3, 4, 5, 6] as const;

/** A small month whose days carry dots, or one week of it, and below it the entries of the chosen day. */
const Phone = (props: ViewProps) => {
  const { calendar } = props;
  let head!: HTMLDivElement;
  let scroller!: HTMLDivElement;
  let snaps!: HTMLDivElement;
  const first = () => Array.from({ length: calendar.weeks() }, (_, row) => calendar.from() + 7 * row);
  /** The first days of the weeks that are drawn. */
  const [weeks, setWeeks] = createSignal<readonly Day[]>(calendar.measured() ? [] : first(), {
    equals: (a, b) => a.length === b.length && a.every((week, at) => week === b[at]),
  });
  /** The first row's week; nothing before the band stands. */
  const [base, setBase] = createSignal<Day>();
  /** What is in the picture right now, also while the band glides past it on the way to `calendar.from()`. */
  const [shown, setShown] = createSignal(
    { from: calendar.from(), weeks: calendar.weeks() },
    { equals: (a, b) => a.from === b.from && a.weeks === b.weeks },
  );
  const month = createMemo(() => (calendar.wholeMonth() ? focusMonth(shown().from, shown().weeks) : undefined));
  /** The one day where the Tab key stops. */
  const tabDay = createMemo(() => {
    const { from, weeks: count } = shown();
    const [day, inFocus] = [calendar.day(), month()];
    if (day >= from && day < from + 7 * count) return day;
    return inFocus === undefined ? from : Math.max(from, firstOfMonth(inFocus));
  });

  onMount(() => {
    let band: Band | undefined;
    let cancelStock = () => {};
    /** Whether the calendar was hidden when the band last drew. Every row then reads as the first one of all. */
    let hidden = false;
    /** What is in the picture at once, and the weeks around it in the next frame. */
    const fill = (stock: number) => {
      if (!band) return;
      const { from, weeks: count } = shown();
      const [least, most] = [from - 7 * stock, from + 7 * (count + stock)];
      const near = weeks().filter((week) => week >= from - 7 * KEEP && week <= from + 7 * (count + KEEP));
      const all = new Set(near);
      for (let week = least; week < most; week += 7) all.add(week);
      // The chosen day as well, so that the keyboard can stand on it before the band has glided there.
      const chosen = startOfWeek(calendar.day(), calendar.weekStart());
      if (chosen >= from - 7 * KEEP && chosen <= from + 7 * (count + KEEP)) all.add(chosen);
      setWeeks([...all].sort((a, b) => a - b));
    };
    // A week that stays can leave the page for a moment while others are put before it, and the browser then drops its focus.
    createComputed(
      on(
        weeks,
        () => {
          const focused = document.activeElement;
          if (!(focused instanceof HTMLElement) || !scroller.contains(focused)) return;
          queueMicrotask(() => {
            if (document.activeElement === document.body && focused.isConnected) focused.focus({ preventScroll: true });
          });
        },
        { defer: true },
      ),
    );
    const start = () => {
      const rows = document.createDocumentFragment();
      for (let row = 1; row <= BAND_ROWS; row++) {
        const snap = document.createElement("div");
        snap.style.gridRow = String(row);
        rows.append(snap);
      }
      snaps.replaceChildren(rows);
      band = createBand({
        clock: calendar.clock,
        still: isStill,
        scroller,
        head,
        headHeight: PHONE_WEEKDAYS_HEIGHT,
        // The rows keep their height, and what is left over belongs to the list below them.
        room: () => calendar.band().weeks * calendar.band().rowHeight,
        onBase: setBase,
        draw({ top, weeks: count }) {
          cancelStock();
          hidden = calendar.isHidden();
          if (hidden) return;
          const from = band!.weekAt(top);
          batch(() => {
            setShown({ from, weeks: count });
            fill(1);
          });
          cancelStock = calendar.clock.frame(() => calendar.isHidden() || fill(STOCK));
        },
        arrive(week, resting) {
          if (resting ? !calendar.isHidden() : !hidden) calendar.arrive(week, resting);
        },
        onMoved(rolled) {
          if (rolled) calendar.rolled(band?.began());
          calendar.placeWindow();
        },
      });
      return band;
    };
    // Hidden it draws nothing and the browser scrolls nowhere, so it finds its place again once it shows.
    createEffect(
      on([calendar.measured, calendar.band, calendar.appeared], ([measured, size]) => {
        if (measured) (band ?? start()).resize(size, calendar.from());
      }),
    );
    // Someone takes over in the middle of a glide: from here on it counts where they take it.
    const takeOver = () => {
      if (band?.take()) calendar.take();
    };
    const unwatch = calendar.moves(() => band?.brake());
    scroller.addEventListener("touchstart", takeOver, { passive: true });
    props.ready({
      show(how) {
        if (how === "glide") {
          band?.rollTo(calendar.from());
          fill(1);
        } else band?.place(calendar.from());
      },
      spotAt(at, exact) {
        if (!band) return undefined;
        const { left, column } = calendar.columns();
        const area = band.box();
        const inRow = Math.floor((at.x - area.left - left) / column);
        if (exact && (inRow < 0 || inRow > 6 || at.y < area.top || at.y >= area.bottom)) return undefined;
        const y = Math.min(Math.max(at.y, area.top), area.bottom - 1);
        return { day: band.weekAt(Math.floor(band.rowAt(y))) + Math.min(6, Math.max(0, inRow)) };
      },
      rectOf({ day, days = 1 }) {
        if (!band) return undefined;
        const { from, weeks: count } = shown();
        const begin = Math.max(day, from);
        if (begin >= Math.min(day + days, from + 7 * count)) return undefined;
        const { left, column } = calendar.columns();
        const row = band.rowOf(begin);
        const inRow = begin - band.weekAt(row);
        const width = Math.min(7 - inRow, day + days - begin) * column;
        return new DOMRect(band.box().left + left + inRow * column, band.edgeOfRow(row), width, band.rowHeight());
      },
      layerOf: ({ day }) =>
        scroller.querySelector<HTMLElement>(`[data-week="${keyOfDay(startOfWeek(day, calendar.weekStart()))}"]`) ?? undefined,
      rollAt(at, { time }) {
        // Below the month stands the list of the day, where nothing can be put down.
        const isBelow = band !== undefined && at !== undefined && at.y > band.box().bottom;
        const by = band?.rollAt(isBelow ? undefined : at, time, calendar.columns().left) ?? 0;
        if (by) calendar.roll(by);
        return by !== 0;
      },
      reveal({ day }) {
        calendar.begin();
        if (!band) return;
        const week = startOfWeek(day, calendar.weekStart());
        const [top, count] = [band.leadsTo(), calendar.weeks()];
        const to = week < top ? week : week >= top + 7 * count ? week - 7 * (count - 1) : undefined;
        if (to === undefined) return;
        band.place(to);
        calendar.arrive(to, true);
      },
      finish: (there) => band?.finish(there),
      wheel: {
        rolls(by) {
          takeOver();
          return band?.rolls(by) ?? false;
        },
      },
    });
    onCleanup(() => {
      cancelStock();
      unwatch();
      band?.dispose();
    });
  });

  return (
    <div
      class="k2-tcal-phone"
      data-first={calendar.measured() ? undefined : ""}
      data-weeks={calendar.measured() ? undefined : calendar.weeks()}
    >
      <div class="k2-tcal-small" role="grid" aria-label={calendar.props.label ?? calendar.words().messages.calendar}>
        <div ref={head} class="k2-tcal-weekdays" role="row">
          <For each={COLUMNS}>
            {(column) => {
              const weekday = () => (column + calendar.weekStart()) % 7;
              return (
                <span role="columnheader" aria-label={calendar.words().weekdays[weekday()]}>
                  {calendar.words().shortWeekdays[weekday()]}
                </span>
              );
            }}
          </For>
        </div>
        <div ref={scroller} class="k2-tcal-band" role="rowgroup">
          <div ref={snaps} class="k2-tcal-snaps" role="presentation" />
          <For each={weeks()}>
            {(week) => (
              <SmallWeek
                calendar={calendar}
                start={week}
                row={base() === undefined ? undefined : (week - base()!) / 7 + 1}
                month={month()}
                tabDay={tabDay()}
              />
            )}
          </For>
        </div>
      </div>
      <DayEntries calendar={calendar} />
    </div>
  );
};

type SmallWeekProps = { calendar: Calendar; start: Day; row: number | undefined; month: number | undefined; tabDay: Day };

/** The days that an entry has a dot on: those of its bar, or the one it begins on. */
const isOn = (entry: Entry, day: Day) => entry.first <= day && entry.last >= day;

/** One week: only numbers and up to three dots in different colors. */
const SmallWeek = (props: SmallWeekProps) => {
  const { calendar, start } = props;
  const entries = createMemo(() => calendar.index().week(start));
  const words = () => calendar.words();
  return (
    <div
      class="k2-tcal-week"
      role="row"
      data-week={keyOfDay(start)}
      style={props.row === undefined ? undefined : { "grid-row": String(props.row) }}
    >
      <For each={COLUMNS}>
        {(column) => {
          const day = start + column;
          const key = keyOfDay(day);
          const today = () => day === calendar.today();
          const own = createMemo(() => entries().filter((entry) => isOn(entry, day)));
          const count = () => own().length + (calendar.props.omitted?.[key] ?? 0);
          /** Events that are only counted have the color of one without a color, as in the year. */
          const dots = () =>
            own().length > 0
              ? [...new Set(own().map((entry) => eventTone(entry.event)))].slice(0, MOST_DOTS)
              : count() > 0
                ? [toneOf(undefined)]
                : [];
          const name = () =>
            [
              words().date(day, { weekday: "long" }),
              today() && words().messages.today.toLowerCase(),
              count() > 0 && words().messages.events({ count: count() }),
            ]
              .filter(Boolean)
              .join(", ");
          return (
            <div
              class="k2-tcal-day"
              role="gridcell"
              data-day={key}
              data-weekend={weekdayOf(day) % 6 === 0 ? "" : undefined}
              data-outside={props.month !== undefined && monthOfDay(day) !== props.month ? "" : undefined}
              data-today={today() ? "" : undefined}
              aria-label={name()}
              aria-current={today() ? "date" : undefined}
              aria-selected={calendar.day() === day ? "true" : "false"}
              tabindex={props.tabDay === day ? 0 : -1}
            >
              <span class="k2-tcal-number">{partsOfDay(day)[2]}</span>
              <Show when={count() > 0}>
                <span class="k2-tcal-dots">
                  <For each={dots()}>{(tone) => <i class="k2-tcal-dot k2-tcal-tone" style={toneStyle(tone)} />}</For>
                </span>
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
};

/** All entries of the chosen day. New data leaves the list where it was scrolled to. */
const DayEntries = (props: { calendar: Calendar }) => {
  const { calendar } = props;
  let list!: HTMLDivElement;
  const words = () => calendar.words();
  const t = () => entryMessages(words().locale);
  const entries = createMemo(() => calendar.index().day(calendar.day()));
  const omitted = () => calendar.props.omitted?.[keyOfDay(calendar.day())] ?? 0;
  const loaded = () => calendar.isLoaded(calendar.day());
  /** The day whose list stands there. A hidden one cannot scroll, so another day begins at its top once it shows. */
  let listed = calendar.day();
  createEffect(
    on(
      [calendar.day, calendar.appeared],
      ([day]) => {
        if (day === listed || calendar.isHidden()) return;
        listed = day;
        list.scrollTo({ top: 0, behavior: "instant" });
      },
      { defer: true },
    ),
  );
  return (
    <section class="k2-tcal-chosen" aria-label={words().date(calendar.day(), { weekday: "long", year: false })}>
      <h3>{words().date(calendar.day(), { weekday: "long", year: false })}</h3>
      <div ref={list} class="k2-tcal-chosen-list" style={timeWidths(words())}>
        <EntryRows entries={entries()} when={(entry) => dayWhen(words(), entry, calendar.day())} />
        <Show when={omitted() > 0}>
          <button type="button" class="k2-tcal-rest" data-more={keyOfDay(calendar.day())}>
            {words().messages.more({ count: omitted() })}
          </button>
        </Show>
        <Show
          when={loaded()}
          fallback={
            <Show when={calendar.loading() === "failed"} fallback={<p role="status">{words().messages.loading}</p>}>
              <p role="alert">
                {t().dayNotLoaded}{" "}
                <button type="button" onClick={() => calendar.retry()}>
                  {words().messages.retry}
                </button>
              </p>
            </Show>
          }
        >
          <Show when={entries().length === 0 && omitted() === 0}>
            <p>{t().noEvents}</p>
          </Show>
        </Show>
      </div>
    </section>
  );
};

export const phone: ViewEntry = { name: "phone", view: Phone };
