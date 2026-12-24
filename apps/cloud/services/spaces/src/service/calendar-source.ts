import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import {
  CALENDAR_SOURCE_PAGE_LIMIT,
  CAPABILITY_MAX_RESULT_BYTES,
  CalendarEventsDataSchema,
  type CalendarEventsInput,
  CalendarEventsInputSchema,
  type CalendarListInput,
  CalendarListInputSchema,
  type CalendarItem as SourceItem,
} from "@k2b/cloud/contracts";
import type { AccessSubject } from "@k2b/cloud/server";
import { toPgUuidArray } from "@k2b/cloud/services";
import { type DateContext, dates } from "@k2b/stdlib";
import { z } from "zod";
import type { CalendarItem } from "../contracts";
import { buildSpaceItemHref } from "../routes";
import { buildSpacePrincipalCondition } from "./access";
import { readCalendarSourcePage } from "./items";
import { projectSpaces } from "./public-resources";
import { listPage } from "./spaces";

type SourceContext = { subject: AccessSubject; boundSpaceId?: string | null; dateConfig: DateContext };
export class CalendarSourceError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const CursorSchema = z
  .object({ scope: z.string().length(64), offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) })
  .strict();
const decode = (cursor: string | undefined, scope: string) => {
  if (!cursor) return 0;
  try {
    const parsed = CursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
    if (parsed.scope !== scope) throw new Error();
    return parsed.offset;
  } catch {
    throw new CalendarSourceError("CALENDAR_INVALID_CURSOR");
  }
};
const encode = (offset: number, scope: string) => Buffer.from(JSON.stringify({ offset, scope })).toString("base64url");

