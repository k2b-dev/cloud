import { sql } from "@k2b/cloud";
import { isAgentServiceAccountKind } from "@k2b/cloud/contracts";
import {
  type AccessSubject,
  type AccessUser,
  authorizedId,
  createPermissionContext,
  listUsersWithAccess,
  type RequestAuthority,
  recursiveServiceAccountGroupIdsSubquery,
} from "@k2b/cloud/server";
import { escapeLikePattern, logger, toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import { get as settingsGet } from "@k2b/cloud/services/settings";
import { normalizeTimeZone } from "@k2b/cloud/shared";
import { type DateContext, dates } from "@k2b/stdlib";
import type {
  AssignedToFilter,
  CalendarItem,
  CreateItem,
  ItemActivityFilter,
  ItemFilter,
  ItemListResult,
  ItemType,
  MutationResult,
  OverlapItem,
  Priority,
  Recurrence,
  SpaceAssignableUser,
  SpaceItem,
  SpaceItemAssignee,
  SpaceItemClaim,
  SpaceTag,
  SplitRecurringItem,
  UpdatedSpaceItem,
  UpdateItem,
} from "@/contracts";
import { INACTIVE_ITEM_DAYS, ItemRequestKeySchema, validAssigneeDelta } from "@/contracts";
import { itemEventState, publishItemEvent, publishItemUpdated } from "../app-events";
import { generateAvailableShortId, newShortId, withShortId, withShortIdRetry } from "../lib/short-id";
import { spaceRule } from "../permissions";
import { descriptionPreview } from "../presentation/description-preview";
import type { RecurrenceRemoval, RemoveRecurrence } from "../recurrence-contracts";
import { CompletionInputSchema, type TaskWork } from "../work-contracts";
import { buildSpacePrincipalCondition, mayReadAcrossSpaces, SPACE_RESOURCE_TYPE, SPACES_APP_ID } from "./access";
import type { SpaceActivityIdentity } from "./activity";
import * as activity from "./activity";
import { assigneeChange, hasChanges, itemChangeMetadata, listDifference, tagChange } from "./activity-metadata";
import { cutCalendarSourcePage } from "./calendar-source-page";
import { publishDependentsChange } from "./item-dependencies";
import { insertMany as insertItemResourceReferences } from "./item-resource-references";
import { publishSpaceChange, spacesLive } from "./live";
import { projectItems } from "./public-resources";
import { rank } from "./rank";
import { listReachableSpaceIds, type ReachableSpaceIds, reachableIdsForSql } from "./reach";
import { getReactionsByItemIds, type ReactionViewer } from "./reactions";
import {
  CalendarReadLimitError,
  type ExpandedRecurringEvent,
  endedBeforeDate,
  endRecurrenceDeleting,
  expandRecurringEvents,
  hasEventLeft,
  MAX_OCCURRENCE_LOOKUP_STEPS,
  movedSeriesDates,
  parseRecurrenceRule,
  type RecurringEvent,
  type RecurringOverride,
  resolveRecurringOccurrence,
  shiftRecurrenceRule,
  splitRecurringEvent,
} from "./recurrence";
import * as taskWork from "./task-work";

// ==========================
// Items Service
// ==========================

type SqlExecutor = typeof sql;
const log = logger("spaces:items");
const systemActor: SpaceActivityIdentity = { kind: "system", id: null };
const hourBucket = () => {
  const value = new Date();
  value.setUTCMinutes(0, 0, 0);
  return value;
};

type CalendarEventPersistence = {
  title: string;
  description: string | null;
  location: string | null;
  url: string | null;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  recurrenceRule: string | null;
};

type DbItem = {
  id: string;
  space_id: string;
  column_id: string;
  title: string;
  description: string | null;
  location: string | null;
  url: string | null;
  starts_at: Date | null;
  ends_at: Date | null;
  all_day: boolean;
  deadline: Date | null;
  deadline_date: string | null;
  estimated_duration_minutes: number | null;
  priority: string | null;
  recurrence_rrule: string | null;
  recurrence_dtstart: Date | null;
  recurrence_exdate: Date[] | null;
  recurring_event_id: string | null;
  recurrence_id: Date | null;
  rank: string;
  completed_at: Date | null;
  created_by: string | null;
  created_by_workload?: boolean | null;
  created_at: Date;
  updated_at: Date;
};

type DbCalendarItem = {
  id: string;
  space_id: string;
  column_id: string;
  space_name: string;
  space_color: string;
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
  recurrence_id: Date | null;
  completed_at: Date | null;
};

type DbOverlapItem = {
  item_id: string;
  space_id: string;
  space_name: string;
  title: string;
  starts_at: Date;
  ends_at: Date;
};

type DbItemAssignee = {
  service_account_kind: SpaceItemAssignee["serviceAccountKind"] | null;
  kind: SpaceItemAssignee["kind"];
  item_id: string;
  id: string;
  display_name: string;
  avatar_hash: string | null;
};

type DbItemTag = {
  item_id: string;
  id: string;
  space_id: string;
  name: string;
  color: string;
};

const mapRecurrence = (row: Pick<DbItem, "recurrence_rrule" | "recurrence_dtstart" | "recurrence_exdate">): Recurrence | null => {
  if (!row.recurrence_rrule) return null;
  return {
    rrule: row.recurrence_rrule,
    dtstart: row.recurrence_dtstart?.toISOString() ?? null,
    exdate: (row.recurrence_exdate ?? []).map((date) => date.toISOString()),
  };
};

const toPgTimestampArray = (values: string[]): string => `{${values.map((value) => `"${new Date(value).toISOString()}"`).join(",")}}`;

const recurrenceValues = (recurrence: Recurrence | null | undefined) => ({
  rrule: recurrence?.rrule ?? null,
  dtstart: recurrence?.dtstart ?? null,
  exdate: recurrence?.exdate && recurrence.exdate.length > 0 ? toPgTimestampArray(recurrence.exdate) : null,
});

export const persistCalendarEvent = async (params: {
  db: SqlExecutor;
  spaceId: string;
  itemId: string | null;
  createdBy: string;
  completed: boolean;
  shortId: string;
  /** The zone of the installation. */
  timeZone: string;
  data: CalendarEventPersistence;
}): Promise<MutationResult<{ id: string; created: boolean }>> => {
  if (new Date(params.data.endsAt).getTime() <= new Date(params.data.startsAt).getTime()) {
    return { ok: false, error: "End time must be after start time", status: 400 };
  }
  if (params.data.recurrenceRule) {
    try {
      parseRecurrenceRule(params.data.recurrenceRule);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Invalid recurrence rule", status: 400 };
    }
  }

  if (!params.itemId) {
    const [column] = await params.db<{ id: string }[]>`
      SELECT id FROM spaces.columns
      WHERE space_id = ${params.spaceId}::uuid
      ORDER BY is_done, rank, id
      LIMIT 1
    `;
    if (!column) return { ok: false, error: "The destination Space needs an open column", status: 400 };
    const [created] = await params.db<{ id: string }[]>`
      INSERT INTO spaces.items (
        short_id, space_id, column_id, title, description, location, url, starts_at, ends_at, all_day,
        recurrence_rrule, recurrence_dtstart, recurrence_exdate, rank, created_by
      ) VALUES (
        ${params.shortId}, ${params.spaceId}::uuid, ${column.id}::uuid, ${params.data.title}, ${params.data.description},
        ${params.data.location}, ${params.data.url}, ${params.data.startsAt}::timestamptz, ${params.data.endsAt}::timestamptz,
        ${params.data.allDay}, ${params.data.recurrenceRule},
        ${params.data.recurrenceRule ? params.data.startsAt : null}::timestamptz,
        CASE WHEN ${params.data.recurrenceRule}::text IS NULL THEN NULL ELSE ARRAY[]::timestamptz[] END,
        COALESCE((SELECT MAX(rank) + 1024 FROM spaces.items WHERE column_id = ${column.id}::uuid), 1024),
        ${params.createdBy}::uuid
      )
      RETURNING id
    `;
    return created
      ? { ok: true, data: { id: created.id, created: true } }
      : { ok: false, error: "Could not create the calendar event", status: 500 };
  }

  const [current] = await params.db<
    {
      space_id: string;
      description: string | null;
      starts_at: Date | null;
      ends_at: Date | null;
      all_day: boolean;
      recurrence_rrule: string | null;
      recurrence_dtstart: Date | null;
      recurrence_exdate: Date[] | null;
      recurring_event_id: string | null;
      completed_at: Date | null;
    }[]
  >`
    SELECT space_id, description, starts_at, ends_at, all_day, recurrence_rrule, recurrence_dtstart, recurrence_exdate, recurring_event_id, completed_at
    FROM spaces.items
    WHERE id = ${params.itemId}::uuid
    FOR UPDATE
  `;
  if (!current || current.space_id !== params.spaceId) return { ok: false, error: "Event not found", status: 404 };
  if (params.data.recurrenceRule && current.recurring_event_id) {
    return { ok: false, error: "Recurring series cannot also be an override", status: 400 };
  }
  const eventBefore = await itemEventState(params.db, params.itemId);
  // The organizer's title, time and texts apply to the event that stays. What the person wrote on its first date stays.
  const stops = Boolean(current.recurrence_rrule && !params.data.recurrenceRule && !current.recurring_event_id);
  const changed = stops
    ? await lockChangedEvents(
        params.db,
        params.itemId,
        (current.recurrence_exdate ?? []).map((date) => date.toISOString()),
      )
    : [];
  const first = stops
    ? firstDate(
        {
          startsAt: current.starts_at!.toISOString(),
          endsAt: current.ends_at!.toISOString(),
          allDay: current.all_day,
          recurrence: {
            rrule: current.recurrence_rrule!,
            dtstart: current.recurrence_dtstart?.toISOString() ?? null,
            exdate: (current.recurrence_exdate ?? []).map((date) => date.toISOString()),
          },
        },
        changed,
        [{ timeZone: params.timeZone }],
      )
    : "";
  const own = changed.find((event) => event.date === first);
  if (own && (await invitedTwice(params.db, params.itemId, own.id))) return { ok: false, error: INVITED_TWICE_ON_UPDATE, status: 409 };
  const [ownText] = own
    ? await params.db<{ description: string | null; created_by: string | null }[]>`
        SELECT description, created_by FROM spaces.items WHERE id = ${own.id}::uuid
      `
    : [];
  const note = ownText?.description;
  let description = params.data.description;
  if (note && note !== current.description && note !== params.data.description) {
    const both = [params.data.description, note].filter(Boolean).join("\n\n");
    if (both.length <= MAX_DESCRIPTION_LENGTH) description = both;
    // A longer text could not be edited any more, so the notes become a comment, whole.
    else
      await params.db`
        INSERT INTO spaces.comments (short_id, item_id, user_id, content)
        VALUES (${await generateAvailableShortId(params.db, "comment")}, ${params.itemId}::uuid, ${ownText.created_by}::uuid, ${note})
      `;
  }
  const seriesShiftMilliseconds =
    current.recurrence_rrule && params.data.recurrenceRule && !current.recurring_event_id && current.starts_at
      ? new Date(params.data.startsAt).getTime() - current.starts_at.getTime()
      : 0;
  await params.db`
    UPDATE spaces.items
    SET title = ${params.data.title},
        description = ${description},
        location = ${params.data.location},
        url = ${params.data.url},
        starts_at = ${params.data.startsAt}::timestamptz,
        ends_at = ${params.data.endsAt}::timestamptz,
        all_day = ${params.data.allDay},
        recurrence_rrule = ${params.data.recurrenceRule},
        recurrence_dtstart = ${params.data.recurrenceRule ? params.data.startsAt : null}::timestamptz,
        recurrence_exdate = CASE
          WHEN ${params.data.recurrenceRule}::text IS NULL THEN NULL
          ELSE ARRAY[]::timestamptz[]
        END,
        updated_at = now()
    WHERE id = ${params.itemId}::uuid
  `;
  if (seriesShiftMilliseconds !== 0) {
    const interval = sql`(${seriesShiftMilliseconds}::double precision * interval '1 millisecond')`;
    await params.db`
      UPDATE spaces.items
      SET recurrence_id = recurrence_id + ${interval},
          starts_at = starts_at + ${interval},
          ends_at = ends_at + ${interval},
          updated_at = now()
      WHERE recurring_event_id = ${params.itemId}::uuid
        AND recurrence_id IS NOT NULL
    `;
    await params.db`
      UPDATE spaces.comments
      SET recurrence_id = recurrence_id + ${interval}
      WHERE item_id = ${params.itemId}::uuid
        AND recurrence_id IS NOT NULL
    `;
  }
  if (params.completed) {
    await params.db`
      WITH current_item AS (
        SELECT item.id, item.space_id, item.column_id, column_state.is_done AS column_is_done
        FROM spaces.items item
        JOIN spaces.columns column_state ON column_state.id = item.column_id
        WHERE item.id = ${params.itemId}::uuid
      ), target_column AS (
        SELECT COALESCE(
          (SELECT column_id FROM current_item WHERE column_is_done),
          (
            SELECT candidate.id
            FROM spaces.columns candidate
            JOIN current_item current_item_row ON current_item_row.space_id = candidate.space_id
            WHERE candidate.is_done
            ORDER BY candidate.rank ASC
            LIMIT 1
          )
        ) AS id
      ), target_rank AS (
        SELECT COALESCE(MAX(item.rank), 0) + 1024 AS value
        FROM spaces.items item
        JOIN target_column target ON target.id = item.column_id
      )
      UPDATE spaces.items item
      SET completed_at = now(),
          column_id = COALESCE((SELECT id FROM target_column), item.column_id),
          rank = CASE
            WHEN (SELECT id FROM target_column) IS DISTINCT FROM item.column_id THEN (SELECT value FROM target_rank)
            ELSE item.rank
          END,
          updated_at = now()
      WHERE item.id = ${params.itemId}::uuid
    `;
  }
  if (stops) {
    await endSeries(params.db, { seriesId: params.itemId, spaceId: params.spaceId, events: changed, first });
    // A cancelled series leaves no open event behind.
    if (params.completed)
      await params.db`
        UPDATE spaces.items AS item
        SET completed_at = series.completed_at, column_id = series.column_id
        FROM spaces.items AS series
        WHERE series.id = ${params.itemId}::uuid AND item.id = ANY(${toPgUuidArray(changed.map((event) => event.id))}::uuid[])
      `;
  }
  await publishItemUpdated(params.db, params.itemId, eventBefore);
  if (params.completed && current.completed_at === null) {
    await publishItemEvent(params.db, "item.completed", params.itemId, params.spaceId);
  }
  return { ok: true, data: { id: params.itemId, created: false } };
};

/**
 * Whether a client that moves a series sends the excluded dates it read, as they are stored or, like a form that was
 * open since before the server moved them, each by the distance of the start. Any other list is a choice of its own.
 */
const sendsStoredDates = (sent: string[], stored: string[], shiftMilliseconds: number): boolean => {
  const instants = (dates: string[], shift = 0) =>
    [...new Set(dates.map((date) => Date.parse(date) + shift))].sort((one, other) => one - other).join();
  return instants(sent) === instants(stored) || instants(sent) === instants(stored, shiftMilliseconds);
};

/**
 * Where the rows of a series go when a client sends excluded dates of its own. A date it moved by the distance of the
 * start hides its row only if the row goes there too, so all of them move by the distance where the two differ.
 */
const movedWithDates = (moved: Map<string, string>, sent: string[], shiftMilliseconds: number): Map<string, string> => {
  const instants = new Set(sent.map((date) => Date.parse(date)));
  const byDistance = new Map([...moved.keys()].map((date) => [date, new Date(Date.parse(date) + shiftMilliseconds).toISOString()]));
  const misses = [...byDistance].some(([date, place]) => place !== moved.get(date) && instants.has(Date.parse(place)));
  return misses ? byDistance : moved;
};

type SeriesZones = [installation: DateContext, ...others: DateContext[]];
/** The zones that calculate a series for a person who changes it: the installation's and their own. */
const seriesZones = async (person?: DateContext): Promise<SeriesZones> => {
  const installation = await seriesDateConfig();
  return person?.timeZone && person.timeZone !== installation.timeZone ? [installation, person] : [installation];
};

/**
 * Where the excluded dates of a locked series, its changed events and its comments go when it moves. `excluded` are the
 * dates that move along, `from` leaves out the events before it.
 */
const planSeriesMove = async (
  tx: SqlExecutor,
  params: Omit<Parameters<typeof movedSeriesDates>[0], "dates"> & { seriesId: string; excluded: string[]; onlyLater: boolean },
) => {
  const from = params.onlyLater ? new Date(params.from).toISOString() : null;
  const rows = await tx<{ recurrence_id: Date }[]>`
    SELECT recurrence_id FROM spaces.items
    WHERE recurring_event_id = ${params.seriesId}::uuid AND recurrence_id >= COALESCE(${from}::timestamptz, '-infinity')
    UNION
    SELECT recurrence_id FROM spaces.comments
    WHERE item_id = ${params.seriesId}::uuid AND recurrence_id >= COALESCE(${from}::timestamptz, '-infinity')
  `;
  const moved = movedSeriesDates({ ...params, dates: [...params.excluded, ...rows.map((row) => row.recurrence_id.toISOString())] });
  return { moved, exdate: params.excluded.map((date) => moved.get(date)!) };
};

/** Moves the changed events and the comments of a series to their new dates. An event moves as far as its date does. */
const moveSeriesRows = async (
  tx: SqlExecutor,
  params: { seriesId: string; targetId: string; moved: Map<string, string> },
): Promise<void> => {
  const { moved } = params;
  if (moved.size === 0) return;
  const before = toPgTimestampArray([...moved.keys()]);
  const after = toPgTimestampArray([...moved.values()]);
  // Each date is unique in its series, so the rows first leave the dates that others move to.
  const aside = sql`interval '2000 years'`;
  await tx`
    UPDATE spaces.items
    SET recurrence_id = recurrence_id - ${aside}
    WHERE recurring_event_id = ${params.seriesId}::uuid AND recurrence_id = ANY(${before}::timestamptz[])
  `;
  await tx`
    UPDATE spaces.items AS item
    SET recurring_event_id = ${params.targetId}::uuid,
        recurrence_id = dates.after,
        starts_at = item.starts_at + make_interval(secs => extract(epoch FROM dates.after - dates.before)::double precision),
        ends_at = item.ends_at + make_interval(secs => extract(epoch FROM dates.after - dates.before)::double precision),
        updated_at = now()
    FROM unnest(${before}::timestamptz[], ${after}::timestamptz[]) AS dates(before, after)
    WHERE item.recurring_event_id = ${params.seriesId}::uuid AND item.recurrence_id = dates.before - ${aside}
  `;
  await tx`
    UPDATE spaces.comments AS comment
    SET item_id = ${params.targetId}::uuid,
        recurrence_id = dates.after
    FROM unnest(${before}::timestamptz[], ${after}::timestamptz[]) AS dates(before, after)
    WHERE comment.item_id = ${params.seriesId}::uuid AND comment.recurrence_id = dates.before
  `;
};

/**
 * The changed events of a series that stops repeating. One on a date the series left out was deleted, so it stays as it
 * is and does not return.
 */
const lockChangedEvents = async (tx: SqlExecutor, seriesId: string, excluded: string[]) =>
  (
    await tx<{ id: string; recurrence_id: Date }[]>`
      SELECT id, recurrence_id FROM spaces.items
      WHERE recurring_event_id = ${seriesId}::uuid AND recurrence_id <> ALL(${toPgTimestampArray(excluded)}::timestamptz[])
      ORDER BY recurrence_id
      FOR UPDATE
    `
  ).map((row) => ({ id: row.id, date: row.recurrence_id.toISOString() }));

/**
 * Takes the changed events out of a series that stops repeating: each becomes a single event with the comments of its
 * date. The series' item is the event of the `first` date, so a changed version of that date goes into it, with its
 * people, tags and everything attached to it, and leaves no second event on that day. Returns how many changed events
 * stay.
 */
const endSeries = async (
  tx: SqlExecutor,
  params: {
    seriesId: string;
    spaceId: string;
    events: Array<{ id: string; date: string }>;
    first: string;
    /** False when the item no longer is an event, so the changed first date does not go into it. */
    merge?: boolean;
    keepAssignees?: boolean;
    keepTags?: boolean;
  },
): Promise<number> => {
  const { seriesId, spaceId, events, first } = params;
  const own = params.merge === false ? undefined : events.find((event) => event.date === first);
  const singles = toPgUuidArray(events.filter((event) => event !== own).map((event) => event.id));
  await tx`
    UPDATE spaces.comments AS comment
    SET item_id = item.id, recurrence_id = NULL
    FROM spaces.items AS item
    WHERE item.id = ANY(${singles}::uuid[]) AND comment.item_id = ${seriesId}::uuid AND comment.recurrence_id = item.recurrence_id
  `;
  await tx`
    UPDATE spaces.items SET recurring_event_id = NULL, recurrence_id = NULL, updated_at = now() WHERE id = ANY(${singles}::uuid[])
  `;
  await tx`
    UPDATE spaces.comments SET recurrence_id = NULL WHERE item_id = ${seriesId}::uuid AND recurrence_id = ${first}::timestamptz
  `;
  for (const event of events) if (event !== own) await publishSpaceChange(tx, { type: "item.updated", spaceId, itemId: event.id });
  if (!own) return events.length;

  await tx`UPDATE spaces.comments SET item_id = ${seriesId}::uuid WHERE item_id = ${own.id}::uuid`;
  // The guests of the changed event keep their invitation: it can still be updated and cancelled under its calendar ID.
  // Of two records only one is not cancelled (see `invitedTwice`), and that one stays.
  await tx`
    DELETE FROM spaces.calendar_invitation_sources AS series
    USING spaces.calendar_invitation_sources AS own
    WHERE series.item_id = ${seriesId}::uuid AND own.item_id = ${own.id}::uuid AND series.method = 'cancel'
  `;
  await tx`
    UPDATE spaces.calendar_invitation_sources SET item_id = ${seriesId}::uuid
    WHERE item_id = ${own.id}::uuid
      AND NOT EXISTS (SELECT 1 FROM spaces.calendar_invitation_sources WHERE item_id = ${seriesId}::uuid)
  `;
  // What was sent goes with its record. Deliveries of a record that stays behind would pass the series' record off as sent.
  await tx`
    UPDATE spaces.calendar_invitation_deliveries SET item_id = ${seriesId}::uuid
    WHERE item_id = ${own.id}::uuid
      AND NOT EXISTS (SELECT 1 FROM spaces.calendar_invitation_sources WHERE item_id = ${own.id}::uuid)
  `;
  if (!params.keepAssignees) {
    await tx`DELETE FROM spaces.item_assignees WHERE item_id = ${seriesId}::uuid`;
    await tx`UPDATE spaces.item_assignees SET item_id = ${seriesId}::uuid WHERE item_id = ${own.id}::uuid`;
  }
  if (!params.keepTags) {
    await tx`DELETE FROM spaces.item_tags WHERE item_id = ${seriesId}::uuid`;
    await tx`UPDATE spaces.item_tags SET item_id = ${seriesId}::uuid WHERE item_id = ${own.id}::uuid`;
  }
  await tx`
    INSERT INTO spaces.item_links (item_id, url, label, created_at)
    SELECT ${seriesId}::uuid, url, label, created_at FROM spaces.item_links WHERE item_id = ${own.id}::uuid
    ON CONFLICT DO NOTHING
  `;
  await tx`
    INSERT INTO spaces.item_resource_refs (item_id, resource_type, resource_id, label, created_at)
    SELECT ${seriesId}::uuid, resource_type, resource_id, label, created_at FROM spaces.item_resource_refs WHERE item_id = ${own.id}::uuid
    ON CONFLICT DO NOTHING
  `;
  await tx`
    INSERT INTO spaces.item_reactions (item_id, emoji, user_id, service_account_id, created_at)
    SELECT ${seriesId}::uuid, emoji, user_id, service_account_id, created_at FROM spaces.item_reactions WHERE item_id = ${own.id}::uuid
    ON CONFLICT DO NOTHING
  `;
  await tx`UPDATE spaces.item_attachments SET item_id = ${seriesId}::uuid WHERE item_id = ${own.id}::uuid`;
  await tx`UPDATE spaces.item_checklist_entries SET item_id = ${seriesId}::uuid WHERE item_id = ${own.id}::uuid`;
  // Without a bucket, an entry cannot collide with one the series has for the same hour.
  await tx`UPDATE spaces.activity_events SET item_id = ${seriesId}::uuid, bucket_started_at = NULL WHERE item_id = ${own.id}::uuid`;
  await publishSpaceChange(tx, { type: "item.deleted", spaceId, itemId: own.id });
  await publishDependentsChange(tx, { spaceId, blockerItemId: own.id });
  await tx`DELETE FROM spaces.items WHERE id = ${own.id}::uuid`;
  return events.length;
};

/**
 * The place in the series that the item of a series takes when it stops repeating: the first date the calendar shows in
 * the person's zone, as the rule gives it or as an event was changed on its own. The start of the series is none when
 * the rule has another weekday or the date was deleted. A deleted date never comes back.
 */
const firstDate = (
  series: Pick<SpaceItem, "startsAt" | "endsAt" | "allDay" | "recurrence">,
  events: Array<{ date: string }>,
  zones: SeriesZones,
): string => {
  const start = new Date(series.recurrence!.dtstart ?? series.startsAt!).toISOString();
  const event: RecurringEvent = {
    id: "series",
    title: "",
    start,
    end: new Date(Date.parse(start) + Date.parse(series.endsAt!) - Date.parse(series.startsAt!)).toISOString(),
    allDay: series.allDay,
    recurrence: { ...series.recurrence!, dtstart: start },
  };
  // The installation's zone only counts for a series that shows no date in the person's.
  const [ruled] = [...zones].reverse().flatMap((dateConfig) =>
    expandRecurringEvents({
      events: [event],
      rangeStart: start,
      rangeEnd: new Date(8_640_000_000_000_000),
      expansionLimit: 1,
      generationLimit: MAX_OCCURRENCE_LOOKUP_STEPS,
      dateConfig,
    }),
  );
  const dates = [...(ruled ? [new Date(ruled.start).toISOString()] : []), ...events.slice(0, 1).map((changed) => changed.date)];
  return dates.toSorted()[0] ?? start;
};

/** Said when both the series and its changed first date have guests: one event can keep only one guest list. */
const BOTH_INVITED = "because the series and its changed first date both have an invitation. Cancel the invitation of the first date, then";
const INVITED_TWICE_ON_SAVE = `The repetition was not turned off, ${BOTH_INVITED} save again.`;
const INVITED_TWICE_ON_UPDATE = `The update was not added, ${BOTH_INVITED} add the update again.`;

const invitedTwice = async (tx: SqlExecutor, seriesId: string, ownId: string): Promise<boolean> => {
  const [row] = await tx<{ count: number }[]>`
    SELECT COUNT(*)::int AS count FROM spaces.calendar_invitation_sources
    WHERE item_id IN (${seriesId}::uuid, ${ownId}::uuid) AND method <> 'cancel'
  `;
  return row!.count > 1;
};

/**
 * What the item of a series that stops repeating becomes: the event of its first date, as it was changed on its own, if
 * it was. A field the person sends in the same save is theirs.
 */
const asFirstDate = async (
  tx: SqlExecutor,
  params: { series: SpaceItem; data: UpdateItem; zones: SeriesZones },
): Promise<MutationResult<{ data: UpdateItem; events: Array<{ id: string; date: string }>; first: string; merge: boolean }>> => {
  const { series, data } = params;
  const events = await lockChangedEvents(tx, series.id, series.recurrence!.exdate);
  const first = firstDate(series, events, params.zones);
  // An item that loses its time becomes a task: no date of the series goes into it, each changed event stays.
  if (data.startsAt === null || data.endsAt === null) return { ok: true, data: { events, first, merge: false, data } };
  const own = events.find((event) => event.date === first);
  if (own && (await invitedTwice(tx, series.id, own.id))) return { ok: false, error: INVITED_TWICE_ON_SAVE, status: 409 };
  const shown = (own ? await get({ id: own.id }, tx) : null) ?? {
    ...series,
    startsAt: first,
    endsAt: new Date(Date.parse(first) + Date.parse(series.endsAt!) - Date.parse(series.startsAt!)).toISOString(),
  };
  return {
    ok: true,
    data: {
      events,
      first,
      merge: true,
      data: {
        ...data,
        title: data.title ?? shown.title,
        description: data.description === undefined ? shown.description : data.description,
        location: data.location === undefined ? shown.location : data.location,
        url: data.url === undefined ? shown.url : data.url,
        priority: data.priority === undefined ? shown.priority : data.priority,
        columnId: data.columnId ?? shown.columnId,
        startsAt: data.startsAt === undefined ? shown.startsAt : data.startsAt,
        endsAt: data.endsAt === undefined ? shown.endsAt : data.endsAt,
        allDay: data.allDay ?? shown.allDay,
      },
    },
  };
};

const replaceItemAssignees = async (db: SqlExecutor, itemId: string, principals: AssigneePrincipal[]): Promise<void> => {
  await db`DELETE FROM spaces.item_assignees WHERE item_id = ${itemId}`;
  if (principals.length === 0) return;
  await db`
    INSERT INTO spaces.item_assignees (item_id, user_id, service_account_id)
    SELECT ${itemId}::uuid, id, NULL::uuid
    FROM unnest(${toPgUuidArray(principals.filter((principal) => principal.kind === "user").map((principal) => principal.id))}::uuid[]) AS id
    UNION ALL
    SELECT ${itemId}::uuid, NULL::uuid, id
    FROM unnest(${toPgUuidArray(principals.filter((principal) => principal.kind === "service_account").map((principal) => principal.id))}::uuid[]) AS id
    ON CONFLICT DO NOTHING
  `;
};

const replaceItemTags = async (db: SqlExecutor, itemId: string, tagIds: string[]): Promise<void> => {
  await db`DELETE FROM spaces.item_tags WHERE item_id = ${itemId}`;

  for (const tagId of tagIds) {
    await db`
      INSERT INTO spaces.item_tags (item_id, tag_id)
      VALUES (${itemId}, ${tagId})
      ON CONFLICT DO NOTHING
    `;
  }
};

/** The tags an item has and the ones it will have, by name, for the history. */
const readTagChange = async (db: SqlExecutor, itemId: string, tagIds: readonly string[]) => {
  const rows = await db<{ id: string; name: string; before: boolean }[]>`
    WITH before AS (SELECT tag_id FROM spaces.item_tags WHERE item_id = ${itemId}::uuid)
    SELECT id, name, id IN (SELECT tag_id FROM before) AS before FROM spaces.tags
    WHERE id IN (SELECT tag_id FROM before UNION SELECT unnest(${toPgUuidArray([...tagIds])}::uuid[]))
  `;
  const named = (entries: typeof rows) => entries.map(({ id, name }) => ({ id, name }));
  return tagChange(named(rows.filter((row) => row.before)), named(rows.filter((row) => tagIds.includes(row.id))));
};

const listSpaceAccessIds = async (spaceId: string, db: SqlExecutor = sql): Promise<string[]> => {
  const rows = await db<{ access_id: string }[]>`
    SELECT access_id
    FROM spaces.space_access
    WHERE space_id = ${spaceId}::uuid
  `;
  return rows.map((row) => row.access_id);
};

const assignableUserDescription = (user: AccessUser): string => {
  const source = user.source.type === "direct" ? "direct access" : `via ${user.source.groupName}`;
  return `${user.uid} · ${source}`;
};

const uniqueIds = (ids: string[] | undefined): string[] => [...new Set(ids ?? [])];

/** Accounts need a readable direct or local-group grant; broad audiences never make them assignable. */
export const listServiceAccountsWithAccess = async (params: {
  spaceId: string;
  search?: string;
  ids?: string[];
  excludeIds?: string[];
  limit?: number;
  db?: SqlExecutor;
}): Promise<SpaceAssignableUser[]> => {
  if (params.ids?.length === 0) return [];
  const db = params.db ?? sql;
  const ids = uniqueIds(params.ids);
  const excluded = uniqueIds(params.excludeIds);
  const query = params.search?.trim().toLowerCase();
  const pattern = query ? `%${escapeLikePattern(query)}%` : null;
  // Match the people directory's existing query budget.
  const limit = Math.min(Math.max(params.limit ?? (ids.length || 20), 1), 500);
  const rows = await db<{ id: string; name: string; kind: "standalone" | "agent" | "resource_bound"; source: string }[]>`
    SELECT account.id, account.name, account.kind,
      CASE WHEN bool_or(access.service_account_id = account.id) THEN 'direct access'
        ELSE 'via ' || min(COALESCE(NULLIF(g.name, ''), g.cn)) END AS source
    FROM auth.service_accounts account
    JOIN auth.access access ON access.service_account_id = account.id
      OR access.group_id IN (${recursiveServiceAccountGroupIdsSubquery(sql`account.id`)})
    JOIN spaces.space_access space_access ON space_access.access_id = access.id
    LEFT JOIN auth.groups g ON g.id = access.group_id
    WHERE space_access.space_id = ${params.spaceId}::uuid
      AND access.permission IN ('read', 'write', 'admin')
      AND account.status = 'active'
      AND (
        account.kind IN ('standalone', 'agent')
        OR (account.kind = 'resource_bound' AND account.app_id = ${SPACES_APP_ID}
          AND account.resource_type = ${SPACE_RESOURCE_TYPE} AND account.resource_id = ${params.spaceId})
      )
      AND (${params.ids === undefined} OR account.id = ANY(${toPgUuidArray(ids)}::uuid[]))
      AND account.id <> ALL(${toPgUuidArray(excluded)}::uuid[])
    GROUP BY account.id
    HAVING ${pattern}::text IS NULL OR LOWER(account.name) LIKE ${pattern} ESCAPE '\\'
      OR bool_or(LOWER(COALESCE(NULLIF(g.name, ''), g.cn)) LIKE ${pattern} ESCAPE '\\')
    ORDER BY (${query ?? null}::text IS NOT NULL AND LOWER(account.name) = ${query ?? null}) DESC, account.name, account.id
    LIMIT ${limit}
  `;
  return rows.map((row) => ({
    kind: "service_account",
    serviceAccountKind: row.kind,
    id: row.id,
    displayName: row.name,
    avatarHash: null,
    uid: row.name,
    description: `${
      isAgentServiceAccountKind(row.kind)
        ? "agent"
        : row.kind === "resource_bound"
          ? "Space API key"
          : row.kind === "user_delegated"
            ? "personal API key"
            : "service account"
    } · ${row.source}`,
  }));
};

/** Lists the requested kinds together, ordered by exact search match, lowercased display name, then ID before limiting. */
export const listAssignableUsers = async (params: {
  spaceId: string;
  search?: string;
  ids?: string[];
  excludeUserIds?: string[];
  limit?: number;
  kind?: SpaceAssignableUser["kind"];
}): Promise<SpaceAssignableUser[]> => {
  if (params.ids?.length === 0) return [];
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 500);
  const [users, accounts] = await Promise.all([
    params.kind === "service_account"
      ? []
      : listSpaceAccessIds(params.spaceId).then((accessIds) =>
          listUsersWithAccess({ accessIds, search: params.search, userIds: params.ids, excludeUserIds: params.excludeUserIds, limit }),
        ),
    params.kind === "user"
      ? []
      : listServiceAccountsWithAccess({
          spaceId: params.spaceId,
          ids: params.ids,
          search: params.search,
          excludeIds: params.excludeUserIds,
          limit,
        }),
  ]);
  const people: SpaceAssignableUser[] = users.map((user) => ({
    kind: "user",
    id: user.id,
    displayName: user.displayName,
    avatarHash: user.avatarHash,
    uid: user.uid,
    description: assignableUserDescription(user),
  }));
  const query = params.search?.trim().toLowerCase();
  const exact = (entry: SpaceAssignableUser) =>
    Boolean(query && (entry.displayName.toLowerCase() === query || entry.uid.toLowerCase() === query));
  return [...new Map([...accounts, ...people].map((entry) => [entry.id, entry])).values()]
    .sort((a, b) => {
      const matchOrder = Number(exact(b)) - Number(exact(a));
      if (matchOrder) return matchOrder;
      const aName = a.displayName.toLowerCase();
      const bName = b.displayName.toLowerCase();
      return aName < bName ? -1 : aName > bName ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .slice(0, limit);
};

type AssigneePrincipal = Pick<SpaceItemAssignee, "kind" | "id">;

/** Principal-aware eligibility for filters, validation, template reads and replacement resolution. */
export const listAssigneePrincipalsWithAccess = async (
  spaceId: string,
  assigneeIds: string[],
  db: SqlExecutor = sql,
): Promise<AssigneePrincipal[]> => {
  const ids = uniqueIds(assigneeIds);
  if (ids.length === 0) return [];
  const [users, accounts] = await Promise.all([
    listUsersWithAccess({ accessIds: await listSpaceAccessIds(spaceId, db), userIds: ids, limit: ids.length, db }),
    listServiceAccountsWithAccess({ spaceId, ids, limit: ids.length, db }),
  ]);
  return [
    ...accounts.map((account): AssigneePrincipal => ({ kind: "service_account", id: account.id })),
    ...users.map((user): AssigneePrincipal => ({ kind: "user", id: user.id })),
  ];
};

/** The principals that currently have access to the Space, in their given order. */
export const filterAssigneeIdsWithAccess = async (spaceId: string, assigneeIds: string[], db: SqlExecutor = sql): Promise<string[]> => {
  const valid = new Set((await listAssigneePrincipalsWithAccess(spaceId, assigneeIds, db)).map((principal) => principal.id));
  return uniqueIds(assigneeIds).filter((id) => valid.has(id));
};

/** Keeps current principals and resolves new validated IDs, preferring people over service accounts. */
export const resolveAssigneePrincipals = async (
  spaceId: string,
  assigneeIds: string[],
  db: SqlExecutor = sql,
  current: AssigneePrincipal[] = [],
): Promise<AssigneePrincipal[]> => {
  const ids = uniqueIds(assigneeIds);
  const principals = new Map(current.map((principal) => [principal.id, principal]));
  const eligible = await listAssigneePrincipalsWithAccess(
    spaceId,
    ids.filter((id) => !principals.has(id)),
    db,
  );
  // People follow accounts in the eligibility result and take precedence for new IDs.
  for (const principal of eligible) principals.set(principal.id, principal);
  return ids.flatMap((id) => {
    const principal = principals.get(id);
    return principal ? [principal] : [];
  });
};

/** Caller holds the item row lock, shared with claim and assignee writes. */
const readAssigneePrincipals = (itemId: string, db: SqlExecutor): Promise<AssigneePrincipal[]> => db<AssigneePrincipal[]>`
  SELECT CASE WHEN user_id IS NOT NULL THEN 'user' ELSE 'service_account' END AS kind,
    COALESCE(user_id, service_account_id) AS id
  FROM spaces.item_assignees WHERE item_id = ${itemId}::uuid
`;

export const validateAssigneeIdsInSpace = async (
  spaceId: string,
  assigneeIds: string[] | undefined,
  db: SqlExecutor = sql,
): Promise<MutationResult<void>> => {
  const ids = uniqueIds(assigneeIds);
  const validIds = new Set(await filterAssigneeIdsWithAccess(spaceId, ids, db));
  const invalidCount = ids.filter((id) => !validIds.has(id)).length;
  if (invalidCount > 0) {
    return {
      ok: false,
      error: invalidCount === 1 ? "Assignee must have access to this space" : "Assignees must have access to this space",
      status: 400,
    };
  }
  return { ok: true, data: undefined };
};

/** Existing concrete assignees can stay without re-validation. */
const validateAssigneeReplacementInSpace = async (
  spaceId: string,
  current: AssigneePrincipal[],
  assigneeIds: string[] | undefined,
  db: SqlExecutor,
): Promise<MutationResult<void>> => {
  if (assigneeIds === undefined) return { ok: true, data: undefined };
  const keepIds = new Set(current.map((row) => row.id));
  return validateAssigneeIdsInSpace(
    spaceId,
    assigneeIds.filter((id) => !keepIds.has(id)),
    db,
  );
};

const validateRecurrenceInput = async (
  params: {
    spaceId: string;
    startsAt: string | null | undefined;
    endsAt: string | null | undefined;
    recurrence: Recurrence | null | undefined;
    recurringEventId: string | null | undefined;
    recurrenceId: string | null | undefined;
    dateConfig?: DateContext;
  },
  db: SqlExecutor = sql,
): Promise<MutationResult<void>> => {
  const isSeries = !!params.recurrence?.rrule;
  const isOverride = !!params.recurringEventId || !!params.recurrenceId;

  if (isSeries && isOverride) {
    return { ok: false, error: "Recurring series cannot also be an override", status: 400 };
  }
  if (isSeries && (!params.startsAt || !params.endsAt)) {
    return { ok: false, error: "Recurring events require start and end times", status: 400 };
  }
  if (isSeries) {
    try {
      parseRecurrenceRule(params.recurrence!.rrule);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Invalid recurrence rule", status: 400 };
    }
  }
  if (isOverride) {
    if (!params.recurringEventId || !params.recurrenceId) {
      return { ok: false, error: "Recurring overrides require parent event and recurrence id", status: 400 };
    }
    if (!params.startsAt || !params.endsAt) {
      return { ok: false, error: "Recurring overrides require start and end times", status: 400 };
    }
    const [parent] = await db<
      {
        id: string;
        title: string;
        starts_at: Date;
        ends_at: Date;
        all_day: boolean;
        recurrence_rrule: string;
        recurrence_dtstart: Date | null;
        recurrence_exdate: Date[] | null;
      }[]
    >`
      SELECT id, title, starts_at, ends_at, all_day, recurrence_rrule, recurrence_dtstart, recurrence_exdate
      FROM spaces.items
      WHERE id = ${params.recurringEventId}
        AND space_id = ${params.spaceId}
        AND recurrence_rrule IS NOT NULL
        AND recurring_event_id IS NULL
    `;
    if (!parent) {
      return { ok: false, error: "Parent recurring event not found in space", status: 400 };
    }
    const occurrence = resolveRecurringOccurrence({
      event: {
        id: parent.id,
        title: parent.title,
        start: parent.starts_at,
        end: parent.ends_at,
        allDay: parent.all_day,
        recurrence: {
          rrule: parent.recurrence_rrule,
          dtstart: parent.recurrence_dtstart ?? parent.starts_at,
          exdate: parent.recurrence_exdate ?? [],
        },
      },
      recurrenceId: params.recurrenceId!,
      dateConfig: params.dateConfig,
    });
    if (!occurrence) {
      return { ok: false, error: "Recurring occurrence not found", status: 400 };
    }
  }

  return { ok: true, data: undefined };
};

export const validateTagIdsInSpace = async (
  spaceId: string,
  tagIds: string[] | undefined,
  db: SqlExecutor = sql,
): Promise<MutationResult<void>> => {
  if (!tagIds || tagIds.length === 0) return { ok: true, data: undefined };
  const uniqueTagIds = [...new Set(tagIds)];
  const [row] = await db<{ count: number }[]>`
    SELECT COUNT(*)::int AS count
    FROM spaces.tags
    WHERE space_id = ${spaceId} AND id = ANY(${toPgUuidArray(uniqueTagIds)}::uuid[])
  `;
  if ((row?.count ?? 0) !== uniqueTagIds.length) {
    return { ok: false, error: "Tag not found in space", status: 400 };
  }
  return { ok: true, data: undefined };
};

/**
 * Converts one item row from `spaces.items` into the API-facing `SpaceItem` object.
 */
const mapToItem = (row: DbItem): SpaceItem => ({
  id: row.id,
  spaceId: row.space_id,
  columnId: row.column_id,
  title: row.title,
  description: row.description,
  location: row.location,
  url: row.url,
  startsAt: row.starts_at?.toISOString() ?? null,
  endsAt: row.ends_at?.toISOString() ?? null,
  allDay: row.all_day,
  deadline: row.deadline_date ?? row.deadline?.toISOString() ?? null,
  deadlineAllDay: row.deadline_date != null,
  estimatedDurationMinutes: row.estimated_duration_minutes,
  activeBlockerCount: 0,
  priority: (row.priority as Priority) ?? null,
  recurrence: mapRecurrence(row),
  recurringEventId: row.recurring_event_id,
  recurrenceId: row.recurrence_id?.toISOString() ?? null,
  rank: row.rank,
  completedAt: row.completed_at?.toISOString() ?? null,
  createdBy: row.created_by,
  createdByWorkload: row.created_by_workload === true,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  lastActivityAt: row.updated_at.toISOString(),
});

/**
 * Get assignees for an item
 */
const getAssignees = async (itemId: string, db: SqlExecutor = sql): Promise<SpaceItemAssignee[]> => {
  const rows = await db<Omit<DbItemAssignee, "item_id">[]>`
    SELECT COALESCE(u.id, sa.id) AS id, COALESCE(u.display_name, u.uid, sa.name) AS display_name, u.avatar_hash, sa.kind AS service_account_kind,
      CASE WHEN ia.user_id IS NOT NULL THEN 'user' ELSE 'service_account' END AS kind
    FROM spaces.item_assignees ia
    LEFT JOIN auth.users u ON ia.user_id = u.id
    LEFT JOIN auth.service_accounts sa ON ia.service_account_id = sa.id
    WHERE ia.item_id = ${itemId}
    ORDER BY display_name, id
  `;
  return rows.map((r) => ({
    kind: r.kind,
    serviceAccountKind: r.service_account_kind ?? undefined,
    id: r.id,
    displayName: r.display_name,
    avatarHash: r.avatar_hash,
  }));
};

/**
 * Get tags for an item
 */
const getTags = async (itemId: string, db: SqlExecutor = sql): Promise<SpaceTag[]> => {
  const rows = await db<{ id: string; space_id: string; name: string; color: string }[]>`
    SELECT t.id, t.space_id, t.name, t.color
    FROM spaces.item_tags it
    JOIN spaces.tags t ON it.tag_id = t.id
    WHERE it.item_id = ${itemId}
    ORDER BY t.name
  `;
  return rows.map((r) => ({
    id: r.id,
    spaceId: r.space_id,
    name: r.name,
    color: r.color,
  }));
};

const getAssigneesByItemIds = async (itemIds: string[]): Promise<Map<string, SpaceItemAssignee[]>> => {
  if (itemIds.length === 0) return new Map();
  const rows = await sql<DbItemAssignee[]>`
    SELECT ia.item_id, COALESCE(u.id, sa.id) AS id, COALESCE(u.display_name, u.uid, sa.name) AS display_name, u.avatar_hash, sa.kind AS service_account_kind,
      CASE WHEN ia.user_id IS NOT NULL THEN 'user' ELSE 'service_account' END AS kind
    FROM spaces.item_assignees ia
    LEFT JOIN auth.users u ON ia.user_id = u.id
    LEFT JOIN auth.service_accounts sa ON ia.service_account_id = sa.id
    WHERE ia.item_id = ANY(${toPgUuidArray(itemIds)}::uuid[])
    ORDER BY ia.item_id, display_name, id
  `;
  const grouped = new Map<string, SpaceItemAssignee[]>();
  for (const row of rows) {
    grouped.set(row.item_id, [
      ...(grouped.get(row.item_id) ?? []),
      {
        kind: row.kind,
        serviceAccountKind: row.service_account_kind ?? undefined,
        id: row.id,
        displayName: row.display_name,
        avatarHash: row.avatar_hash,
      },
    ]);
  }
  return grouped;
};

const getTagsByItemIds = async (itemIds: string[]): Promise<Map<string, SpaceTag[]>> => {
  if (itemIds.length === 0) return new Map();
  const rows = await sql<DbItemTag[]>`
    SELECT it.item_id, t.id, t.space_id, t.name, t.color
    FROM spaces.item_tags it
    JOIN spaces.tags t ON it.tag_id = t.id
    WHERE it.item_id = ANY(${toPgUuidArray(itemIds)}::uuid[])
    ORDER BY it.item_id, t.name
  `;
  const grouped = new Map<string, SpaceTag[]>();
  for (const row of rows) {
    grouped.set(row.item_id, [
      ...(grouped.get(row.item_id) ?? []),
      {
        id: row.id,
        spaceId: row.space_id,
        name: row.name,
        color: row.color,
      },
    ]);
  }
  return grouped;
};

const getActiveBlockerCountsByItemIds = async (itemIds: string[], db: SqlExecutor = sql): Promise<Map<string, number>> => {
  if (itemIds.length === 0) return new Map();
  const rows = await db<{ item_id: string; count: number }[]>`
    SELECT dependency.item_id, COUNT(*)::int AS count
    FROM spaces.item_dependencies dependency
    JOIN spaces.items blocker ON blocker.id = dependency.blocker_item_id
    WHERE dependency.item_id = ANY(${toPgUuidArray(itemIds)}::uuid[])
      AND blocker.completed_at IS NULL
    GROUP BY dependency.item_id
  `;
  return new Map(rows.map((row) => [row.item_id, row.count]));
};

const getLastActivityByItemIds = async (itemIds: string[]): Promise<Map<string, string>> => {
  if (itemIds.length === 0) return new Map();
  const rows = await sql<{ item_id: string; last_activity_at: Date }[]>`
    SELECT item_id, MAX(last_occurred_at) AS last_activity_at
    FROM spaces.activity_events
    WHERE item_id = ANY(${toPgUuidArray(itemIds)}::uuid[]) AND action NOT LIKE 'comment.%'
    GROUP BY item_id
  `;
  return new Map(rows.map((row) => [row.item_id, row.last_activity_at.toISOString()]));
};

/** Open tasks with an active work claim (`activity: "claimed"`). */
const claimedMatch = () => sql`EXISTS (SELECT 1 FROM spaces.task_work tw WHERE tw.item_id = i.id AND tw.claim IS NOT NULL)`;

const getClaimsByItemIds = async (itemIds: string[], db: SqlExecutor = sql): Promise<Map<string, SpaceItemClaim>> => {
  if (itemIds.length === 0) return new Map();
  const rows = await db<
    {
      item_id: string;
      claim: TaskWork["claim"];
      service_account_kind: SpaceItemAssignee["serviceAccountKind"] | null;
      display_name: string;
      avatar_hash: string | null;
    }[]
  >`
    SELECT tw.item_id, tw.claim,
      COALESCE(NULLIF(u.display_name, ''), u.uid, sa.name,
        CASE tw.claim->'actor'->>'kind' WHEN 'user' THEN 'Former user' ELSE 'Former service account' END) AS display_name,
      u.avatar_hash, sa.kind AS service_account_kind
    FROM spaces.task_work tw
    LEFT JOIN auth.users u ON tw.claim->'actor'->>'kind' = 'user' AND u.id = (tw.claim->'actor'->>'id')::uuid
    LEFT JOIN auth.service_accounts sa ON tw.claim->'actor'->>'kind' = 'service_account' AND sa.id = (tw.claim->'actor'->>'id')::uuid
    WHERE tw.item_id = ANY(${toPgUuidArray(itemIds)}::uuid[]) AND tw.claim IS NOT NULL
  `;
  return new Map(
    rows.flatMap((row) =>
      row.claim
        ? [
            [
              row.item_id,
              {
                ...row.claim,
                serviceAccountKind: row.service_account_kind ?? undefined,
                displayName: row.display_name,
                avatarHash: row.avatar_hash,
              },
            ] satisfies [string, SpaceItemClaim],
          ]
        : [],
    ),
  );
};

/** Reactions are attached only for a viewer, because their `own` state and people list are personal. */
const hydrateRelations = async (items: SpaceItem[], viewer?: ReactionViewer): Promise<SpaceItem[]> => {
  if (items.length === 0) return items;
  const itemIds = items.map((item) => item.id);
  const [assigneesByItemId, tagsByItemId, blockerCountsByItemId, lastActivityByItemId, claimsByItemId, reactionsByItemId] =
    await Promise.all([
      getAssigneesByItemIds(itemIds),
      getTagsByItemIds(itemIds),
      getActiveBlockerCountsByItemIds(itemIds),
      getLastActivityByItemIds(itemIds),
      getClaimsByItemIds(itemIds),
      viewer ? getReactionsByItemIds(itemIds, viewer) : null,
    ]);
  for (const item of items) {
    item.assignees = assigneesByItemId.get(item.id) ?? [];
    item.tags = tagsByItemId.get(item.id) ?? [];
    item.activeBlockerCount = blockerCountsByItemId.get(item.id) ?? 0;
    item.lastActivityAt = lastActivityByItemId.get(item.id) ?? item.updatedAt;
    item.claim = claimsByItemId.get(item.id) ?? null;
    if (reactionsByItemId) item.reactions = reactionsByItemId.get(item.id) ?? [];
  }
  return items;
};

const calendarSortTime = (item: CalendarItem, dateConfig?: DateContext): number => {
  if (item.startsAt) return new Date(item.startsAt).getTime();
  if (!item.deadline) return 0;
  return new Date(
    isDateOnly(item.deadline)
      ? dates.zonedDateTimeToInstant(`${item.deadline}T00:00`, deadlineTimeZone(dateConfig), { disambiguation: "compatible" })
      : item.deadline,
  ).getTime();
};
const isDateOnly = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
const deadlineTimeZone = (dateConfig?: DateContext) => dateConfig?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
const deadlineDaySql = (timeZone: string) => sql`COALESCE(i.deadline_date, (i.deadline AT TIME ZONE ${timeZone})::date)`;
const deadlineSortSql = (timeZone: string) => sql`COALESCE(i.deadline, i.deadline_date::timestamp AT TIME ZONE ${timeZone})`;
const deadlineWindow = (dateConfig?: DateContext) => {
  const todayStart = dates.today(dateConfig);
  return {
    todayStart: todayStart.toISOString(),
    tomorrowStart: dates.addDays(todayStart, 1, dateConfig).toISOString(),
    todayKey: dates.formatDateKey(todayStart, dateConfig),
    weekEndKey: dates.formatDateKey(dates.addDays(todayStart, 7, dateConfig), dateConfig),
  };
};

/** isTaskOverdue in SQL; completion is owned by the status filter. */
const overdueMatch = (dateConfig?: DateContext) =>
  sql`((i.starts_at IS NULL OR i.ends_at IS NULL) AND COALESCE(${deadlineDaySql(deadlineTimeZone(dateConfig))} < ${deadlineWindow(dateConfig).todayKey}::date, false))`;

/**
 * Upcoming in SQL: what does not overlap today and is not past, neither a task whose due day has passed nor an event
 * that ended before today. Completion is owned by the status filter. The count and the list read the same condition.
 */
const upcomingMatch = (dateConfig?: DateContext) => {
  const { todayStart, tomorrowStart } = deadlineWindow(dateConfig);
  return sql`((i.starts_at IS NULL OR i.starts_at >= ${tomorrowStart}::timestamptz)
    AND NOT ${overdueMatch(dateConfig)} AND NOT COALESCE(i.ends_at <= ${todayStart}::timestamptz, false))`;
};

/** For me in SQL: an open task (no time span, in no done column) assigned to the reader. The count and the list read it. */
/**
 * What a person's own list holds: "tasks" (the PWA's My tasks, the Start summary) are the open tasks assigned to them;
 * "work" (For me on the web) adds the events assigned to them that have not ended before today. Each surface counts
 * and lists with the same condition.
 */
export type WorkKinds = "tasks" | "work";

const assignedOpenTaskMatch = (userId: string, kinds: WorkKinds = "tasks", dateConfig?: DateContext) =>
  sql`(i.completed_at IS NULL AND c.is_done = false
    AND ${kinds === "work" ? sql`((i.starts_at IS NULL OR i.ends_at IS NULL) OR i.ends_at > ${deadlineWindow(dateConfig).todayStart}::timestamptz)` : sql`(i.starts_at IS NULL OR i.ends_at IS NULL)`}
    AND EXISTS (SELECT 1 FROM spaces.item_assignees ia WHERE ia.item_id = i.id AND ia.user_id = ${userId}::uuid))`;

/** The web sidebar needs just one count. Start with the reader's assignments instead of computing the
 * dashboard's other five totals and date buckets for every item in every reachable Space. */
export async function countMyWork(userId: string, spaceIds: ReachableSpaceIds, dateConfig?: DateContext) {
  const [row] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count
    FROM spaces.items i
    JOIN spaces.columns c ON c.id = i.column_id
    WHERE i.space_id = ANY(${toPgUuidArray(reachableIdsForSql(spaceIds))}::uuid[])
      AND ${assignedOpenTaskMatch(userId, "work", dateConfig)}
  `;
  return row?.count ?? 0;
}

/**
 * Dashboard widget query: today's events and the next deadlines, across
 * every space the user can reach (direct user grant, group grant,
 * authenticated_only, or fully public). One SQL roundtrip.
 *
 * - "Events today" = events overlapping or tasks due during
 *   the current day in the caller's date context, ignoring already-completed.
 * - "Next deadlines" = open items (not in is_done columns and not
 *   completed) ordered by deadline ASC NULLS LAST, then created_at.
 */
/** Up to three people assigned to a row, by name, read in the row's own statement. */
export type RowPerson = { id: string; name: string; avatarHash: string | null };
/** The claim on a row as the reader saw it: its id, and the holder's name when it is someone else. */
export type RowClaim = { id: string; by: string | null };
/** How many people a row shows in its stack before "+n" counts the rest. */
const ROW_PEOPLE = 3;
/** How many tags a row names after its status (mockup v6, "Planned · offsite"). */
const ROW_TAGS = 2;
/**
 * A row's status (its column's name), its first people and how many there are, its place and first tags, as columns of
 * the row's own statement: bounded correlated reads on the assignees' and tags' primary keys, never a statement per row.
 * Needs `i` and `c` in scope.
 */
const rowFacts = (userId: string) => sql`
  c.name AS status_name,
  (
    SELECT COALESCE(json_agg(json_build_object('id', p.id, 'name', p.name, 'avatarHash', p.avatar_hash) ORDER BY p.name, p.id), '[]'::json)
    FROM (
      SELECT u.id, COALESCE(NULLIF(u.display_name, ''), u.uid) AS name, u.avatar_hash
      FROM spaces.item_assignees ia JOIN auth.users u ON u.id = ia.user_id
      WHERE ia.item_id = i.id
      ORDER BY 2, u.id
      LIMIT ${ROW_PEOPLE}
    ) p
  ) AS people,
  (SELECT COUNT(*)::int FROM spaces.item_assignees ia WHERE ia.item_id = i.id) AS people_count,
  i.location,
  ARRAY(
    SELECT tg.name FROM spaces.item_tags it JOIN spaces.tags tg ON tg.id = it.tag_id
    WHERE it.item_id = i.id ORDER BY tg.name, tg.id LIMIT ${ROW_TAGS}
  ) AS tags,
  (
    SELECT json_build_object(
      'id', tw.claim->>'id',
      'by', CASE
        WHEN tw.claim->'actor'->>'kind' = 'user' AND tw.claim->'actor'->>'id' = ${userId} THEN NULL
        ELSE COALESCE(NULLIF(u.display_name, ''), u.uid, sa.name,
          CASE tw.claim->'actor'->>'kind' WHEN 'user' THEN 'Former user' ELSE 'Former service account' END)
      END)
    FROM spaces.task_work tw
    LEFT JOIN auth.users u ON tw.claim->'actor'->>'kind' = 'user' AND u.id = (tw.claim->'actor'->>'id')::uuid
    LEFT JOIN auth.service_accounts sa ON tw.claim->'actor'->>'kind' = 'service_account' AND sa.id = (tw.claim->'actor'->>'id')::uuid
    WHERE tw.item_id = i.id AND tw.claim IS NOT NULL
  ) AS claim`;

export type DashboardItem = {
  id: string;
  shortId: string;
  spaceId: string;
  spaceShortId: string;
  spaceName: string;
  spaceColor: string | null;
  spaceIcalToken: string | null;
  title: string;
  priority: "low" | "medium" | "high" | "urgent" | null;
  startsAt: string | null;
  endsAt: string | null;
  allDay: boolean;
  deadline: string | null;
  deadlineAllDay: boolean;
  status: string;
  people: RowPerson[];
  peopleCount: number;
  /** Where an event takes place, and the item's first tags by name. */
  location: string | null;
  tags: string[];
  claim: RowClaim | null;
};

export const dashboardSnapshot = async (params: {
  userId: string;
  /** What the reader's own count counts; tasks only by default. */
  kinds?: WorkKinds;
  todoLimit: number;
  /** Limit all counts and lists to this internal Space id, preserving the access checks. */
  spaceId?: string;
  dateConfig?: DateContext;
  /** Omit for the dashboard widget; overview routes load only their selected list. */
  view?: "today" | "upcoming" | "counts";
  /** How many of today's entries to read; the dashboard widget shows the first five. */
  eventLimit?: number;
  /** Skip this many rows of the lists read, for the next page of one view. */
  offset?: number;
  /**
   * The Spaces the user reaches, when the request resolved them already. Omitted, a read across Spaces resolves them
   * here, and a read of one Space checks that Space's grants in its own statement.
   */
  spaceIds?: ReachableSpaceIds;
}): Promise<{
  openTodoCount: number;
  assignedToMeCount: number;
  /** Open tasks assigned to the reader whose due day has passed (isTaskOverdue), counted with the other counts. */
  assignedOverdueCount: number;
  urgentCount: number;
  todayCount: number;
  upcomingCount: number;
  events: DashboardItem[];
  todos: DashboardItem[];
}> => {
  const subject = { type: "user" as const, userId: params.userId };
  // A read across Spaces filters by the reachable ids, so it stays on the space_id indexes. A read of one Space (a
  // widget for it) checks that Space's grants once in the same statement and needs no resolution.
  const reach =
    params.spaceId && !params.spaceIds
      ? sql`EXISTS (
          SELECT 1 FROM spaces.space_access sa JOIN auth.access a ON a.id = sa.access_id
          WHERE sa.space_id = ${params.spaceId}::uuid AND a.permission <> 'none' AND ${buildSpacePrincipalCondition(subject)}
        )`
      : sql`i.space_id = ANY(${toPgUuidArray(reachableIdsForSql(params.spaceIds ?? (await listReachableSpaceIds(subject))))}::uuid[])`;
  const { todayStart, tomorrowStart } = deadlineWindow(params.dateConfig);
  const spaceFilter = params.spaceId ? sql`AND i.space_id = ${params.spaceId}::uuid` : sql``;
  // Counts and lists keep to the reachable Spaces, also when limited to one Space.
  const [agg] = await sql<
    {
      open_count: number;
      assigned_count: number;
      assigned_overdue_count: number;
      urgent_count: number;
      today_count: number;
      upcoming_count: number;
    }[]
  >`
    SELECT
      COUNT(*) FILTER (WHERE i.completed_at IS NULL AND c.is_done = false)::int AS open_count,
      COUNT(*) FILTER (WHERE ${assignedOpenTaskMatch(params.userId, params.kinds, params.dateConfig)})::int AS assigned_count,
      COUNT(*) FILTER (
        WHERE i.completed_at IS NULL AND c.is_done = false AND ${overdueMatch(params.dateConfig)}
          AND EXISTS (SELECT 1 FROM spaces.item_assignees ia WHERE ia.item_id = i.id AND ia.user_id = ${params.userId}::uuid)
      )::int AS assigned_overdue_count,
      COUNT(*) FILTER (WHERE i.completed_at IS NULL AND c.is_done = false AND i.priority = 'urgent')::int AS urgent_count,
      COUNT(*) FILTER (
        WHERE i.completed_at IS NULL AND (
          (i.ends_at > ${todayStart}::timestamptz AND i.starts_at < ${tomorrowStart}::timestamptz)
          OR (${deadlineDaySql(deadlineTimeZone(params.dateConfig))} = ${deadlineWindow(params.dateConfig).todayKey}::date)
        )
      )::int AS today_count,
      COUNT(*) FILTER (WHERE i.completed_at IS NULL AND c.is_done = false AND ${upcomingMatch(params.dateConfig)})::int AS upcoming_count
    FROM spaces.items i
    JOIN spaces.columns c ON c.id = i.column_id
    JOIN spaces.spaces s ON s.id = i.space_id
    WHERE ${reach}
    ${spaceFilter}
  `;

  type DbWidget = {
    id: string;
    short_id: string;
    space_id: string;
    space_short_id: string;
    space_name: string;
    space_color: string | null;
    space_ical: string | null;
    title: string;
    priority: "low" | "medium" | "high" | "urgent" | null;
    starts_at: string | null;
    ends_at: string | null;
    all_day: boolean;
    deadline: string | null;
    deadline_date: string | null;
    status_name: string;
    people: RowPerson[];
    people_count: number;
    location: string | null;
    tags: string[];
    claim: RowClaim | null;
  };

  // Today's events: overlaps today's window OR deadline within today.
  const eventRows =
    params.view && params.view !== "today"
      ? []
      : await sql<DbWidget[]>`
    SELECT i.id, i.short_id, i.space_id, s.short_id AS space_short_id, s.name AS space_name, s.color AS space_color, s.ical_token AS space_ical,
           i.title, i.priority,
           i.starts_at::text AS starts_at, i.ends_at::text AS ends_at, i.all_day, i.deadline::text AS deadline, i.deadline_date::text AS deadline_date,
           ${rowFacts(params.userId)}
    FROM spaces.items i
    JOIN spaces.columns c ON c.id = i.column_id
    JOIN spaces.spaces s ON s.id = i.space_id
    WHERE i.completed_at IS NULL
      ${spaceFilter}
      AND (
        (i.ends_at > ${todayStart}::timestamptz AND i.starts_at < ${tomorrowStart}::timestamptz)
        OR (${deadlineDaySql(deadlineTimeZone(params.dateConfig))} = ${deadlineWindow(params.dateConfig).todayKey}::date)
      )
      AND ${reach}
    ORDER BY (i.all_day OR i.deadline_date IS NOT NULL) DESC, COALESCE(i.starts_at, ${deadlineSortSql(deadlineTimeZone(params.dateConfig))}) ASC, i.id ASC
    LIMIT ${params.eventLimit ?? 5} OFFSET ${params.offset ?? 0}
  `;

  // Next-up todos: open, not in is_done columns, ordered by deadline.
  const todoRows =
    params.view && params.view !== "upcoming"
      ? []
      : await sql<DbWidget[]>`
    SELECT i.id, i.short_id, i.space_id, s.short_id AS space_short_id, s.name AS space_name, s.color AS space_color, s.ical_token AS space_ical,
           i.title, i.priority,
           i.starts_at::text AS starts_at, i.ends_at::text AS ends_at, i.all_day, i.deadline::text AS deadline, i.deadline_date::text AS deadline_date,
           ${rowFacts(params.userId)}
    FROM spaces.items i
    JOIN spaces.columns c ON c.id = i.column_id
    JOIN spaces.spaces s ON s.id = i.space_id
    WHERE i.completed_at IS NULL
      ${spaceFilter}
      AND c.is_done = false
      AND ${upcomingMatch(params.dateConfig)}
      AND ${reach}
    ORDER BY ${deadlineSortSql(deadlineTimeZone(params.dateConfig))} ASC NULLS LAST, i.created_at ASC, i.id ASC
    LIMIT ${params.todoLimit} OFFSET ${params.offset ?? 0}
  `;

  const map = (r: DbWidget): DashboardItem => ({
    id: r.id,
    shortId: r.short_id,
    spaceId: r.space_id,
    spaceShortId: r.space_short_id,
    spaceName: r.space_name,
    spaceColor: r.space_color,
    spaceIcalToken: r.space_ical,
    title: r.title,
    priority: r.priority,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    allDay: r.all_day,
    deadline: r.deadline_date ?? (r.deadline ? new Date(r.deadline).toISOString() : null),
    deadlineAllDay: r.deadline_date != null,
    status: r.status_name,
    people: r.people,
    peopleCount: r.people_count,
    location: r.location,
    tags: r.tags,
    claim: r.claim,
  });

  return {
    openTodoCount: agg?.open_count ?? 0,
    assignedToMeCount: agg?.assigned_count ?? 0,
    assignedOverdueCount: agg?.assigned_overdue_count ?? 0,
    urgentCount: agg?.urgent_count ?? 0,
    todayCount: agg?.today_count ?? 0,
    upcomingCount: agg?.upcoming_count ?? 0,
    // Postgres arrays arrive as typed arrays, which JSON would write as objects; the contract carries plain numbers.
    events: eventRows.map(map),
    todos: todoRows.map(map),
  };
};

/**
 * List items for a space as a plain board snapshot.
 */
export const list = async (params: { spaceId: string; includeCompleted?: boolean; viewer?: ReactionViewer }): Promise<SpaceItem[]> => {
  const { spaceId, includeCompleted = false } = params;

  let rows: DbItem[];
  if (includeCompleted) {
    rows = await sql<DbItem[]>`
      SELECT
        i.id, i.space_id, i.column_id, i.title, i.description, i.location, i.url, i.starts_at, i.ends_at, i.all_day, i.deadline, i.deadline_date::text AS deadline_date,
        i.estimated_duration_minutes, i.priority, i.recurrence_rrule, i.recurrence_dtstart, i.recurrence_exdate, i.recurring_event_id, i.recurrence_id,
        i.rank::text AS rank,
        i.completed_at, i.created_by, i.created_by_workload, i.created_at, i.updated_at
      FROM spaces.items i
      LEFT JOIN spaces.columns c ON c.id = i.column_id
      WHERE i.space_id = ${spaceId}
      ORDER BY c.rank, i.rank
    `;
  } else {
    rows = await sql<DbItem[]>`
      SELECT
        i.id, i.space_id, i.column_id, i.title, i.description, i.location, i.url, i.starts_at, i.ends_at, i.all_day, i.deadline, i.deadline_date::text AS deadline_date,
        i.estimated_duration_minutes, i.priority, i.recurrence_rrule, i.recurrence_dtstart, i.recurrence_exdate, i.recurring_event_id, i.recurrence_id,
        i.rank::text AS rank,
        i.completed_at, i.created_by, i.created_by_workload, i.created_at, i.updated_at
      FROM spaces.items i
      LEFT JOIN spaces.columns c ON c.id = i.column_id
      WHERE i.space_id = ${spaceId} AND i.completed_at IS NULL
      ORDER BY c.rank, i.rank
    `;
  }

  return hydrateRelations(rows.map(mapToItem), params.viewer);
};

type ItemListParams = {
  spaceId: string;
  filter: ItemFilter;
  viewer?: ReactionViewer;
  currentUserId?: string;
  dateConfig?: DateContext;
};

/** The WHERE and ORDER BY of one filtered list, shared by a single list and the board's columns read together. */
const itemListSql = (params: Omit<ItemListParams, "viewer">) => {
  const { spaceId, filter, currentUserId } = params;
  const {
    itemIds,
    type,
    status,
    activity: activityFilter,
    priority,
    tagIds,
    assigneeIds,
    assignedTo,
    columnIds,
    deadlineFilter,
    deadlineBefore,
    search,
    sort,
    sortDesc,
    groupBy,
  } = filter;

  // Build WHERE conditions as SQL fragments (safe from injection)
  // Base condition - always filter by space
  let conditions = sql`i.space_id = ${spaceId}`;

  // Resolve public item IDs in the query so deleted or unknown items simply do not match.
  if (itemIds !== undefined) {
    conditions = sql`${conditions} AND i.id IN (
      SELECT id FROM spaces.items WHERE space_id = ${spaceId}::uuid AND short_id = ANY(${toPgTextArray(itemIds)}::text[])
    )`;
  }

  // Type filter (task vs event)
  if (type === "task") {
    conditions = sql`${conditions} AND (i.starts_at IS NULL OR i.ends_at IS NULL)`;
  } else if (type === "event") {
    conditions = sql`${conditions} AND (i.starts_at IS NOT NULL AND i.ends_at IS NOT NULL)`;
  }

  if (filter.blocked !== undefined) {
    conditions = sql`${conditions} AND EXISTS (
      SELECT 1 FROM spaces.item_dependencies d JOIN spaces.items b ON b.id = d.blocker_item_id
      WHERE d.item_id = i.id AND b.completed_at IS NULL
    ) = ${filter.blocked}`;
  }

  if (filter.overdue !== undefined) {
    conditions = filter.overdue
      ? sql`${conditions} AND ${overdueMatch(params.dateConfig)}`
      : sql`${conditions} AND NOT ${overdueMatch(params.dateConfig)}`;
  }

  // Status filter
  if (status === "active") {
    conditions = sql`${conditions} AND i.completed_at IS NULL`;
  } else if (status === "completed") {
    conditions = sql`${conditions} AND i.completed_at IS NOT NULL`;
  }

  if (activityFilter === "inactive") {
    conditions = sql`${conditions}
      AND i.completed_at IS NULL
      AND i.starts_at IS NULL
      AND i.ends_at IS NULL
      AND COALESCE(
        (SELECT MAX(item_activity.last_occurred_at) FROM spaces.activity_events item_activity WHERE item_activity.item_id = i.id AND item_activity.action NOT LIKE 'comment.%'),
        i.updated_at
      ) < now() - (${INACTIVE_ITEM_DAYS} * interval '1 day')`;
  } else if (activityFilter === "claimed") {
    conditions = sql`${conditions} AND ${claimedMatch()}`;
  }

  // Priority filter - use IN with parameterized values
  if (priority && priority.length > 0) {
    conditions = sql`${conditions} AND i.priority = ANY(${toPgTextArray(priority)}::text[])`;
  }

  // Column filter
  if (columnIds && columnIds.length > 0) {
    conditions = sql`${conditions} AND i.column_id = ANY(${toPgUuidArray(columnIds)}::uuid[])`;
  }

  // Deadline filter
  if (deadlineFilter === "overdue") {
    conditions = sql`${conditions} AND ${overdueMatch(params.dateConfig)}`;
  } else if (deadlineFilter === "today") {
    conditions = sql`${conditions} AND ${deadlineDaySql(deadlineTimeZone(params.dateConfig))} = ${deadlineWindow(params.dateConfig).todayKey}::date`;
  } else if (deadlineFilter === "week") {
    conditions = sql`${conditions} AND ${deadlineDaySql(deadlineTimeZone(params.dateConfig))} >= ${deadlineWindow(params.dateConfig).todayKey}::date AND ${deadlineDaySql(deadlineTimeZone(params.dateConfig))} < ${deadlineWindow(params.dateConfig).weekEndKey}::date`;
  } else if (deadlineFilter === "none") {
    conditions = sql`${conditions} AND (i.deadline IS NULL AND i.deadline_date IS NULL)`;
  }
  if (deadlineBefore) {
    conditions = sql`${conditions} AND ${deadlineSortSql(deadlineTimeZone(params.dateConfig))} < ${deadlineBefore}::timestamptz`;
  }

  // Tag filter (items that have ANY of the specified tags)
  if (tagIds && tagIds.length > 0) {
    conditions = sql`${conditions} AND EXISTS (
      SELECT 1 FROM spaces.item_tags it
      WHERE it.item_id = i.id AND it.tag_id = ANY(${toPgUuidArray(tagIds)}::uuid[])
    )`;
  }

  // Assignee filter (items assigned to ANY of the specified principals)
  if (assigneeIds && assigneeIds.length > 0) {
    conditions = sql`${conditions} AND EXISTS (
      SELECT 1 FROM spaces.item_assignees ia
      WHERE ia.item_id = i.id AND (ia.user_id = ANY(${toPgUuidArray(assigneeIds)}::uuid[])
        OR ia.service_account_id = ANY(${toPgUuidArray(assigneeIds)}::uuid[]))
    )`;
  }

  // AssignedTo filter (all, assigned, me, unassigned)
  if (assignedTo === "assigned") {
    conditions = sql`${conditions} AND EXISTS (
      SELECT 1 FROM spaces.item_assignees ia
      WHERE ia.item_id = i.id
    )`;
  } else if (assignedTo === "me" && currentUserId) {
    conditions = sql`${conditions} AND EXISTS (
      SELECT 1 FROM spaces.item_assignees ia
      WHERE ia.item_id = i.id AND ia.user_id = ${currentUserId}
    )`;
  } else if (assignedTo === "unassigned") {
    conditions = sql`${conditions} AND NOT EXISTS (
      SELECT 1 FROM spaces.item_assignees ia
      WHERE ia.item_id = i.id
    )`;
  }

  // Search filter (search in title and description)
  if (search && search.trim()) {
    const searchPattern = `%${escapeLikePattern(search.trim())}%`;
    conditions = sql`${conditions} AND (i.title ILIKE ${searchPattern} OR i.description ILIKE ${searchPattern} OR i.location ILIKE ${searchPattern} OR i.url ILIKE ${searchPattern})`;
  }

  // Build ORDER BY clause as SQL fragment
  let orderClause = sql`c.rank ASC, i.rank ASC, i.id ASC`;
  switch (sort) {
    case "priority":
      // Custom order: urgent > high > medium > low > null
      orderClause = sortDesc
        ? sql`CASE i.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 WHEN 'low' THEN 4 ELSE 5 END DESC, i.rank ASC, i.id ASC`
        : sql`CASE i.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 WHEN 'low' THEN 4 ELSE 5 END ASC, i.rank ASC, i.id ASC`;
      break;
    case "deadline":
      orderClause = sortDesc
        ? sql`CASE WHEN i.starts_at IS NOT NULL AND i.ends_at IS NOT NULL THEN i.starts_at ELSE ${deadlineSortSql(deadlineTimeZone(params.dateConfig))} END DESC NULLS FIRST, i.rank ASC, i.id ASC`
        : sql`CASE WHEN i.starts_at IS NOT NULL AND i.ends_at IS NOT NULL THEN i.starts_at ELSE ${deadlineSortSql(deadlineTimeZone(params.dateConfig))} END ASC NULLS LAST, i.rank ASC, i.id ASC`;
      break;
    case "urgency": {
      // the most urgent first, then the earlier due (an event by its start), then the manual order: Overdue's question
      const urgency = sql`CASE i.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 WHEN 'low' THEN 4 ELSE 5 END`;
      const due = sql`CASE WHEN i.starts_at IS NOT NULL AND i.ends_at IS NOT NULL THEN i.starts_at ELSE ${deadlineSortSql(deadlineTimeZone(params.dateConfig))} END`;
      orderClause = sortDesc
        ? sql`${urgency} DESC, ${due} DESC NULLS FIRST, i.rank ASC, i.id ASC`
        : sql`${urgency} ASC, ${due} ASC NULLS LAST, i.rank ASC, i.id ASC`;
      break;
    }
    case "created":
      orderClause = sortDesc ? sql`i.created_at DESC, i.id ASC` : sql`i.created_at ASC, i.id ASC`;
      break;
    case "updated":
      orderClause = sortDesc ? sql`i.updated_at DESC, i.id ASC` : sql`i.updated_at ASC, i.id ASC`;
      break;
    case "title":
      orderClause = sortDesc ? sql`i.title DESC, i.id ASC` : sql`i.title ASC, i.id ASC`;
      break;
    case "column":
      break;
  }

  // Group before pagination, then apply the selected sort within each group.
  // These keys match the list's groups; resource IDs remain internal until projection.
  const sortClause = orderClause;
  let groupKey = sql`COALESCE(i.priority, 'none')`;
  switch (groupBy) {
    case "priority":
      orderClause = sql`CASE i.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 WHEN 'low' THEN 4 ELSE 5 END ASC, ${orderClause}`;
      break;
    case "column":
      groupKey = sql`i.column_id::text`;
      orderClause = sql`c.rank ASC, ${orderClause}`;
      break;
    case "tag":
      // Space tags are ordered by name. Pages follow each item's first tag; the rows of a page come back in the
      // selected sort, because an item with several tags also shows in its other tag groups.
      orderClause = sql`(SELECT MIN(t.name) FROM spaces.item_tags it JOIN spaces.tags t ON t.id = it.tag_id WHERE it.item_id = i.id) ASC NULLS LAST, ${orderClause}`;
      break;
    case "deadline": {
      const timeZone = params.dateConfig?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      const todayKey = dates.formatDateKey(dates.today(params.dateConfig), params.dateConfig);
      const event = sql`i.starts_at IS NOT NULL AND i.ends_at IS NOT NULL`;
      // An event that began earlier and still runs today stands under today, as the list groups it (`scheduleDay`).
      const firstDay = sql`(i.starts_at AT TIME ZONE ${timeZone})::date`;
      const lastDay = sql`((i.ends_at - INTERVAL '1 millisecond') AT TIME ZONE ${timeZone})::date`;
      const eventDay = sql`CASE WHEN ${firstDay} < ${todayKey}::date AND ${lastDay} >= ${todayKey}::date THEN ${todayKey}::date ELSE ${firstDay} END`;
      const day = sql`CASE WHEN ${event} THEN ${eventDay} ELSE ${deadlineDaySql(timeZone)} END`;
      const past = sql`i.completed_at IS NULL AND ${day} < ${todayKey}::date`;
      groupKey = sql`CASE
        WHEN ${past} THEN CASE WHEN ${event} THEN 'past-events' ELSE 'overdue' END
        ELSE COALESCE('date:' || (${day})::text, 'none')
      END`;
      // Compare dates directly. Past tasks and past events each form one bucket, so within
      // either bucket the selected sort alone decides the order. Undated rows come last.
      orderClause = sql`CASE WHEN ${past} THEN CASE WHEN ${event} THEN 1 ELSE 0 END ELSE 2 END,
        CASE WHEN ${past} THEN NULL ELSE ${day} END ASC NULLS LAST, ${orderClause}`;
      break;
    }
  }
  return { conditions, orderClause, sortClause, groupKey };
};

/**
 * List items with full filtering, sorting, and pagination
 * Uses parameterized queries to prevent SQL injection
 */
export const listFiltered = async (params: ItemListParams): Promise<ItemListResult> => {
  const { groupBy, page, pageSize } = params.filter;
  const { conditions, orderClause, sortClause, groupKey } = itemListSql(params);

  let groupCounts: Record<string, number> | undefined;
  if (groupBy !== "none") {
    const counts =
      groupBy === "tag"
        ? await sql<{ key: string; count: string }[]>`
          SELECT COALESCE(it.tag_id::text, 'none') AS key, COUNT(*) AS count
          FROM spaces.items i LEFT JOIN spaces.item_tags it ON it.item_id = i.id
          WHERE ${conditions}
          GROUP BY 1
        `
        : await sql<{ key: string; count: string }[]>`
          SELECT ${groupKey} AS key, COUNT(*) AS count
          FROM spaces.items i
          WHERE ${conditions}
          GROUP BY 1
        `;
    groupCounts = Object.fromEntries(counts.map(({ key, count }) => [key, Number(count)]));
  }

  // Every item belongs to exactly one group, except when an item can have several tags.
  let total: number;
  if (groupCounts && groupBy !== "tag") {
    total = Object.values(groupCounts).reduce((sum, count) => sum + count, 0);
  } else {
    const [row] = await sql<{ count: string }[]>`
      SELECT COUNT(*) AS count FROM spaces.items i WHERE ${conditions}
    `;
    total = Number(row?.count ?? 0);
  }

  // Calculate pagination
  const totalPages = Math.ceil(total / pageSize);
  const offset = (page - 1) * pageSize;

  // Get items with pagination
  const rows = await sql<DbItem[]>`
    SELECT i.id, i.space_id, i.column_id, i.title, i.description, i.location, i.url, i.starts_at, i.ends_at,
           i.all_day, i.deadline, i.deadline_date::text AS deadline_date, i.estimated_duration_minutes, i.priority, i.recurrence_rrule, i.recurrence_dtstart, i.recurrence_exdate, i.recurring_event_id, i.recurrence_id,
           i.rank::text AS rank,
           i.completed_at,
           i.created_by, i.created_by_workload, i.created_at, i.updated_at
    FROM spaces.items i
    LEFT JOIN spaces.columns c ON i.column_id = c.id
    WHERE i.id IN (
      SELECT i.id FROM spaces.items i
      LEFT JOIN spaces.columns c ON i.column_id = c.id
      WHERE ${conditions}
      ORDER BY ${orderClause}
      LIMIT ${pageSize} OFFSET ${offset}
    )
    ORDER BY ${groupBy === "tag" ? sortClause : orderClause}
  `;

  const items = await hydrateRelations(rows.map(mapToItem), params.viewer);

  return {
    items,
    total,
    page,
    pageSize,
    totalPages,
    ...(groupCounts ? { groupCounts } : {}),
  };
};

/**
 * Several ungrouped lists of one Space at once, such as the board's columns. One statement counts every list (and,
 * when asked, its size without the board's filter), one statement reads each list's page as its own windowed
 * subquery, and one hydration covers all rows. Each list keeps listFiltered's WHERE, order and paging, so the cost no
 * longer grows with the number of lists.
 */
export const listFilteredBatch = async (params: {
  spaceId: string;
  lists: { filter: ItemFilter; unfiltered?: ItemFilter }[];
  viewer?: ReactionViewer;
  currentUserId?: string;
  dateConfig?: DateContext;
}): Promise<{ result: ItemListResult; unfilteredTotal?: number }[]> => {
  if (params.lists.length === 0) return [];
  const context = { spaceId: params.spaceId, currentUserId: params.currentUserId, dateConfig: params.dateConfig };
  const lists = params.lists.map((list) => ({
    filter: list.filter,
    query: itemListSql({ ...context, filter: list.filter }),
    unfiltered: list.unfiltered ? itemListSql({ ...context, filter: list.unfiltered }).conditions : null,
  }));
  const counted = lists.flatMap((list) => (list.unfiltered ? [list.query.conditions, list.unfiltered] : [list.query.conditions]));
  const [counts] = await sql<{ totals: number[] }[]>`
    SELECT ARRAY[${counted
      .map((conditions) => sql`COUNT(*) FILTER (WHERE ${conditions})::int`)
      .reduce((acc, count) => sql`${acc}, ${count}`)}] AS totals
    FROM spaces.items i
    WHERE i.space_id = ${params.spaceId}
  `;
  const pages = lists.map(
    ({ filter, query }, index) => sql`(
      SELECT ${index}::int AS list, ROW_NUMBER() OVER (ORDER BY ${query.orderClause}) AS position, i.id
      FROM spaces.items i
      LEFT JOIN spaces.columns c ON i.column_id = c.id
      WHERE ${query.conditions}
      ORDER BY ${query.orderClause}
      LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}
    )`,
  );
  const rows = await sql<(DbItem & { list: number })[]>`
    SELECT page.list, i.id, i.space_id, i.column_id, i.title, i.description, i.location, i.url, i.starts_at, i.ends_at,
           i.all_day, i.deadline, i.deadline_date::text AS deadline_date, i.estimated_duration_minutes, i.priority, i.recurrence_rrule, i.recurrence_dtstart, i.recurrence_exdate, i.recurring_event_id, i.recurrence_id,
           i.rank::text AS rank,
           i.completed_at,
           i.created_by, i.created_by_workload, i.created_at, i.updated_at
    FROM (${pages.reduce((acc, page) => sql`${acc} UNION ALL ${page}`)}) page
    JOIN spaces.items i ON i.id = page.id
    ORDER BY page.list, page.position
  `;
  const items = await hydrateRelations(rows.map(mapToItem), params.viewer);
  const byList = lists.map((): SpaceItem[] => []);
  rows.forEach((row, index) => byList[row.list]!.push(items[index]!));
  const totals = Array.from(counts?.totals ?? [], Number);
  let next = 0;
  return lists.map((list, index) => {
    const total = totals[next++] ?? 0;
    const unfilteredTotal = list.unfiltered ? (totals[next++] ?? 0) : undefined;
    const { page, pageSize } = list.filter;
    return {
      result: { items: byList[index]!, total, page, pageSize, totalPages: Math.ceil(total / pageSize) },
      ...(unfilteredTotal === undefined ? {} : { unfilteredTotal }),
    };
  });
};

/**
 * Cross-space item search for the global search dialog.
 *
 * Single SQL query joining items to their parent space, scoped by the same
 * permission predicate the space list uses. Replaces the per-space
 * `listFiltered` fan-out the capabilities layer used to do, which hit one
 * query per user-visible space. Skips `hydrateRelations` since the dialog
 * doesn't render assignees/tags.
 *
 * `kinds`:
 *   - "task"  → items without a starts_at/ends_at pair
 *   - "event" → items with both starts_at and ends_at
 *   - "all"   → both
 */
export type ItemAcrossKind = "task" | "event" | "all";

export type ItemAcrossResult = {
  item: SpaceItem;
  space: { id: string; name: string };
  columnName?: string;
};

type DbItemAcross = DbItem & {
  space_name: string;
  column_name: string;
};

const mapCalendarRow = (r: DbCalendarItem, tags: SpaceTag[], assignees: SpaceItemAssignee[], activeBlockerCount: number): CalendarItem => ({
  id: r.id,
  spaceId: r.space_id,
  columnId: r.column_id,
  spaceName: r.space_name,
  spaceColor: r.space_color,
  title: r.title,
  descriptionPreview: descriptionPreview(r.description),
  location: r.location,
  url: r.url,
  startsAt: r.starts_at?.toISOString() ?? null,
  endsAt: r.ends_at?.toISOString() ?? null,
  allDay: r.all_day,
  deadline: r.deadline_date ?? r.deadline?.toISOString() ?? null,
  deadlineAllDay: r.deadline_date != null,
  priority: (r.priority as Priority) ?? null,
  recurrence: mapRecurrence(r),
  recurringEventId: r.recurring_event_id,
  recurrenceId: r.recurrence_id?.toISOString() ?? null,
  // only a completed item carries the key (the page props keep an undefined one), so open ones add no bytes
  ...(r.completed_at ? { completedAt: r.completed_at.toISOString() } : {}),
  tags,
  assignees,
  activeBlockerCount,
});

const calendarRowToRecurringEvent = (item: CalendarItem): (RecurringEvent & { calendarItem: CalendarItem }) | null => {
  if (!item.startsAt || !item.endsAt || !item.recurrence) return null;
  return {
    id: item.id,
    title: item.title,
    start: item.startsAt,
    end: item.endsAt,
    allDay: item.allDay,
    recurrence: {
      rrule: item.recurrence.rrule,
      dtstart: item.recurrence.dtstart ?? item.startsAt,
      exdate: item.recurrence.exdate,
    },
    calendarItem: item,
  };
};

const calendarRowToRecurringOverride = (item: CalendarItem): (RecurringOverride & { calendarItem: CalendarItem }) | null => {
  if (!item.startsAt || !item.endsAt || !item.recurringEventId || !item.recurrenceId) return null;
  return {
    id: item.id,
    title: item.title,
    start: item.startsAt,
    end: item.endsAt,
    allDay: item.allDay,
    recurringEventId: item.recurringEventId,
    recurrenceId: item.recurrenceId,
    calendarItem: item,
  };
};

const expandedToCalendarItem = (event: ExpandedRecurringEvent & { calendarItem?: CalendarItem }): CalendarItem => {
  const source = event.calendarItem;
  if (!source) {
    const parent = event.recurringInstance?.recurringEventId ?? event.id;
    return {
      id: event.id,
      spaceId: "",
      columnId: "",
      spaceName: "",
      spaceColor: "#3b82f6",
      title: event.title,
      descriptionPreview: null,
      location: null,
      url: null,
      startsAt: new Date(event.start).toISOString(),
      endsAt: event.end ? new Date(event.end).toISOString() : null,
      allDay: event.allDay ?? false,
      deadline: null,
      deadlineAllDay: false,
      priority: null,
      recurrence: null,
      recurringEventId: parent,
      recurrenceId: event.recurringInstance?.recurrenceId ?? null,
      isRecurringInstance: !!event.recurringInstance,
      tags: [],
      assignees: [],
      activeBlockerCount: 0,
    };
  }

  return {
    ...source,
    id: event.id,
    startsAt: new Date(event.start).toISOString(),
    endsAt: event.end ? new Date(event.end).toISOString() : null,
    recurringEventId: event.recurringInstance?.recurringEventId ?? source.recurringEventId,
    recurrenceId: event.recurringInstance?.recurrenceId ?? source.recurrenceId,
    isRecurringInstance: !!event.recurringInstance,
  };
};

export const searchAcross = async (params: {
  subject: AccessSubject;
  boundSpaceId?: string | null;
  query: string;
  shortIds?: string[];
  kinds: ItemAcrossKind;
  status?: "open";
  priority?: Priority[];
  requiredLevel?: "read" | "write";
  limit: number;
  offset?: number;
  spaceId?: string;
  assignedTo?: AssignedToFilter;
  activity?: ItemActivityFilter;
  deadlineFilter?: ItemFilter["deadlineFilter"];
  dateConfig?: DateContext;
  blocked?: boolean;
}): Promise<ItemAcrossResult[]> => {
  const { query, kinds, limit } = params;
  if (!(await mayReadAcrossSpaces(params.subject, params.boundSpaceId))) return [];
  const principalMatch = buildSpacePrincipalCondition(params.subject);
  const bindingMatch =
    params.subject.type === "service_account" && params.boundSpaceId ? sql`s.id = ${params.boundSpaceId}::uuid` : sql`true`;
  const trimmed = query.trim();
  // Empty query is valid — used by tag-only searches like `#task` or `#event`.
  // Pattern becomes `%%` which ILIKE-matches every row; the title-match
  // ranking CASE collapses to a constant so results sort by `updated_at DESC`.
  const pattern = `%${escapeLikePattern(trimmed)}%`;

  let kindCondition = sql`TRUE`;
  if (kinds === "task") {
    kindCondition = sql`(i.starts_at IS NULL OR i.ends_at IS NULL)`;
  } else if (kinds === "event") {
    kindCondition = sql`(i.starts_at IS NOT NULL AND i.ends_at IS NOT NULL)`;
  }

  const statusCondition = params.status === "open" ? sql`i.completed_at IS NULL` : sql`TRUE`;
  const priorityCondition =
    params.priority && params.priority.length > 0 ? sql`i.priority = ANY(${toPgTextArray(params.priority)}::text[])` : sql`TRUE`;
  const permissionCondition = params.requiredLevel === "write" ? sql`a.permission IN ('write', 'admin')` : sql`a.permission <> 'none'`;
  const requestedSpaceMatch = params.spaceId ? sql`s.id = ${params.spaceId}::uuid` : sql`true`;
  const assignmentMatch = calendarAssignmentMatch(params.assignedTo, params.subject);
  const activityMatch =
    params.activity === "inactive"
      ? sql`i.completed_at IS NULL AND i.starts_at IS NULL AND i.ends_at IS NULL AND COALESCE(
        (SELECT MAX(activity.last_occurred_at) FROM spaces.activity_events activity WHERE activity.item_id = i.id AND activity.action NOT LIKE 'comment.%'),
        i.updated_at) < now() - (${INACTIVE_ITEM_DAYS} * interval '1 day')`
      : params.activity === "claimed"
        ? claimedMatch()
        : sql`true`;
  const window = deadlineWindow(params.dateConfig);
  const deadlineMatch =
    params.deadlineFilter === "overdue"
      ? overdueMatch(params.dateConfig)
      : params.deadlineFilter === "today"
        ? sql`${deadlineDaySql(deadlineTimeZone(params.dateConfig))} = ${window.todayKey}::date`
        : params.deadlineFilter === "week"
          ? sql`${deadlineDaySql(deadlineTimeZone(params.dateConfig))} >= ${window.todayKey}::date AND ${deadlineDaySql(deadlineTimeZone(params.dateConfig))} < ${window.weekEndKey}::date`
          : params.deadlineFilter === "none"
            ? sql`(i.deadline IS NULL AND i.deadline_date IS NULL)`
            : sql`true`;
  const blockedMatch =
    params.blocked === undefined
      ? sql`true`
      : sql`EXISTS (
    SELECT 1 FROM spaces.item_dependencies dependency JOIN spaces.items blocker ON blocker.id = dependency.blocker_item_id
    WHERE dependency.item_id = i.id AND blocker.completed_at IS NULL
  ) = ${params.blocked}`;

  // Permission check via EXISTS subquery rather than LEFT JOIN. The previous
  // join approach needed `SELECT DISTINCT` to dedupe items joined to multiple
  // ACL rows, but `DISTINCT` combined with `ORDER BY CASE WHEN i.title ILIKE
  // pattern THEN 0 ELSE 1 END` is illegal in Postgres (the CASE expression
  // isn't in the distinct projection). The EXISTS form has neither problem
  // and is what notebooks.searchAcross uses.
  const rows = await sql<DbItemAcross[]>`
    SELECT
      i.id, i.space_id, i.column_id, i.title, i.description, i.location, i.url, i.starts_at, i.ends_at,
      i.all_day, i.deadline, i.deadline_date::text AS deadline_date, i.estimated_duration_minutes, i.priority, i.recurrence_rrule, i.recurrence_dtstart, i.recurrence_exdate, i.recurring_event_id, i.recurrence_id,
      i.rank::text AS rank,
      i.completed_at,
      i.created_by, i.created_by_workload, i.created_at, i.updated_at,
      s.name AS space_name,
      (SELECT column_entry.name FROM spaces.columns column_entry WHERE column_entry.id = i.column_id) AS column_name
    FROM spaces.items i
    JOIN spaces.spaces s ON s.id = i.space_id
    WHERE EXISTS (
      SELECT 1
      FROM spaces.space_access sa
      JOIN auth.access a ON a.id = sa.access_id
      WHERE sa.space_id = s.id
        AND ${permissionCondition}
        AND ${principalMatch}
        AND ${bindingMatch}
    )
      AND ${kindCondition}
      AND ${params.shortIds ? sql`i.short_id = ANY(${toPgTextArray(params.shortIds)}::text[])` : sql`true`}
      AND ${statusCondition}
      AND ${priorityCondition}
      AND ${requestedSpaceMatch}
      AND ${assignmentMatch}
      AND ${activityMatch}
      AND ${deadlineMatch}
      AND ${blockedMatch}
      AND (i.title ILIKE ${pattern} OR i.description ILIKE ${pattern} OR i.location ILIKE ${pattern} OR i.url ILIKE ${pattern})
    ORDER BY
      CASE WHEN i.title ILIKE ${pattern} THEN 0 ELSE 1 END,
      i.updated_at DESC, i.id
    LIMIT ${limit}
    OFFSET ${params.offset ?? 0}
  `;

  const items = rows.map(mapToItem);
  const blockerCountsByItemId = await getActiveBlockerCountsByItemIds(items.map((item) => item.id));
  return rows.map((row, index) => ({
    item: { ...items[index]!, activeBlockerCount: blockerCountsByItemId.get(row.id) ?? 0 },
    space: { id: row.space_id, name: row.space_name },
    columnName: row.column_name,
  }));
};

/**
 * Get an item by ID with relations
 */
/**
 * Items of one space whose title equals `title` exactly, oldest first.
 * Occurrence overrides share their series title and are addressed by ID only.
 */
export const findByTitle = async (params: { spaceId: string; title: string; limit: number }) =>
  sql<{ id: string; shortId: string; title: string }[]>`
    SELECT id, short_id AS "shortId", title
    FROM spaces.items
    WHERE space_id = ${params.spaceId}::uuid AND title = ${params.title} AND recurrence_id IS NULL
    ORDER BY created_at ASC, id ASC
    LIMIT ${params.limit}
  `;

export const get = async (params: { id: string; viewer?: ReactionViewer }, db: SqlExecutor = sql): Promise<SpaceItem | null> => {
  const [row] = await db<DbItem[]>`
    SELECT
      i.id,
      i.space_id,
      i.column_id,
      i.title,
      i.description,
      i.location,
      i.url,
      i.starts_at,
      i.ends_at,
      i.all_day,
      i.deadline, i.deadline_date::text AS deadline_date,
      i.estimated_duration_minutes,
      i.priority,
      i.recurrence_rrule,
      i.recurrence_dtstart,
      i.recurrence_exdate,
      i.recurring_event_id,
      i.recurrence_id,
      i.rank::text AS rank,
      i.completed_at,
      i.created_by,
      i.created_by_workload,
      i.created_at,
      i.updated_at
    FROM spaces.items i
    WHERE i.id = ${params.id}
  `;

  if (!row) return null;

  const item = mapToItem(row);
  const [assignees, tags, blockerCounts, claims, reactions] = await Promise.all([
    getAssignees(item.id, db),
    getTags(item.id, db),
    getActiveBlockerCountsByItemIds([item.id], db),
    getClaimsByItemIds([item.id], db),
    params.viewer ? getReactionsByItemIds([item.id], params.viewer) : null,
  ]);
  item.assignees = assignees;
  item.tags = tags;
  item.activeBlockerCount = blockerCounts.get(item.id) ?? 0;
  item.claim = claims.get(item.id) ?? null;
  if (reactions) item.reactions = reactions.get(item.id) ?? [];

  return item;
};

export const getRecurringOverride = async (params: {
  recurringEventId: string;
  recurrenceId: string;
  viewer?: ReactionViewer;
}): Promise<SpaceItem | null> => {
  const [row] = await sql<{ id: string }[]>`
    SELECT id
    FROM spaces.items
    WHERE recurring_event_id = ${params.recurringEventId}
      AND recurrence_id = ${params.recurrenceId}::timestamptz
  `;
  return row ? get({ id: row.id, viewer: params.viewer }) : null;
};

const writableSpaceId = async (tx: SqlExecutor, id: string, authority?: RequestAuthority) => {
  if (!authority) return id; // Trusted internal callers.
  const access = await createPermissionContext(authority, { db: tx }).require(spaceRule, id, "write");
  return access.ok ? authorizedId(access.data, spaceRule, "write") : null;
};

const createRequest = (spaceId: string, data: CreateItem) => ({ spaceId, ...data, requestKey: undefined });

const readCreateReceipt = async (
  db: SqlExecutor,
  params: {
    spaceId: string;
    data: CreateItem;
    actor: SpaceActivityIdentity;
    publicResponse: boolean;
  },
): Promise<MutationResult<SpaceItem | null>> => {
  const [receipt] = await db<{ item_id: string | null; same_request: boolean; response: SpaceItem; public_response: SpaceItem }[]>`
    SELECT item_id, response, public_response, request = ${createRequest(params.spaceId, params.data)}::jsonb AS same_request
    FROM spaces.item_create_requests
    WHERE actor_kind = ${params.actor.kind} AND actor_id = ${params.actor.id}::uuid
      AND request_key = ${params.data.requestKey?.trim()} AND expires_at > now()
  `;
  if (!receipt) return { ok: true, data: null };
  if (!receipt.same_request)
    return { ok: false, error: "Request key was already used with different input", status: 409, code: "IDEMPOTENCY_CONFLICT" };
  if (!receipt.item_id) return { ok: false, error: "The created item no longer exists", status: 409, code: "CREATE_RESULT_GONE" };
  const [current] = await db<{ space_id: string }[]>`SELECT space_id FROM spaces.items WHERE id = ${receipt.item_id}::uuid FOR SHARE`;
  if (!current || current.space_id !== params.spaceId)
    return { ok: false, error: "The created item is no longer in this Space", status: 409, code: "CREATE_RESULT_GONE" };
  return { ok: true, data: params.publicResponse ? receipt.public_response : receipt.response };
};

/** Replay the REST result before resolving a column or tag that might no longer exist. */
export const replayCreate = async (params: {
  spaceId: string;
  data: CreateItem;
  actor: SpaceActivityIdentity;
  access: RequestAuthority;
}): Promise<MutationResult<SpaceItem | null>> => {
  const { spaceId: requestedId, access, data, actor } = params;
  return sql.begin(async (tx): Promise<MutationResult<SpaceItem | null>> => {
    const replay = data.requestKey ? await readCreateReceipt(tx, { actor, data, spaceId: requestedId, publicResponse: true }) : null;
    if (!(await writableSpaceId(tx, requestedId, access))) return { ok: false, error: "Access denied", status: 403 };
    return replay ?? { ok: true, data: null };
  });
};

/**
 * Create a new item
 */
export const create = async (params: {
  spaceId: string;
  data: CreateItem;
  createdBy: string | null;
  dateConfig?: DateContext;
  actor?: SpaceActivityIdentity;
  access?: RequestAuthority;
  /** REST input before ID conversion; keyed results retain their original public IDs. */
  publicRequest?: CreateItem;
}): Promise<MutationResult<SpaceItem>> => {
  const { data, createdBy, spaceId: requestedId, access } = params;
  const result = await withShortIdRetry(["item", "checklist"], () =>
    sql.begin(async (tx): Promise<MutationResult<SpaceItem>> => {
      const requestKey = data.requestKey?.trim();
      const actor = params.actor ?? (createdBy ? { kind: "user" as const, id: createdBy } : systemActor);
      const keyed = requestKey !== undefined && ItemRequestKeySchema.safeParse(requestKey).success && actor.id && actor.kind !== "system";
      if (keyed) {
        await tx`SELECT pg_advisory_xact_lock(hashtext('spaces.item-create'), hashtext(${`${actor.kind}:${actor.id}:${requestKey}`}))`;
      }
      const replay = keyed
        ? await readCreateReceipt(tx, {
            spaceId: requestedId,
            data: params.publicRequest ?? data,
            actor,
            publicResponse: params.publicRequest !== undefined,
          })
        : null;
      const spaceId = await writableSpaceId(tx, requestedId, access);
      if (!spaceId) return { ok: false, error: "Access denied", status: 403 };
      if (requestKey !== undefined && !keyed)
        return { ok: false, error: "A request key requires an identified actor and 1–200 characters", status: 400 };
      const request = createRequest(spaceId, params.publicRequest ?? data);
      if (replay) {
        if (!replay.ok) return replay;
        if (replay.data) return { ok: true, data: replay.data };
        // Expiry is enforced even when a quiet installation has not created another item for a day.
        await tx`DELETE FROM spaces.item_create_requests WHERE actor_kind = ${actor.kind} AND actor_id = ${actor.id}::uuid AND request_key = ${requestKey} AND expires_at <= now()`;
      }
      // Verify column belongs to space
      const [column] = await tx<{ id: string; is_done: boolean }[]>`
    SELECT id, is_done FROM spaces.columns
    WHERE id = ${data.columnId} AND space_id = ${spaceId}
  `;

      if (!column) {
        return { ok: false, error: "Column not found in space", status: 400 };
      }

      // An override of an event that is being removed waits here and then finds it gone.
      if (data.recurringEventId) await tx`SELECT 1 FROM spaces.items WHERE id = ${data.recurringEventId}::uuid FOR SHARE`;
      const recurrenceCheck = await validateRecurrenceInput(
        {
          spaceId,
          startsAt: data.startsAt,
          endsAt: data.endsAt,
          recurrence: data.recurrence,
          recurringEventId: data.recurringEventId,
          recurrenceId: data.recurrenceId,
          dateConfig: params.dateConfig,
        },
        tx,
      );
      if (!recurrenceCheck.ok) return recurrenceCheck;
      if (data.estimatedDurationMinutes !== undefined && (data.startsAt || data.endsAt)) {
        return { ok: false, error: "Estimated duration is only available for tasks", status: 400 };
      }
      if (data.checklist?.length && (data.startsAt || data.endsAt)) {
        return { ok: false, error: "A checklist is only available for tasks", status: 400 };
      }
      const tagCheck = await validateTagIdsInSpace(spaceId, data.tagIds, tx);
      if (!tagCheck.ok) return tagCheck;
      const assigneeCheck = await validateAssigneeIdsInSpace(spaceId, data.assigneeIds, tx);
      if (!assigneeCheck.ok) return assigneeCheck;
      // The creator already passed the write check, so it joins without the directory lookup.
      const assigneeIds = data.assignCreator && createdBy ? uniqueIds([...(data.assigneeIds ?? []), createdBy]) : data.assigneeIds;

      // Get next rank in column
      const [maxRow] = await tx<{ max: string | null }[]>`
    SELECT MAX(rank)::text as max
    FROM spaces.items
    WHERE column_id = ${data.columnId}
  `;
      const nextRank = rank.next(maxRow?.max);
      const recurrence = recurrenceValues(data.recurrence);

      const shortId = newShortId();
      const [created] = await tx<{ id: string }[]>`
      INSERT INTO spaces.items (
        id, short_id, space_id, column_id, title, description, location, url, starts_at, ends_at, deadline, deadline_date,
        estimated_duration_minutes, all_day, priority, recurrence_rrule, recurrence_dtstart, recurrence_exdate,
        recurring_event_id, recurrence_id, rank, completed_at, created_by, created_by_workload
      )
      VALUES (
        gen_random_uuid(), ${shortId},
        ${spaceId},
        ${data.columnId},
        ${data.title},
        ${data.description ?? null},
        ${data.location ?? null},
        ${data.url ?? null},
        ${data.startsAt ?? null},
        ${data.endsAt ?? null},
        ${data.deadline && !isDateOnly(data.deadline) ? data.deadline : null},
        ${data.deadline && isDateOnly(data.deadline) ? data.deadline : null}::date,
        ${data.estimatedDurationMinutes ?? null},
        ${data.allDay ?? false},
        ${data.priority ?? null},
        ${recurrence.rrule},
        ${recurrence.dtstart},
        ${recurrence.exdate ? sql`${recurrence.exdate}::timestamptz[]` : null},
        ${data.recurringEventId ?? null},
        ${data.recurrenceId ?? null},
        ${rank.toDb(nextRank)}::bigint,
        ${column.is_done ? new Date() : null},
        ${createdBy}::uuid,
        ${params.actor?.origin !== undefined}
      )
      ON CONFLICT (recurring_event_id, recurrence_id)
      WHERE recurring_event_id IS NOT NULL AND recurrence_id IS NOT NULL
      DO NOTHING
      RETURNING id
    `;

      if (!created) return { ok: false, error: "This occurrence already has a stored override", status: 409 };

      if (assigneeIds !== undefined) {
        await replaceItemAssignees(
          tx,
          created.id,
          await resolveAssigneePrincipals(
            spaceId,
            assigneeIds,
            tx,
            data.assignCreator && createdBy ? [{ kind: "user", id: createdBy }] : [],
          ),
        );
      }

      for (const [index, label] of (data.checklist ?? []).entries()) {
        await tx`
          INSERT INTO spaces.item_checklist_entries (short_id, item_id, label, rank)
          VALUES (${newShortId()}, ${created.id}, ${label.trim()}, ${BigInt(index + 1) * 1024n})
        `;
      }

      if (data.tagIds !== undefined) {
        await replaceItemTags(tx, created.id, data.tagIds);
      }

      if (data.references?.length) {
        await insertItemResourceReferences(tx, created.id, data.references);
      }

      await activity.record(
        {
          spaceId,
          itemId: created.id,
          actor: params.actor ?? (createdBy ? { kind: "user", id: createdBy } : systemActor),
          action: data.startsAt && data.endsAt ? "event.created" : "task.created",
          metadata: { itemTitle: data.title },
        },
        tx,
      );
      await publishItemEvent(tx, "item.created", created.id, spaceId);
      await publishSpaceChange(tx, { type: "item.created", spaceId, itemId: created.id });

      const item = await get({ id: created.id }, tx);
      if (!item) throw new Error("Failed to load created item");
      const publicItem = requestKey !== undefined || params.publicRequest ? (await projectItems([item], tx))[0]! : null;
      if (requestKey !== undefined)
        await tx`
        INSERT INTO spaces.item_create_requests (actor_kind, actor_id, request_key, space_id, item_id, request, response, public_response)
        VALUES (${actor.kind}, ${actor.id}::uuid, ${requestKey}, ${spaceId}::uuid, ${created.id}::uuid, ${request}::jsonb, ${item}::jsonb, ${publicItem}::jsonb)
      `;
      return { ok: true, data: params.publicRequest ? publicItem! : item };
    }),
  );

  if (!result.ok) return result;
  spacesLive.wake();
  return result;
};

/** Every change that can complete or reopen an item takes this lock before the item's row, as edits of dependencies do. */
const lockDependencies = (tx: SqlExecutor, spaceId: string) =>
  tx`SELECT pg_advisory_xact_lock(hashtext('spaces.item-dependencies'), hashtext(${spaceId}))`;

const hasOpenBlockers = async (tx: SqlExecutor, itemId: string): Promise<boolean> => {
  const [row] = await tx<{ blocked: boolean }[]>`SELECT EXISTS (
    SELECT 1 FROM spaces.item_dependencies d JOIN spaces.items b ON b.id = d.blocker_item_id
    WHERE d.item_id = ${itemId}::uuid AND b.completed_at IS NULL) AS blocked`;
  return row?.blocked ?? false;
};

/**
 * Update an item. A new status completes or reopens it as `move` does, under the same guards.
 */
export const update = async (params: {
  id: string;
  data: UpdateItem;
  dateConfig?: DateContext;
  actor?: SpaceActivityIdentity;
  access?: RequestAuthority;
  expectedSpaceId?: string;
}): Promise<MutationResult<UpdatedSpaceItem>> => {
  const { id } = params;
  // Turning the repetition off can replace it with what the first date of the series was changed to.
  let data = params.data;

  const existing = await get({ id });
  if (!existing) {
    return { ok: false, error: "Item not found", status: 404 };
  }
  // Before the transaction: on a cold cache the setting would take a second connection.
  const zones = await seriesZones(params.dateConfig);
  const result = await sql.begin(async (tx): Promise<MutationResult<{ id: string; keptEvents: number }>> => {
    const stops = data.recurrence === null && existing.recurrence !== null && !existing.recurringEventId;
    if (data.columnId !== undefined || stops) await lockDependencies(tx, existing.spaceId);
    // Leaving a series takes the series' lock before the event's row, as removing one of its events does.
    const leaving =
      existing.recurringEventId && data.recurringEventId !== undefined && data.recurringEventId !== existing.recurringEventId
        ? await lockSeries(tx, existing.recurringEventId)
        : null;
    const [locked] = await tx<DbItem[]>`
      SELECT id, space_id, column_id, title, description, location, url, starts_at, ends_at, all_day, deadline, deadline_date::text AS deadline_date,
        estimated_duration_minutes, priority, recurrence_rrule, recurrence_dtstart, recurrence_exdate,
        recurring_event_id, recurrence_id, rank::text AS rank, completed_at, created_by, created_at, updated_at
      FROM spaces.items
      WHERE id = ${id}
      FOR UPDATE
    `;
    if (!locked) return { ok: false, error: "Item not found", status: 404 };
    const spaceId = await writableSpaceId(tx, locked.space_id, params.access);
    if (!spaceId) return { ok: false, error: "Access denied", status: 403 };
    if (existing.spaceId !== spaceId || (params.expectedSpaceId && params.expectedSpaceId !== spaceId))
      return { ok: false, error: "Item moved to another Space", status: 409 };
    if (!validAssigneeDelta(data))
      return { ok: false, error: "Do not mix assignee replacement with deltas or add and remove the same assignee", status: 400 };
    const tagCheck = await validateTagIdsInSpace(spaceId, data.tagIds, tx);
    if (!tagCheck.ok) return tagCheck;

    if (data.expectedTitle !== undefined && locked.title !== data.expectedTitle)
      return { ok: false, error: "Title changed; reload and review the current title", status: 409, code: "TITLE_CONFLICT" };
    if (data.expectedDescription !== undefined && locked.description !== data.expectedDescription)
      return { ok: false, error: "Description changed. Review the current description.", status: 409, code: "DESCRIPTION_CONFLICT" };
    const eventBefore = await itemEventState(tx, id);
    const changingAssignees = data.assigneeIds !== undefined || data.addAssigneeIds !== undefined || data.removeAssigneeIds !== undefined;
    const currentAssignees = changingAssignees ? await readAssigneePrincipals(id, tx) : [];
    const assigneeIds =
      data.assigneeIds ??
      (changingAssignees
        ? uniqueIds([
            ...currentAssignees.map((principal) => principal.id),
            ...(data.addAssigneeIds ?? []).map((id) => id.toLowerCase()),
          ]).filter((id) => !data.removeAssigneeIds?.some((removed) => removed.toLowerCase() === id))
        : undefined);
    if (assigneeIds && assigneeIds.length > 100) return { ok: false, error: "At most 100 assignees are allowed", status: 400 };
    const assigneeCheck = await validateAssigneeReplacementInSpace(locked.space_id, currentAssignees, assigneeIds, tx);
    if (!assigneeCheck.ok) return assigneeCheck;

    // Claim writes also hold this row lock. Refuse stale assignee replacements before any write.
    const { claim } = await taskWork.read(id, tx);
    const nextAssignees =
      assigneeIds === undefined ? undefined : await resolveAssigneePrincipals(locked.space_id, assigneeIds, tx, currentAssignees);
    const dropsClaimHolder =
      claim !== null &&
      nextAssignees !== undefined &&
      currentAssignees.some((principal) => principal.kind === claim.actor.kind && principal.id === claim.actor.id) &&
      !nextAssignees.some((principal) => principal.kind === claim.actor.kind && principal.id === claim.actor.id);
    let takenOver: Awaited<ReturnType<typeof taskWork.checkClaim>> | null = null;
    if (dropsClaimHolder) {
      takenOver = await taskWork.checkClaim(id, params.actor ?? systemActor, data.claimId, tx, data.force);
      if (!takenOver.ok) return takenOver;
    }

    const current = mapToItem(locked);
    let ending: { events: Array<{ id: string; date: string }>; first: string; merge: boolean } | null = null;
    if (data.recurrence === null && current.recurrence && !current.recurringEventId) {
      const stopped = await asFirstDate(tx, { series: current, data, zones });
      if (!stopped.ok) return stopped;
      ending = stopped.data;
      data = stopped.data.data;
    }
    const columnId = data.columnId ?? current.columnId;
    const title = data.title ?? current.title;
    const description = data.description === undefined ? current.description : data.description;
    const location = data.location === undefined ? current.location : data.location;
    const url = data.url === undefined ? current.url : data.url;
    const startsAt = data.startsAt === undefined ? current.startsAt : data.startsAt;
    const endsAt = data.endsAt === undefined ? current.endsAt : data.endsAt;
    const allDay = data.allDay === undefined ? current.allDay : data.allDay;
    const deadline = data.deadline === undefined ? current.deadline : data.deadline;
    const estimatedDurationMinutes =
      data.estimatedDurationMinutes === undefined ? current.estimatedDurationMinutes : data.estimatedDurationMinutes;
    const priority = data.priority === undefined ? current.priority : data.priority;
    const recurringEventId = data.recurringEventId === undefined ? current.recurringEventId : data.recurringEventId;
    const recurrenceId = data.recurrenceId === undefined ? current.recurrenceId : data.recurrenceId;
    const changingColumn = columnId !== current.columnId;
    const seriesShiftMilliseconds =
      current.recurrence && data.recurrence !== null && !current.recurringEventId && current.startsAt && startsAt
        ? new Date(startsAt).getTime() - new Date(current.startsAt).getTime()
        : 0;
    // Moving a series moves its rule along.
    let movedRecurrence =
      seriesShiftMilliseconds !== 0 && current.recurrence
        ? { ...current.recurrence, rrule: shiftRecurrenceRule(current.recurrence.rrule, seriesShiftMilliseconds), dtstart: startsAt }
        : current.recurrence;
    let recurrence: Recurrence | null =
      data.recurrence === undefined
        ? movedRecurrence
        : data.recurrence && { ...data.recurrence, exdate: data.recurrence.exdate ?? current.recurrence?.exdate ?? [] };
    if (!current.startsAt && !current.endsAt && (startsAt || endsAt) && claim)
      return { ok: false, error: "Release the task claim before converting it to an event", status: 409 };
    if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) {
      return { ok: false, error: "End time must be after start time", status: 400 };
    }
    if (estimatedDurationMinutes !== null && (startsAt || endsAt)) {
      return { ok: false, error: "Estimated duration is only available for tasks", status: 400 };
    }

    let status: { from: { id: string; name: string } | null; to: { id: string; name: string } } | undefined;
    let targetRank: bigint | null = null;
    let completed = locked.completed_at !== null;
    if (changingColumn) {
      const columns = await tx<{ id: string; space_id: string; name: string; is_done: boolean }[]>`
        SELECT id, space_id, name, is_done FROM spaces.columns WHERE id = ANY(${toPgUuidArray([current.columnId, columnId])}::uuid[])
      `;
      const newColumn = columns.find((column) => column.id === columnId);
      if (!newColumn || newColumn.space_id !== current.spaceId) {
        return { ok: false, error: "Column not found in space", status: 400 };
      }
      const oldColumn = columns.find((column) => column.id === current.columnId);
      status = { from: oldColumn ? { id: oldColumn.id, name: oldColumn.name } : null, to: { id: columnId, name: newColumn.name } };
      const [minRow] = await tx<{ min: string | null }[]>`
        SELECT MIN(rank)::text AS min FROM spaces.items WHERE column_id = ${columnId} AND id <> ${id}
      `;
      const minRank = minRow?.min ? rank.parse(minRow.min) : null;
      targetRank = minRank !== null ? minRank - rank.step() : rank.step();
      completed = newColumn.is_done;
    }
    const completes = completed !== (locked.completed_at !== null);
    if (completes && !takenOver) {
      takenOver = await taskWork.checkClaim(id, params.actor ?? systemActor, data.claimId, tx, data.force);
      if (!takenOver.ok) return takenOver;
    }
    if (completes && completed && (await hasOpenBlockers(tx, id)))
      return { ok: false, error: "Complete all blocking tasks first", status: 409 };
    // Its original time says which event of the series a row replaces. Another one would bring that event back.
    if (
      !leaving &&
      current.recurringEventId &&
      recurringEventId === current.recurringEventId &&
      recurrenceId &&
      Date.parse(recurrenceId) !== Date.parse(current.recurrenceId ?? "")
    )
      return { ok: false, error: "A changed event keeps its date in the series. To move it, change its start and end.", status: 400 };
    const recurrenceCheck = await validateRecurrenceInput(
      {
        spaceId: current.spaceId,
        startsAt,
        endsAt,
        recurrence,
        recurringEventId,
        recurrenceId,
        dateConfig: params.dateConfig,
      },
      tx,
    );
    if (!recurrenceCheck.ok) return recurrenceCheck;
    // Its excluded dates, changed events and comments go along, each to its place in the moved series.
    let movedDates: Map<string, string> | null = null;
    if (seriesShiftMilliseconds !== 0 && current.recurrence && recurrence) {
      const plan = await planSeriesMove(tx, {
        seriesId: id,
        onlyLater: false,
        event: {
          id: current.id,
          title: current.title,
          start: current.startsAt!,
          end: current.endsAt!,
          allDay: current.allDay,
          recurrence: { ...current.recurrence, dtstart: current.recurrence.dtstart ?? current.startsAt! },
        },
        nextRrule: recurrence.rrule,
        from: current.startsAt!,
        nextStart: recurrence.dtstart ?? startsAt!,
        distance: seriesShiftMilliseconds,
        excluded: current.recurrence.exdate,
        zones,
      });
      movedDates = plan.moved;
      movedRecurrence = { ...movedRecurrence!, exdate: plan.exdate };
      const sent = data.recurrence?.exdate;
      if (!sent || sendsStoredDates(sent, current.recurrence.exdate, seriesShiftMilliseconds))
        recurrence = { ...recurrence, exdate: plan.exdate };
      else movedDates = movedWithDates(plan.moved, sent, seriesShiftMilliseconds);
    }
    // An event that leaves its series would otherwise return there at its old time.
    let departure: { emptied: boolean; exdate: string[] | null } | null = null;
    if (leaving && locked.recurrence_id) {
      const date = locked.recurrence_id.toISOString();
      const excluded = [...(leaving.recurrence_exdate ?? []).map((value) => value.toISOString()), date];
      const emptied = await seriesGoes(tx, {
        series: leaving,
        rrule: leaving.recurrence_rrule,
        exdate: excluded,
        leaving: [id],
        zones,
      });
      const room = emptied ? null : exclusionsWith(leaving, date);
      if (room && !room.ok) return room;
      departure = { emptied, exdate: room?.data ?? null };
    }
    const recurrenceDb = recurrenceValues(recurrence);
    const [updated] = changingColumn
      ? await tx<{ id: string }[]>`
          UPDATE spaces.items
          SET column_id = ${columnId},
              rank = ${rank.toDb(targetRank ?? rank.step())}::bigint,
              completed_at = CASE WHEN ${completes} THEN ${completed ? new Date() : null}::timestamptz ELSE completed_at END,
              title = ${title},
              description = ${description},
              location = ${location},
              url = ${url},
              starts_at = ${startsAt},
              ends_at = ${endsAt},
              all_day = ${allDay},
              deadline = ${deadline && !isDateOnly(deadline) ? deadline : null},
              deadline_date = ${deadline && isDateOnly(deadline) ? deadline : null}::date,
              estimated_duration_minutes = ${estimatedDurationMinutes},
              priority = ${priority},
              recurrence_rrule = ${recurrenceDb.rrule},
              recurrence_dtstart = ${recurrenceDb.dtstart},
              recurrence_exdate = ${recurrenceDb.exdate ? sql`${recurrenceDb.exdate}::timestamptz[]` : null},
              recurring_event_id = ${recurringEventId},
              recurrence_id = ${recurrenceId},
              updated_at = now()
          WHERE id = ${id}
          RETURNING id
        `
      : await tx<{ id: string }[]>`
          UPDATE spaces.items
          SET title = ${title},
              description = ${description},
              location = ${location},
              url = ${url},
              starts_at = ${startsAt},
              ends_at = ${endsAt},
              all_day = ${allDay},
              deadline = ${deadline && !isDateOnly(deadline) ? deadline : null},
              deadline_date = ${deadline && isDateOnly(deadline) ? deadline : null}::date,
              estimated_duration_minutes = ${estimatedDurationMinutes},
              priority = ${priority},
              recurrence_rrule = ${recurrenceDb.rrule},
              recurrence_dtstart = ${recurrenceDb.dtstart},
              recurrence_exdate = ${recurrenceDb.exdate ? sql`${recurrenceDb.exdate}::timestamptz[]` : null},
              recurring_event_id = ${recurringEventId},
              recurrence_id = ${recurrenceId},
              updated_at = now()
          WHERE id = ${id}
          RETURNING id
        `;

    if (!updated) return { ok: false, error: "Item not found", status: 404 };
    // The row no longer belongs to the series, so deleting an emptied series leaves it.
    if (leaving && departure?.emptied) {
      await deleteItem(tx, {
        id: leaving.id,
        spaceId: leaving.space_id,
        title: leaving.title,
        isEvent: true,
        isSeries: true,
        actor: params.actor,
      });
    } else if (leaving && departure?.exdate) {
      await writeExclusions(tx, leaving.id, departure.exdate);
      await publishSpaceChange(tx, { type: "item.updated", spaceId: leaving.space_id, itemId: leaving.id });
    }

    const claimTakenOver = takenOver?.ok ? takenOver.data : null;
    // Completion ends any claim, and so do a take-over and removing the person who holds it.
    if (dropsClaimHolder || claimTakenOver || (completes && completed))
      await taskWork.finish(id, undefined, undefined, params.actor ?? systemActor, tx);
    if (nextAssignees !== undefined) await replaceItemAssignees(tx, id, nextAssignees);
    if (claimTakenOver)
      await taskWork.recordTakeOver(
        { spaceId: current.spaceId, itemId: id, itemTitle: current.title, actor: params.actor ?? systemActor, claim: claimTakenOver },
        tx,
      );

    const tagsChanged = data.tagIds === undefined ? undefined : await readTagChange(tx, id, data.tagIds);
    if (data.tagIds !== undefined) {
      await replaceItemTags(tx, id, data.tagIds);
    }
    if (movedDates) await moveSeriesRows(tx, { seriesId: id, targetId: id, moved: movedDates });
    const keptEvents = ending
      ? await endSeries(tx, {
          seriesId: id,
          spaceId: current.spaceId,
          events: ending.events,
          first: ending.first,
          merge: ending.merge,
          keepAssignees: Boolean(data.assigneeIds || data.addAssigneeIds?.length || data.removeAssigneeIds?.length),
          keepTags: data.tagIds !== undefined,
        })
      : 0;

    const facts = itemChangeMetadata(
      // A rule that only moved along with its series is no change of its own.
      { ...current, recurrence: movedRecurrence },
      {
        title,
        description,
        location,
        url,
        startsAt,
        endsAt,
        allDay,
        deadline,
        estimatedDurationMinutes,
        priority,
        recurrence,
        recurringEventId,
        recurrenceId,
      },
      {
        ...(status && !completes ? { status } : {}),
        ...(tagsChanged ? { tags: tagsChanged } : {}),
        ...(nextAssignees ? { assignees: assigneeChange(currentAssignees, nextAssignees) } : {}),
      },
    );
    const activityKind = startsAt && endsAt ? "event" : "task";
    if (hasChanges(facts))
      await activity.record(
        {
          spaceId: current.spaceId,
          itemId: id,
          actor: params.actor ?? systemActor,
          action: `${activityKind}.updated`,
          metadata: { itemTitle: title, ...facts },
          bucketStartedAt: hourBucket(),
        },
        tx,
      );
    // A status that completes or reopens the item is recorded as that, as a move into it is.
    if (completes && status)
      await activity.record(
        {
          spaceId: current.spaceId,
          itemId: id,
          actor: params.actor ?? systemActor,
          action: `${activityKind}.${completed ? "completed" : "reopened"}`,
          metadata: { itemTitle: title, columnId, columnName: status.to.name, changes: { status } },
        },
        tx,
      );
    await publishItemUpdated(tx, id, eventBefore);
    if (completes && completed) await publishItemEvent(tx, "item.completed", id, current.spaceId);
    await publishSpaceChange(tx, { type: completes ? "item.completed" : "item.updated", spaceId: current.spaceId, itemId: id });
    if (completes) await publishDependentsChange(tx, { spaceId: current.spaceId, blockerItemId: id });
    return { ok: true, data: { id: updated.id, keptEvents } };
  });
  if (!result.ok) return result;

  const item = await get({ id: result.data.id });
  if (!item) {
    return { ok: false, error: "Failed to load updated item", status: 500 };
  }

  spacesLive.wake();
  return { ok: true, data: result.data.keptEvents > 0 ? { ...item, keptEvents: result.data.keptEvents } : item };
};

