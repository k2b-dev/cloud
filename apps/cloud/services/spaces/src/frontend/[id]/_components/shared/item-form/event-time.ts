import { type DateContext, dates } from "@k2b/stdlib";
import { createSignal } from "solid-js";
import { addCalendarDays, localNow } from "@/presentation/item-templates";
import { allDayEnd, allDayStart, dateOnlyRange, instantFromLocalDateTime } from "./date";

/** The form always knows its zone: the page's, else the browser's. */
export type FormDateContext = DateContext & { timeZone: string };

/** Start and end as instants, "" while one is missing. Whole days run from midnight to the midnight after the last. */
export type EventTime = { startsAt: string; endsAt: string; allDay: boolean };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The hours of an event that never had any, such as one that was made for whole days. */
const FIRST_HOUR = "09:00";
const LAST_HOUR = "10:00";

const lengthOf = ({ startsAt, endsAt }: EventTime) => {
  const length = startsAt && endsAt ? Date.parse(endsAt) - Date.parse(startsAt) : 0;
  return length > 0 ? length : undefined;
};
const daysBetween = (first: string, last: string) => Math.round((Date.parse(last) - Date.parse(first)) / DAY);

/** One hour from the next full hour on, in the person's zone: where a new event starts out. */
export const nextFullHour = (now: Date, dateConfig: FormDateContext): EventTime => {
  const { date, time } = localNow(now, dateConfig.timeZone);
  const startsAt = new Date(Date.parse(instantFromLocalDateTime(date, `${time.slice(0, 2)}:00`, dateConfig)) + HOUR).toISOString();
  return { startsAt, endsAt: new Date(Date.parse(startsAt) + HOUR).toISOString(), allDay: false };
};

/**
 * The time of an event as a form changes it: moving the start takes the end along, whole days come and go without
 * losing the hours, and a quick length counts from the start.
 */
export const createEventTime = (opened: EventTime, dateConfig: FormDateContext) => {
  let initial = opened;
  const [time, setTime] = createSignal(initial);
  /** How long the event last was: what it keeps when its start moves, also while its end is wrong or missing. */
  let length = initial.allDay ? HOUR : (lengthOf(initial) ?? HOUR);
  let dayCount = 1;
  /** The hours of an event that lasts whole days for now. */
  let hours: { start: string; end: string; length: number; days: number } | undefined;

  const wall = (instant: string) => (instant ? dates.instantToZonedInput(instant, dateConfig.timeZone) : "");
  const instant = (value: string) => (value ? instantFromLocalDateTime(value.slice(0, 10), value.slice(11), dateConfig) : "");
  const later = (from: string, by: number) => new Date(Date.parse(from) + by).toISOString();
  const range = () => dateOnlyRange(time().startsAt, time().endsAt, dateConfig);
  const firstDay = () => range().start ?? "";
  const lastDay = () => range().end ?? "";
  const days = () => (firstDay() && lastDay() ? Math.max(daysBetween(firstDay(), lastDay()) + 1, 1) : dayCount);

  const change = (next: Partial<EventTime>) => {
    const value = { ...time(), ...next };
    if (!value.allDay) length = lengthOf(value) ?? length;
    setTime(value);
    if (value.allDay && value.startsAt && value.endsAt) dayCount = days();
  };
  /** What the form shows of a time: its days, or its moments to the minute. */
  const seen = (value: EventTime) => {
    const { start, end } = dateOnlyRange(value.startsAt, value.endsAt, dateConfig);
    const minute = (moment: string) => (moment ? Math.floor(Date.parse(moment) / MINUTE) : "");
    return value.allDay ? `${start} ${end}` : `${minute(value.startsAt)} ${minute(value.endsAt)}`;
  };
  const setStart = (value: string) => {
    const startsAt = instant(value);
    change(startsAt ? { startsAt, endsAt: later(startsAt, length) } : { startsAt });
  };
  const setFirstDay = (day: string) =>
    change(
      day ? { startsAt: allDayStart(day, dateConfig), endsAt: allDayEnd(addCalendarDays(day, days() - 1), dateConfig) } : { startsAt: "" },
    );
  const setLastDay = (day: string) => change({ endsAt: day ? allDayEnd(day, dateConfig) : "" });

  const toWholeDays = () => {
    const first = firstDay() || lastDay() || localNow(new Date(), dateConfig.timeZone).date;
    const last = lastDay() > first ? lastDay() : first;
    const { startsAt, endsAt } = time();
    hours =
      startsAt && endsAt
        ? { start: wall(startsAt).slice(11), end: wall(endsAt).slice(11), length, days: daysBetween(first, last) + 1 }
        : undefined;
    change({ allDay: true, startsAt: allDayStart(first, dateConfig), endsAt: allDayEnd(last, dateConfig) });
  };
  const toHours = () => {
    const kept = hours;
    hours = undefined;
    if (!firstDay()) return change({ allDay: false, endsAt: "" });
    const startsAt = instant(`${firstDay()}T${kept?.start ?? FIRST_HOUR}`);
    if (kept && kept.days === days()) return change({ allDay: false, startsAt, endsAt: later(startsAt, kept.length) });
    const endsAt = instant(`${lastDay() || firstDay()}T${kept?.end ?? LAST_HOUR}`);
    const short = kept && kept.length < DAY ? kept.length : HOUR;
    change({ allDay: false, startsAt, endsAt: endsAt > startsAt ? endsAt : later(startsAt, short) });
  };

  return {
    startsAt: () => time().startsAt,
    endsAt: () => time().endsAt,
    allDay: () => time().allDay,
    /** Start and end as `YYYY-MM-DDTHH:MM` on the person's clock. */
    start: () => wall(time().startsAt),
    end: () => wall(time().endsAt),
    /** The days the event covers, the last one included. */
    firstDay,
    lastDay,
    days,
    /** The length in minutes, 0 while it has none. */
    minutes: () => Math.round((lengthOf(time()) ?? 0) / MINUTE),
    /** The time the form opened with, or the one it loaded since. */
    initial: () => initial,
    /** Whether the time is another one than `initial`; changed and changed back is the same one. */
    changed: () => time().allDay !== initial.allDay || seen(time()) !== seen(initial),
    /** The time as an item keeps it; whole days always run from midnight to midnight. */
    span: (): EventTime =>
      time().allDay
        ? { startsAt: allDayStart(firstDay(), dateConfig), endsAt: allDayEnd(lastDay(), dateConfig), allDay: true }
        : { ...time() },
    setStart,
    setEnd: (value: string) => change({ endsAt: instant(value) }),
    setMinutes: (minutes: number) => {
      if (time().startsAt) change({ endsAt: later(time().startsAt, minutes * MINUTE) });
    },
    setFirstDay,
    setLastDay,
    setDays: (count: number) => {
      if (firstDay()) setLastDay(addCalendarDays(firstDay(), count - 1));
    },
    /** Another day at the same hour, or for as many days. */
    setDay: (day: string) => (time().allDay ? setFirstDay(day) : setStart(`${day}T${wall(time().startsAt).slice(11) || FIRST_HOUR}`)),
    setAllDay: (on: boolean) => {
      if (on === time().allDay) return;
      if (on) toWholeDays();
      else toHours();
    },
    /** The event has this time by now: it takes the place of the one in the form, and changes count from it. */
    load: (current: EventTime) => {
      initial = current;
      hours = undefined;
      change(current);
    },
    /** Times that come from elsewhere, such as a template; hours kept from before are gone. */
    replace: (next: EventTime) => {
      hours = undefined;
      change(next);
    },
  };
};

export type EventTimeControl = ReturnType<typeof createEventTime>;
