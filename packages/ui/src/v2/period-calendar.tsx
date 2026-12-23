import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createMemo, createSignal, createUniqueId, For, Index, on, onCleanup, onMount, Show } from "solid-js";
import { stepPeriod } from "../inputs/period";
import { useLocale } from "../intl/locale";
import { addDays, addMonths, firstDayOfWeek, formatDate, isISODate, monthGrid, startOfWeek, weekdayNames } from "./behavior/dates";
import { useDateMessages } from "./date-messages";
import { Icon } from "./icon";
import type { PeriodDays } from "./period";
import { usePeriodMessages } from "./period-messages";
import { tipText } from "./tips";

export type CalendarTarget = { day: string; focus?: string; align?: "start" | "end" };
type Props = {
  today: string;
  max?: string;
  phone?: boolean;
  openEnded?: boolean;
  days: PeriodDays;
  preview?: PeriodDays;
  target: CalendarTarget;
  disabled: (day: string) => boolean;
  onPick: (day: string) => void;
  onHover: (day?: string) => void;
};

const firstMonth = "0001-01-01";
const lastDay = "9999-12-31";
const monthOf = (day: string) => `${day.slice(0, 7)}-01`;
export const endOfMonth = (day: string) => {
  const first = monthOf(day);
  return first === "9999-12-01" ? lastDay : addDays(addMonths(first, 1), -1);
};
const monthAt = (year: string, index: number) => `${year}-${String(index + 1).padStart(2, "0")}-01`;