/**
 * Splits a recurring series and transfers all future occurrence-owned data in
 * one transaction. This prevents partially split series when any write fails.
 */
export const splitRecurring = async (params: {
  id: string;
  data: SplitRecurringItem;
  createdBy: string | null;
  dateConfig?: DateContext;
}): Promise<MutationResult<SpaceItem>> => {
  const zones = await seriesZones(params.dateConfig);
  const result = await withShortId("item", (shortId) =>
    sql.begin(async (tx): Promise<MutationResult<{ id: string }>> => {
      const [source] = await tx<DbItem[]>`
      SELECT
        id, space_id, column_id, title, description, location, url, starts_at, ends_at, all_day, deadline, deadline_date::text AS deadline_date, estimated_duration_minutes, priority,
        recurrence_rrule, recurrence_dtstart, recurrence_exdate, recurring_event_id, recurrence_id, rank::text AS rank,
        completed_at, created_by, created_at, updated_at
      FROM spaces.items
      WHERE id = ${params.id}
      FOR UPDATE
    `;
      if (!source) return { ok: false, error: "Item not found", status: 404 };
      if (!source.starts_at || !source.ends_at || !source.recurrence_rrule || source.recurring_event_id) {
        return { ok: false, error: "Item is not a recurring series", status: 400 };
      }

      const split = splitRecurringEvent({
        event: {
          id: source.id,
          title: source.title,
          start: source.starts_at,
          end: source.ends_at,
          allDay: source.all_day,
          recurrence: {
            rrule: source.recurrence_rrule,
            dtstart: source.recurrence_dtstart ?? source.starts_at,
            exdate: source.recurrence_exdate ?? [],
          },
        },
        recurrenceId: params.data.recurrenceId,
        nextStart: params.data.startsAt,
        dateConfig: params.dateConfig,
        zones,
      });
      if (!split) return { ok: false, error: "Recurring occurrence not found", status: 404 };

      const recurrenceId = new Date(params.data.recurrenceId).toISOString();
      const previousExdate = split.previousExdate.length > 0 ? toPgTimestampArray(split.previousExdate) : null;

      // Nothing stays before the cut, as at the first event or when the earlier ones were deleted: the series moves whole.
      // This holds only if every zone has none: the installation can show an event there that the person does not see.
      const later = await tx<{ id: string }[]>`
        SELECT id FROM spaces.items WHERE recurring_event_id = ${source.id} AND recurrence_id >= ${recurrenceId}::timestamptz
      `;
      let nothingBefore = true;
      for (const dateConfig of zones)
        nothingBefore &&= await seriesLeftEmpty(tx, {
          series: { ...source, starts_at: source.starts_at, ends_at: source.ends_at, recurrence_rrule: source.recurrence_rrule },
          rrule: split.previousRrule,
          exdate: split.previousExdate,
          leaving: later.map((row) => row.id),
          dateConfig,
        });
      const plan = await planSeriesMove(tx, {
        seriesId: source.id,
        onlyLater: !nothingBefore,
        event: {
          id: source.id,
          title: source.title,
          start: source.starts_at,
          end: source.ends_at,
          allDay: source.all_day,
          recurrence: { rrule: source.recurrence_rrule, dtstart: source.recurrence_dtstart ?? source.starts_at },
        },
        from: recurrenceId,
        nextStart: params.data.startsAt,
        distance: Date.parse(params.data.startsAt) - Date.parse(recurrenceId),
        // A series that moves whole takes the rows before the cut along, so the dates that hide them have to go as well.
        excluded: (source.recurrence_exdate ?? [])
          .map((date) => date.toISOString())
          .filter((date) => nothingBefore || date >= recurrenceId),
        zones,
      });
      const nextExdate = plan.exdate.length > 0 ? toPgTimestampArray(plan.exdate) : null;
      if (nothingBefore) {
        await tx`
        UPDATE spaces.items
        SET starts_at = ${params.data.startsAt}::timestamptz,
            ends_at = ${params.data.endsAt}::timestamptz,
            all_day = ${params.data.allDay},
            recurrence_rrule = ${split.nextRrule},
            recurrence_dtstart = ${params.data.startsAt}::timestamptz,
            recurrence_exdate = ${nextExdate ? sql`${nextExdate}::timestamptz[]` : null},
            updated_at = now()
        WHERE id = ${source.id}
      `;
        await moveSeriesRows(tx, { seriesId: source.id, targetId: source.id, moved: plan.moved });
        await publishSpaceChange(tx, { type: "item.updated", spaceId: source.space_id, itemId: source.id });
        return { ok: true, data: { id: source.id } };
      }

      await tx`
      UPDATE spaces.items
      SET recurrence_rrule = ${split.previousRrule},
          recurrence_exdate = ${previousExdate ? sql`${previousExdate}::timestamptz[]` : null},
          updated_at = now()
      WHERE id = ${source.id}
    `;

      const [created] = await tx<{ id: string }[]>`
      INSERT INTO spaces.items (
        short_id, space_id, column_id, title, description, location, url, starts_at, ends_at, all_day, deadline, deadline_date, estimated_duration_minutes, priority,
        recurrence_rrule, recurrence_dtstart, recurrence_exdate, recurring_event_id, recurrence_id, rank,
        completed_at, created_by
      )
      SELECT
        ${shortId},
        space_id,
        column_id,
        title,
        description,
        location,
        url,
        ${params.data.startsAt}::timestamptz,
        ${params.data.endsAt}::timestamptz,
        ${params.data.allDay},
        deadline,
        deadline_date,
        estimated_duration_minutes,
        priority,
        ${split.nextRrule},
        ${params.data.startsAt}::timestamptz,
        ${nextExdate ? sql`${nextExdate}::timestamptz[]` : null},
        NULL,
        NULL,
        COALESCE((SELECT MAX(rank) + ${rank.step()} FROM spaces.items WHERE column_id = ${source.column_id}), ${rank.step()}),
        completed_at,
        ${params.createdBy}::uuid
      FROM spaces.items
      WHERE id = ${source.id}
      RETURNING id
    `;
      if (!created) return { ok: false, error: "Failed to create split series", status: 500 };

      await tx`
      INSERT INTO spaces.item_assignees (item_id, user_id, service_account_id)
      SELECT ${created.id}, user_id, service_account_id
      FROM spaces.item_assignees
      WHERE item_id = ${source.id}
      ON CONFLICT DO NOTHING
    `;
      await tx`
      INSERT INTO spaces.item_tags (item_id, tag_id)
      SELECT ${created.id}, tag_id
      FROM spaces.item_tags
      WHERE item_id = ${source.id}
      ON CONFLICT DO NOTHING
    `;
      await tx`
      INSERT INTO spaces.item_resource_refs (item_id, resource_type, resource_id, label, created_at)
      SELECT ${created.id}, resource_type, resource_id, label, created_at
      FROM spaces.item_resource_refs
      WHERE item_id = ${source.id}
      ON CONFLICT DO NOTHING
    `;
      await moveSeriesRows(tx, { seriesId: source.id, targetId: created.id, moved: plan.moved });
      await publishSpaceChange(tx, { type: "item.updated", spaceId: source.space_id, itemId: source.id });
      await publishItemEvent(tx, "item.created", created.id, source.space_id);
      await publishSpaceChange(tx, { type: "item.created", spaceId: source.space_id, itemId: created.id });

      return { ok: true, data: { id: created.id } };
    }),
  );
  if (!result.ok) return result;

  const item = await get({ id: result.data.id });
  if (!item) return { ok: false, error: "Failed to load split series", status: 500 };

  spacesLive.wake();
  return { ok: true, data: item };
};

