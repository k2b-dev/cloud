import { dates } from "@k2b/stdlib";
import ICAL from "ical.js";
import { allDayRange } from "./all-day";
import { expandRecurringEvents, parseRecurrenceRule, weekStartMatters } from "./recurrence";

/**
 * The calendar files (iCalendar, RFC 5545) that Spaces writes: the subscribed calendar, invitations and answers.
 *
 * Every time is written on the clock of one named zone, which the caller chooses and the file defines. Nothing here
 * reads the clock or the zone of the server process: local getters of `Date` would write that one under another name.
 */

type CalendarFileEvent = {
  uid: string;
  sequence: number;
  startsAt: string | Date;
  endsAt: string | Date;
  allDay: boolean;
  recurrence?: { rrule: string; dtstart: string | Date | null; exdate: (string | Date)[] } | null;
  /** The event of a series that this one stands for: its original start, and whether the series is all day. */
  replaces?: { recurrenceId: string | Date; allDay: boolean };
};

const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
/** Rules of a zone that no yearly rule can express are written out up to this year. */
const LAST_LISTED_YEAR = 2100;

const instant = (value: string | Date) => Temporal.Instant.fromEpochMilliseconds(new Date(value).getTime());
const clock = (time: Temporal.PlainDateTime) => time.toString({ smallestUnit: "second" });
const utc = (value: string | Date) => instant(value).toString({ smallestUnit: "second" });

/** Whether a clock shows this time twice, in the hour that a clock change repeats. */
const shownTwice = (time: Temporal.PlainDateTime, timeZone: string): boolean =>
  !time.toZonedDateTime(timeZone, { disambiguation: "earlier" }).equals(time.toZonedDateTime(timeZone, { disambiguation: "later" }));

/** Adds a text, if there is one. The library escapes the names it knows, and line breaks only as `\n`. */
export const addText = (component: ICAL.Component, name: string, value: string | null | undefined): void => {
  if (!value) return;
  const text = value.replace(/\r\n?/gu, "\n");
  const property = component.addPropertyWithValue(name, text);
  if (property.type === "unknown") property.setValue(text.replace(/[\\;,]/gu, "\\$&").replace(/\n/gu, "\\n"));
};

/** Only `EXDATE` takes several values. */
const setTimes = (property: ICAL.Property, times: string[]): ICAL.Property => {
  if (property.isMultiValue) property.setValues(times);
  else property.setValue(times[0]!);
  return property;
};

const dayProperty = (name: string, days: string[]): ICAL.Property => {
  const property = new ICAL.Property(name);
  property.resetType("date");
  return setTimes(property, days);
};

/** The start of the first event of a series; a rule can begin after the start, or end before it. */
const firstOccurrence = (start: Date, rrule: string, timeZone: string): Date | null => {
  const [first] = expandRecurringEvents({
    events: [{ id: "", title: "", start, end: new Date(start.getTime() + 1), recurrence: { rrule, dtstart: start } }],
    rangeStart: start,
    rangeEnd: new Date(8_640_000_000_000_000),
    expansionLimit: 1,
    dateConfig: { timeZone },
  });
  return first ? new Date(first.start) : null;
};

/**
 * The rule as Spaces calculates it. The end counts to the time or, for all day, the day. Weeks begin on Sunday, and on
 * Monday in a file that does not say so. It says so only where that matters: earlier versions refuse to import the part.
 */