/** DatePicker's day grid and keys, with one tab stop across both months and an in-place month chooser. */
export const PeriodCalendar = (props: Props) => {
  const locale = useLocale();
  const t = usePeriodMessages();
  const date = useDateMessages();
  const weekStart = createMemo(() => firstDayOfWeek(locale()));
  const headings = createMemo(() => {
    const full = weekdayNames(locale(), "long", weekStart());
    return weekdayNames(locale(), "short", weekStart()).map((word, i) => ({ word, full: full[i] }));
  });
  const max = () => props.max ?? lastDay;
  const lastMonth = () => monthOf(max());
  const single = () => props.phone || lastMonth() <= firstMonth;
  const clamp = (day: string) => {
    if (day < firstMonth) return firstMonth;
    const valid = isISODate(day) ? day : props.today;
    return valid > max() ? max() : valid;
  };
  // The chosen month stands on the left unless the following month would be entirely out of bounds.
  const left = (first: string) => (first < lastMonth() ? first : single() ? lastMonth() : addMonths(lastMonth(), -1));
  const origin = (target: CalendarTarget) => {
    const month = monthOf(clamp(target.day));
    return !single() && target.align === "end" ? addMonths(month, -1) : left(month);
  };
  const [view, setView] = createSignal(origin(props.target));
  const [focused, setFocused] = createSignal(clamp(props.target.focus ?? props.target.day));
  const [chooser, setChooser] = createSignal<{ column: number; month: string }>();
  const first = () => left(view());
  const second = () => addMonths(first(), 1);
  const last = createMemo(() => clamp(endOfMonth(single() ? first() : second())));
  const tabStop = createMemo(() => {
    const choices = [focused(), props.days.from, props.days.to, props.today];
    return choices.find((day) => day && day >= first() && day <= last()) ?? first();
  });
  let root: HTMLDivElement | undefined;
  const focus = (selector: string) => queueMicrotask(() => root?.querySelector<HTMLElement>(selector)?.focus());
  const focusDay = () => focus("[data-day][tabindex='0']");
  const focusHeading = (column: number) => focus(`[data-month-heading="${column}"]`);
  const showDay = (day: string) => {
    setFocused(day);
    if (day < first()) setView(monthOf(day));
    else if (day > last()) setView(addMonths(monthOf(day), single() ? 0 : -1));
  };
  createEffect(
    on(
      () => props.target,
      (target) => {
        setChooser(undefined);
        if (target.align) {
          setView(origin(target));
          setFocused(clamp(target.focus ?? target.day));
        } else showDay(clamp(target.day));
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      () => props.phone,
      (phone) => {
        if (!phone) return;
        // Keep the focused day in view when the right-hand month goes away.
        const day = focused();
        if (day >= first() && day <= endOfMonth(second())) setView(monthOf(day));
        if (chooser()?.column === 1) setChooser(undefined);
      },
      { defer: true },
    ),
  );

  const page = (direction: -1 | 1) => {
    setChooser(undefined);
    props.onHover();
    // A turn is a whole calendar month, independent of the length of the month being left.
    const start = first();
    const next = stepPeriod({ start, end: endOfMonth(start) }, { months: 1 }, direction).start;
    setView(left(next));
  };
  const moveDay = (event: KeyboardEvent, day: string) => {
    if (event.key === "Tab") props.onHover();
    if (event.altKey || event.ctrlKey || event.metaKey || isComposingKey(event)) return;
    const back = root && getComputedStyle(root).direction === "rtl" ? 1 : -1;
    const moves: Partial<Record<string, () => string>> = {
      ArrowLeft: () => addDays(day, back),
      ArrowRight: () => addDays(day, -back),
      ArrowUp: () => addDays(day, -7),
      ArrowDown: () => addDays(day, 7),
      PageUp: () => addMonths(day, event.shiftKey ? -12 : -1),
      PageDown: () => addMonths(day, event.shiftKey ? 12 : 1),
      Home: () => startOfWeek(day, weekStart()),
      End: () => addDays(startOfWeek(day, weekStart()), 6),
    };
    const move = moves[event.key];
    if (!move) return; // the native button handles Space and Enter
    event.preventDefault();
    const next = clamp(move());
    showDay(next);
    props.onHover(next);
    focusDay();
  };
  const closeChooser = () => {
    const state = chooser();
    if (!state) return;
    setChooser(undefined);
    focusHeading(state.column);
  };
  onMount(() => {
    // Escape first returns to the day grid, even after tabbing from the month chooser into a date field.
    const panel = root?.closest<HTMLElement>(".k2-period");
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !chooser() || isComposingKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      closeChooser();
    };
    panel?.addEventListener("keydown", escape);
    onCleanup(() => panel?.removeEventListener("keydown", escape));
  });
  const moveMonth = (column: number, month: string) => {
    setChooser({ column, month: monthOf(clamp(month)) });
    focus("[data-month][tabindex='0']");
  };
  const chooseMonth = (month: string, keyboard: boolean) => {
    if (month > lastMonth()) return;
    const day = `${month.slice(0, 8)}${tabStop().slice(8)}`;
    const end = endOfMonth(month);
    setView(left(month));
    setFocused(clamp(day > end ? end : day));
    setChooser(undefined);
    if (keyboard) focusDay();
    else focusHeading(first() === month ? 0 : 1);
  };
  const monthKeys = (event: KeyboardEvent, column: number, month: string) => {
    if (event.altKey || event.ctrlKey || event.metaKey || isComposingKey(event)) return;
    const back = root && getComputedStyle(root).direction === "rtl" ? 1 : -1;
    const steps: Partial<Record<string, number>> = {
      ArrowLeft: back,
      ArrowRight: -back,
      ArrowUp: -3,
      ArrowDown: 3,
      PageUp: -12,
      PageDown: 12,
      Home: 1 - Number(month.slice(5, 7)),
      End: 12 - Number(month.slice(5, 7)),
    };
    const step = steps[event.key];
    if (step === undefined) return;
    event.preventDefault();
    moveMonth(column, addMonths(month, step));
  };
  const band = createMemo(() => {
    const { from, to } = props.preview ?? props.days;
    const openLeft = props.openEnded && !from && !!to;
    const openRight = props.openEnded && !!from && !to;
    return {
      from: openLeft ? first() : (from ?? to),
      to: openRight ? last() : (to ?? from),
      openLeft,
      openRight,
    };
  });
  const Day = (cell: { day: string }) => {
    const day = () => cell.day;
    const disabled = createMemo(() => props.disabled(day()));
    const inBand = createMemo(() => {
      const { from, to } = band();
      return !!from && !!to && day() >= from && day() <= to;
    });
    const start = () => inBand() && day() === band().from;
    const end = () => inBand() && day() === band().to;
    const fade = () => (start() && band().openLeft ? "start" : end() && band().openRight ? "end" : undefined);
    return (
      <div
        role="gridcell"
        class="k2-period-cell"
        aria-selected={inBand() && !props.preview}
        data-in={inBand() ? "" : undefined}
        data-start={start() && !band().openLeft ? "" : undefined}
        data-end={end() && !band().openRight ? "" : undefined}
        data-preview={inBand() && props.preview ? "" : undefined}
        data-fade={fade()}
        data-first={day().endsWith("-01") ? "" : undefined}
        data-last={day() === endOfMonth(day()) ? "" : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") props.onHover(day());
        }}
        onPointerLeave={() => props.onHover()}
      >
        <button
          type="button"
          class="k2-cal-day"
          data-day={day()}
          data-today={day() === props.today ? "" : undefined}
          data-disabled={disabled() ? "" : undefined}
          aria-current={day() === props.today ? "date" : undefined}
          aria-disabled={disabled() ? "true" : undefined}
          aria-label={formatDate(day(), locale(), { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
          tabIndex={tabStop() === day() ? 0 : -1}
          onFocus={() => setFocused(day())}
          onClick={() => {
            if (disabled()) return;
            setFocused(day());
            setChooser(undefined);
            props.onPick(day());
          }}
          onKeyDown={(event) => moveDay(event, day())}
        >
          {formatDate(day(), locale(), { day: "numeric" })}
          <Show when={fade()}>{(side) => <span aria-hidden="true">{side() === "start" ? `← ${t().open}` : `${t().open} →`}</span>}</Show>
        </button>
      </div>
    );
  };
  const Month = (p: { column: number; first: string }) => {
    const id = createUniqueId();
    const picking = () => chooser()?.column === p.column;
    const active = () => {
      const state = chooser();
      return state?.column === p.column ? state.month : p.first;
    };
    const year = () => active().slice(0, 4);
    const weeks = createMemo(() => monthGrid(p.first, { weekStartsOn: weekStart(), fixedWeeks: true }));
    const Nav = (nav: { direction: -1 | 1 }) => {
      const prev = nav.direction < 0;
      const label = () =>
        picking()
          ? `${prev ? t().previousYear : t().nextYear}, ${Number(year()) + nav.direction}`
          : prev
            ? date().previousMonth
            : date().nextMonth;
      const blocked = () =>
        picking() ? (prev ? year() === "0001" : year() >= lastMonth().slice(0, 4)) : prev ? first() <= firstMonth : p.first >= lastMonth();
      return (
        <Show when={picking() || single() || p.column === (prev ? 0 : 1)} fallback={<span />}>
          <button
            type="button"
            class="k2-btn"
            data-variant="ghost"
            data-icon-only=""
            aria-label={label()}
            data-k2-tip={tipText()}
            aria-disabled={blocked() ? "true" : undefined}
            tabIndex={blocked() ? -1 : 0}
            onClick={() => {
              if (blocked()) return;
              if (picking()) moveMonth(p.column, addMonths(active(), nav.direction * 12));
              else page(nav.direction);
            }}
          >
            <Icon name={prev ? "chevron-left" : "chevron-right"} />
          </button>
        </Show>
      );
    };
    return (
      <div class="k2-cal">
        <div class="k2-cal-h">
          <Nav direction={-1} />
          <button
            type="button"
            class="k2-period-title"
            id={id}
            data-month-heading={p.column}
            aria-expanded={picking()}
            aria-description={picking() ? t().calendar : t().month}
            onClick={() => (picking() ? closeChooser() : moveMonth(p.column, p.first))}
          >
            <span aria-live="polite">{picking() ? year() : formatDate(p.first, locale(), { month: "long", year: "numeric" })}</span>
            <Icon name={picking() ? "chevron-up" : "chevron-down"} />
          </button>
          <Nav direction={1} />
        </div>
        <Show
          when={!picking()}
          fallback={
            <div class="k2-period-months" role="grid" aria-labelledby={id}>
              <For each={[0, 3, 6, 9]}>
                {(offset) => (
                  <div role="row">
                    <For each={[0, 1, 2]}>
                      {(index) => {
                        const month = () => monthAt(year(), offset + index);
                        return (
                          <button
                            type="button"
                            role="gridcell"
                            class="k2-cal-day"
                            data-month={month()}
                            aria-selected={month() === p.first}
                            data-today={month() === monthOf(props.today) ? "" : undefined}
                            aria-current={month() === monthOf(props.today) ? "date" : undefined}
                            aria-disabled={month() > lastMonth() ? "true" : undefined}
                            data-disabled={month() > lastMonth() ? "" : undefined}
                            aria-label={formatDate(month(), locale(), { month: "long", year: "numeric" })}
                            tabIndex={active() === month() ? 0 : -1}
                            onClick={(event) => chooseMonth(month(), event.detail === 0)}
                            onKeyDown={(event) => monthKeys(event, p.column, month())}
                          >
                            {formatDate(month(), locale(), { month: "long" })}
                          </button>
                        );
                      }}
                    </For>
                  </div>
                )}
              </For>
            </div>
          }
        >
          <div class="k2-cal-grid" role="grid" aria-labelledby={id} aria-multiselectable="true">
            <div class="k2-cal-row" role="row" data-head="">
              <For each={headings()}>
                {(head) => (
                  <div class="k2-cal-wd" role="columnheader" aria-label={head.full}>
                    {head.word}
                  </div>
                )}
              </For>
            </div>
            <Index each={weeks()}>
              {(week, row) => (
                <div class="k2-cal-row" role="row">
                  <Index each={week()}>
                    {(day, i) => (
                      <Show
                        when={monthOf(day()) === p.first && day() !== (i ? week()[i - 1] : weeks()[row - 1]?.at(-1))}
                        fallback={<div role="gridcell" />}
                      >
                        <Day day={day()} />
                      </Show>
                    )}
                  </Index>
                </div>
              )}
            </Index>
          </div>
        </Show>
      </div>
    );
  };
  return (
    <div ref={root} class="k2-period-calendar">
      <Month column={0} first={first()} />
      <Show when={!single()}>
        <Month column={1} first={second()} />
      </Show>
    </div>
  );
};