/** The series an event belongs to, locked for a change of its events. */
type SeriesRow = DbItem & { starts_at: Date; ends_at: Date; recurrence_rrule: string };

const lockSeries = async (tx: SqlExecutor, id: string): Promise<SeriesRow | null> => {
  const [row] = await tx<DbItem[]>`
    SELECT id, space_id, column_id, title, description, location, url, starts_at, ends_at, all_day, deadline, deadline_date::text AS deadline_date,
      estimated_duration_minutes, priority, recurrence_rrule, recurrence_dtstart, recurrence_exdate,
      recurring_event_id, recurrence_id, rank::text AS rank, completed_at, created_by, created_at, updated_at
    FROM spaces.items
    WHERE id = ${id}::uuid
    FOR UPDATE
  `;
  return row?.starts_at && row.ends_at && row.recurrence_rrule && !row.recurring_event_id ? (row as SeriesRow) : null;
};

/**
 * A series stores no time zone. Which events it has follows the zone of the installation, as reminders do, and never
 * the zone of a request: a person, a terminal and an agent must all remove the same event.
 */
const seriesDateConfig = async (): Promise<DateContext> => ({
  timeZone: normalizeTimeZone(String((await settingsGet<string>("app.timezone")) || "").trim(), "UTC"),
});

/** As many as an API shows. One more would be lost when a client writes the series back. */
const MAX_SERIES_EXCLUSIONS = 1000;