const ruleProperty = (rrule: string, first: Date, allDay: boolean, timeZone: string): ICAL.Property => {
  const rule = parseRecurrenceRule(rrule);
  let until: string | undefined;
  if (rule.until && allDay) {
    const [end, start] = [rule.until, first].map((date) => instant(date).toZonedDateTimeISO(timeZone).toPlainDateTime());
    const begun = Temporal.PlainTime.compare(end!.toPlainTime(), start!.toPlainTime()) >= 0;
    until = end!
      .toPlainDate()
      .subtract({ days: begun ? 0 : 1 })
      .toString();
  } else if (rule.until) {
    until = utc(rule.until);
  }
  const property = new ICAL.Property("rrule");
  property.setValue({
    freq: rule.freq,
    ...(rule.count ? { count: rule.count } : {}),
    ...(rule.interval > 1 ? { interval: rule.interval } : {}),
    ...(until ? { until } : {}),
    // `getDay` numbers start at Sunday.
    ...(rule.byDay ? { byday: rule.byDay.map((day) => WEEKDAYS[(day + 6) % 7]) } : {}),
    ...(weekStartMatters(rule, rule.byDay ?? [], 1) ? { wkst: "SU" } : {}),
  });
  return property;
};

type ClockChange = { at: Temporal.PlainDateTime; from: string; to: string; forward: boolean };

/** Where a change stands in its month, as yearly rules name it: "second Sunday", and "last Sunday" when it is that too. */
const yearlyRules = ({ at }: ClockChange): string[] => {
  const weekday = WEEKDAYS[at.dayOfWeek - 1];
  return [...(at.day > at.daysInMonth - 7 ? [`-1${weekday}`] : []), `${Math.ceil(at.day / 7)}${weekday}`];
};

const sameChange = (one: ClockChange, other: ClockChange): boolean =>
  one.from === other.from && one.to === other.to && one.at.month === other.at.month && one.at.toPlainTime().equals(other.at.toPlainTime());

/** Defines a zone with the rules the runtime knows, from the clock change before `first` on. */
const timeZoneComponent = (timeZone: string, first: Date): ICAL.Component => {
  const component = new ICAL.Component("vtimezone");
  component.addPropertyWithValue("tzid", timeZone);
  const add = (change: Pick<ClockChange, "from" | "to" | "forward">, starts: string[], rule?: { bymonth: number; byday: string }) => {
    const observance = new ICAL.Component(change.forward ? "daylight" : "standard");
    observance.addPropertyWithValue("dtstart", starts[0]!);
    // `ical.js` skips the start of an observance that lists dates, so the list names it too. And it reads only the first
    // value of each property.
    if (starts.length > 1) for (const start of starts) observance.addPropertyWithValue("rdate", start);
    observance.addPropertyWithValue("tzoffsetfrom", change.from);
    observance.addPropertyWithValue("tzoffsetto", change.to);
    if (rule) observance.addPropertyWithValue("rrule", { freq: "YEARLY", ...rule });
    component.addSubcomponent(observance);
  };

  const start = instant(first).toZonedDateTimeISO(timeZone);
  const changes: ClockChange[] = [];
  let next = start.add({ nanoseconds: 1 }).getTimeZoneTransition("previous");
  if (!next) add({ from: start.offset, to: start.offset, forward: false }, ["1601-01-01T00:00:00"]);
  next ??= start.getTimeZoneTransition("next");
  for (; next && next.year <= LAST_LISTED_YEAR; next = next.getTimeZoneTransition("next")) {
    const before = next.subtract({ nanoseconds: 1 });
    const shift = next.offsetNanoseconds - before.offsetNanoseconds;
    // A change is named by the clock it ends.
    changes.push({ at: next.toPlainDateTime().subtract({ nanoseconds: shift }), from: before.offset, to: next.offset, forward: shift > 0 });
  }

  // Backwards from the end, as long as every year repeats the changes of the one after it.
  const perYear = changes.filter((change) => change.at.year === LAST_LISTED_YEAR).length;
  const repeated = changes.slice(changes.length - perYear).map((change) => ({ first: change, rules: yearlyRules(change) }));
  let listed = changes.length - perYear;
  for (; perYear > 0 && listed > 0; listed -= 1) {
    const change = changes[listed - 1]!;
    const slot = repeated.at((listed - 1 - changes.length) % perYear)!;
    const rules = slot.rules.filter((rule) => yearlyRules(change).includes(rule));
    if (rules.length === 0 || change.at.year !== slot.first.at.year - 1 || !sameChange(change, slot.first)) break;
    slot.first = change;
    slot.rules = rules;
  }

  for (const group of Map.groupBy(changes.slice(0, listed), ({ from, to }) => `${from} ${to}`).values())
    add(
      group[0]!,
      group.map(({ at }) => clock(at)),
    );
  for (const { first: change, rules } of repeated) add(change, [clock(change.at)], { bymonth: change.at.month, byday: rules[0]! });
  return component;
};

