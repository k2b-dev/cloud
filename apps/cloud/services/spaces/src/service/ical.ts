import { sql } from "@k2b/cloud";
import { coreSettings, logger } from "@k2b/cloud/services";
import { type DateContext, dates } from "@k2b/stdlib";
import type { Priority } from "@/contracts";
import { buildSpaceCalendarUid } from "../routes";
import { addText, calendarFile } from "./calendar-file";
import { parseRecurrenceRule } from "./recurrence";

const log = logger("spaces:ical");

// ==========================
// iCal Service
// ==========================

type DbSpace = {
  id: string;
  short_id: string;
  name: string;
  description: string | null;
  color: string;
  ical_token: string | null;
  created_at: Date;
  updated_at: Date;
};

type DbItem = {
  id: string;
  short_id: string;
  title: string;
  description: string | null;
  location: string | null;
  url: string | null;
  starts_at: Date | null;
  ends_at: Date | null;
  all_day: boolean;
  deadline: Date | null;
  deadline_date: string | null;
  priority: string | null;
  recurrence_rrule: string | null;
  recurrence_dtstart: Date | null;
  recurrence_exdate: Date[] | null;
  recurring_event_id: string | null;
  recurring_event_short_id: string | null;
  recurring_event_all_day: boolean | null;
  recurrence_id: Date | null;
  created_at: Date;
};

type ICalFeedItem = {
  id: string;
  shortId: string;
  title: string;
  description: string | null;
  location: string | null;
  url: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  allDay: boolean;
  deadline: Date | null;
  deadlineDate: string | null;
  priority: Priority | null;
  recurrenceRrule: string | null;
  recurrenceDtstart: Date | null;
  recurrenceExdate: Date[];
  recurringEventId: string | null;
  recurringEventShortId: string | null;
  recurringEventAllDay: boolean | null;
  recurrenceId: Date | null;
  createdAt: Date;
};

/**
 * Converts one space row into the shared `Space` type for iCal token lookup and feed metadata.
 */
const mapToSpace = (row: DbSpace) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  color: row.color,
  icalToken: row.ical_token,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

const mapItem = (row: DbItem): ICalFeedItem => ({
  id: row.id,
  shortId: row.short_id,
  title: row.title,
  description: row.description,
  location: row.location,
  url: row.url,
  startsAt: row.starts_at,
  endsAt: row.ends_at,
  allDay: row.all_day,
  deadline: row.deadline,
  deadlineDate: row.deadline_date,
  priority: row.priority as Priority | null,
  recurrenceRrule: row.recurrence_rrule,
  recurrenceDtstart: row.recurrence_dtstart,
  recurrenceExdate: row.recurrence_exdate ?? [],
  recurringEventId: row.recurring_event_id,
  recurringEventShortId: row.recurring_event_short_id,
  recurringEventAllDay: row.recurring_event_all_day,
  recurrenceId: row.recurrence_id,
  createdAt: row.created_at,
});

/**
 * Get a space by its iCal token
 */
export const getByToken = async (params: { token: string }): Promise<ReturnType<typeof mapToSpace> | null> => {
  const [row] = await sql<DbSpace[]>`
    SELECT id, short_id, name, description, color, ical_token, created_at, updated_at
    FROM spaces.spaces
    WHERE ical_token = ${params.token}
  `;
  return row ? mapToSpace(row) : null;
};

const eventUrl = (baseUrl: string, spaceId: string, item: ICalFeedItem): string =>
  item.url ?? `${baseUrl}/app/spaces/${spaceId}?view=calendar&item=${item.shortId}`;

/** The zone whose clock calendar files show. A calendar program sends no zone of its own when it reads the feed. */
export const installationTimeZone = async (): Promise<string> =>
  dates.normalizeTimeZone(await coreSettings.get<string>("app.timezone"), "UTC");

/** When an item is in the calendar. A deadline stands there as a whole day. */
const eventTimes = (item: ICalFeedItem, timeZone: string) => {
  if (item.startsAt && item.endsAt)
    return {
      startsAt: item.startsAt,
      endsAt: item.endsAt,
      allDay: item.allDay,
      recurrence: item.recurrenceRrule
        ? { rrule: item.recurrenceRrule, dtstart: item.recurrenceDtstart, exdate: item.recurrenceExdate }
        : null,
      replaces: item.recurrenceId ? { recurrenceId: item.recurrenceId, allDay: item.recurringEventAllDay ?? false } : undefined,
    };
  const deadline = item.deadlineDate
    ? dates.zonedDateTimeToInstant(`${item.deadlineDate}T00:00`, timeZone, { disambiguation: "compatible" })
    : item.deadline;
  return deadline ? { startsAt: deadline, endsAt: deadline, allDay: true } : null;
};