/** As long as an edit takes a description, see `UpdateItemSchema`. */
const MAX_DESCRIPTION_LENGTH = 5000;

/** The excluded dates of a series with one more, null when it has that date already, or the refusal. */
const exclusionsWith = (series: SeriesRow, recurrenceId: string): MutationResult<string[] | null> => {
  const current = (series.recurrence_exdate ?? []).map((date) => date.toISOString());
  if (current.includes(recurrenceId)) return { ok: true, data: null };
  if (current.length >= MAX_SERIES_EXCLUSIONS)
    return {
      ok: false,
      error: `A series can leave out at most ${MAX_SERIES_EXCLUSIONS} events. Delete this and the following events, or the whole series.`,
      status: 400,
    };
  return { ok: true, data: [...current, recurrenceId] };
};

const writeExclusions = (tx: SqlExecutor, seriesId: string, exdate: string[], rrule?: string) => tx`
  UPDATE spaces.items
  SET recurrence_rrule = COALESCE(${rrule ?? null}, recurrence_rrule),
      recurrence_exdate = ${exdate.length > 0 ? sql`${toPgTimestampArray(exdate)}::timestamptz[]` : null},
      updated_at = now()
  WHERE id = ${seriesId}::uuid
`;

/** A locked series as the recurrence rule reads it. */
const seriesEvent = (series: SeriesRow, exdate: string[] = []): RecurringEvent => ({
  id: series.id,
  title: series.title,
  start: series.starts_at,
  end: series.ends_at,
  allDay: series.all_day,
  recurrence: { rrule: series.recurrence_rrule, dtstart: series.recurrence_dtstart ?? series.starts_at, exdate },
});