/**
 * Starts a file whose times stand in `timeZone`. `addEvent` writes the identity and the times of an event and returns it
 * for its other properties, or null for a series without any event.
 */
export const calendarFile = (timeZone: string, properties: [name: string, value: string][]) => {
  const events: ICAL.Component[] = [];
  let first: Date | null = null;

  /** `once`: a single time can fall back to UTC where the clock of the zone would be ambiguous. */
  const timeProperty = (name: string, values: (string | Date)[], once = false): ICAL.Property => {
    const property = new ICAL.Property(name);
    const times = values.map((value) => instant(value).toZonedDateTimeISO(timeZone).toPlainDateTime());
    if (timeZone === "UTC" || (once && times.some((time) => shownTwice(time, timeZone)))) return setTimes(property, values.map(utc));
    property.setParameter("tzid", timeZone);
    for (const value of values) if (!first || new Date(value) < first) first = new Date(value);
    return setTimes(property, times.map(clock));
  };

  const addEvent = (event: CalendarFileEvent): ICAL.Component | null => {
    const { allDay, recurrence, replaces } = event;
    const [startsAt, endsAt] = [new Date(event.startsAt), new Date(event.endsAt)];
    const start = recurrence ? firstOccurrence(new Date(recurrence.dtstart ?? startsAt), recurrence.rrule, timeZone) : startsAt;
    if (!start) return null;

    const component = new ICAL.Component("vevent");
    component.addPropertyWithValue("uid", event.uid);
    component.addPropertyWithValue("sequence", event.sequence);
    component.addPropertyWithValue("dtstamp", utc(new Date()));
    const dateKey = (value: string | Date) => dates.formatDateKey(value, { timeZone });
    if (allDay) {
      const range = allDayRange(startsAt, endsAt, { timeZone });
      const length = Date.parse(range.end) - Date.parse(range.start);
      const day = dateKey(start);
      component.addProperty(dayProperty("dtstart", [day]));
      component.addProperty(dayProperty("dtend", [new Date(Date.parse(day) + length).toISOString().slice(0, 10)]));
    } else {
      component.addProperty(timeProperty("dtstart", [start], !recurrence));
      component.addProperty(timeProperty("dtend", [new Date(start.getTime() + endsAt.getTime() - startsAt.getTime())], true));
    }
    if (recurrence) {
      component.addProperty(ruleProperty(recurrence.rrule, start, allDay, timeZone));
      if (recurrence.exdate.length > 0)
        component.addProperty(allDay ? dayProperty("exdate", recurrence.exdate.map(dateKey)) : timeProperty("exdate", recurrence.exdate));
    }
    if (replaces) {
      const { recurrenceId } = replaces;
      component.addProperty(
        replaces.allDay ? dayProperty("recurrence-id", [dateKey(recurrenceId)]) : timeProperty("recurrence-id", [recurrenceId]),
      );
    }
    events.push(component);
    return component;
  };

  return {
    addEvent,
    toString: (): string => {
      const calendar = new ICAL.Component("vcalendar");
      for (const [name, value] of properties) addText(calendar, name, value);
      if (first) calendar.addSubcomponent(timeZoneComponent(timeZone, first));
      for (const event of events) calendar.addSubcomponent(event);
      return `${calendar.toString()}\r\n`;
    },
  };
};