export const createICalContent = async (params: {
  space: DbSpace;
  items: ICalFeedItem[];
  baseUrl: string;
  appName?: string | null;
  dateConfig?: DateContext;
}): Promise<string> => {
  const timeZone = params.dateConfig?.timeZone ?? (await installationTimeZone());
  const appName = params.appName || (await coreSettings.get<string>("app.name")) || "App";
  const calendar = calendarFile(timeZone, [
    ["version", "2.0"],
    ["prodid", `-//${appName}//Spaces//DE`],
    ["name", params.space.name],
    ["x-wr-calname", params.space.name],
    ["x-wr-caldesc", params.space.description ?? ""],
    ["timezone-id", timeZone],
    ["x-wr-timezone", timeZone],
  ]);

  for (const item of params.items) {
    const times = eventTimes(item, timeZone);
    if (!times) continue;
    const isEvent = item.startsAt !== null && item.endsAt !== null;
    if (item.recurrenceRrule) {
      try {
        parseRecurrenceRule(item.recurrenceRrule);
      } catch (error) {
        // The calendar in Spaces leaves such a series out as well.
        log.warn("Skipping invalid recurring calendar series", { itemId: item.id, error });
        continue;
      }
    }
    const event = calendar.addEvent({ uid: buildSpaceCalendarUid(item.recurringEventShortId ?? item.shortId), sequence: 0, ...times });
    if (!event) continue;
    if (times.allDay) {
      event.addPropertyWithValue("x-microsoft-cdo-alldayevent", "TRUE");
      event.addPropertyWithValue("x-microsoft-msncalendar-alldayevent", "TRUE");
    }
    addText(event, "summary", isEvent ? item.title : `[Deadline] ${item.title}`);
    addText(event, "location", item.location);
    addText(event, "description", item.description);
    event.addPropertyWithValue("url", eventUrl(params.baseUrl, params.space.short_id, item));
    const priority = priorityToIcal(item.priority);
    if (priority) event.addPropertyWithValue("priority", priority);
    // No LAST-MODIFIED: some calendar programs keep the event they have unless it is newer, and the times in this file
    // also depend on the rules here and on the zone of the installation.
    event.addPropertyWithValue("created", item.createdAt.toISOString().replace(/\.\d{3}Z$/u, "Z"));
  }

  return calendar.toString();
};

/**
 * Generate iCal content for a space
 */
export const generate = async (params: { spaceId: string; baseUrl: string }): Promise<string> => {
  // Get space
  const [space] = await sql<DbSpace[]>`
    SELECT id, short_id, name, description, color, ical_token, created_at, updated_at
    FROM spaces.spaces
    WHERE id = ${params.spaceId}
  `;

  if (!space) {
    throw new Error("Space not found");
  }

  // Get all non-completed items with time data. As in the calendar, a changed event belongs to an open series that has
  // not left it out, and one that was completed keeps its original date empty.
  const rows = await sql<DbItem[]>`
    SELECT item.id, item.short_id, item.title, item.description, item.location, item.url, item.starts_at, item.ends_at,
           item.all_day, item.deadline, item.deadline_date::text AS deadline_date, item.priority, item.recurrence_rrule, item.recurrence_dtstart,
           COALESCE(item.recurrence_exdate, '{}') || ARRAY(
             SELECT changed.recurrence_id FROM spaces.items changed
             WHERE changed.recurring_event_id = item.id AND changed.recurrence_id IS NOT NULL AND changed.completed_at IS NOT NULL
           ) AS recurrence_exdate,
           item.recurring_event_id, recurring.short_id AS recurring_event_short_id, recurring.all_day AS recurring_event_all_day,
           item.recurrence_id, item.created_at
    FROM spaces.items item
    LEFT JOIN spaces.items recurring ON recurring.id = item.recurring_event_id
    WHERE item.space_id = ${params.spaceId}
      AND item.completed_at IS NULL
      AND (item.starts_at IS NOT NULL OR item.deadline IS NOT NULL OR item.deadline_date IS NOT NULL)
      AND (
        item.recurring_event_id IS NULL OR item.recurrence_id IS NULL
        OR (recurring.recurrence_rrule IS NOT NULL AND recurring.completed_at IS NULL
          AND item.recurrence_id <> ALL(COALESCE(recurring.recurrence_exdate, '{}')))
      )
    ORDER BY COALESCE(item.starts_at, item.deadline), item.deadline_date
  `;

  return createICalContent({
    space,
    items: rows.map(mapItem),
    baseUrl: params.baseUrl,
  });
};

/**
 * Convert priority to iCal priority (1-9, where 1 is highest)
 */
const priorityToIcal = (priority: Priority | null): number | undefined => {
  switch (priority) {
    case "urgent":
      return 1;
    case "high":
      return 3;
    case "medium":
      return 5;
    case "low":
      return 9;
    default:
      return undefined;
  }
};