/**
 * Whether no event is left of a series once the rows in `leaving` are gone and it has this rule. Every way an event
 * leaves its series asks this: a series without any event goes with its last one.
 */
const seriesLeftEmpty = async (
  tx: SqlExecutor,
  params: { series: SeriesRow; rrule: string; exdate: string[]; leaving: string[]; dateConfig?: DateContext },
): Promise<boolean> => {
  const rows = await tx<{ id: string; recurrence_id: Date }[]>`
    SELECT id, recurrence_id FROM spaces.items WHERE recurring_event_id = ${params.series.id}::uuid AND recurrence_id IS NOT NULL
  `;
  if (rows.some((row) => !params.leaving.includes(row.id) && !params.exdate.includes(row.recurrence_id.toISOString()))) return false;
  const event = seriesEvent(params.series, params.exdate);
  return !hasOccurrence({ ...event, recurrence: { ...event.recurrence!, rrule: params.rrule } }, params.dateConfig);
};

/** Whether a series goes with the events that leave it: none is left in the installation's zone, nor on a day of the person's. */
const seriesGoes = async (
  tx: SqlExecutor,
  { zones, ...params }: Omit<Parameters<typeof seriesLeftEmpty>[1], "dateConfig"> & { zones: SeriesZones },
): Promise<boolean> => {
  const event = seriesEvent(params.series, params.exdate);
  const [installation, ...others] = zones;
  return (
    (await seriesLeftEmpty(tx, { ...params, dateConfig: installation })) &&
    others.every((zone) => !hasEventLeft({ ...event, recurrence: { ...event.recurrence!, rrule: params.rrule } }, zone))
  );
};

