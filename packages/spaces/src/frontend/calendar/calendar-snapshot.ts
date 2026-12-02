import type { DrawnCalendarItem, SourcedCalendarItem } from "./calendar-model";

type Identity = [appId: string, calendarId: string, id: string];
/**
 * The first HTML's transport, decoded before either server or browser renders. A tuple carries the drawn facts once,
 * without an object key per fact and nested time objects per entry in Seroval. Full client reads stay domain objects.
 * Optional tails omit only defaults; even the entry's own time zone survives a failed detail read.
 */
export type CalendarSnapshotItem =
  | [
      kind: "event" | "date-event",
      ...identity: Identity,
      title: string,
      start: string,
      end: string,
      zone?: string | null,
      location?: string | null,
      status?: "cancelled",
    ]
  | [kind: "deadline" | "date-deadline", ...identity: Identity, title: string, at: string, zone?: string | null, done?: true]
  | [kind: "busy" | "date-busy", ...identity: Identity, start: string, end: string, zone?: string | null, status?: "cancelled"];

export const snapshotItem = (item: SourcedCalendarItem): CalendarSnapshotItem => {
  const identity: Identity = [item.appId, item.calendarId, item.id];
  if (item.type === "deadline") {
    const due = item.due;
    const fields: ["deadline" | "date-deadline", ...Identity, string, string] = [
      due.kind === "date" ? "date-deadline" : "deadline",
      ...identity,
      item.title,
      due.kind === "date" ? due.date : due.at,
    ];
    const zone = due.kind === "instant" ? due.timeZone : null;
    return item.done ? [...fields, zone, true] : zone ? [...fields, zone] : fields;
  }
  const time = item.time;
  const zone = time.kind === "instant" ? time.timeZone : null;
  if (item.type === "busy") {
    const fields: ["busy" | "date-busy", ...Identity, string, string] = [
      time.kind === "date" ? "date-busy" : "busy",
      ...identity,
      time.start,
      time.end,
    ];
    return item.status === "cancelled" ? [...fields, zone, "cancelled"] : zone ? [...fields, zone] : fields;
  }
  const fields: ["event" | "date-event", ...Identity, string, string, string] = [
    time.kind === "date" ? "date-event" : "event",
    ...identity,
    item.title,
    time.start,
    time.end,
  ];
  return item.status === "cancelled"
    ? [...fields, zone, item.location, "cancelled"]
    : item.location !== null
      ? [...fields, zone, item.location]
      : zone
        ? [...fields, zone]
        : fields;
};

/** Restore the same drawn item for SSR and hydration; opening it still uses the canonical client detail read. */
export const restoreItem = (snapshot: CalendarSnapshotItem): DrawnCalendarItem => {
  const [kind, appId, calendarId, id] = snapshot;
  const identity = { appId, calendarId, id };
  switch (kind) {
    case "event":
    case "date-event": {
      const [, , , , title, start, end, zone, location, status] = snapshot;
      return {
        type: "event",
        ...identity,
        title,
        time: kind === "date-event" ? { kind: "date", start, end } : { kind: "instant", start, end, timeZone: zone ?? null },
        location: location ?? null,
        status: status ?? "confirmed",
      };
    }
    case "deadline":
    case "date-deadline": {
      const [, , , , title, at, zone, done] = snapshot;
      return {
        type: "deadline",
        ...identity,
        title,
        due: kind === "date-deadline" ? { kind: "date", date: at } : { kind: "instant", at, timeZone: zone ?? null },
        done: done ?? false,
      };
    }
    case "busy":
    case "date-busy": {
      const [, , , , start, end, zone, status] = snapshot;
      return {
        type: "busy",
        ...identity,
        time: kind === "date-busy" ? { kind: "date", start, end } : { kind: "instant", start, end, timeZone: zone ?? null },
        status: status ?? "confirmed",
      };
    }
  }
};