export const listSourceCalendars = async (raw: CalendarListInput, context: SourceContext) => {
  const input = CalendarListInputSchema.parse(raw);
  const limit = input.limit ?? CALENDAR_SOURCE_PAGE_LIMIT;
  const scope = hash({ subject: context.subject, boundSpaceId: context.boundSpaceId, limit });
  const offset = decode(input.cursor, scope);
  if (offset % limit) throw new CalendarSourceError("CALENDAR_INVALID_CURSOR");
  const page = await listPage({ ...context, pagination: { page: offset / limit + 1, perPage: limit } });
  const publicSpaces = await projectSpaces(page.items);
  // A member has a person/account/group grant. Public and authenticated-only grants make a Space readable, not suggested.
  const internalIds = page.items.map((space) => space.id);
  const membership = internalIds.length
    ? await sql<{ space_id: string }[]>`
    SELECT DISTINCT sa.space_id FROM spaces.space_access sa JOIN auth.access a ON a.id = sa.access_id
    WHERE sa.space_id = ANY(${toPgUuidArray(internalIds)}::uuid[]) AND a.permission <> 'none'
      AND ${buildSpacePrincipalCondition(context.subject)}
      AND (a.user_id IS NOT NULL OR a.group_id IS NOT NULL OR a.service_account_id IS NOT NULL)
  `
    : [];
  const members = new Set(membership.map((row) => row.space_id));
  return {
    items: publicSpaces.map((space, index) => ({
      id: space.id,
      name: space.name.slice(0, 200),
      ...(space.description ? { description: space.description.slice(0, 500) } : {}),
      ...(/^#[0-9a-fA-F]{6}$/.test(space.color) ? { color: space.color } : {}),
      suggested: members.has(page.items[index]!.id),
      visibility: "details" as const,
      writable: false,
      open: { rel: "open" as const, href: `/app/spaces/${space.id}?view=calendar` },
    })),
    next: page.hasNext ? encode(offset + publicSpaces.length, scope) : null,
  };
};

const nextDay = (key: string) => new Date(Date.parse(`${key}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** The old calendar stores all-day ends at 23:59:59.999; imported events may use exclusive midnight. */
const eventTime = (item: CalendarItem, dateConfig: DateContext) => {
  if (!item.startsAt || !item.endsAt) throw new CalendarSourceError("CALENDAR_AMBIGUOUS_TIME");
  if (!item.allDay) return { kind: "instant" as const, start: item.startsAt, end: item.endsAt, timeZone: dateConfig.timeZone ?? "UTC" };
  const start = dates.formatDateKey(item.startsAt, dateConfig);
  const endKey = dates.formatDateKey(item.endsAt, dateConfig);
  const atMidnight = dates.startOfDay(item.endsAt, dateConfig).getTime() === Date.parse(item.endsAt);
  return { kind: "date" as const, start, end: atMidnight && endKey > start ? endKey : nextDay(endKey) };
};
export const projectSourceItem = (item: CalendarItem, version: string, rule: string | null, dateConfig: DateContext): SourceItem => {
  const seriesId = item.recurringEventId;
  const originalStart = item.recurrenceId;
  if ((seriesId && !originalStart) || (!seriesId && originalStart)) throw new CalendarSourceError("CALENDAR_AMBIGUOUS_RECURRENCE");
  const itemId = seriesId ?? item.id;
  // RRULE is display-only. A valid legacy rule beyond the contract's display budget still expands normally.
  const recurrence =
    seriesId && originalStart ? { seriesId, originalStart, rule: rule !== null && rule.length > 1000 ? null : rule } : null;
  const facts = {
    id: recurrence ? `${seriesId}:${originalStart}` : item.id,
    calendarId: item.spaceId,
    title: item.title.slice(0, 500),
    occurrence: recurrence,
    ref: { type: "spaces.item", id: itemId },
    open: {
      rel: "open" as const,
      href: `${buildSpaceItemHref(item.spaceId, itemId)}${originalStart ? `&occurrence=${encodeURIComponent(originalStart)}` : ""}`,
    },
    version,
  };
  if (item.startsAt && item.endsAt)
    return {
      type: "event",
      ...facts,
      time: eventTime(item, dateConfig),
      location: item.location?.slice(0, 500) ?? null,
      status: "confirmed",
      transparency: "busy",
    };
  if (!item.deadline) throw new CalendarSourceError("CALENDAR_AMBIGUOUS_TIME");
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(item.deadline);
  return {
    type: "deadline",
    ...facts,
    done: false,
    due:
      dateOnly || item.deadlineAllDay
        ? { kind: "date", date: dateOnly ? item.deadline : dates.formatDateKey(item.deadline, dateConfig) }
        : { kind: "instant", at: item.deadline, timeZone: dateConfig.timeZone ?? "UTC" },
  };
};

/**
 * One chronological page of the visible period: one statement reads the single items after the cursor and the open
 * series of the period (`readCalendarSourcePage`), so a page never re-reads the pages before it. The series keep the
 * current calendar's recurrence expansion and its complete-read guard.
 */
export const readSourceEvents = async (raw: CalendarEventsInput, context: SourceContext) => {
  const input = CalendarEventsInputSchema.parse(raw);
  const ids = [...new Set(input.calendarIds)].sort();
  const limit = input.limit ?? CALENDAR_SOURCE_PAGE_LIMIT;
  const scope = hash({
    // Cursors before the period read sorted by other positions.
    order: "period-v3",
    ids,
    from: input.from,
    to: input.to,
    limit,
    subject: context.subject,
    boundSpaceId: context.boundSpaceId,
    dateConfig: context.dateConfig,
  });
  let after: { at: number; id: string } | undefined;
  if (input.cursor) {
    try {
      const cursor = z
        .object({ scope: z.string(), after: z.object({ at: z.number().finite(), id: z.string() }).strict() })
        .strict()
        .parse(JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8")));
      if (cursor.scope !== scope) throw new Error();
      after = cursor.after;
    } catch {
      throw new CalendarSourceError("CALENDAR_INVALID_CURSOR");
    }
  }
  const page = await readCalendarSourcePage({
    subject: context.subject,
    boundSpaceId: context.boundSpaceId,
    dateConfig: context.dateConfig,
    spaceIds: ids,
    from: input.from,
    to: input.to,
    after,
    limit,
  });
  const point = (value: string) =>
    Date.parse(
      /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? dates.zonedDateTimeToInstant(`${value}T00:00`, context.dateConfig.timeZone ?? "UTC", { disambiguation: "compatible" })
        : value,
    );
  const stableId = (item: CalendarItem) =>
    item.recurringEventId && item.recurrenceId ? `${item.recurringEventId}:${item.recurrenceId}` : item.id;
  const start = (item: CalendarItem) => point(item.startsAt && item.endsAt ? eventTime(item, context.dateConfig).start : item.deadline!);
  type Position = { at: number; id: string };
  // Plain code-unit order, the same as the statement's `COLLATE "C"`.
  const compare = (a: Position, b: Position) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const belongs = (item: CalendarItem) => {
    if (item.startsAt && item.endsAt) {
      const time = eventTime(item, context.dateConfig);
      const begin = point(time.start);
      const end = point(time.end);
      return begin === end
        ? begin >= Date.parse(input.from) && begin < Date.parse(input.to)
        : begin < Date.parse(input.to) && end > Date.parse(input.from);
    }
    if (!item.deadline) return false;
    const due = point(item.deadline);
    return due >= Date.parse(input.from) && due < Date.parse(input.to);
  };
  // With more single items left, this page covers the positions up to the last single it read; occurrences after
  // that position wait for the next page, which reads the singles after it.
  const last = page.more ? page.singles.at(-1) : undefined;
  const bound: Position | undefined = last ? { at: last.at, id: last.item.id } : undefined;
  const candidates = [
    // A single item's position is its own short ID, as the statement orders it.
    ...page.singles.map((single) => ({ ...single, id: single.item.id })),
    ...page.series.map((entry) => ({ ...entry, at: start(entry.item), id: stableId(entry.item) })),
  ]
    .filter((entry) => (!after || compare(entry, after) > 0) && (!bound || compare(entry, bound) <= 0) && belongs(entry.item))
    .sort(compare);
  const chosen = candidates.slice(0, limit);
  const data = chosen.map((entry) =>
    projectSourceItem(entry.item, hash({ item: entry.item, updatedAt: entry.updatedAt }), entry.rule, context.dateConfig),
  );
  const next = (count: number) => {
    const position = count < candidates.length ? chosen[count - 1] : bound;
    return position ? Buffer.from(JSON.stringify({ scope, after: { at: position.at, id: position.id } })).toString("base64url") : null;
  };
  const result = { items: data, next: next(data.length) };
  // Account for the normal capability envelope too, not just data.
  while (Buffer.byteLength(JSON.stringify({ ok: true, data: result }), "utf8") > CAPABILITY_MAX_RESULT_BYTES) {
    if (result.items.length <= 1) throw new CalendarSourceError("CALENDAR_ITEM_TOO_LARGE");
    result.items.pop();
    result.next = next(result.items.length);
  }
  return CalendarEventsDataSchema.parse(result);
};
