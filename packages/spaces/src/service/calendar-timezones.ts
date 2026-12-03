import ICAL from "ical.js";
import { findIana } from "windows-iana";
import { MAX_OCCURRENCE_LOOKUP_STEPS } from "./recurrence";

const observanceRuleParts = new Set(["freq", "bymonth", "byday", "bymonthday", "until", "count", "interval", "wkst"]);

const boundedTimeZone = (component: ICAL.Component, year: number): ICAL.Timezone => {
  const resolvedZone = new ICAL.Component("vtimezone");
  resolvedZone.addPropertyWithValue("tzid", component.getFirstPropertyValue("tzid"));
  let remaining = MAX_OCCURRENCE_LOOKUP_STEPS;
  for (const observance of component.getAllSubcomponents()) {
    if (observance.name !== "standard" && observance.name !== "daylight") continue;
    const start = observance.getFirstPropertyValue("dtstart");
    const offsetFrom = observance.getFirstPropertyValue("tzoffsetfrom");
    const offsetTo = observance.getFirstPropertyValue("tzoffsetto");
    if (!(start instanceof ICAL.Time) || !(offsetFrom instanceof ICAL.UtcOffset) || !(offsetTo instanceof ICAL.UtcOffset)) {
      throw new Error("Calendar time zone definition is invalid");
    }
    const resolvedObservance = new ICAL.Component(observance.name);
    resolvedObservance.addPropertyWithValue("dtstart", start.clone());
    resolvedObservance.addPropertyWithValue("tzoffsetfrom", offsetFrom.clone());
    resolvedObservance.addPropertyWithValue("tzoffsetto", offsetTo.clone());
    for (const property of observance.getAllProperties("rdate")) {
      const dates = property.getValues();
      remaining -= dates.length;
      // ICAL.Timezone reads only the first value of each RDATE property.
      for (const date of dates) {
        if (!(date instanceof ICAL.Time)) throw new Error("Calendar time zone definition is invalid");
        resolvedObservance.addPropertyWithValue("rdate", date.clone());
      }
    }
    const rules = observance.getAllProperties("rrule");
    for (const property of rules) {
      const parts: unknown = property.toJSON()[3];
      if (!parts || typeof parts !== "object" || Object.keys(parts).some((part) => !observanceRuleParts.has(part))) {
        throw new Error("Calendar time zone definition is invalid");
      }
      const rule = property.getFirstValue();
      if (!(rule instanceof ICAL.Recur) || rule.freq !== "YEARLY") throw new Error("Calendar time zone definition is invalid");
      if (rule.until?.zone === ICAL.Timezone.utcTimezone) {
        rule.until.adjust(0, 0, 0, offsetFrom.toSeconds());
        rule.until.zone = ICAL.Timezone.localTimezone;
      }
      const iterator = rule.iterator(start);
      // Materialize only the needed coverage, sharing Spaces' occurrence lookup budget.
      for (;;) {
        if (remaining-- <= 0) throw new Error("Calendar time zone recurrence is too complex");
        const occurrence = iterator.next();
        if (!occurrence || occurrence.year > year + 1) break;
        resolvedObservance.addPropertyWithValue("rdate", occurrence.clone());
      }
    }
    if (remaining < 0) throw new Error("Calendar time zone recurrence is too complex");
    resolvedZone.addSubcomponent(resolvedObservance);
  }
  return new ICAL.Timezone(resolvedZone);
};

const timezoneOffsetMs = (instant: Date, timeZone: string): number => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return (
    Date.UTC(
      Number(values.year),
      Number(values.month) - 1,
      Number(values.day),
      Number(values.hour),
      Number(values.minute),
      Number(values.second),
    ) - instant.getTime()
  );
};

/** Resolve Windows IDs through CLDR's global mapping; custom IDs use their own VTIMEZONE. */
export const calendarDateInTimeZone = (wallClock: number, timeZone: string, calendar: string): Date => {
  const iana = findIana(timeZone, "001")[0] ?? timeZone;
  try {
    let instant = new Date(wallClock - timezoneOffsetMs(new Date(wallClock), iana));
    instant = new Date(wallClock - timezoneOffsetMs(instant, iana));
    return instant;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }

  let component: ICAL.Component | undefined;
  try {
    component = new ICAL.Component(ICAL.parse(calendar))
      .getAllSubcomponents("vtimezone")
      .find((zone) => zone.getFirstPropertyValue("tzid") === timeZone);
  } catch {
    throw new Error("Calendar time zone definition is invalid");
  }
  if (!component || !component.getAllSubcomponents().some((part) => part.name === "standard" || part.name === "daylight")) {
    throw new Error(`Unsupported calendar time zone: ${timeZone}`);
  }
  try {
    // Keep the zone local to this invitation: TimezoneService is process-global.
    const date = new Date(wallClock);
    return ICAL.Time.fromData(
      {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
        hour: date.getUTCHours(),
        minute: date.getUTCMinutes(),
        second: date.getUTCSeconds(),
        isDate: false,
      },
      boundedTimeZone(component, date.getUTCFullYear()),
    ).toJSDate();
  } catch (error) {
    if (error instanceof Error && error.message === "Calendar time zone recurrence is too complex") throw error;
    throw new Error("Calendar time zone definition is invalid");
  }
};
