import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { useLocale } from "../intl/locale";
import { useUiMessages } from "../intl/messages";
import { addDays, addMonths, firstDayOfWeek, formatDate, monthGrid, startOfWeek, weekday, weekdayNames } from "./behavior/dates";
import { usePopover } from "./behavior/popover";
import { Button } from "./button";
import { type CalendarEntry, type CalendarEvent, calendarEvents } from "./calendar-events";
import { useDateMessages } from "./date-messages";
import { linkOr } from "./link";
import { custom, Icon } from "./marks";
import { dataColor } from "./palette";
import { safeProps } from "./safe-props";

export type { CalendarEvent } from "./calendar-events";

export type CalendarProps = {
  /** Controlled month as YYYY-MM. */
  month: string;
  /** Receives YYYY-MM from the arrows, Today and keys that cross a month. */
  onMonthChange: (month: string) => void;
  /** Events for the visible weeks, including any that started before them. */
  events: readonly CalendarEvent[];
  /** A non-interactive title in place of the event's plain title. */
  renderEvent?: (event: CalendarEvent) => JSX.Element;
  /** A day pressed on its free surface or in the agenda heading, as YYYY-MM-DD. */
  onDayActivate?: (date: string) => void;
  /** An event without an href was pressed. */
  onEventActivate?: (event: CalendarEvent) => void;
  /** First weekday, from Sunday (0) to Saturday (6). Defaults to the inherited locale. */
  weekStart?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  /** IANA zone for day boundaries and the clock. */
  timeZone: string;
  /** Today's date in that zone from the server, as YYYY-MM-DD. */
  today: string;
  /** Id of the open event. */
  selected?: string;
  /** Agenda content for an empty today or a month without events. */
  empty?: JSX.Element;
  /** Application actions beside the month controls. */
  toolbar?: JSX.Element;
};

const visibleCount = 3;
const monthOf = (date: string) => date.slice(0, 7);

/**
 * An event calendar needs several independent controls in each gridcell. The date picker's Day is itself the
 * gridcell, so we share its date arithmetic and names and move the tab stop on the day buttons alone.
 */