/** Records and publishes the deletion of a locked item, then deletes it with everything it owns. */
const deleteItem = async (
  tx: SqlExecutor,
  item: { id: string; spaceId: string; title: string; isEvent: boolean; isSeries: boolean; actor?: SpaceActivityIdentity },
) => {
  await activity.record(
    {
      spaceId: item.spaceId,
      actor: item.actor ?? systemActor,
      action: item.isEvent ? "event.deleted" : "task.deleted",
      metadata: { itemTitle: item.title, ...(item.isSeries ? { removed: "series" } : {}) },
    },
    tx,
  );
  await publishSpaceChange(tx, { type: "item.deleted", spaceId: item.spaceId, itemId: item.id });
  await publishDependentsChange(tx, { spaceId: item.spaceId, blockerItemId: item.id });
  await tx`DELETE FROM spaces.items WHERE id = ${item.id}`;
};

/**
 * Removes one event of a locked series, or this and the following ones, together with the rows and comments of those
 * events. An event is named by its original time in the series. A series without any event left is deleted.
 */
const removeFromSeries = async (
  tx: SqlExecutor,
  params: { series: SeriesRow; data: RemoveRecurrence; actor?: SpaceActivityIdentity; zones: SeriesZones },
): Promise<MutationResult<RecurrenceRemoval>> => {
  const { series } = params;
  const { scope } = params.data;
  const [dateConfig] = params.zones;
  const recurrenceId = new Date(params.data.recurrenceId).toISOString();
  const exdates = (series.recurrence_exdate ?? []).map((date) => date.toISOString());
  const event = seriesEvent(series);
  const overrides = await tx<{ id: string; recurrence_id: Date; title: string }[]>`
    SELECT id, recurrence_id, title FROM spaces.items
    WHERE recurring_event_id = ${series.id}::uuid AND recurrence_id IS NOT NULL
    ORDER BY recurrence_id
    FOR UPDATE
  `;
  const own = overrides.find((override) => override.recurrence_id.toISOString() === recurrenceId);
  const generated = resolveRecurringOccurrence({ event, recurrenceId, dateConfig }) !== null;
  const gone: MutationResult<RecurrenceRemoval> = { ok: true, data: { removed: false, seriesDeleted: false } };
  const missing: MutationResult<RecurrenceRemoval> = { ok: false, error: "Recurring occurrence not found", status: 404 };

  let rrule = series.recurrence_rrule;
  let nextExdates = exdates;
  let removedOverrides: string[];
  if (scope === "this") {
    if (!own) {
      if (exdates.includes(recurrenceId)) return gone;
      if (!generated) return endedBeforeDate(event, recurrenceId, dateConfig) ? gone : missing;
    }
    // The row keeps the original time of its event, also where the rule does not produce it.
    if (!exdates.includes(recurrenceId)) nextExdates = [...exdates, recurrenceId];
    removedOverrides = own ? [own.id] : [];
  } else {
    if (!own && !generated && !exdates.includes(recurrenceId)) return endedBeforeDate(event, recurrenceId, dateConfig) ? gone : missing;
    const cut = endRecurrenceDeleting(seriesEvent(series, exdates), recurrenceId, params.zones);
    rrule = cut.rrule;
    const later = overrides.filter((override) => override.recurrence_id.toISOString() >= recurrenceId);
    // The series ends before the cut already, as this zone calculates it. Another zone can still have events there: the
    // removed ones have to stay out of the series, or they return at their old time.
    nextExdates =
      cut.rrule === series.recurrence_rrule
        ? [...new Set([...exdates, ...later.map((override) => override.recurrence_id.toISOString())])]
        : cut.exdate;
    removedOverrides = later.map((override) => override.id);
  }

  if (await seriesGoes(tx, { series, rrule, exdate: nextExdates, leaving: removedOverrides, zones: params.zones })) {
    await deleteItem(tx, {
      id: series.id,
      spaceId: series.space_id,
      title: series.title,
      isEvent: true,
      isSeries: true,
      actor: params.actor,
    });
    return { ok: true, data: { removed: true, seriesDeleted: true } };
  }
  if (scope === "this" && nextExdates !== exdates) {
    const room = exclusionsWith(series, recurrenceId);
    if (!room.ok) return room;
  }

  // One event goes by its own title, which a changed event may have; the later ones go as part of the series.
  const metadata =
    scope === "this" ? { itemTitle: own?.title ?? series.title } : { itemTitle: series.title, removed: "following" as const };
  await activity.record({ spaceId: series.space_id, actor: params.actor ?? systemActor, action: "event.deleted", metadata }, tx);
  for (const itemId of removedOverrides) {
    await publishSpaceChange(tx, { type: "item.deleted", spaceId: series.space_id, itemId });
    await publishDependentsChange(tx, { spaceId: series.space_id, blockerItemId: itemId });
  }
  if (removedOverrides.length > 0) await tx`DELETE FROM spaces.items WHERE id = ANY(${toPgUuidArray(removedOverrides)}::uuid[])`;
  // Comments on a removed event could not be opened again.
  await tx`
    DELETE FROM spaces.comments
    WHERE item_id = ${series.id}::uuid
      AND ${scope === "this" ? sql`recurrence_id = ${recurrenceId}::timestamptz` : sql`recurrence_id >= ${recurrenceId}::timestamptz`}
  `;
  await writeExclusions(tx, series.id, nextExdates, rrule);
  await publishSpaceChange(tx, { type: "item.updated", spaceId: series.space_id, itemId: series.id });
  return { ok: true, data: { removed: true, seriesDeleted: false } };
};

/** Whether the rule of a series still produces an event. A series without an end always does. */
const hasOccurrence = (event: RecurringEvent, dateConfig?: DateContext): boolean => {
  const { count, until } = parseRecurrenceRule(event.recurrence!.rrule);
  if (count === undefined && !until) return true;
  return (
    expandRecurringEvents({
      events: [event],
      rangeStart: event.recurrence!.dtstart ?? event.start,
      rangeEnd: new Date(8_640_000_000_000_000),
      expansionLimit: 1,
      generationLimit: MAX_OCCURRENCE_LOOKUP_STEPS,
      dateConfig,
    }).length > 0
  );
};

/**
 * Removes events of a series: only the named one, or it and all following ones. Removing them again changes nothing.
 */
export const removeRecurrence = async (params: {
  id: string;
  data: RemoveRecurrence;
  expectedSpaceId: string;
  access: RequestAuthority;
  actor?: SpaceActivityIdentity;
  /** The zone of the person. It never decides which event is removed, only that the events they still see stay. */
  dateConfig?: DateContext;
}): Promise<MutationResult<RecurrenceRemoval>> => {
  const zones = await seriesZones(params.dateConfig);
  const result = await sql.begin(async (tx): Promise<MutationResult<RecurrenceRemoval>> => {
    const series = await lockSeries(tx, params.id);
    const [existing] = await tx<{ space_id: string }[]>`SELECT space_id FROM spaces.items WHERE id = ${params.id}::uuid`;
    if (!existing || existing.space_id !== params.expectedSpaceId) return { ok: false, error: "Item not found", status: 404 };
    if (!(await writableSpaceId(tx, existing.space_id, params.access))) return { ok: false, error: "Access denied", status: 403 };
    if (!series) return { ok: false, error: "Item is not a recurring series", status: 400 };
    return removeFromSeries(tx, { series, data: params.data, actor: params.actor, zones });
  });
  if (result.ok && result.data.removed) spacesLive.wake();
  return result;
};

/**
 * Delete an item. A series goes with all its events; an event of a series that has a row of its own is removed from
 * the series like any other of its events, so it does not return at its old time.
 */
export const remove = async ({
  id,
  expectedSpaceId,
  access,
  actor,
  dateConfig,
}: {
  id: string;
  expectedSpaceId: string;
  access: RequestAuthority;
  actor?: SpaceActivityIdentity;
  dateConfig?: DateContext;
}): Promise<MutationResult<void>> => {
  const zones = await seriesZones(dateConfig);
  const result = await sql.begin(async (tx): Promise<MutationResult<void>> => {
    // The series' lock comes before the event's row, as in every other change of a series.
    const [found] = await tx<{ recurring_event_id: string | null }[]>`SELECT recurring_event_id FROM spaces.items WHERE id = ${id}`;
    if (found?.recurring_event_id) await lockSeries(tx, found.recurring_event_id);
    const [existing] = await tx<
      {
        space_id: string;
        title: string;
        starts_at: Date | null;
        ends_at: Date | null;
        recurring_event_id: string | null;
        recurrence_id: Date | null;
        recurrence_rrule: string | null;
      }[]
    >`
      SELECT space_id, title, starts_at, ends_at, recurring_event_id, recurrence_id, recurrence_rrule
      FROM spaces.items WHERE id = ${id} FOR UPDATE
    `;
    if (!existing || existing.space_id !== expectedSpaceId) return { ok: false, error: "Item not found", status: 404 };
    const spaceId = await writableSpaceId(tx, existing.space_id, access);
    if (!spaceId) return { ok: false, error: "Access denied", status: 403 };
    const series = existing.recurring_event_id && existing.recurrence_id ? await lockSeries(tx, existing.recurring_event_id) : null;
    if (series) {
      const removed = await removeFromSeries(tx, {
        series,
        data: { recurrenceId: existing.recurrence_id!.toISOString(), scope: "this" },
        actor,
        zones,
      });
      return removed.ok ? { ok: true, data: undefined } : removed;
    }
    await deleteItem(tx, {
      id,
      spaceId,
      title: existing.title,
      isEvent: Boolean(existing.starts_at && existing.ends_at),
      isSeries: Boolean(existing.recurrence_rrule),
      actor,
    });
    return { ok: true, data: undefined };
  });
  if (!result.ok) return result;
  spacesLive.wake();
  return { ok: true, data: undefined };
};

type ColumnNeighbor = { id: string; rank: string };

const neighborLeftColumn = {
  ok: false,
  error: "The neighboring item is no longer in the target column; reload and try again",
  status: 409,
} as const;

/**
 * Picks the rank that places `itemId` next to its anchor in `columnId`, or at the top without one.
 * It reads the real neighbors in list order (`rank, id`), including items a paged client has not
 * loaded. When no integer fits between them (a tie or an exhausted gap), it renumbers the column
 * one step apart and leaves the slot after the previous neighbor free.
 *
 * Column changes outside `move` (item update, wormhole transfer) do not take the per-Space lock.
 * The renumbering therefore locks the previous neighbor first and rewrites only rows that are still
 * in the column: under READ COMMITTED, Postgres re-checks the WHERE clause on the row version such
 * a writer commits, so an item that just left the column keeps the rank its new column gave it.
 */
const placeInColumn = async (
  tx: SqlExecutor,
  params: { itemId: string; columnId: string; afterItemId?: string; beforeItemId?: string },
): Promise<MutationResult<bigint>> => {
  const { itemId, columnId } = params;
  const anchorId = params.afterItemId ?? params.beforeItemId;
  let anchor: ColumnNeighbor | null = null;
  if (anchorId) {
    const [row] = await tx<(ColumnNeighbor & { column_id: string })[]>`
      SELECT id, rank::text AS rank, column_id FROM spaces.items WHERE id = ${anchorId}::uuid
    `;
    if (!row || row.column_id !== columnId) return neighborLeftColumn;
    anchor = { id: row.id, rank: row.rank };
  }

  let prev: ColumnNeighbor | null = null;
  let next: ColumnNeighbor | null = null;
  if (anchor && params.afterItemId) {
    prev = anchor;
    const [row] = await tx<ColumnNeighbor[]>`
      SELECT item.id, item.rank::text AS rank FROM spaces.items AS item
      WHERE item.column_id = ${columnId}::uuid AND item.id <> ${itemId}::uuid
        AND (item.rank, item.id) > (${anchor.rank}::bigint, ${anchor.id}::uuid)
      ORDER BY item.rank, item.id
      LIMIT 1
    `;
    next = row ?? null;
  } else if (anchor) {
    next = anchor;
    const [row] = await tx<ColumnNeighbor[]>`
      SELECT item.id, item.rank::text AS rank FROM spaces.items AS item
      WHERE item.column_id = ${columnId}::uuid AND item.id <> ${itemId}::uuid
        AND (item.rank, item.id) < (${anchor.rank}::bigint, ${anchor.id}::uuid)
      ORDER BY item.rank DESC, item.id DESC
      LIMIT 1
    `;
    prev = row ?? null;
  } else {
    const [row] = await tx<ColumnNeighbor[]>`
      SELECT item.id, item.rank::text AS rank FROM spaces.items AS item
      WHERE item.column_id = ${columnId}::uuid AND item.id <> ${itemId}::uuid
      ORDER BY item.rank, item.id
      LIMIT 1
    `;
    next = row ?? null;
  }

  const between = rank.between(prev?.rank, next?.rank);
  if (between !== null) return { ok: true, data: between };
  // `between` only fails with neighbors on both sides. The lock keeps the previous neighbor in the
  // column until commit, so the renumbering below always rewrites it.
  const [previous] = await tx<ColumnNeighbor[]>`
    SELECT id, rank::text AS rank FROM spaces.items
    WHERE id = ${prev!.id}::uuid AND column_id = ${columnId}::uuid
    FOR UPDATE
  `;
  if (!previous) return neighborLeftColumn;
  await tx`
    UPDATE spaces.items AS item
    SET rank = (ordered.position + CASE WHEN (ordered.rank, ordered.id) > (${previous.rank}::bigint, ${previous.id}::uuid) THEN 1 ELSE 0 END)
      * ${rank.toDb(rank.step())}::bigint
    FROM (
      SELECT id, rank, row_number() OVER (ORDER BY rank, id) AS position
      FROM spaces.items
      WHERE column_id = ${columnId}::uuid AND id <> ${itemId}::uuid
    ) AS ordered
    WHERE item.id = ordered.id AND item.column_id = ${columnId}::uuid
  `;
  const [renumbered] = await tx<{ rank: string }[]>`SELECT rank::text AS rank FROM spaces.items WHERE id = ${previous.id}::uuid`;
  return { ok: true, data: rank.parse(renumbered!.rank) + rank.step() };
};

/**
 * Move an item to a column. `afterItemId` or `beforeItemId` place it next to that item of the
 * target column and win over `rank`; an explicit `rank` is stored as given; with neither, the
 * item goes to the top of the column. The per-Space advisory lock serializes moves, so each
 * placement sees the neighbors committed by earlier moves.
 */
