import { Link } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { createMemo, createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import type { CalendarItem, SpaceColumn } from "@/contracts";
import { isDateOnlyDeadline } from "@/presentation/deadline";
import { agendaTime } from "../../../calendar/agenda-time";
import FreeDays from "../../../calendar/FreeDays";
import { useSpaceMessages } from "../../messages";
import type { CalendarOverdue } from "../workspace/workspace-types";
import { calendarItemColors, calendarMarkColor, isCalendarTask } from "./colors";
import type { CalendarColorBy } from "./filter";

/** Dots a day of the compact month shows; more get a "+". */
const DAY_DOTS = 3;

type Entry = { item: CalendarItem; first: string; last: string; time: number | null; task: boolean };

const keyOf = (value: string | Date, dateConfig?: DateContext) => dates.formatDateKey(new Date(value), dateConfig);

/** The days an entry covers, as `YYYY-MM-DD`, and its start for the order of a day (null: all day). */
export const agendaEntry = (item: CalendarItem, dateConfig?: DateContext): Entry | null => {
  const task = isCalendarTask(item);
  if (item.startsAt) {
    const first = keyOf(item.startsAt, dateConfig);
    const end =
      item.endsAt && Date.parse(item.endsAt) > Date.parse(item.startsAt) ? Date.parse(item.endsAt) - 1 : Date.parse(item.startsAt);
    return { item, first, last: keyOf(new Date(end), dateConfig), time: item.allDay ? null : Date.parse(item.startsAt), task };
  }
  if (!item.deadline) return null;
  if (isDateOnlyDeadline(item.deadline)) return { item, first: item.deadline, last: item.deadline, time: null, task };
  const day = keyOf(item.deadline, dateConfig);
  return { item, first: day, last: day, time: item.deadlineAllDay ? null : Date.parse(item.deadline), task };
};

/**
 * The phone's calendar (approved mockup v7, "Phone"): a compact month with dots, or the week as a strip, then the agenda
 * of the chosen day and the days after it in the rows of My work. The days are links, so the chosen day is the route's.
 * Only the phone shows it (`calendar.port.css`); wider screens keep the calendar's grid.
 */
export default function PhoneAgenda(props: {
  view: "month" | "week";
  date: Date;
  items: readonly CalendarItem[];
  /** The days on screen are still being read: without an entry they make no claim yet. */
  loading?: boolean;
  /** Set while a filter hides entries of these days: shows all of them again. */
  onClearFilter?: () => void;
  columns: SpaceColumn[];
  colorBy: CalendarColorBy;
  dateConfig?: DateContext;
  overdue: CalendarOverdue | null;
  overdueHref?: string;
  dayHref: (day: string) => string;
  itemHref: (item: CalendarItem) => string;
  /** Whether the reader may tick this task off here (write access, a deadline, not recurring or blocked). */
  canTick: (item: CalendarItem) => boolean;
  /** Completes or reopens it through the calendar's own path (claim, Undo); rejects when refused or declined. */
  onTick?: (item: CalendarItem, done: boolean) => Promise<void>;
  /** Opens a day or an item in place on a plain click; the links still work before the page is live. */
  onOpen?: (href: string, kind: "day" | "item") => void;
}): JSX.Element {
  const t = useSpaceMessages();
  const locale = useLocale();
  const context = () => ({ weekStartsOn: 1 as const, ...props.dateConfig });
  const [nowAt, setNow] = createSignal(Date.now());
  onMount(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    onCleanup(() => window.clearInterval(timer));
  });
  const today = () => dates.formatDateKey(new Date(nowAt()), props.dateConfig);
  const chosen = () => dates.formatDateKey(props.date, props.dateConfig);
  const noon = (day: string) => new Date(`${day}T12:00:00Z`);
  const fmt = (options: Intl.DateTimeFormatOptions, day: string) =>
    new Intl.DateTimeFormat(locale(), { ...options, timeZone: "UTC" }).format(noon(day));
  const addDays = (day: string, count: number) => {
    const next = noon(day);
    next.setUTCDate(next.getUTCDate() + count);
    return next.toISOString().slice(0, 10);
  };
  const entries = createMemo(() =>
    props.items
      .map((item) => agendaEntry(item, props.dateConfig))
      .filter((entry): entry is Entry => entry !== null)
      .sort((a, b) => (a.time ?? -1) - (b.time ?? -1) || a.item.title.localeCompare(b.item.title)),
  );
  const on = (day: string) => entries().filter((entry) => entry.first <= day && day <= entry.last);
  const color = (item: CalendarItem) => calendarItemColors(item, props.colorBy, props.columns).color;

  // The month's six weeks, or the chosen week.
  const firstDay = () => {
    const anchor = props.view === "month" ? dates.startOfMonth(props.date, props.dateConfig) : props.date;
    return dates.formatDateKey(dates.startOfWeek(anchor, context()), props.dateConfig);
  };
  const month = () => chosen().slice(0, 7);
  const days = () => Array.from({ length: props.view === "month" ? 42 : 7 }, (_, index) => addDays(firstDay(), index));

  // The agenda: the chosen day to the end of its week; a run of empty days is one quiet line.
  const agendaDays = () => {
    const weekEnd = addDays(dates.formatDateKey(dates.startOfWeek(props.date, context()), props.dateConfig), 6);
    const start = props.view === "week" ? firstDay() : chosen();
    const list: string[] = [];
    for (let day = start; day <= weekEnd; day = addDays(day, 1)) list.push(day);
    return list;
  };
  type Block = { kind: "day"; day: string; list: Entry[] } | { kind: "free"; first: string; last: string };
  const blocks = createMemo(() => {
    const result: Block[] = [];
    for (const day of agendaDays()) {
      const list = on(day);
      const previous = result.at(-1);
      if (list.length > 0 || day === chosen()) result.push({ kind: "day", day, list });
      else if (previous?.kind === "free") previous.last = day;
      else result.push({ kind: "free", first: day, last: day });
    }
    return result;
  });
  /** No day of the agenda has an entry: the agenda is one state with its motif instead of a list of free days. */
  const free = () => agendaDays().every((day) => on(day).length === 0);
  const dayName = (day: string) =>
    day === today()
      ? t.today
      : day === addDays(today(), 1)
        ? t.tomorrow
        : fmt({ weekday: "long" }, day).replace(/^./, (letter) => letter.toUpperCase());
  const dayDate = (day: string) =>
    day === today() || day === addDays(today(), 1)
      ? `${fmt({ weekday: "short" }, day)} ${fmt({ day: "numeric", month: "short" }, day)}`
      : fmt({ day: "numeric", month: "short" }, day);
  const freeDays = (first: string, last: string) =>
    first === last
      ? `${fmt({ weekday: "short" }, first)} ${fmt({ day: "numeric", month: "short" }, first)}`
      : `${fmt({ weekday: "short" }, first)} ${fmt({ day: "numeric" }, first)} – ${fmt({ weekday: "short" }, last)} ${fmt({ day: "numeric", month: "short" }, last)}`;
  const freeText = (first: string, last: string) =>
    props.onClearFilter ? t.calendarFilteredDays({ days: freeDays(first, last) }) : t.calendarFreeDays({ days: freeDays(first, last) });
  const time = (value: string) => dates.formatTime(value, props.dateConfig);
  const status = (item: CalendarItem) => props.columns.find((column) => column.id === item.columnId)?.name;
  const meta = (entry: Entry, day: string) => {
    const item = entry.item;
    const when = (() => {
      if (entry.time === null) {
        return entry.first !== entry.last
          ? `${t.allDay} · ${t.calendarUntil({ day: `${fmt({ weekday: "short" }, entry.last)} ${fmt({ day: "numeric", month: "short" }, entry.last)}` })}`
          : t.allDay;
      }
      if (entry.task) return item.deadline ? time(item.deadline) : "";
      if (!item.startsAt || !item.endsAt) return item.startsAt ? time(item.startsAt) : "";
      const part = agendaTime(item.startsAt, item.endsAt, day, t, props.dateConfig);
      return part.end ? `${part.time}–${part.end}` : part.time;
    })();
    const rest = entry.task
      ? [status(item), (item.tags ?? []).map((tag) => tag.name).join(", ")]
      : [item.location ?? undefined, item.recurrence || item.isRecurringInstance ? t.calendarRepeats : undefined];
    return [when, ...rest].filter(Boolean).join(" · ");
  };

  /** Today's now line goes before its first entry that has not started yet. */
  const nowBefore = (day: string, list: Entry[]) => {
    if (day !== today()) return -1;
    const index = list.findIndex((entry) => entry.time !== null && entry.time >= nowAt());
    return index === -1 ? list.length : index;
  };

  // Ticked here: the row stays, struck through, until the calendar reads its days again (as in My work).
  const [done, setDone] = createSignal<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = createSignal<ReadonlySet<string>>(new Set());
  const toggle = (set: ReadonlySet<string>, key: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  };
  const tick = async (item: CalendarItem) => {
    if (!props.onTick || busy().has(item.id)) return;
    const next = !done().has(item.id);
    setBusy((set) => toggle(set, item.id, true));
    try {
      await props.onTick(item, next);
      setDone((set) => toggle(set, item.id, next));
    } catch {
      // refused or declined: the calendar said why; the tick stays as it was
    } finally {
      setBusy((set) => toggle(set, item.id, false));
    }
  };
  return (
    <div class="sp-cal-phone" data-port>
      <div class="sp-cal-pm" classList={{ "sp-cal-pwk": props.view === "week" }}>
        <Show when={props.view === "month"}>
          <div class="sp-cal-pmh" aria-hidden="true">
            <For each={days().slice(0, 7)}>{(day) => <span>{fmt({ weekday: "short" }, day).slice(0, 2)}</span>}</For>
          </div>
        </Show>
        <nav class="sp-cal-pmg" aria-label={t.calendar}>
          <For each={days()}>
            {(day) => {
              const list = () => on(day);
              const fullDate = () =>
                `${fmt({ weekday: "long", day: "numeric", month: "long", year: "numeric" }, day)}${list().length > 0 ? `, ${list().length} ${t.calendarEntries({ count: list().length })}` : ""}`;
              return (
                <Link
                  onNavigate={props.onOpen ? ({ href }) => props.onOpen?.(href, "day") : undefined}
                  class={[
                    "sp-cal-pd",
                    props.view === "month" && day.slice(0, 7) !== month() && "sp-cal-out",
                    day < today() && "sp-cal-past",
                    day === today() && "sp-cal-today",
                    day === chosen() && "sp-cal-cur",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  href={props.dayHref(day)}
                  aria-current={day === chosen() ? "date" : undefined}
                  aria-label={props.view === "month" ? fullDate() : undefined}
                  aria-description={props.view === "week" ? fullDate() : undefined}
                >
                  <Show when={props.view === "week"}>
                    <small>{fmt({ weekday: "short" }, day).slice(0, 2)}</small>
                  </Show>
                  <b>{fmt({ day: "numeric" }, day)}</b>
                  <span class="sp-cal-dts" aria-hidden="true">
                    <For each={list().slice(0, DAY_DOTS)}>
                      {(entry) => <i style={{ "--sp-c": calendarMarkColor(color(entry.item)) }} />}
                    </For>
                    <Show when={list().length > DAY_DOTS}>
                      <i class="sp-cal-more">+</i>
                    </Show>
                  </span>
                </Link>
              );
            }}
          </For>
        </nav>
      </div>
      <Show when={props.overdue && props.overdue.total > 0 ? props.overdue : null}>
        {(overdue) => (
          <a class="sp-cal-excl" href={props.overdueHref} title={t.calendarOverdueOpen}>
            <span class="xp-dot sp-cal-bad-dot" />
            <span class="sp-cal-w">{t.calendarOverdue({ count: overdue().total })}</span>
            <Show when={overdue().firstTitle}>{(title) => <span class="sp-cal-who">· {title()}</span>}</Show>
            <i class="ti ti-chevron-right" aria-hidden="true" />
          </a>
        )}
      </Show>
      <div class="xp-mw sp-cal-agenda">
        <Show when={free()}>
          <FreeDays
            loading={props.loading}
            text={props.onClearFilter ? `${t.noMatchingItems}.` : freeText(agendaDays()[0]!, agendaDays().at(-1)!)}
            clear={props.onClearFilter ? { label: t.clearFiltersButton, onClick: props.onClearFilter } : undefined}
          />
        </Show>
        <For each={free() ? [] : blocks()}>
          {(block) =>
            block.kind === "free" ? (
              <div class="sp-cal-rest">
                <FreeDays quiet text={freeText(block.first, block.last)} />
              </div>
            ) : (
              <section class="xp-grp" aria-labelledby={`sp-cal-gh-${block.day}`}>
                <h2 class="xp-gh" id={`sp-cal-gh-${block.day}`}>
                  {dayName(block.day)}
                  <em>{block.list.length}</em>
                  <span class="xp-d">{dayDate(block.day)}</span>
                </h2>
                <Show when={block.list.length === 0}>
                  <FreeDays quiet text={props.onClearFilter ? t.noMatchingItems : t.emptyCalendarHint} />
                </Show>
                <ul class="xp-lst">
                  <For each={block.list}>
                    {(entry, index) => (
                      <>
                        <Show when={index() === nowBefore(block.day, block.list)}>
                          <li class="xp-now" aria-label={`${t.calendarNow} ${time(new Date(nowAt()).toISOString())}`}>
                            <b>{time(new Date(nowAt()).toISOString())}</b>
                          </li>
                        </Show>
                        <li
                          class="xp-it"
                          classList={{
                            "xp-past": !entry.task && entry.time !== null && entry.time < nowAt(),
                            "xp-done": done().has(entry.item.id),
                          }}
                        >
                          <Show
                            when={entry.task}
                            fallback={
                              <span class="xp-evm" style={{ "--xp-c": color(entry.item) }}>
                                <i class="ti ti-calendar-event" aria-hidden="true" />
                              </span>
                            }
                          >
                            <button
                              type="button"
                              class="xp-tick"
                              aria-pressed={done().has(entry.item.id)}
                              aria-label={t.calendarTick({ title: entry.item.title })}
                              // the page's one tip shows the label, since the box has no words
                              data-k2-tip=""
                              // a reader, a recurring or a blocked task shows its state, closed; a change on its way waits
                              disabled={!props.onTick || !props.canTick(entry.item)}
                              aria-busy={busy().has(entry.item.id) ? "true" : undefined}
                              onClick={() => void tick(entry.item)}
                            >
                              <i class="ti ti-check" aria-hidden="true" />
                            </button>
                          </Show>
                          <div class="xp-tm">
                            <Link
                              onNavigate={props.onOpen ? ({ href }) => props.onOpen?.(href, "item") : undefined}
                              class="xp-t"
                              href={props.itemHref(entry.item)}
                            >
                              {entry.item.title}
                            </Link>
                            <span class="xp-meta">{meta(entry, block.day)}</span>
                          </div>
                          <span class="xp-urg">
                            <Show when={entry.item.priority === "urgent" || entry.item.priority === "high"}>
                              <span
                                class="xp-state"
                                classList={{ "xp-bad": entry.item.priority === "urgent", "xp-warn": entry.item.priority === "high" }}
                              >
                                <span class="xp-dot" />
                                {entry.item.priority === "urgent" ? t.urgent : t.high}
                              </span>
                            </Show>
                          </span>
                        </li>
                      </>
                    )}
                  </For>
                  <Show when={nowBefore(block.day, block.list) === block.list.length && block.list.length > 0}>
                    <li class="xp-now" aria-label={`${t.calendarNow} ${time(new Date(nowAt()).toISOString())}`}>
                      <b>{time(new Date(nowAt()).toISOString())}</b>
                    </li>
                  </Show>
                </ul>
              </section>
            )
          }
        </For>
        <div class="xp-reserve" />
      </div>
    </div>
  );
}

/**
 * The phone's toolbar start for the month and the week (approved mockup v7, "Phone"): Today, the arrows and the whole
 * period title, from the route's day. The calendar's own title, arrows and Today follow its grid, which the phone does not
 * show, so they give way to this one there (calendar.port.css). Links, so they work before the page is live.
 */
export function PhoneNav(props: {
  view: "month" | "week";
  date: Date;
  dateConfig?: DateContext;
  dayHref: (day: Date) => string;
  onOpen?: (href: string) => void;
}): JSX.Element {
  const t = useSpaceMessages();
  const locale = useLocale();
  const zone = () => props.dateConfig?.timeZone;
  const step = (direction: 1 | -1) =>
    props.view === "month"
      ? dates.addMonths(props.date, direction, props.dateConfig)
      : dates.addDays(props.date, 7 * direction, props.dateConfig);
  const title = () => {
    if (props.view === "month") return dates.formatMonthYear(props.date, props.dateConfig);
    const start = dates.startOfWeek(props.date, { weekStartsOn: 1, ...props.dateConfig });
    const end = dates.addDays(start, 6, props.dateConfig);
    const day = (value: Date) => new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", timeZone: zone() }).format(value);
    return `${day(start)} – ${day(end)}`;
  };
  return (
    <span class="sp-cal-pnav" data-port>
      <Link
        class="sp-cal-ptoday"
        href={props.dayHref(dates.today(props.dateConfig))}
        onNavigate={props.onOpen ? ({ href }) => props.onOpen?.(href) : undefined}
      >
        {t.today}
      </Link>
      <Link
        class="sp-cal-parrow"
        // the page's one tip reads the label
        aria-label={t.calendarPrevious}
        data-k2-tip=""
        href={props.dayHref(step(-1))}
        onNavigate={props.onOpen ? ({ href }) => props.onOpen?.(href) : undefined}
      >
        <i class="ti ti-chevron-left" aria-hidden="true" />
      </Link>
      <Link
        class="sp-cal-parrow"
        aria-label={t.calendarNext}
        data-k2-tip=""
        href={props.dayHref(step(1))}
        onNavigate={props.onOpen ? ({ href }) => props.onOpen?.(href) : undefined}
      >
        <i class="ti ti-chevron-right" aria-hidden="true" />
      </Link>
      <span class="sp-cal-ptitle">{title()}</span>
    </span>
  );
}
