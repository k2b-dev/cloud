import { type Accessor, batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import type { Calendar } from "../calendar";
import { columnOf, type Day, firstOfMonth, keyOfDay, type Month, monthLength, monthOfDay, startOfWeek, weekdayOf } from "../days";
import { isStill } from "../glide";
import { createPlaces } from "../places";
import { eventTone, type Tone, toneOf, toneStyle } from "../tones";
import type { ViewEntry, ViewProps } from "../view";
import { createYearPages, MIDDLE_PAGE, YEAR_PAGES, yearOf } from "../year-pages";
import { yearSize } from "../year-size";
import { yearMessages } from "./year-messages";

/** A year that stands in the document, with as many of its months as are drawn. */
type Year = { readonly year: number; readonly drawn: Accessor<number>; readonly setDrawn: (months: number) => void };

/**
 * At rest two years on both sides of the picture are drawn as well, the nearest first, so that a second turn finds one. So
 * many of their months come in one frame: more of the year right beside the picture, because the next turn needs it.
 */
const STOCK_A_FRAME = [2, 1] as const;
/** Further away than this a year is let go. */
const KEEP = 3;
const MONTHS = Array.from({ length: 12 }, (_, month) => month);
const COLUMNS = [0, 1, 2, 3, 4, 5, 6] as const;

/** A whole year at the height of the calendar, and the years below each other without an end. */
const YearView = (props: ViewProps) => {
  const { calendar } = props;
  let scroller!: HTMLDivElement;
  const createYear = (year: number, months: number): Year => {
    const [drawn, setDrawn] = createSignal(months);
    return { year, drawn, setDrawn };
  };
  const firstYears = calendar.measured() ? [] : [createYear(yearOf(calendar.from()), 12)];
  const places = createPlaces<Year>({
    class: "k2-tcal-year-place",
    count: YEAR_PAGES,
    before: MIDDLE_PAGE,
    first: firstYears,
    numberOf: ({ year }) => year,
    apart: 1,
    draw: (year) => (
      <section class="k2-tcal-year-page" data-year={year.year} aria-label={String(year.year)}>
        {/* All twelve are there from the start: a month that came beside others would have all of them styled again. */}
        <For each={MONTHS}>
          {(month) => (
            <section class="k2-tcal-year-month" data-month={year.year * 12 + month}>
              <Show when={month < year.drawn()}>
                <MonthOfYear calendar={calendar} month={year.year * 12 + month} />
              </Show>
            </section>
          )}
        </For>
      </section>
    ),
  });
  const room = () => calendar.size().height - calendar.size().head;
  const size = createMemo(() => yearSize(calendar.size().width, room(), calendar.phone()));

  onMount(() => {
    const standing = new Map<number, Year>();
    for (const year of firstYears) standing.set(year.year, year);

    places.stand(scroller);
    // They are few, and the browser snaps to the empty ones as well.
    places.complete();

    let cancelStock = () => {};
    /** The year of the first page. */
    let base = 0;
    const show = () => places.lay(base, standing.values());
    /** Draws some more months of a year; false when it has all of them. */
    const stand = (year: number, months: number): boolean => {
      const there = standing.get(year);
      if (there && there.drawn() === 12) return false;
      if (there) there.setDrawn(Math.min(12, there.drawn() + months));
      else {
        standing.set(year, createYear(year, months));
        show();
      }
      return true;
    };
    const stock = (from: number, to: number) => {
      cancelStock = calendar.clock.frame(() => {
        if (calendar.isHidden()) return;
        for (const [at, months] of STOCK_A_FRAME.entries()) {
          if (stand(to + at + 1, months) || stand(from - at - 1, months)) return stock(from, to);
        }
      });
    };
    const cellOf = (day: Day) => scroller.querySelector<HTMLElement>(`[data-day="${keyOfDay(day)}"]`);
    const pages = createYearPages({
      calendar,
      still: isStill,
      scroller,
      onBase(next) {
        base = next;
        show();
      },
      draw(from, to, resting) {
        cancelStock();
        if (calendar.isHidden()) return;
        batch(() => {
          for (let year = from; year <= to; year++) stand(year, 12);
          if (!resting) return;
          const far = [...standing.keys()].filter((year) => year < from - KEEP || year > to + KEEP);
          for (const year of far) standing.delete(year);
          if (far.length > 0) show();
        });
        if (resting) stock(from, to);
      },
      rested() {
        // Where years roll freely the chosen day can roll out of the picture. With the focus in the year it goes along.
        if (!size().loose || calendar.isHidden() || !document.activeElement?.matches("[data-day]")) return;
        if (!scroller.contains(document.activeElement)) return;
        const view = scroller.getBoundingClientRect();
        const shows = (cell: Element | null) => {
          const box = cell?.getBoundingClientRect();
          return box !== undefined && box.top >= view.top && box.bottom <= view.bottom;
        };
        if (shows(cellOf(calendar.day()))) return;
        const january = calendar.from();
        const day = MONTHS.map((month) => firstOfMonth(monthOfDay(january) + month)).find((first) => shows(cellOf(first)));
        if (day !== undefined) calendar.choose(day);
      },
    });
    let first = true;
    // Hidden it draws nothing and the browser scrolls nowhere, so it finds its place again once it shows.
    createEffect(
      on([calendar.measured, size, room, calendar.appeared], ([measured, next, height]) => {
        if (!measured) return;
        pages.resize(next, height, first);
        first = false;
      }),
    );
    const unwatch = calendar.moves(pages.brake);
    props.ready({
      show: pages.show,
      spotAt(at, exact) {
        const under = document.elementFromPoint(at.x, at.y);
        const day = under && scroller.contains(under) ? under.closest<HTMLElement>("[data-month]") : null;
        if (!day) return exact ? undefined : { day: calendar.day() };
        const date = under!.closest<HTMLElement>("[data-day]");
        const month = Number(day.dataset.month);
        if (date) return { day: firstOfMonth(month) + Number(date.dataset.date) - 1 };
        // Between the days of a month it is that month, with the chosen day where it has it.
        return { day: monthOfDay(calendar.day()) === month ? calendar.day() : firstOfMonth(month) };
      },
      rectOf: ({ day }) => cellOf(day)?.getBoundingClientRect(),
      rollAt: () => false,
      reveal: ({ day }) => pages.reveal(day),
      finish: pages.finish,
      get wheel() {
        return size().loose ? { rolls: pages.rolls } : { pages: { axis: "y" as const, swipe: pages.swipe } };
      },
      stretch: pages.stretch,
    });
    onCleanup(() => {
      cancelStock();
      unwatch();
      pages.dispose();
    });
  });

  return (
    <div class="k2-tcal-year-frame" data-first={calendar.measured() ? undefined : ""}>
      <div
        ref={scroller}
        class="k2-tcal-year"
        role="group"
        aria-label={calendar.props.label ?? calendar.words().messages.calendar}
        data-loose={calendar.measured() && size().loose ? "" : undefined}
        style={
          calendar.measured()
            ? {
                "--tcal-page": `${size().page}px`,
                "--tcal-months": size().columns,
                "--tcal-row": `${size().rowHeight}px`,
                "--tcal-mark": `${size().mark}px`,
              }
            : undefined
        }
      >
        {places.first()}
      </div>
    </div>
  );
};

/** What a day says of its entries: how many there are, and the color of the first. */
type Mark = { count: number; tone: Tone };

const MonthOfYear = (props: { calendar: Calendar; month: Month }) => {
  const { calendar, month } = props;
  const words = () => calendar.words();
  const first = firstOfMonth(month);
  const length = monthLength(month);
  const dates = Array.from({ length }, (_, at) => at);
  const index = month - Math.floor(month / 12) * 12;
  const marks = createMemo(
    () => {
      const found: (Mark | undefined)[] = dates.map((at) => {
        const count = calendar.props.omitted?.[keyOfDay(first + at)];
        return count ? { count, tone: toneOf(undefined) } : undefined;
      });
      const seen = new Set<string>();
      for (let week = startOfWeek(first, calendar.weekStart()); week < first + length; week += 7) {
        for (const entry of calendar.index().week(week)) {
          if (seen.has(entry.id)) continue;
          seen.add(entry.id);
          const tone = eventTone(entry.event);
          for (let day = Math.max(entry.first, first); day <= Math.min(entry.last, first + length - 1); day++) {
            const known = found[day - first];
            found[day - first] = known ? { ...known, count: known.count + 1 } : { count: 1, tone };
          }
        }
      }
      return found;
    },
    undefined,
    { equals: (a, b) => a.every((mark, at) => mark?.count === b[at]?.count && mark?.tone === b[at]?.tone) },
  );
  /** Only the month with the chosen day, and the one with today, hear when those change. */
  const inMonth = (day: Day) => (day >= first && day < first + length ? day : undefined);
  const chosen = createMemo(() => inMonth(calendar.day()));
  const today = createMemo(() => inMonth(calendar.today()));
  const name = () => words().month(month);
  return (
    <>
      <h3>
        <button
          type="button"
          data-open-month={keyOfDay(first)}
          aria-label={yearMessages(words().locale).openMonth({ month: name() })}
          tabindex="-1"
        >
          {words().months[index]}
          {index === 0 && <span class="k2-tcal-year-name"> {Math.floor(month / 12)}</span>}
        </button>
      </h3>
      <div class="k2-tcal-dates">
        {/* They never change, and a loop that watches them would be work for 1,300 elements when the year comes and goes. */}
        {COLUMNS.map((column) => {
          const weekday = () => words().shortWeekdays[(column + calendar.weekStart()) % 7]!;
          // "Wed" is as wide as a narrow day, where only its first letter stays.
          return (
            <span aria-hidden="true">
              {weekday().length > 2 ? weekday()[0] : weekday()}
              {weekday().length > 2 && <i>{weekday().slice(1)}</i>}
            </span>
          );
        })}
        {dates.map((at) => {
          const day = first + at;
          const key = keyOfDay(day);
          const mark = () => marks()[at];
          const label = () => {
            const count = mark()?.count;
            return (
              words().date(day, { weekday: "long" }) +
              (today() === day ? `, ${words().messages.today.toLowerCase()}` : "") +
              (count ? `, ${words().messages.events({ count })}` : "")
            );
          };
          return (
            <button
              type="button"
              class="k2-tcal-date k2-tcal-tone"
              data-day={key}
              data-date={at + 1}
              data-open-month={key}
              data-busy={mark() ? "" : undefined}
              data-weekend={weekdayOf(day) % 6 === 0 ? "" : undefined}
              aria-current={today() === day ? "date" : undefined}
              aria-label={label()}
              tabindex={chosen() === day ? 0 : -1}
              style={{
                ...(at === 0 && { "grid-column": String(columnOf(day, calendar.weekStart()) + 1) }),
                ...(mark() && toneStyle(mark()!.tone)),
              }}
            >
              {at + 1}
            </button>
          );
        })}
      </div>
    </>
  );
};

export const year: ViewEntry = { name: "year", view: YearView };