export const move = async (params: {
  id: string;
  columnId: string;
  afterItemId?: string;
  beforeItemId?: string;
  rank?: string;
  /** Completion after the move; defaults to whether the target column is a done status. */
  completed?: boolean;
  claimId?: string;
  /** Takes over the claim given as `claimId` from another account; any writer may. */
  force?: boolean;
  actor?: SpaceActivityIdentity;
}): Promise<MutationResult<SpaceItem>> => {
  const { id, columnId, afterItemId, beforeItemId } = params;
  if (afterItemId !== undefined && beforeItemId !== undefined)
    return { ok: false, error: "Pass either afterItemId or beforeItemId, not both", status: 400 };
  if (afterItemId === id || beforeItemId === id) return { ok: false, error: "An item cannot be placed next to itself", status: 400 };
  let explicitRank: bigint | null = null;
  if (afterItemId === undefined && beforeItemId === undefined && params.rank !== undefined) {
    try {
      explicitRank = rank.parse(params.rank);
    } catch {
      return { ok: false, error: "Invalid rank", status: 400 };
    }
  }

  const result = await sql.begin(async (tx): Promise<MutationResult<{ id: string }>> => {
    const [located] = await tx<{ space_id: string }[]>`SELECT space_id FROM spaces.items WHERE id = ${id}::uuid`;
    if (!located) return { ok: false, error: "Item not found", status: 404 };
    await lockDependencies(tx, located.space_id);
    const [existing] = await tx<
      {
        id: string;
        space_id: string;
        column_id: string;
        title: string;
        starts_at: Date | null;
        ends_at: Date | null;
        completed_at: Date | null;
      }[]
    >`
      SELECT id, space_id, column_id, title, starts_at, ends_at, completed_at FROM spaces.items WHERE id = ${id} FOR UPDATE
    `;
    if (!existing) return { ok: false, error: "Item not found", status: 404 };
    const [column] = await tx<{ space_id: string; is_done: boolean; name: string; from_name: string | null }[]>`
      SELECT space_id, is_done, name, (SELECT name FROM spaces.columns WHERE id = ${existing.column_id}) AS from_name
      FROM spaces.columns WHERE id = ${columnId}`;
    if (!column || column.space_id !== existing.space_id) {
      return { ok: false, error: "Column not found in space", status: 400 };
    }
    const eventBefore = await itemEventState(tx, id);
    // Completion follows the target status unless the request sets it, so a client that saw an outdated state cannot
    // leave a completed task in an open status. Blockers guard a completion change, and a claim guards it and every
    // move that names a claim. A move that keeps the state keeps its completion time and needs no claim, so anyone can
    // move a claimed task between open statuses.
    const completed = params.completed ?? column.is_done;
    const completes = completed !== (existing.completed_at !== null);
    const completedAt = completes ? (completed ? new Date() : null) : undefined;
    let takenOver: Awaited<ReturnType<typeof taskWork.checkClaim>> | null = null;
    if (completes || params.claimId) {
      takenOver = await taskWork.checkClaim(id, params.actor ?? systemActor, params.claimId, tx, params.force);
      if (!takenOver.ok) return takenOver;
    }
    if (completes && completed && (await hasOpenBlockers(tx, id)))
      return { ok: false, error: "Complete all blocking tasks first", status: 409 };
    let targetRank = explicitRank;
    if (targetRank === null) {
      const placed = await placeInColumn(tx, { itemId: id, columnId, afterItemId, beforeItemId });
      if (!placed.ok) return placed;
      targetRank = placed.data;
    }
    const [row] =
      completedAt === undefined
        ? await tx<{ id: string }[]>`
          UPDATE spaces.items
          SET column_id = ${columnId},
              rank = ${rank.toDb(targetRank)}::bigint,
              updated_at = now()
          WHERE id = ${id}
          RETURNING id
        `
        : await tx<{ id: string }[]>`
          UPDATE spaces.items
          SET column_id = ${columnId},
              rank = ${rank.toDb(targetRank)}::bigint,
              completed_at = ${completedAt},
              updated_at = now()
          WHERE id = ${id}
          RETURNING id
        `;
    if (!row) return { ok: false, error: "Failed to move item", status: 500 };
    const claim = takenOver?.ok ? takenOver.data : null;
    // Completion ends any claim, and so does a take-over.
    if ((completes && completed) || claim) await taskWork.finish(id, undefined, undefined, params.actor ?? systemActor, tx);
    if (claim)
      await taskWork.recordTakeOver(
        { spaceId: existing.space_id, itemId: id, itemTitle: existing.title, actor: params.actor ?? systemActor, claim },
        tx,
      );
    // A move that completes or reopens the item, such as a drag into a done status or an Undo of a completion, is
    // recorded as that completion change, as the completion endpoint records it; other moves share an hourly entry. A new
    // place in the same status changes nothing about the item.
    const activityKind = existing.starts_at && existing.ends_at ? "event" : "task";
    const moves = existing.column_id !== columnId;
    if (completes || moves)
      await activity.record(
        {
          spaceId: existing.space_id,
          itemId: id,
          actor: params.actor ?? systemActor,
          metadata: {
            itemTitle: existing.title,
            columnId,
            columnName: column.name,
            ...(moves
              ? {
                  changes: {
                    status: {
                      from: column.from_name === null ? null : { id: existing.column_id, name: column.from_name },
                      to: { id: columnId, name: column.name },
                    },
                  },
                }
              : {}),
          },
          ...(completes
            ? { action: `${activityKind}.${completed ? "completed" : "reopened"}` }
            : { action: "item.moved", bucketStartedAt: hourBucket() }),
        },
        tx,
      );
    await publishSpaceChange(tx, { type: completes ? "item.completed" : "item.moved", spaceId: existing.space_id, itemId: id });
    await publishItemUpdated(tx, id, eventBefore);
    if (completes && completed) await publishItemEvent(tx, "item.completed", id, existing.space_id);
    if (completes) await publishDependentsChange(tx, { spaceId: existing.space_id, blockerItemId: id });
    return { ok: true, data: row };
  });
  if (!result.ok) return result;

  const item = await get({ id: result.data.id });
  if (!item) {
    return { ok: false, error: "Failed to load moved item", status: 500 };
  }

  spacesLive.wake();
  return { ok: true, data: item };
};

/**
 * Set completion status of an item
 */
export const setCompleted = async (params: {
  id: string;
  completed: boolean;
  expectedSpaceId?: string;
  result?: string;
  commit?: string;
  claimId?: string;
  /** Takes over the claim given as `claimId` from another account; any writer may. */
  force?: boolean;
  actor?: SpaceActivityIdentity;
}): Promise<MutationResult<SpaceItem>> => {
  const input = CompletionInputSchema.safeParse(params);
  if (!input.success) return { ok: false, error: input.error.issues[0]!.message, status: 400 };
  params = { ...params, ...input.data };
  const { id, completed } = params;
  const completedAt = completed ? new Date() : null;
  const result = await sql.begin(async (tx): Promise<MutationResult<{ id: string }>> => {
    const [located] = await tx<{ space_id: string }[]>`
      SELECT space_id FROM spaces.items WHERE id = ${id}::uuid
    `;
    if (!located) return { ok: false, error: "Item not found", status: 404 };

    await tx`SELECT pg_advisory_xact_lock(hashtext('spaces.item-dependencies'), hashtext(${located.space_id}))`;
    const [current] = await tx<
      { id: string; space_id: string; title: string; starts_at: Date | null; ends_at: Date | null; completed_at: Date | null }[]
    >`
      SELECT id, space_id, title, starts_at, ends_at, completed_at FROM spaces.items WHERE id = ${id}::uuid FOR UPDATE
    `;
    if (!current) return { ok: false, error: "Item not found", status: 404 };
    if (current.space_id !== located.space_id || (params.expectedSpaceId && current.space_id !== params.expectedSpaceId))
      return { ok: false, error: "Task moved to another Space; read its current location", status: 409 };
    const eventBefore = await itemEventState(tx, id);
    // A claim guards a completion change and every call that names a claim; repeating the state changes no ownership.
    let takenOver: Awaited<ReturnType<typeof taskWork.checkClaim>> | null = null;
    if (completed !== (current.completed_at !== null) || params.claimId) {
      takenOver = await taskWork.checkClaim(id, params.actor ?? systemActor, params.claimId, tx, params.force);
      if (!takenOver.ok) return takenOver;
    }
    if (params.result !== undefined && (current.starts_at || current.ends_at))
      return { ok: false, error: "Work results are only available for tasks", status: 400 };
    if (completed) {
      const [blockers] = await tx<{ count: number }[]>`
        SELECT COUNT(*)::int AS count
        FROM spaces.item_dependencies dependency
        JOIN spaces.items blocker ON blocker.id = dependency.blocker_item_id
        WHERE dependency.item_id = ${id}::uuid
          AND blocker.completed_at IS NULL
      `;
      if ((blockers?.count ?? 0) > 0) {
        return { ok: false, error: "Complete all blocking tasks first", status: 409 };
      }
    }

    // Completion and workflow status are one concept: keep items in a column
    // whose `is_done` value matches the requested state. If the current column
    // already matches, preserve it; otherwise use the first matching column and
    // append the item there.
    const [row] = await tx<{ id: string; column_id: string; column_name: string; from_id: string; from_name: string }[]>`
      WITH current_item AS (
        SELECT i.id, i.space_id, i.column_id, c.is_done AS column_is_done, c.name AS column_name
        FROM spaces.items i
        JOIN spaces.columns c ON c.id = i.column_id
        WHERE i.id = ${id}::uuid
      ), target_column AS (
        SELECT COALESCE(
          (SELECT column_id FROM current_item WHERE column_is_done = ${completed}),
          (
            SELECT c.id
            FROM spaces.columns c
            JOIN current_item current ON current.space_id = c.space_id
            WHERE c.is_done = ${completed}
            ORDER BY c.rank ASC
            LIMIT 1
          )
        ) AS id
      ), target_rank AS (
        SELECT COALESCE(MAX(i.rank), 0) + 1024 AS value
        FROM spaces.items i
        JOIN target_column target ON target.id = i.column_id
      )
      UPDATE spaces.items item
      SET completed_at = ${completedAt},
          column_id = COALESCE((SELECT id FROM target_column), item.column_id),
          rank = CASE
            WHEN (SELECT id FROM target_column) IS DISTINCT FROM item.column_id THEN (SELECT value FROM target_rank)
            ELSE item.rank
          END,
          updated_at = now()
      WHERE item.id = ${id}::uuid
      RETURNING item.id, item.column_id, (SELECT name FROM spaces.columns WHERE id = item.column_id) AS column_name,
        (SELECT column_id FROM current_item) AS from_id, (SELECT column_name FROM current_item) AS from_name
    `;
    if (!row) return { ok: false, error: "Item not found", status: 404 };
    const claim = takenOver?.ok ? takenOver.data : null;
    // Completion ends any claim, and so does a take-over.
    if ((completed || claim) && !current.starts_at && !current.ends_at)
      await taskWork.finish(id, completed ? params.result : undefined, params.commit, params.actor ?? systemActor, tx);
    if (claim)
      await taskWork.recordTakeOver(
        { spaceId: current.space_id, itemId: id, itemTitle: current.title, actor: params.actor ?? systemActor, claim },
        tx,
      );
    const activityKind = current.starts_at && current.ends_at ? "event" : "task";
    // Repeating the state is no event, unless it moves the item to a column of that state or brings a result.
    if (completed !== (current.completed_at !== null) || row.column_id !== row.from_id || params.result !== undefined)
      await activity.record(
        {
          spaceId: current.space_id,
          itemId: id,
          actor: params.actor ?? systemActor,
          action: `${activityKind}.${completed ? "completed" : "reopened"}`,
          metadata: {
            itemTitle: current.title,
            ...(row.column_id === row.from_id
              ? {}
              : {
                  changes: {
                    status: { from: { id: row.from_id, name: row.from_name }, to: { id: row.column_id, name: row.column_name } },
                  },
                }),
            ...(params.result !== undefined ? { result: params.result, commit: params.commit ?? null } : {}),
          },
        },
        tx,
      );
    await publishSpaceChange(tx, { type: "item.completed", spaceId: current.space_id, itemId: id });
    await publishItemUpdated(tx, id, eventBefore);
    if (completed && current.completed_at === null) await publishItemEvent(tx, "item.completed", id, current.space_id);
    if (completed !== (current.completed_at !== null)) await publishDependentsChange(tx, { spaceId: current.space_id, blockerItemId: id });
    return { ok: true, data: row };
  });
  if (!result.ok) return result;

  const item = await get({ id: result.data.id });
  if (!item) {
    return { ok: false, error: "Failed to load item", status: 500 };
  }

  spacesLive.wake();
  return { ok: true, data: item };
};

/**
 * Set assignees for an item
 */
export const setAssignees = async (params: {
  id: string;
  userIds: string[];
  actor?: SpaceActivityIdentity;
  claimId?: string;
  force?: boolean;
}): Promise<MutationResult<void>> => {
  const { id, userIds } = params;

  // Verify item exists
  const existing = await get({ id });
  if (!existing) {
    return { ok: false, error: "Item not found", status: 404 };
  }

  const result = await sql.begin(async (tx): Promise<MutationResult<void>> => {
    const [current] = await tx<{ space_id: string; title: string }[]>`
      SELECT space_id, title FROM spaces.items WHERE id = ${id} FOR UPDATE
    `;
    if (!current) return { ok: false, error: "Item not found", status: 404 };
    const eventBefore = await itemEventState(tx, id);
    const currentAssignees = await readAssigneePrincipals(id, tx);
    const assigneeCheck = await validateAssigneeReplacementInSpace(current.space_id, currentAssignees, userIds, tx);
    if (!assigneeCheck.ok) return assigneeCheck;
    const { claim } = await taskWork.read(id, tx);
    const nextAssignees = await resolveAssigneePrincipals(current.space_id, userIds, tx, currentAssignees);
    if (
      claim &&
      currentAssignees.some((principal) => principal.kind === claim.actor.kind && principal.id === claim.actor.id) &&
      !nextAssignees.some((principal) => principal.kind === claim.actor.kind && principal.id === claim.actor.id)
    ) {
      const check = await taskWork.checkClaim(id, params.actor ?? systemActor, params.claimId, tx, params.force);
      if (!check.ok) return check;
      await taskWork.finish(id, undefined, undefined, params.actor ?? systemActor, tx);
      if (check.data)
        await taskWork.recordTakeOver(
          { spaceId: current.space_id, itemId: id, itemTitle: current.title, actor: params.actor ?? systemActor, claim: check.data },
          tx,
        );
    }
    await replaceItemAssignees(tx, id, nextAssignees);
    const assignees = assigneeChange(currentAssignees, nextAssignees);
    const { added, removed } = listDifference(assignees, (assigneeId) => assigneeId);
    if (added.length || removed.length)
      await activity.record(
        {
          spaceId: current.space_id,
          itemId: id,
          actor: params.actor ?? systemActor,
          action: "item.assignees.updated",
          metadata: { itemTitle: current.title, added, removed, changes: { assignees } },
        },
        tx,
      );
    await publishItemUpdated(tx, id, eventBefore);
    await publishSpaceChange(tx, { type: "item.updated", spaceId: current.space_id, itemId: id });
    return { ok: true, data: undefined };
  });
  if (!result.ok) return result;

  spacesLive.wake();
  return { ok: true, data: undefined };
};

/**
 * Set tags for an item
 */
export const setTags = async (params: { id: string; tagIds: string[]; actor?: SpaceActivityIdentity }): Promise<MutationResult<void>> => {
  const { id, tagIds } = params;

  // Verify item exists
  const existing = await get({ id });
  if (!existing) {
    return { ok: false, error: "Item not found", status: 404 };
  }
  const tagCheck = await validateTagIdsInSpace(existing.spaceId, tagIds);
  if (!tagCheck.ok) return tagCheck;

  const result = await sql.begin(async (tx): Promise<MutationResult<void>> => {
    const [current] = await tx<{ space_id: string; title: string }[]>`
      SELECT space_id, title FROM spaces.items WHERE id = ${id} FOR UPDATE
    `;
    if (!current) return { ok: false, error: "Item not found", status: 404 };
    const tags = await readTagChange(tx, id, tagIds);
    await replaceItemTags(tx, id, tagIds);
    const { added, removed } = listDifference(tags, (tag) => tag.id);
    if (added.length || removed.length)
      await activity.record(
        {
          spaceId: current.space_id,
          itemId: id,
          actor: params.actor ?? systemActor,
          action: "item.tags.updated",
          metadata: { itemTitle: current.title, changes: { tags } },
        },
        tx,
      );
    await publishSpaceChange(tx, { type: "item.updated", spaceId: current.space_id, itemId: id });
    return { ok: true, data: undefined };
  });
  if (!result.ok) return result;

  spacesLive.wake();
  return { ok: true, data: undefined };
};

type CalendarAccessParams = {
  subject: AccessSubject;
  boundSpaceId?: string | null;
  spaceId?: string;
  type?: ItemType;
  assignedTo?: AssignedToFilter;
  priorities?: Priority[];
  columnIds?: string[];
  tagIds?: string[];
};

const calendarTypeMatch = (type?: ItemType) => {
  if (type === "task") return sql`(i.starts_at IS NULL OR i.ends_at IS NULL) AND (i.deadline IS NOT NULL OR i.deadline_date IS NOT NULL)`;
  if (type === "event") return sql`i.starts_at IS NOT NULL AND i.ends_at IS NOT NULL`;
  return sql`true`;
};

const calendarPriorityMatch = (priorities?: Priority[]) =>
  priorities && priorities.length > 0 ? sql`i.priority = ANY(${toPgTextArray(priorities)}::text[])` : sql`true`;

const calendarColumnMatch = (columnIds?: string[]) =>
  columnIds && columnIds.length > 0 ? sql`i.column_id = ANY(${toPgUuidArray(columnIds)}::uuid[])` : sql`true`;

const calendarTagMatch = (tagIds?: string[]) =>
  tagIds && tagIds.length > 0
    ? sql`EXISTS (
        SELECT 1
        FROM spaces.item_tags it
        WHERE it.item_id = i.id
          AND it.tag_id = ANY(${toPgUuidArray(tagIds)}::uuid[])
      )`
    : sql`true`;

const calendarAssignmentMatch = (assignedTo: AssignedToFilter | undefined, subject: AccessSubject) => {
  if (assignedTo === "assigned") return sql`EXISTS (SELECT 1 FROM spaces.item_assignees ia WHERE ia.item_id = i.id)`;
  if (assignedTo === "unassigned") return sql`NOT EXISTS (SELECT 1 FROM spaces.item_assignees ia WHERE ia.item_id = i.id)`;
  if (assignedTo === "me") {
    return subject.type === "user"
      ? sql`EXISTS (
          SELECT 1 FROM spaces.item_assignees ia
          WHERE ia.item_id = i.id AND ia.user_id = ${subject.userId}::uuid
        )`
      : sql`false`;
  }
  return sql`true`;
};

/**
 * Open series expand with their overrides inside the range, and a completed replacement keeps its original slot
 * empty; every other row stays as it is. A strict read fails on a series it cannot expand completely.
 */
const expandCalendarRows = (
  items: CalendarItem[],
  completedSlots: ReadonlyMap<string, string[]>,
  range: { from: string; to: string; dateConfig?: DateContext; strict: boolean },
): CalendarItem[] => {
  const recurringEvents = items
    .map(calendarRowToRecurringEvent)
    .filter((event): event is RecurringEvent & { calendarItem: CalendarItem } => !!event);
  for (const event of recurringEvents) {
    if (!event.recurrence) continue;
    event.recurrence = { ...event.recurrence, exdate: [...(event.recurrence.exdate ?? []), ...(completedSlots.get(event.id) ?? [])] };
  }
  const overrides = items
    .map(calendarRowToRecurringOverride)
    .filter((event): event is RecurringOverride & { calendarItem: CalendarItem } => !!event);
  const recurringSourceIds = new Set(recurringEvents.map((event) => event.id));
  const recurringOverrideIds = new Set(overrides.map((event) => event.id));
  const regularItems = items.filter((item) => !recurringSourceIds.has(item.id) && !recurringOverrideIds.has(item.id));
  const overridesBySeries = new Map<string, Array<RecurringOverride & { calendarItem: CalendarItem }>>();
  for (const override of overrides) {
    const siblings = overridesBySeries.get(override.recurringEventId) ?? [];
    siblings.push(override);
    overridesBySeries.set(override.recurringEventId, siblings);
  }
  const expanded = recurringEvents.flatMap((event) => {
    try {
      return expandRecurringEvents({
        events: [event],
        overrides: overridesBySeries.get(event.id) ?? [],
        rangeStart: range.from,
        rangeEnd: range.to,
        dateConfig: range.dateConfig,
        ...(range.strict ? { generationLimit: MAX_OCCURRENCE_LOOKUP_STEPS, requireComplete: true } : {}),
      }).map((occurrence) => expandedToCalendarItem(occurrence as ExpandedRecurringEvent & { calendarItem?: CalendarItem }));
    } catch (error) {
      if (range.strict) throw error;
      log.warn("Skipping invalid recurring calendar series", {
        itemId: event.id,
        error,
      });
      return [];
    }
  });
  return [...regularItems, ...expanded];
};

/**
 * List calendar items across all spaces reachable by the actor.
 * Resource-bound service accounts pass `boundSpaceId` to stay scoped to their bound space.
 */
export const listCalendar = async (
  params: CalendarAccessParams & {
    from: string;
    to: string;
    dateConfig?: DateContext;
    /** Capability callers fail explicitly instead of returning an incomplete calendar. */
    sourceLimit?: number;
    sourceRootIds?: string[];
    /**
     * Also what was completed in the range, as a Space's month and week draw it (struck through). A completed series
     * stays out: only its own rows have dates, so the range bounds what this adds.
     */
    includeCompleted?: boolean;
  },
): Promise<CalendarItem[]> => {
  const { from, to } = params;
  if (!(await mayReadAcrossSpaces(params.subject, params.boundSpaceId))) return [];
  const principalMatch = buildSpacePrincipalCondition(params.subject);
  const bindingMatch =
    params.subject.type === "service_account" && params.boundSpaceId ? sql`s.id = ${params.boundSpaceId}::uuid` : sql`true`;
  const requestedSpaceMatch = params.spaceId ? sql`s.id = ${params.spaceId}::uuid` : sql`true`;
  const typeMatch = calendarTypeMatch(params.type);
  const priorityMatch = calendarPriorityMatch(params.priorities);
  const columnMatch = calendarColumnMatch(params.columnIds);
  const tagMatch = calendarTagMatch(params.tagIds);
  const assignmentMatch = calendarAssignmentMatch(params.assignedTo, params.subject);
  const sourceMatch = params.sourceRootIds
    ? sql`COALESCE(i.recurring_event_id, i.id) = ANY(${toPgUuidArray(params.sourceRootIds)}::uuid[])`
    : sql`true`;
  const completedMatch = params.includeCompleted
    ? sql`(i.completed_at IS NULL OR i.recurrence_rrule IS NULL)`
    : sql`i.completed_at IS NULL`;

  // Use subquery to get accessible space IDs first, then query items
  const rows = await sql<DbCalendarItem[]>`
    WITH accessible_spaces AS (
      SELECT DISTINCT s.id
      FROM spaces.spaces s
      JOIN spaces.space_access sa ON s.id = sa.space_id
      JOIN auth.access a ON sa.access_id = a.id
      WHERE a.permission <> 'none'
        AND ${principalMatch}
        AND ${bindingMatch}
        AND ${requestedSpaceMatch}
    )
    SELECT i.id, i.space_id, i.column_id, s.name as space_name, s.color as space_color,
           i.title, i.description, i.location, i.url, i.starts_at, i.ends_at, i.all_day, i.deadline, i.deadline_date::text AS deadline_date, i.priority,
           i.recurrence_rrule, i.recurrence_dtstart, i.recurrence_exdate, i.recurring_event_id, i.recurrence_id, i.completed_at
    FROM spaces.items i
    JOIN spaces.spaces s ON i.space_id = s.id
    WHERE i.space_id IN (SELECT id FROM accessible_spaces)
      AND ${completedMatch}
      AND ${typeMatch}
      AND ${priorityMatch}
      AND ${columnMatch}
      AND ${tagMatch}
      AND ${assignmentMatch}
      AND ${sourceMatch}
      AND (
        (
          i.recurrence_rrule IS NULL
          AND i.starts_at IS NOT NULL
          AND i.ends_at IS NOT NULL
          AND i.starts_at < ${to}::timestamptz
          AND i.ends_at > ${from}::timestamptz
        )
        OR (
          i.recurrence_rrule IS NOT NULL
          AND i.recurring_event_id IS NULL
          AND i.starts_at IS NOT NULL
          AND i.ends_at IS NOT NULL
        )
        OR (
          i.recurring_event_id IS NOT NULL
          AND i.recurrence_id IS NOT NULL
          AND i.starts_at IS NOT NULL
          AND i.ends_at IS NOT NULL
          AND (
            (i.starts_at < ${to}::timestamptz AND i.ends_at > ${from}::timestamptz)
            OR (i.recurrence_id < ${to}::timestamptz AND i.recurrence_id + COALESCE(
              (SELECT source.ends_at - source.starts_at FROM spaces.items source WHERE source.id = i.recurring_event_id),
              i.ends_at - i.starts_at
            ) > ${from}::timestamptz)
          )
        )
        OR (${deadlineSortSql(deadlineTimeZone(params.dateConfig))} >= ${from}::timestamptz AND ${deadlineSortSql(deadlineTimeZone(params.dateConfig))} < ${to}::timestamptz)
      )
    ORDER BY COALESCE(i.starts_at, ${deadlineSortSql(deadlineTimeZone(params.dateConfig))}), i.id
    LIMIT ${params.sourceLimit === undefined ? null : params.sourceLimit + 1}
  `;

  if (params.sourceLimit !== undefined && rows.length > params.sourceLimit) {
    throw new CalendarReadLimitError("Calendar source limit exceeded; narrow the date range or select one Space.");
  }

  const rowIds = rows.map((row) => row.id);
  const [tagsByItemId, assigneesByItemId, blockerCountsByItemId] = await Promise.all([
    getTagsByItemIds(rowIds),
    getAssigneesByItemIds(rowIds),
    getActiveBlockerCountsByItemIds(rowIds),
  ]);
  const items = rows.map((row) =>
    mapCalendarRow(row, tagsByItemId.get(row.id) ?? [], assigneesByItemId.get(row.id) ?? [], blockerCountsByItemId.get(row.id) ?? 0),
  );
  const seriesIds = items.filter((item) => calendarRowToRecurringEvent(item)).map((item) => item.id);
  const completedSlots = new Map<string, string[]>();
  if (seriesIds.length > 0) {
    // Completed replacements are absent from the open calendar rows but must still suppress their original slot.
    const completed = await sql<{ recurring_event_id: string; recurrence_id: Date }[]>`
      SELECT child.recurring_event_id, child.recurrence_id
      FROM spaces.items child JOIN spaces.items parent ON parent.id = child.recurring_event_id
      WHERE child.recurring_event_id = ANY(${toPgUuidArray(seriesIds)}::uuid[])
        AND child.completed_at IS NOT NULL AND child.recurrence_id IS NOT NULL
        AND child.recurrence_id < ${to}::timestamptz
        AND child.recurrence_id + (parent.ends_at - parent.starts_at) > ${from}::timestamptz
      LIMIT ${params.sourceLimit === undefined ? null : params.sourceLimit + 1}
    `;
    if (params.sourceLimit !== undefined && completed.length > params.sourceLimit) {
      throw new CalendarReadLimitError("Calendar source limit exceeded; narrow the date range or select one Space.");
    }
    // A completed replacement among the rows (with `includeCompleted`) takes its slot as an override itself.
    const listed = new Set(
      items.filter((item) => item.recurringEventId && item.recurrenceId).map((item) => `${item.recurringEventId}|${item.recurrenceId}`),
    );
    for (const child of completed) {
      const slot = child.recurrence_id.toISOString();
      if (listed.has(`${child.recurring_event_id}|${slot}`)) continue;
      completedSlots.set(child.recurring_event_id, [...(completedSlots.get(child.recurring_event_id) ?? []), slot]);
    }
  }

  return expandCalendarRows(items, completedSlots, {
    from,
    to,
    dateConfig: params.dateConfig,
    strict: params.sourceLimit !== undefined,
  }).sort((a, b) => {
    const aTime = calendarSortTime(a, params.dateConfig);
    const bTime = calendarSortTime(b, params.dateConfig);
    return aTime - bTime;
  });
};