export const Calendar = (incoming: CalendarProps) => {
  const props = safeProps(incoming);
  const locale = useLocale();
  const ui = useUiMessages();
  const t = useDateMessages();
  const weekStart = createMemo(() => props.weekStart ?? firstDayOfWeek(locale()));
  const first = () => `${props.month}-01`;
  const monthName = createMemo(() => formatDate(first(), locale(), { month: "long", year: "numeric" }));
  const dayName = (date: string) => formatDate(date, locale(), { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const weeks = createMemo(() => monthGrid(first(), { weekStartsOn: weekStart(), fixedWeeks: false }));
  const days = createMemo(() => weeks().flat());
  const grouped = createMemo(() => calendarEvents(props.events, days()[0]!, days().at(-1)!, props.timeZone, locale(), ui().allDay));
  const weekdays = createMemo(() => weekdayNames(locale(), "short", weekStart()));
  const agenda = createMemo(() => days().filter((day) => monthOf(day) === props.month && (day === props.today || grouped().has(day))));
  const [focused, setFocused] = createSignal<string>();
  const tabStop = createMemo(() => [focused(), props.today].find((date) => date && monthOf(date) === props.month) ?? first());
  let root: HTMLDivElement | undefined;

  const navigate = (event: KeyboardEvent, day: string) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const back = root && getComputedStyle(root).direction === "rtl" ? 1 : -1;
    const moves: Partial<Record<string, () => string>> = {
      ArrowLeft: () => addDays(day, back),
      ArrowRight: () => addDays(day, -back),
      ArrowUp: () => addDays(day, -7),
      ArrowDown: () => addDays(day, 7),
      Home: () => startOfWeek(day, weekStart()),
      End: () => addDays(startOfWeek(day, weekStart()), 6),
      PageUp: () => addMonths(day, -1),
      PageDown: () => addMonths(day, 1),
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    const target = move();
    setFocused(target);
    if (monthOf(target) !== props.month) props.onMonthChange(monthOf(target));
    const next = root?.querySelector<HTMLElement>(`[data-day="${target}"]`);
    next?.focus();
    // focus() leaves a day that is partly in view where it is, also when the sticky head covers its number
    next?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const Entry = (item: { entry: CalendarEntry; close?: () => void }) => {
    const event = () => item.entry.event;
    const button = () => event().href === undefined && Boolean(props.onEventActivate);
    return (
      <Dynamic
        component={linkOr(event().href, button() ? "button" : "span")}
        type={button() ? "button" : undefined}
        href={event().href}
        class="k2-calendar-event"
        data-event={event().id}
        aria-current={props.selected === event().id ? "true" : undefined}
        style={custom({ "--k2-c": dataColor(event().tone ?? "blue") })}
        title={[item.entry.time, event().title].filter(Boolean).join(" · ")}
        onClick={() => {
          if (button() || event().href !== undefined) item.close?.();
          if (button()) props.onEventActivate?.(event());
        }}
      >
        <Show when={item.entry.time}>{(time) => <span class="k2-calendar-time">{time()}</span>}</Show>
        <Show when={event().icon}>{(icon) => <Icon name={icon()} />}</Show>
        <span class="k2-calendar-title">{props.renderEvent?.(event()) ?? event().title}</span>
      </Dynamic>
    );
  };

  // Keep the focused control when an updated snapshot replaces the event objects.
  const Entries = (list: { entries: CalendarEntry[]; close?: () => void; fallback?: JSX.Element }) => (
    <For each={list.entries.map(({ event }) => event.id)} fallback={list.fallback}>
      {(_, index) => <Entry entry={list.entries[index()]!} close={list.close} />}
    </For>
  );

  const More = (day: { date: string; entries: CalendarEntry[] }) => {
    const [open, setOpen] = createSignal(false);
    const pop = usePopover(() => ({ open: open(), onOpenChange: setOpen }));
    const label = () => t().moreEvents({ count: day.entries.length - visibleCount });
    return (
      <>
        <pop.Trigger class="k2-calendar-more" type="button" aria-label={`${label()} · ${dayName(day.date)}`}>
          {label()}
        </pop.Trigger>
        <pop.Popup class="k2-pop" data-k2-part="Popover" side="bottom" align="start" sideOffset={4} collisionPadding={8}>
          <pop.Title class="k2-pop-title">{dayName(day.date)}</pop.Title>
          <div class="k2-calendar-all">
            <Entries entries={day.entries} close={() => setOpen(false)} />
          </div>
        </pop.Popup>
      </>
    );
  };

  return (
    <div ref={root} class="k2-calendar" data-k2-part="Calendar">
      {/* The month line and the names of the weekdays stay in view together, whatever height the tools take. The names
          a screen reader hears belong to the grid below. */}
      <div class="k2-calendar-top">
        <div class="k2-calendar-tools">
          <Button
            variant="ghost"
            icon="chevron-left"
            label={t().previousMonth}
            onClick={() => props.onMonthChange(monthOf(addMonths(first(), -1)))}
          />
          <Button
            variant="ghost"
            icon="chevron-right"
            label={t().nextMonth}
            onClick={() => props.onMonthChange(monthOf(addMonths(first(), 1)))}
          />
          <span class="k2-calendar-month" aria-live="polite">
            {monthName()}
          </span>
          <Button
            variant="ghost"
            onClick={() => {
              setFocused(props.today);
              props.onMonthChange(monthOf(props.today));
              for (const day of root?.querySelectorAll('[aria-current="date"]') ?? []) day.scrollIntoView({ block: "center" });
            }}
          >
            {ui().today}
          </Button>
          <div class="k2-calendar-actions">{props.toolbar}</div>
        </div>
        <div class="k2-calendar-head" aria-hidden="true">
          <For each={weekdays()}>{(name) => <div>{name}</div>}</For>
        </div>
      </div>
      <div class="k2-calendar-grid" role="grid" aria-label={monthName()}>
        <div class="k2-calendar-names" role="row">
          <For each={weekdays()}>
            {(name, index) => (
              <div role="columnheader" aria-label={weekdayNames(locale(), "long", weekStart())[index()]}>
                {name}
              </div>
            )}
          </For>
        </div>
        <For each={weeks()}>
          {(week) => (
            <div class="k2-calendar-week" role="row">
              <For each={week}>
                {(day) => {
                  const entries = createMemo(() => grouped().get(day) ?? []);
                  return (
                    <div
                      class="k2-calendar-cell"
                      role="gridcell"
                      data-outside={monthOf(day) !== props.month ? "" : undefined}
                      data-weekend={weekday(day) === 0 || weekday(day) === 6 ? "" : undefined}
                    >
                      <button
                        type="button"
                        class="k2-calendar-day"
                        data-day={day}
                        aria-label={dayName(day)}
                        aria-current={props.today === day ? "date" : undefined}
                        aria-disabled={!props.onDayActivate ? "true" : undefined}
                        tabIndex={tabStop() === day ? 0 : -1}
                        onFocus={() => setFocused(day)}
                        onKeyDown={(event) => navigate(event, day)}
                        onClick={() => props.onDayActivate?.(day)}
                      >
                        <span>{formatDate(day, locale(), { day: "numeric" })}</span>
                      </button>
                      <Entries entries={entries().slice(0, visibleCount)} />
                      <Show when={entries().length > visibleCount}>
                        <More date={day} entries={entries()} />
                      </Show>
                    </div>
                  );
                }}
              </For>
            </div>
          )}
        </For>
      </div>
      <div class="k2-calendar-agenda">
        <For each={agenda()} fallback={<div class="k2-calendar-empty">{props.empty ?? t().noEvents}</div>}>
          {(day) => (
            <section aria-label={dayName(day)}>
              <button
                type="button"
                class="k2-calendar-date"
                disabled={!props.onDayActivate}
                aria-current={day === props.today ? "date" : undefined}
                onClick={() => props.onDayActivate?.(day)}
              >
                {day === props.today ? `${ui().today} · ` : ""}
                {dayName(day)}
              </button>
              <Entries entries={grouped().get(day) ?? []} fallback={<div class="k2-calendar-empty">{props.empty ?? t().noEvents}</div>} />
            </section>
          )}
        </For>
      </div>
    </div>
  );
};
