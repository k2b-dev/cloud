import {
  type Accessor,
  batch,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  Index,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { tipText } from "../../tips";
import { BAND_ROWS, type Band, createBand, MIDDLE_ROW } from "../band";
import { useCalendar } from "../calendar";
import { rowsIn } from "../cards";
import { type Day, firstOfMonth, keyOfDay, monthOfDay, partsOfDay, startOfWeek, weekdayOf, weekNumberOf } from "../days";
import { EntryLink } from "../entry";
import { entryMessages } from "../entry-messages";
import { isStill } from "../glide";
import { bandSize, focusMonth, showsCards, topWeekFor, WEEKDAYS_HEIGHT } from "../measures";
import { createPlaces } from "../places";
import { createTextWidth, guessWidth, type TextWidth } from "../text-width";
import type { ViewEntry, ViewProps } from "../view";
import {
  anyForm,
  cardsForm,
  type FirstCards,
  planWeek,
  rowsForm,
  sameItem,
  sameLook,
  type WeekDay,
  type WeekForm,
  type WeekItem,
  type WeekLook,
  type WeekMore,
} from "../week-plan";

/** A week that stands in the band, and how it is drawn right now. */
type Week = {
  readonly start: Day;
  readonly look: Accessor<WeekLook>;
  readonly setLook: (look: WeekLook) => void;
  /** The height of a row that its form was made for. A higher one still shows and counts everything. */
  height: number;
};

/** Weeks ready above and below the picture, and how far away they are let go. */
const STOCK = 5;
const KEEP = 16;
/** What can wait takes this much of a frame, counted in entries that are drawn anew. */
const WORK_A_FRAME = 32;
/** The same while the view opens and fades in: its weeks are full after four frames then. */
const WORK_WHILE_OPENING = 2 * WORK_A_FRAME;
/** So many weeks that were skipped while the rows stretched come back in one frame. */
const BACK_A_FRAME = 2;
/** A week without its entries is as much work as so many of them. */
const BARE = 8;
/**
 * So many days of a week are drawn after its first and its second frame at least. A week that shows is never half in its old
 * and half in its new look for more than two frames.
 */
const LEAST_DAYS = [3, 5, 7] as const;
/** Rows that get lower become rows without cards from this much above the height at which cards have no room any more. */
const SOON = 1.2;
const COLUMNS = [0, 1, 2, 3, 4, 5, 6] as const;
const RIGHT = 3;

/**
 * A value that hundreds of entries read. A memo would make all of them ask in every frame whether it changed; this wakes
 * them only when it did.
 */
const createQuiet = <T,>(read: () => T): Accessor<T> => {
  const [value, setValue] = createSignal(untrack(read));
  createComputed(() => {
    const next = read();
    setValue(() => next);
  });
  return value;
};

const sum = (numbers: readonly number[]) => numbers.reduce((all, one) => all + one, 0);

/** Weeks from two to a whole month, below each other without an end. Only the height of its rows tells them apart. */
const Weeks = (props: ViewProps) => {
  const { calendar } = props;
  let root!: HTMLDivElement;
  let head!: HTMLDivElement;
  let scroller!: HTMLDivElement;
  let text: TextWidth | undefined;
  const words = () => entryMessages(calendar.words().locale);

  const createWeek = (start: Day, first: WeekLook, height = 0): Week => {
    const [look, setLook] = createSignal(first, { equals: sameLook });
    return { start, look, setLook, height };
  };
  // Before the size is known only the weeks of the picture are drawn, and the style sheet gives them their height.
  const firstForm = () => anyForm(showsCards(calendar.band().rowHeight, calendar.bandRoom()));
  const firstWeeks = calendar.measured()
    ? []
    : Array.from({ length: calendar.weeks() }, (_, row) => createWeek(calendar.from() + 7 * row, { form: firstForm(), days: 7 }));
  /** What is in the picture right now, also while the band glides past it on the way to `calendar.from()`. */
  const [shown, setShown] = createSignal(
    { from: calendar.from(), weeks: calendar.weeks() },
    { equals: (a, b) => a.from === b.from && a.weeks === b.weeks },
  );
  const [fonts, setFonts] = createSignal(0);
  /** Days of other months stand back while a whole month shows. */
  const month = createQuiet(() => (calendar.wholeMonth() ? focusMonth(shown().from, shown().weeks) : undefined));
  /** The one day where the Tab key stops. */
  const tabDay = createQuiet(() => {
    const { from, weeks: count } = shown();
    const [day, inFocus] = [calendar.day(), month()];
    if (day >= from && day < from + 7 * count) return day;
    return inFocus === undefined ? from : Math.max(from, firstOfMonth(inFocus));
  });
  const places = createPlaces<Week>({
    class: "k2-tcal-slot",
    count: BAND_ROWS,
    before: MIDDLE_ROW,
    first: firstWeeks,
    numberOf: (week) => week.start,
    apart: 7,
    draw: (week) => (
      <WeekRow
        week={week}
        month={month()}
        tabDay={tabDay()}
        measure={(words) => (fonts() >= 0 && text ? text.measure(words) : guessWidth(words))}
        fonts={fonts()}
      />
    ),
  });

  onMount(() => {
    text = createTextWidth(root, "500 12px");
    const arrived = () => {
      text?.forget();
      setFonts((count) => count + 1);
    };
    document.fonts?.addEventListener("loadingdone", arrived);

    const standing = new Map(firstWeeks.map((week) => [week.start, week]));
    let view = { top: 0, at: 0, weeks: 0, rowHeight: 0, stretching: false };
    let getsLower = false;
    /** The view has just opened, and its weeks get their entries in the first few frames while it fades in. */
    let opens = firstWeeks.length === 0 && !isStill();
    /** The week of the first row, and the one that the places stand for. */
    let base = 0;
    let laid: Day | undefined;
    /** What this frame has done already, because a gesture and the stock can both come in it. */
    let work = 0;
    let left = false;
    let nextFrame: (() => void) | undefined;
    let band: Band | undefined;

    const cardsNow = () => cardsForm(view.rowHeight, calendar.columns().column);
    const rowsNow = () => rowsForm(rowsIn(view.rowHeight));
    /** The entries that begin on each day of a week, as many of them as fit in. */
    const entriesOf = (start: Day): number[] => {
      const days = [0, 0, 0, 0, 0, 0, 0];
      for (const { first } of calendar.index().week(start)) days[Math.max(0, first - start)]!++;
      return days.map((count) => Math.min(count, rowsIn(view.rowHeight)));
    };
    /**
     * Goes on with a week: the next days of it, or all of them where that is little. Answers how much work that was, or
     * nothing when it does not fit into what is `free` of this frame any more.
     */
    const proceed = (start: Day, form: WeekForm, free: number): number | undefined => {
      const week = standing.get(start);
      const look = week?.look() ?? { form, days: 0 };
      const entries = entriesOf(start);
      let { days, last } = look;
      let cost = week ? 0 : BARE;
      if (look.form.kind !== form.kind && days < 7) {
        // It turns back in the middle. What is still in the old look is right again.
        days = 7;
      } else if (look.form.kind === form.kind && days === 7) {
        // Another height mostly draws only some entries more.
        cost += sum(entries) / 2;
      } else {
        if (days === 7) [days, last] = [0, look.form];
        const least = LEAST_DAYS.find((count) => count > days)!;
        while (days < 7 && (days < least || cost + entries[days]! <= free)) cost += entries[days++]!;
      }
      // Only a week that is half old and half new goes on in any case.
      if (cost > free && work > 0 && !look.last) return undefined;
      const next = { form, days, last: days < 7 ? last : undefined };
      if (week) {
        week.height = view.rowHeight;
        week.setLook(next);
      } else standing.set(start, createWeek(start, next, view.rowHeight));
      return Math.max(1, cost);
    };
    /**
     * What shows is right in every frame: a week that was missing is drawn at once, and one whose row gets lower shows less.
     * The rest can wait: more in a higher row, cards instead of rows, and the weeks beside the picture. Each frame does only a
     * little of that, the longest waiting first.
     */
    const fill = () => {
      if (!band) return;
      const room = calendar.bandRoom();
      const from = band.weekAt(view.top);
      // Rows that get lower become rows without cards a little before these have no room any more, one week after the other.
      const goal = showsCards(getsLower ? view.rowHeight / SOON : view.rowHeight, room) ? cardsNow() : rowsNow();
      const [first, last] = [band.weekAt(Math.floor(view.at + 0.01)), band.weekAt(Math.ceil(view.at + room / view.rowHeight - 0.01) - 1)];
      const count = standing.size;
      const lower = ({ kind }: WeekForm) => (kind === "cards" ? cardsNow() : rowsNow());
      const isReady = (start: Day) => {
        const look = standing.get(start)?.look();
        return look?.form.key === goal.key && look.days === 7;
      };
      const isBegun = (start: Day) => (standing.get(start)?.look().days ?? 7) < 7;
      const waiting: Day[] = [];
      const wait = (start: Day) => {
        if (!isReady(start) && !waiting.includes(start)) waiting.push(start);
      };
      batch(() => {
        for (let start = first; start <= last; start += 7) {
          const week = standing.get(start);
          const look = week?.look();
          if (!week || !look) standing.set(start, createWeek(start, { form: goal, days: opens ? 0 : 7 }, view.rowHeight));
          else if (look.form.kind === "any" || (look.days < 7 && !look.last && !opens)) {
            week.height = view.rowHeight;
            week.setLook({ form: goal, days: 7 });
          } else if (view.rowHeight < week.height) {
            week.height = view.rowHeight;
            week.setLook({ form: lower(look.form), days: look.days, last: look.last && lower(look.last) });
          }
          wait(start);
        }
        const most = opens ? WORK_WHILE_OPENING : WORK_A_FRAME;
        // New weeks are enough for one frame.
        if (standing.size > count) work = most;
        waiting.sort((a, b) => Number(isBegun(b)) - Number(isBegun(a)) || standing.get(a)!.height - standing.get(b)!.height || a - b);
        if (waiting.length === 0) opens = false;
        wait(first - 7);
        wait(last + 7);
        const chosen = startOfWeek(calendar.day(), calendar.weekStart());
        if (!view.stretching) {
          // The chosen day as well, so that the keyboard can stand on it before the band has glided there.
          if (!standing.has(chosen) && chosen >= from - 7 * KEEP && chosen <= from + 7 * (view.weeks + KEEP)) {
            standing.set(chosen, createWeek(chosen, { form: goal, days: 0 }, view.rowHeight));
            wait(chosen);
          }
          for (let away = 1; away <= STOCK; away++) {
            wait(from + 7 * (view.weeks + away));
            wait(from - 7 * (away + 1));
          }
        }
        while (waiting.length > 0 && (work < most || standing.get(waiting[0]!)?.look().last)) {
          const done = proceed(waiting[0]!, goal, most - work);
          if (done === undefined) break;
          work += done;
          if (!isReady(waiting[0]!)) break;
          waiting.shift();
        }
        let gone = false;
        for (const start of standing.keys()) {
          if (start >= from - 7 * KEEP && start <= from + 7 * (view.weeks + KEEP)) continue;
          standing.delete(start);
          gone = true;
        }
        setShown({ from, weeks: view.weeks });
        if (gone || standing.size !== count || laid !== base) places.lay(base, standing.values());
        laid = base;
        // Those right beside the picture and the chosen one come back at once: the next step can lead there.
        const skips = view.stretching
          ? places.skip(({ start }) => start < first || start > last)
          : places.skip(({ start }) => (start < first - 7 || start > last + 7) && start !== chosen, work < most ? BACK_A_FRAME : 0);
        left = waiting.length > 0 || skips || (!places.isComplete() && !view.stretching);
        if (left || work > 0) {
          nextFrame ??= calendar.clock.frame(() => {
            nextFrame = undefined;
            work = 0;
            if (!view.stretching && !opens && !places.isComplete()) {
              places.complete();
              work = WORK_A_FRAME;
            }
            if (left) fill();
          });
        }
      });
    };

    const start = () => {
      places.stand(scroller);
      band = createBand({
        clock: calendar.clock,
        still: isStill,
        scroller,
        head,
        headHeight: WEEKDAYS_HEIGHT,
        room: calendar.bandRoom,
        onBase(next) {
          base = next;
        },
        draw(next) {
          if (next.stretching && places.isComplete()) places.fold();
          getsLower = next.stretching && next.rowHeight <= view.rowHeight;
          view = next;
          fill();
        },
        arrive: calendar.arrive,
        onMoved(rolled) {
          if (rolled) calendar.rolled(band?.began());
          calendar.placeWindow();
        },
      });
      return band;
    };
    // The size, or a step that did not come from a gesture. A gesture brings the band to its size by itself.
    createEffect(
      on([calendar.measured, calendar.band, calendar.bandRoom, calendar.columns], ([measured, size, room], before) => {
        if (!measured) return;
        if (band?.gliding() && before?.[2] === room) return;
        const { from: wasFrom, weeks: count } = shown();
        const first = !band;
        (band ?? start()).resize(size, calendar.from());
        // The entry that the page has open stays in the picture when it gets smaller.
        const open = calendar.props.open === undefined ? undefined : calendar.index().get(calendar.props.open);
        if (!first && open && open.first >= wasFrom && open.first < wasFrom + 7 * count) reveal(open.first);
      }),
    );
    // Someone takes over in the middle of a glide: from here on it counts where they take it.
    const takeOver = () => {
      places.complete();
      if (band?.take()) calendar.take();
    };
    const unwatch = calendar.moves(() => band?.brake());
    scroller.addEventListener("touchstart", takeOver, { passive: true });

    const reveal = (day: Day) => {
      if (!band) return;
      const week = startOfWeek(day, calendar.weekStart());
      const [first, count] = [band.leadsTo(), calendar.weeks()];
      const to = week < first ? week : week >= first + 7 * count ? week - 7 * (count - 1) : undefined;
      if (to === undefined) return;
      band.place(to);
      calendar.arrive(to, true);
    };
    props.ready({
      show(how) {
        if (how === "glide") {
          // The browser glides no further than there are places, and right after the view has opened only a few stand.
          places.complete();
          band?.rollTo(calendar.from());
          fill();
        } else if (band) {
          // What moved until now can have left rows of another step, although the size is the same as before for a signal.
          if (calendar.view() === "weeks") band.resize(calendar.band(), calendar.from());
          band.place(calendar.from());
        }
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
        const area = band.box();
        // While the band rolls, a part of one more week is in the picture.
        const first = Math.max(day, band.weekAt(Math.floor(band.rowAt(area.top) + 0.01)));
        if (first >= Math.min(day + days, band.weekAt(Math.ceil(band.rowAt(area.bottom) - 0.01)))) return undefined;
        const { left, column } = calendar.columns();
        const row = band.rowOf(first);
        const inRow = first - band.weekAt(row);
        return new DOMRect(
          area.left + left + inRow * column,
          band.edgeOfRow(row),
          Math.min(7 - inRow, day + days - first) * column,
          band.rowHeight(),
        );
      },
      layerOf: ({ day }) =>
        root.querySelector<HTMLElement>(`[data-week="${keyOfDay(startOfWeek(day, calendar.weekStart()))}"]`) ?? undefined,
      rollAt(at, { time }) {
        const by = band?.rollAt(at, time, calendar.columns().left) ?? 0;
        if (by) calendar.roll(by);
        return by !== 0;
      },
      reveal({ day }) {
        calendar.begin();
        reveal(day);
      },
      finish: (there) => band?.finish(there),
      wheel: {
        tallRows: () => (band?.rowHeight() ?? 0) >= 170,
        rolls(by) {
          takeOver();
          return band?.rolls(by) ?? false;
        },
      },
      stretch: {
        hold(at) {
          calendar.take();
          band?.hold("day" in at ? { offsetOf: at.day } : at);
        },
        size: () => band?.rowHeight() ?? calendar.band().rowHeight,
        limits() {
          const [room, steps] = [calendar.bandRoom(), calendar.bandSteps()];
          return { least: room / (steps.at(-1)?.weeks ?? 6), most: room / (steps[0]?.weeks ?? 1) };
        },
        to: (size) => band?.stretchTo(size),
        rest(step) {
          if (!band || !step) return undefined;
          const size = bandSize(step, calendar.bandRoom(), false);
          const own = step === "month" ? topWeekFor(calendar.day(), size.weeks, true, calendar.weekStart()) : undefined;
          return band.restAt(size, own, () => {});
        },
      },
    });
    onCleanup(() => {
      nextFrame?.();
      unwatch();
      band?.dispose();
      document.fonts?.removeEventListener("loadingdone", arrived);
    });
  });

  return (
    <div
      ref={root}
      class="k2-tcal-weeks"
      role="grid"
      aria-label={calendar.props.label ?? calendar.words().messages.calendar}
      data-first={calendar.measured() ? undefined : ""}
      data-weeks={calendar.measured() ? undefined : calendar.wholeMonth() ? "month" : calendar.weeks()}
      style={
        calendar.measured()
          ? { "--tcal-left": `${calendar.columns().left}px`, "--tcal-column": `${calendar.columns().column}px` }
          : undefined
      }
    >
      <div ref={head} class="k2-tcal-weekdays" role="row">
        <span role="columnheader" aria-label={words().weekLong}>
          {words().week}
        </span>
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
        {places.first()}
      </div>
    </div>
  );
};

type RowProps = {
  week: Week;
  month: number | undefined;
  tabDay: Day;
  measure: (text: string) => number;
  /** Counts the fonts that arrived, because each of them makes titles wider or narrower. */
  fonts: number;
};

/** A day of a week whose entries come in one of the next frames. */
const BARE_DAY: WeekDay = { items: [], more: [] };

/** One week: its number and seven days, each with the entries that begin there. */
const WeekRow = (props: RowProps) => {
  const calendar = useCalendar();
  const { start, look } = props.week;
  const days = COLUMNS.map((column) => start + column);
  const keys = days.map(keyOfDay);
  const omitted = createMemo(() => keys.map((key) => calendar.props.omitted?.[key] ?? 0), undefined, {
    equals: (a, b) => a.every((count, column) => count === b[column]),
  });
  const planFor = (form: () => WeekForm | undefined) =>
    createMemo(
      () => {
        const own = form();
        if (!own) return undefined;
        const entries = calendar.index().week(start);
        const fonts = own.kind === "cards" ? props.fonts : 0;
        return { ...planWeek(entries, start, own, props.measure, omitted()), entries, omitted: omitted(), fonts };
      },
      undefined,
      {
        equals: (a, b) =>
          a === b || (!!a && !!b && a.key === b.key && a.entries === b.entries && a.omitted === b.omitted && a.fonts === b.fonts),
      },
    );
  const plan = planFor(() => look().form);
  /** The days that did not get their turn yet. */
  const old = planFor(() => look().last);
  /** Only the week with the Tab key's day hears when that day changes. */
  const tab = createQuiet(() => (props.tabDay >= start && props.tabDay < start + 7 ? props.tabDay : undefined));
  const name = () => entryMessages(calendar.words().locale).openWeek({ week: weekNumberOf(start, calendar.weekStart()) });
  const outside = (day: Day) => (props.month !== undefined && monthOfDay(day) !== props.month ? "" : undefined);
  return (
    <div class="k2-tcal-week" role="row" data-week={keys[0]}>
      <div class="k2-tcal-week-number" role="rowheader" data-outside={outside(start)}>
        <Show when={calendar.offered().includes("week")} fallback={<span>{weekNumberOf(start, calendar.weekStart())}</span>}>
          <button type="button" tabindex="-1" data-open-week={keys[0]} aria-label={name()} data-k2-tip={tipText()}>
            {weekNumberOf(start, calendar.weekStart())}
          </button>
        </Show>
      </div>
      <For each={COLUMNS}>
        {(column) => {
          const day = days[column]!;
          const own = createMemo((): WeekDay => (column < look().days ? plan() : old())?.days[column] ?? BARE_DAY);
          const items = createMemo(() => new Map(own().items.map((item) => [item.low ? `${item.entry.id} low` : item.entry.id, item])));
          const ids = createMemo(() => [...items().keys()], undefined, {
            equals: (a, b) => a.length === b.length && a.every((id, at) => id === b[at]),
          });
          const cards = () => own().cards;
          const today = () => day === calendar.today();
          return (
            <div
              class="k2-tcal-day"
              role="gridcell"
              data-day={keys[column]}
              data-first-of-month={partsOfDay(day)[2] === 1 ? "" : undefined}
              data-weekend={weekdayOf(day) % 6 === 0 ? "" : undefined}
              data-outside={outside(day)}
              data-today={today() ? "" : undefined}
              aria-label={
                calendar.words().date(day, { weekday: "long" }) + (today() ? `, ${calendar.words().messages.today.toLowerCase()}` : "")
              }
              aria-current={today() ? "date" : undefined}
              aria-selected={calendar.day() === day ? "true" : undefined}
              tabindex={tab() === day ? 0 : -1}
            >
              <span class="k2-tcal-number">
                <Show when={partsOfDay(day)[2] === 1} fallback={partsOfDay(day)[2]}>
                  <span>{calendar.words().date(day, { year: false, weekday: false })}</span>
                  <span>{calendar.words().shortDate(day)}</span>
                </Show>
              </span>
              <div class="k2-tcal-entries">
                <For each={ids()}>
                  {(id) => {
                    // An item that is about to go away keeps what it was.
                    const item = createMemo((last: WeekItem) => items().get(id) ?? last, untrack(items).get(id)!, { equals: sameItem });
                    return <WeekEntry item={item()} tab={tab() !== undefined && tab()! >= day && tab()! < day + item().days} />;
                  }}
                </For>
                <Show when={cards()}>{(first) => <Cards cards={first()} />}</Show>
                <Index each={own().more}>{(more) => <More more={more()} day={day} tab={tab() === day} />}</Index>
              </div>
            </div>
          );
        }}
      </For>
    </div>
  );
};

const px = (value: number | undefined) => (value === undefined ? undefined : `${value}px`);

/** The cards of a day in the first picture. The browser breaks their titles, so it also puts them below each other. */
const Cards = (props: { cards: FirstCards }) => {
  // A second line for each title that is wider than its card, which has 22 px beside its title.
  const wrapped = () => props.cards.titles.map((width) => `clamp(0px, (${width + 22}px - var(--tcal-column)) * 9999, 16px)`).join(" + ");
  return (
    <div
      class="k2-tcal-cards"
      style={{
        top: `${props.cards.top - 1}px`,
        "--fits": `${props.cards.fits}px`,
        "--placed": `${props.cards.placed}px`,
        "--wrapped": `calc(${props.cards.placed}px + ${wrapped()})`,
      }}
    >
      <For each={props.cards.items}>
        {(item) => <EntryLink entry={item.entry} look={item.form} lines={item.lines} place={item.place} days={1} first />}
      </For>
    </div>
  );
};

/** Px from the left edge of its cell, whose line stands before it. */
const leftOf = (item: WeekItem) => (item.before ? 0 : 3);

const WeekEntry = (props: { item: WeekItem; tab: boolean }) => (
  <EntryLink
    entry={props.item.entry}
    look={props.item.form}
    lines={props.item.lines}
    place={props.item.place}
    days={props.item.days}
    before={props.item.before}
    after={props.item.after}
    tab={props.tab}
    style={{
      // The line above the week belongs to its height, but not to the cell.
      top: `${props.item.top - 1}px`,
      left: `${leftOf(props.item)}px`,
      height: `${props.item.height}px`,
      width: `calc(${props.item.days} * (100% + 1px) - ${leftOf(props.item) + 1 + (props.item.after ? 0 : RIGHT)}px)`,
      "--rows": props.item.rows,
      "--below": px(props.item.below),
    }}
  />
);

const More = (props: { more: WeekMore; day: Day; tab: boolean }) => {
  const calendar = useCalendar();
  const t = () => calendar.words().messages;
  return (
    <button
      type="button"
      class="k2-tcal-more"
      data-more={keyOfDay(props.day)}
      aria-label={t().moreOn({ count: props.more.count, day: calendar.words().date(props.day, { weekday: "long", year: false }) })}
      tabindex={props.tab ? 0 : -1}
      style={{
        top: `${props.more.top - 1}px`,
        "--rows": props.more.rows?.[0],
        "--most": props.more.rows?.[1],
        "--below": px(props.more.below),
      }}
    >
      <span>{t().more({ count: props.more.count })}</span>
      <span aria-hidden="true">+{props.more.count}</span>
    </button>
  );
};

export const weeks: ViewEntry = { name: "weeks", view: Weeks };