type DbCalendarSourceRow = Omit<
  DbCalendarItem,
  "column_id" | "space_name" | "space_color" | "description" | "url" | "priority" | "completed_at"
> & {
  part: "single" | "series";
  at: Date | null;
  updated_at: Date;
  completed_slots: Date[] | null;
  /** A single item that names a series carries that series' rule. */
  root_rule: string | null;
};

/**
 * One page of the Cloud calendar source in one statement, read on the visible period. Single items continue after
 * the page cursor in `(at, short ID)` order, at most `limit + 1` of them; open series come with their overrides in
 * the period and the slots that completed replacements leave empty, so each page expands them again. Every ID is
 * the public short ID. The series rows are bounded by the complete-read guard and fail with
 * `CalendarReadLimitError` above it, never with a cut series.
 */
export const readCalendarSourcePage = async (params: {
  subject: AccessSubject;
  boundSpaceId?: string | null;
  dateConfig: DateContext;
  /** Public Space short IDs the caller selected; unknown and unreadable ones read nothing. */
  spaceIds: string[];
  from: string;
  to: string;
  after?: { at: number; id: string };
  limit: number;
}): Promise<{
  singles: Array<{ item: CalendarItem; at: number; updatedAt: Date; rule: string | null }>;
  more: boolean;
  series: Array<{ item: CalendarItem; updatedAt: Date; rule: string | null }>;
}> => {
  const empty = { singles: [], more: false, series: [] };
  if (params.spaceIds.length === 0 || !(await mayReadAcrossSpaces(params.subject, params.boundSpaceId))) return empty;
  const { from, to } = params;
  const timeZone = params.dateConfig.timeZone ?? "UTC";
  const principalMatch = buildSpacePrincipalCondition(params.subject);
  const bindingMatch =
    params.subject.type === "service_account" && params.boundSpaceId ? sql`s.id = ${params.boundSpaceId}::uuid` : sql`true`;
  // Match dates.zonedDateTimeToInstant(..., { disambiguation: "compatible" }): probe offsets one day either side
  // of the naive UTC date, and take the first instant that maps back to midnight. PostgreSQL alone chooses the
  // later midnight in an overlap (Havana 2025-11-02); for a gap its default shifts forward, as compatible does.
  const midnight = sql`(SELECT COALESCE(min(candidate) FILTER (WHERE candidate AT TIME ZONE ${timeZone} = local_day),
      local_day AT TIME ZONE ${timeZone})
    FROM (SELECT CASE WHEN c.starts_at IS NOT NULL AND c.ends_at IS NOT NULL
      THEN date_trunc('day', c.starts_at AT TIME ZONE ${timeZone}) ELSE c.deadline_date::timestamp END AS local_day) d
    CROSS JOIN LATERAL (VALUES
      ((local_day AT TIME ZONE 'UTC') - interval '24 hours'),
      ((local_day AT TIME ZONE 'UTC') + interval '24 hours')
    ) probes(probe)
    CROSS JOIN LATERAL (SELECT (local_day - (probe AT TIME ZONE ${timeZone} - probe AT TIME ZONE 'UTC'))
      AT TIME ZONE 'UTC' AS candidate) instants
    GROUP BY local_day)`;
  // The position a single item sorts by: an all-day event's day and a date deadline start at local midnight.
  // Milliseconds, as the cursor carries them.
  const at = sql`date_trunc('milliseconds', CASE
    WHEN c.starts_at IS NOT NULL AND c.ends_at IS NOT NULL THEN
      CASE WHEN c.all_day THEN ${midnight} ELSE c.starts_at END
    ELSE CASE WHEN c.deadline_date IS NOT NULL THEN ${midnight} ELSE c.deadline END
  END)`;
  const resume = params.after ? { at: new Date(params.after.at).toISOString(), id: params.after.id } : null;
  const afterMatch = resume
    ? sql`(k.at > ${resume.at}::timestamptz OR (k.at = ${resume.at}::timestamptz AND c.short_id COLLATE "C" > ${resume.id} COLLATE "C"))`
    : sql`true`;
  // Timed starts and due instants resume at the cursor. Keep all-day starts conservative: a shifted midnight in a
  // gap may sort after the stored start. The exact compatible position and cursor below decide membership.
  const remaining = new Date(Math.max(Date.parse(from), params.after?.at ?? Number.NEGATIVE_INFINITY)).toISOString();
  const firstDay = new Date(Date.parse(remaining) - 86_400_000).toISOString().slice(0, 10);
  const lastDay = new Date(Date.parse(to) + 86_400_000).toISOString().slice(0, 10);
  const candidateColumns = sql`i.id, i.short_id, s.short_id AS space_short_id, i.title, i.location, i.starts_at, i.ends_at,
    i.all_day, i.deadline, i.deadline_date, i.updated_at, i.recurrence_rrule, i.recurring_event_id, i.recurrence_id`;
  // Events that began before the period and run into it. Keep all-day candidates until the exact cursor test.
  const running = sql`UNION ALL
    SELECT ${candidateColumns} FROM running r JOIN spaces.items i ON i.id = r.id JOIN accessible_spaces s ON s.id = i.space_id`;
  // Each set below is cheap in any plan: the events starting in the period per Space on idx_items_calendar, the tasks
  // due in it per Space on idx_items_space_due_timed and idx_items_space_due_date, and the few events running into it
  // once on the global time-range index (MATERIALIZED, never once per Space).
  const rows = await sql<DbCalendarSourceRow[]>`
    WITH accessible_spaces AS (
      SELECT DISTINCT s.id, s.short_id
      FROM spaces.spaces s
      JOIN spaces.space_access sa ON s.id = sa.space_id
      JOIN auth.access a ON sa.access_id = a.id
      WHERE a.permission <> 'none'
        AND ${principalMatch}
        AND ${bindingMatch}
        AND s.short_id = ANY(${toPgTextArray(params.spaceIds)}::text[])
    ),
    running AS MATERIALIZED (
      SELECT i.id FROM spaces.items i
      WHERE i.completed_at IS NULL AND i.starts_at IS NOT NULL AND i.ends_at IS NOT NULL
        AND tstzrange(i.starts_at, i.ends_at, '[]') && tstzrange(${from}::timestamptz, ${from}::timestamptz, '[]')
        AND i.starts_at < ${from}::timestamptz AND i.ends_at > ${from}::timestamptz
        AND (i.all_day OR i.starts_at >= ${resume?.at ?? "-infinity"}::timestamptz)
    ),
    candidates AS (
      SELECT ${candidateColumns} FROM accessible_spaces s JOIN spaces.items i ON i.space_id = s.id
      WHERE i.completed_at IS NULL
        AND i.starts_at >= ${from}::timestamptz AND (i.all_day OR i.starts_at >= ${remaining}::timestamptz)
        AND i.starts_at < ${to}::timestamptz AND i.ends_at > ${from}::timestamptz
      ${running}
      UNION ALL
      SELECT ${candidateColumns} FROM accessible_spaces s JOIN spaces.items i ON i.space_id = s.id
      WHERE i.completed_at IS NULL AND (i.starts_at IS NULL OR i.ends_at IS NULL) AND i.deadline_date IS NULL
        AND i.deadline IS NOT NULL AND i.deadline >= ${remaining}::timestamptz AND i.deadline < ${to}::timestamptz
      UNION ALL
      SELECT ${candidateColumns} FROM accessible_spaces s JOIN spaces.items i ON i.space_id = s.id
      WHERE i.completed_at IS NULL AND (i.starts_at IS NULL OR i.ends_at IS NULL)
        AND i.deadline_date IS NOT NULL AND i.deadline_date BETWEEN ${firstDay}::date AND ${lastDay}::date
    ),
    singles AS (
      SELECT c.short_id AS id, c.space_short_id AS space_id, c.title, c.location, c.starts_at, c.ends_at, c.all_day, c.deadline,
             c.deadline_date::text AS deadline_date, c.recurring_event_id AS root_internal_id, c.recurrence_id, c.updated_at, k.at
      FROM candidates c
      CROSS JOIN LATERAL (SELECT ${at} AS at) k
      -- An event that is a series or a replacement in one is read with the series below.
      WHERE (
          (
            c.starts_at IS NOT NULL AND c.ends_at IS NOT NULL AND c.recurrence_rrule IS NULL
            AND (c.recurring_event_id IS NULL OR c.recurrence_id IS NULL)
          )
          OR ((c.starts_at IS NULL OR c.ends_at IS NULL) AND k.at >= ${from}::timestamptz AND k.at < ${to}::timestamptz)
        )
        AND ${afterMatch}
      ORDER BY k.at, c.short_id COLLATE "C"
      LIMIT ${params.limit + 1}
    ),
    roots AS (
      SELECT i.id AS internal_id, i.short_id AS id, s.short_id AS space_id, i.title, i.location, i.starts_at, i.ends_at, i.all_day,
             i.deadline, i.deadline_date::text AS deadline_date, i.recurrence_rrule, i.recurrence_dtstart, i.recurrence_exdate, i.updated_at
      FROM spaces.items i
      JOIN accessible_spaces s ON s.id = i.space_id
      WHERE i.completed_at IS NULL AND i.recurrence_rrule IS NOT NULL AND i.recurring_event_id IS NULL
        AND i.starts_at IS NOT NULL AND i.ends_at IS NOT NULL
      LIMIT ${MAX_OCCURRENCE_LOOKUP_STEPS + 1}
    ),
    series AS (
      SELECT r.id, r.space_id, r.title, r.location, r.starts_at, r.ends_at, r.all_day, r.deadline, r.deadline_date,
             r.recurrence_rrule, r.recurrence_dtstart, r.recurrence_exdate, NULL::text AS recurring_event_id,
             NULL::timestamptz AS recurrence_id, r.updated_at,
             ARRAY(
               SELECT child.recurrence_id FROM spaces.items child
               WHERE child.recurring_event_id = r.internal_id AND child.recurrence_id IS NOT NULL
                 AND child.completed_at IS NOT NULL
                 AND child.recurrence_id < ${to}::timestamptz
                 AND child.recurrence_id + (r.ends_at - r.starts_at) > ${from}::timestamptz
             ) AS completed_slots
      FROM roots r
      UNION ALL
      SELECT o.short_id, r.space_id, o.title, o.location, o.starts_at, o.ends_at, o.all_day, o.deadline,
             o.deadline_date::text, NULL, NULL, NULL, r.id, o.recurrence_id, r.updated_at, NULL
      FROM roots r
      JOIN spaces.items o ON o.recurring_event_id = r.internal_id
      WHERE o.recurrence_id IS NOT NULL AND o.completed_at IS NULL AND o.starts_at IS NOT NULL AND o.ends_at IS NOT NULL
        AND (
          (o.starts_at < ${to}::timestamptz AND o.ends_at > ${from}::timestamptz)
          OR (o.recurrence_id < ${to}::timestamptz AND o.recurrence_id + (r.ends_at - r.starts_at) > ${from}::timestamptz)
        )
    )
    SELECT 'single' AS part, x.id, x.space_id, x.title, x.location, x.starts_at, x.ends_at, x.all_day, x.deadline, x.deadline_date,
           NULL AS recurrence_rrule, NULL::timestamptz AS recurrence_dtstart, NULL::timestamptz[] AS recurrence_exdate,
           root.short_id AS recurring_event_id, x.recurrence_id, x.updated_at, x.at, NULL::timestamptz[] AS completed_slots,
           root.recurrence_rrule AS root_rule
    FROM singles x
    LEFT JOIN spaces.items root ON root.id = x.root_internal_id
    UNION ALL
    (SELECT 'series', id, space_id, title, location, starts_at, ends_at, all_day, deadline, deadline_date, recurrence_rrule,
            recurrence_dtstart, recurrence_exdate, recurring_event_id, recurrence_id, updated_at, NULL, completed_slots, NULL
     FROM series LIMIT ${MAX_OCCURRENCE_LOOKUP_STEPS + 1})
  `;
  // The source projects none of a row's other fields: no column, Space name, description, tags or assignees.
  const toItem = (row: DbCalendarSourceRow) =>
    mapCalendarRow(
      { ...row, column_id: "", space_name: "", space_color: "", description: null, url: null, priority: null, completed_at: null },
      [],
      [],
      0,
    );
  // The outer join and UNION ALL keep no order, so the singles are put back in the statement's `(at, short ID)` order
  // (code units, as `COLLATE "C"`) before the page drops its extra row: the cursor is the page's last position.
  const singles = cutCalendarSourcePage(
    rows.filter((row) => row.part === "single"),
    params.limit,
  );
  const seriesRows = rows.filter((row) => row.part === "series");
  if (seriesRows.length > MAX_OCCURRENCE_LOOKUP_STEPS) {
    throw new CalendarReadLimitError("Calendar source limit exceeded; narrow the date range or select one Space.");
  }
  const completedSlots = new Map<string, string[]>();
  const roots = new Map<string, DbCalendarSourceRow>();
  for (const row of seriesRows) {
    if (!row.recurrence_rrule) continue;
    roots.set(row.id, row);
    if (row.completed_slots?.length)
      completedSlots.set(
        row.id,
        row.completed_slots.map((slot) => slot.toISOString()),
      );
  }
  // Every expanded occurrence and override names its open root, which this statement read.
  const series = expandCalendarRows(seriesRows.map(toItem), completedSlots, { from, to, dateConfig: params.dateConfig, strict: true }).map(
    (item) => {
      const root = item.recurringEventId ? roots.get(item.recurringEventId) : undefined;
      if (!root) throw new Error("A calendar series row came without its root");
      return { item, updatedAt: root.updated_at, rule: root.recurrence_rrule };
    },
  );
  return {
    singles: singles.rows.map((row) => {
      if (!row.at) throw new Error("A single calendar row came without its position");
      return { item: toItem(row), at: row.at.getTime(), updatedAt: row.updated_at, rule: row.root_rule };
    }),
    more: singles.more,
    series,
  };
};

/**
 * The calendar's overdue line ("● 3 overdue"): how many open tasks of the calendar's filter are past their due day,
 * and the title of the one due longest ago. One statement behind the calendar's own access; null while the filter
 * shows only events, which are never overdue.
 */
export const countCalendarOverdue = async (
  params: CalendarAccessParams & { dateConfig?: DateContext },
): Promise<{ total: number; firstTitle: string | null } | null> => {
  if (params.type === "event") return null;
  if (!(await mayReadAcrossSpaces(params.subject, params.boundSpaceId))) return { total: 0, firstTitle: null };
  const principalMatch = buildSpacePrincipalCondition(params.subject);
  const bindingMatch =
    params.subject.type === "service_account" && params.boundSpaceId ? sql`s.id = ${params.boundSpaceId}::uuid` : sql`true`;
  const spaceMatch = params.spaceId ? sql`i.space_id = ${params.spaceId}::uuid` : sql`true`;
  const [row] = await sql<{ title: string; total: number }[]>`
    SELECT i.title, count(*) OVER ()::int AS total
    FROM spaces.items i
    JOIN spaces.spaces s ON s.id = i.space_id
    WHERE EXISTS (
        SELECT 1 FROM spaces.space_access sa JOIN auth.access a ON a.id = sa.access_id
        WHERE sa.space_id = s.id AND a.permission <> 'none' AND ${principalMatch} AND ${bindingMatch}
      )
      AND ${spaceMatch}
      AND i.completed_at IS NULL
      AND ${calendarTypeMatch("task")}
      AND ${overdueMatch(params.dateConfig)}
      AND ${calendarPriorityMatch(params.priorities)}
      AND ${calendarColumnMatch(params.columnIds)}
      AND ${calendarTagMatch(params.tagIds)}
      AND ${calendarAssignmentMatch(params.assignedTo, params.subject)}
    ORDER BY ${deadlineSortSql(deadlineTimeZone(params.dateConfig))}, i.id
    LIMIT 1
  `;
  return row ? { total: row.total, firstTitle: row.title } : { total: 0, firstTitle: null };
};

/** Agenda source pages keep a series and its overrides together; exhausted old series yield an empty continuable page. */
export const listCalendarSourcePage = async (
  params: CalendarAccessParams & {
    from: string;
    to: string;
    dateConfig?: DateContext;
    afterRootId?: string;
  },
): Promise<{ items: CalendarItem[]; nextRootId?: string }> => {
  if (!(await mayReadAcrossSpaces(params.subject, params.boundSpaceId))) return { items: [] };
  const principalMatch = buildSpacePrincipalCondition(params.subject);
  const bindingMatch =
    params.subject.type === "service_account" && params.boundSpaceId ? sql`s.id = ${params.boundSpaceId}::uuid` : sql`true`;
  const spaceMatch = params.spaceId ? sql`s.id = ${params.spaceId}::uuid` : sql`true`;
  const afterMatch = params.afterRootId ? sql`COALESCE(i.recurring_event_id, i.id) > ${params.afterRootId}::uuid` : sql`true`;
  const assignmentMatch = calendarAssignmentMatch(params.assignedTo, params.subject);
  const roots = await sql<{ root_id: string }[]>`
    SELECT DISTINCT COALESCE(i.recurring_event_id, i.id) AS root_id
    FROM spaces.items i JOIN spaces.spaces s ON s.id = i.space_id
    WHERE EXISTS (
      SELECT 1 FROM spaces.space_access sa JOIN auth.access a ON a.id = sa.access_id
      WHERE sa.space_id = s.id AND a.permission <> 'none' AND ${principalMatch} AND ${bindingMatch}
    ) AND ${spaceMatch} AND ${afterMatch} AND ${assignmentMatch}
      AND i.completed_at IS NULL AND i.starts_at IS NOT NULL AND i.ends_at IS NOT NULL
      AND ((i.recurrence_rrule IS NOT NULL AND i.recurring_event_id IS NULL)
        OR (i.starts_at < ${params.to}::timestamptz AND i.ends_at > ${params.from}::timestamptz))
    ORDER BY root_id LIMIT 101
  `;
  const selected = roots.slice(0, 100);
  if (selected.length === 0) return { items: [] };
  const items = await listCalendar({
    ...params,
    type: "event",
    sourceRootIds: selected.map((row) => row.root_id),
    sourceLimit: MAX_OCCURRENCE_LOOKUP_STEPS,
  });
  return { items, ...(roots.length > 100 ? { nextRootId: selected[selected.length - 1]!.root_id } : {}) };
};

/** Task item for widget display */
export type TaskItem = {
  id: string;
  shortId: string;
  spaceId: string;
  spaceShortId: string;
  spaceName: string;
  spaceColor: string;
  title: string;
  deadline: string | null;
  deadlineAllDay: boolean;
  priority: Priority | null;
  /** When the item runs: an event has both ends, a task neither. */
  startsAt: string | null;
  endsAt: string | null;
  allDay: boolean;
  status: string;
  people: RowPerson[];
  peopleCount: number;
  /** Where an event takes place, and the item's first tags by name. */
  location: string | null;
  tags: string[];
  claim: RowClaim | null;
};

/**
 * List the open tasks assigned to a specific user (across all spaces they have access to), with `kinds: "work"` also
 * their events that have not ended: the rows the overview's For me count counts.
 */
export const listMyTasks = async (params: {
  userId: string;
  /** Tasks only (the default), or the reader's work: tasks and their events that have not ended. */
  kinds?: WorkKinds;
  minPriority?: Priority;
  limit?: number;
  /** Skip this many tasks, for the next page. */
  offset?: number;
  dateConfig?: DateContext;
  /** The Spaces the user reaches, when the request resolved them already; omitted, they are resolved here. */
  spaceIds?: ReachableSpaceIds;
}): Promise<TaskItem[]> => {
  const { userId, minPriority, limit = 20 } = params;
  const reachable = toPgUuidArray(reachableIdsForSql(params.spaceIds ?? (await listReachableSpaceIds({ type: "user", userId }))));

  // Build priority filter
  let priorityCondition = sql``;
  if (minPriority) {
    const priorityOrder = { urgent: 1, high: 2, medium: 3, low: 4 };
    const minOrder = priorityOrder[minPriority];
    const allowedPriorities = Object.entries(priorityOrder)
      .filter(([_, order]) => order <= minOrder)
      .map(([p]) => p);
    priorityCondition = sql`AND i.priority = ANY(${toPgTextArray(allowedPriorities)}::text[])`;
  }

  const rows = await sql<
    {
      id: string;
      short_id: string;
      space_id: string;
      space_short_id: string;
      space_name: string;
      space_color: string;
      title: string;
      deadline: Date | null;
      deadline_date: string | null;
      priority: string | null;
      starts_at: Date | null;
      ends_at: Date | null;
      all_day: boolean;
      status_name: string;
      people: RowPerson[];
      people_count: number;
      location: string | null;
      tags: string[];
      claim: RowClaim | null;
    }[]
  >`
    SELECT i.id, i.short_id, i.space_id, s.short_id AS space_short_id, s.name as space_name, s.color as space_color,
           i.title, i.deadline, i.deadline_date::text AS deadline_date, i.priority, i.starts_at, i.ends_at, i.all_day,
           ${rowFacts(userId)}
    FROM spaces.items i
    JOIN spaces.columns c ON c.id = i.column_id
    JOIN spaces.spaces s ON i.space_id = s.id
    WHERE i.space_id = ANY(${reachable}::uuid[])
      AND ${assignedOpenTaskMatch(userId, params.kinds, params.dateConfig)}
      ${priorityCondition}
    ORDER BY
      CASE i.priority
        WHEN 'urgent' THEN 1
        WHEN 'high' THEN 2
        WHEN 'medium' THEN 3
        WHEN 'low' THEN 4
        ELSE 5
      END,
      ${deadlineSortSql(deadlineTimeZone(params.dateConfig))} ASC NULLS LAST,
      i.created_at DESC,
      i.id ASC
    LIMIT ${limit} OFFSET ${params.offset ?? 0}
  `;

  return rows.map((r) => ({
    id: r.id,
    shortId: r.short_id,
    spaceId: r.space_id,
    spaceShortId: r.space_short_id,
    spaceName: r.space_name,
    spaceColor: r.space_color,
    title: r.title,
    deadline: r.deadline_date ?? r.deadline?.toISOString() ?? null,
    deadlineAllDay: r.deadline_date != null,
    priority: (r.priority as Priority) ?? null,
    startsAt: r.starts_at?.toISOString() ?? null,
    endsAt: r.ends_at?.toISOString() ?? null,
    allDay: r.all_day,
    status: r.status_name,
    people: r.people,
    peopleCount: r.people_count,
    location: r.location,
    tags: r.tags,
    claim: r.claim,
  }));
};

/**
 * Check for overlapping items across spaces reachable by the actor.
 */
export const checkOverlap = async (
  params: CalendarAccessParams & {
    from: string;
    to: string;
    excludeItemId?: string;
  },
): Promise<OverlapItem[]> => {
  const { from, to, excludeItemId } = params;
  if (!(await mayReadAcrossSpaces(params.subject, params.boundSpaceId))) return [];
  const principalMatch = buildSpacePrincipalCondition(params.subject);
  const bindingMatch =
    params.subject.type === "service_account" && params.boundSpaceId ? sql`i.space_id = ${params.boundSpaceId}::uuid` : sql`true`;

  const rows = await sql<DbOverlapItem[]>`
    SELECT i.id AS item_id, i.space_id, s.name AS space_name, i.title, i.starts_at, i.ends_at
    FROM spaces.items i
    JOIN spaces.spaces s ON s.id = i.space_id
    WHERE i.starts_at IS NOT NULL
      AND i.ends_at IS NOT NULL
      AND i.starts_at < ${to}::timestamptz
      AND i.ends_at > ${from}::timestamptz
      AND (${excludeItemId ?? null}::uuid IS NULL OR i.id <> ${excludeItemId ?? null}::uuid)
      AND ${bindingMatch}
      AND EXISTS (
        SELECT 1
        FROM spaces.space_access sa
        JOIN auth.access a ON a.id = sa.access_id
        WHERE sa.space_id = i.space_id
          AND a.permission <> 'none'
          AND ${principalMatch}
      )
    ORDER BY i.starts_at ASC
  `;

  return rows.map((r) => ({
    itemId: r.item_id,
    spaceId: r.space_id,
    spaceName: r.space_name,
    title: r.title,
    startsAt: r.starts_at.toISOString(),
    endsAt: r.ends_at.toISOString(),
  }));
};
