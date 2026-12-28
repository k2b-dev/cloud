import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import { capabilityIdempotencyConflict } from "@k2b/cloud/contracts";
import { authorizedId, createPermissionContext } from "@k2b/cloud/server";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type ICAL from "ical.js";
import { publishItemEvent } from "../app-events";
import type { SpaceItem, SpaceItemResourceReferenceInput, User } from "../contracts";
import {
  type CalendarAddress,
  type CalendarAttendee,
  type CalendarInvitation,
  type CalendarInvitationPreviewInput,
  type CalendarInvitationResponse,
  type CalendarInvitationResponseCommitInput,
  type CalendarInvitationResponseInput,
  type CalendarInvitationResponseState,
  CalendarInvitationSchema,
  type CreateEventInvitationDraftInput,
  type EventInvitationContext,
  type EventInvitationDraft,
  MAX_PREPARED_EVENT_INVITATION_CALENDAR_LENGTH,
} from "../integration";
import { withShortId } from "../lib/short-id";
import { type SpaceRequest, spaceRule } from "../permissions";
import { buildSpaceCalendarUid, buildSpaceItemHref } from "../routes";
import { addText, calendarFile } from "./calendar-file";
import { calendarDateInTimeZone } from "./calendar-timezones";
import { installationTimeZone } from "./ical";
import { ItemResourceReferenceLimitError, insertMany as insertItemResourceReferences } from "./item-resource-references";
import * as items from "./items";
import { publishSpaceChange, spacesLive } from "./live";
import {
  createInvitationDraft as createMailInvitationDraft,
  listInvitationMailboxes,
  type MailIntegrationRequest,
} from "./mail-integration";
import { withoutWeekStart } from "./recurrence";

type ParsedProperty = { name: string; params: Record<string, string>; value: string };
type SqlExecutor = typeof sql;
type InternalCalendarInvitationExisting = {
  itemId: string;
  spaceId: string;
  href: string;
  sequence: number;
  method: CalendarInvitation["method"];
};
type InternalCalendarInvitationPreview = {
  invitation: CalendarInvitation;
  response: CalendarInvitationResponseState | null;
  existing: InternalCalendarInvitationExisting | null;
};
type InternalCalendarInvitationImportInput = CalendarInvitationPreviewInput & {
  spaceId: string;
  conversation: SpaceItemResourceReferenceInput;
};
type InternalCalendarInvitationImportResult = {
  itemId: string;
  spaceId: string;
  href: string;
  outcome: "created" | "updated" | "unchanged" | "cancelled";
};

const unfold = (source: string): string[] =>
  source
    .replace(/\r\n[ \t]/gu, "")
    .replace(/\r/gu, "")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean);

const parseProperty = (line: string): ParsedProperty | null => {
  let quoted = false;
  let separator = -1;
  let partStart = 0;
  const parts: string[] = [];
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === '"') quoted = !quoted;
    if (quoted || (line[index] !== ";" && line[index] !== ":")) continue;
    parts.push(line.slice(partStart, index));
    partStart = index + 1;
    if (line[index] === ":") {
      separator = index;
      break;
    }
  }
  if (separator < 1) return null;
  const [rawName, ...rawParams] = parts;
  const name = rawName?.trim().toUpperCase();
  if (!name) return null;
  const params: Record<string, string> = {};
  for (const raw of rawParams) {
    const equals = raw.indexOf("=");
    if (equals < 1) continue;
    params[raw.slice(0, equals).trim().toUpperCase()] = raw
      .slice(equals + 1)
      .trim()
      .replace(/^"|"$/gu, "");
  }
  return { name, params, value: line.slice(separator + 1) };
};

const decodeText = (value: string): string =>
  value.replace(/\\n/giu, "\n").replace(/\\,/gu, ",").replace(/\\;/gu, ";").replace(/\\\\/gu, "\\").trim();

/** A parameter writes a quote, a line break and `^` in its own way (RFC 6868). */
const decodeParameter = (value: string): string =>
  value.replace(/\^(['n^])/gu, (_, sign: string) => (sign === "'" ? '"' : sign === "n" ? "\n" : "^"));

const addressFromProperty = (property: ParsedProperty): CalendarAddress | null => {
  const address = property.value
    .replace(/^mailto:/iu, "")
    .trim()
    .toLowerCase();
  if (!address) return null;
  return { name: property.params.CN ? decodeParameter(decodeText(property.params.CN)) : null, address };
};

const partStat = (value: string | undefined): CalendarAttendee["participationStatus"] => {
  switch (value?.toUpperCase()) {
    case "ACCEPTED":
      return "accepted";
    case "TENTATIVE":
      return "tentative";
    case "DECLINED":
      return "declined";
    case "DELEGATED":
      return "delegated";
    case "NEEDS-ACTION":
      return "needs_action";
    default:
      return "unknown";
  }
};

const attendeeRole = (value: string | undefined): CalendarAttendee["role"] => {
  switch (value?.toUpperCase()) {
    case "REQ-PARTICIPANT":
      return "required";
    case "OPT-PARTICIPANT":
      return "optional";
    case "CHAIR":
      return "chair";
    default:
      return "unknown";
  }
};

const parseCalendarDate = (property: ParsedProperty, calendar: string): { iso: string; allDay: boolean } => {
  const value = property.value.trim();
  const dateOnly = property.params.VALUE?.toUpperCase() === "DATE" || /^\d{8}$/u.test(value);
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/u.exec(value);
  if (!match) throw new Error(`Unsupported calendar date: ${value.slice(0, 80)}`);
  const [, year, month, day, hour = "00", minute = "00", second = "00", utc] = match;
  const wallClock = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  const normalized = new Date(wallClock);
  if (
    normalized.getUTCFullYear() !== Number(year) ||
    normalized.getUTCMonth() !== Number(month) - 1 ||
    normalized.getUTCDate() !== Number(day) ||
    normalized.getUTCHours() !== Number(hour) ||
    normalized.getUTCMinutes() !== Number(minute) ||
    normalized.getUTCSeconds() !== Number(second)
  ) {
    throw new Error(`Invalid calendar date: ${value.slice(0, 80)}`);
  }
  if (dateOnly || utc) return { iso: new Date(wallClock).toISOString(), allDay: dateOnly };
  const timeZone = property.params.TZID;
  if (!timeZone) return { iso: new Date(wallClock).toISOString(), allDay: false };
  return { iso: calendarDateInTimeZone(wallClock, timeZone, calendar).toISOString(), allDay: false };
};

const methodValue = (value: string | undefined): CalendarInvitation["method"] => {
  const normalized = value?.toUpperCase();
  if (normalized === "REQUEST") return "request";
  if (normalized === "CANCEL") return "cancel";
  if (normalized === "REPLY") return "reply";
  if (normalized === "PUBLISH") return "publish";
  return "unknown";
};

export const parseCalendarInvitation = (source: string): Result<CalendarInvitation> => {
  try {
    if (Buffer.byteLength(source, "utf8") > 1_000_000) return fail(err.badInput("Calendar attachment is too large"));
    const properties = unfold(source)
      .map(parseProperty)
      .filter((value): value is ParsedProperty => Boolean(value));
    const eventStart = properties.findIndex((property) => property.name === "BEGIN" && property.value.toUpperCase() === "VEVENT");
    const eventEnd = properties.findIndex(
      (property, index) => index > eventStart && property.name === "END" && property.value.toUpperCase() === "VEVENT",
    );
    if (eventStart < 0 || eventEnd < 0) return fail(err.badInput("Calendar attachment contains no event"));
    const calendarProperties = properties.slice(0, eventStart);
    const event = properties.slice(eventStart + 1, eventEnd);
    const first = (name: string) => event.find((property) => property.name === name);
    const uid = decodeText(first("UID")?.value ?? "");
    const startProperty = first("DTSTART");
    if (!uid || !startProperty) return fail(err.badInput("Calendar event is missing UID or start time"));
    const start = parseCalendarDate(startProperty, source);
    const endProperty = first("DTEND");
    const durationEnd = new Date(new Date(start.iso).getTime() + (start.allDay ? 86_400_000 : 3_600_000)).toISOString();
    const end = endProperty ? parseCalendarDate(endProperty, source) : { iso: durationEnd, allDay: start.allDay };
    const organizerProperty = first("ORGANIZER");
    const attendees = event
      .filter((property) => property.name === "ATTENDEE")
      .map((property) => {
        const address = addressFromProperty(property);
        return address
          ? {
              ...address,
              participationStatus: partStat(property.params.PARTSTAT),
              role: attendeeRole(property.params.ROLE),
              responseRequested: property.params.RSVP?.toUpperCase() === "TRUE",
            }
          : null;
      })
      .filter((value): value is CalendarAttendee => Boolean(value));
    const recurrenceRule = decodeText(first("RRULE")?.value ?? "").slice(0, 4096);
    // The rule counts its days from the date as the file writes it.
    const [, year, month, day] = /^(\d{4})(\d{2})(\d{2})/u.exec(startProperty.value.trim())!;
    const startDay = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))).getUTCDay();
    const rawUrl = decodeText(first("URL")?.value ?? "");
    const method = methodValue(calendarProperties.find((property) => property.name === "METHOD")?.value);
    if (method === "unknown") return fail(err.badInput("Calendar METHOD is missing or unsupported"));
    const parsed = CalendarInvitationSchema.safeParse({
      method,
      uid,
      sequence: Math.max(0, Number.parseInt(first("SEQUENCE")?.value ?? "0", 10) || 0),
      status:
        first("STATUS")?.value.toUpperCase() === "CANCELLED"
          ? "cancelled"
          : first("STATUS")?.value.toUpperCase() === "TENTATIVE"
            ? "tentative"
            : first("STATUS")?.value.toUpperCase() === "CONFIRMED"
              ? "confirmed"
              : "unknown",
      title: decodeText(first("SUMMARY")?.value ?? "Untitled event").slice(0, 200),
      description: decodeText(first("DESCRIPTION")?.value ?? "").slice(0, 5000) || null,
      location: decodeText(first("LOCATION")?.value ?? "").slice(0, 500) || null,
      url: rawUrl && URL.canParse(rawUrl) ? rawUrl : null,
      startsAt: start.iso,
      endsAt: end.iso,
      allDay: start.allDay,
      recurrenceRule: recurrenceRule ? withoutWeekStart(recurrenceRule, startDay) : null,
      organizer: organizerProperty ? addressFromProperty(organizerProperty) : null,
      attendees,
    });
    if (!parsed.success) return fail(err.badInput(parsed.error.issues[0]?.message ?? "Invalid calendar event"));
    if (new Date(parsed.data.endsAt).getTime() <= new Date(parsed.data.startsAt).getTime()) {
      return fail(err.badInput("Calendar event must end after it starts"));
    }
    return ok(parsed.data);
  } catch (error) {
    return fail(err.badInput(error instanceof Error ? error.message : "Invalid calendar attachment"));
  }
};

const publicEventRef = async (itemId: string, db: SqlExecutor = sql): Promise<{ spaceId: string; itemId: string } | null> => {
  const [row] = await db<{ space_id: string; item_id: string }[]>`
    SELECT space.short_id AS space_id, item.short_id AS item_id
    FROM spaces.items item
    JOIN spaces.spaces space ON space.id = item.space_id
    WHERE item.id = ${itemId}::uuid
  `;
  return row ? { spaceId: row.space_id, itemId: row.item_id } : null;
};
const calendarSourceLockKey = (mailboxId: string, uid: string) => `spaces:calendar-invitation:${mailboxId}:${uid}`;
const calendarItemLockKey = (itemId: string) => `spaces:calendar-invitation-item:${itemId}`;

const findExisting = async (mailboxId: string, uid: string, db: SqlExecutor = sql, lock = false) => {
  const [row] = await db<
    {
      item_id: string;
      space_id: string;
      item_short_id: string;
      space_short_id: string;
      sequence: number;
      method: CalendarInvitation["method"];
      message_id: string | null;
      last_response: CalendarInvitationResponseState | string | null;
    }[]
  >`
    SELECT source.item_id, item.space_id, item.short_id AS item_short_id, space.short_id AS space_short_id,
           source.sequence, source.method, source.message_id, source.last_response
    FROM spaces.calendar_invitation_sources source
    JOIN spaces.items item ON item.id = source.item_id
    JOIN spaces.spaces space ON space.id = item.space_id
    WHERE source.mailbox_id = ${mailboxId} AND source.calendar_uid = ${uid}
    ${lock ? sql`FOR UPDATE OF source` : sql``}
  `;
  if (!row) return null;
  const response = row.last_response
    ? typeof row.last_response === "string"
      ? (JSON.parse(row.last_response) as CalendarInvitationResponseState)
      : row.last_response
    : null;
  return {
    itemId: row.item_id,
    spaceId: row.space_id,
    sequence: row.sequence,
    method: row.method,
    messageId: row.message_id,
    href: buildSpaceItemHref(row.space_short_id, row.item_short_id),
    response,
  };
};

/**
 * The calendar ID the guests of an event know: the one Spaces sent for this item, else the event's own. Both ways of
 * sending store the ID in the record and note a delivery, which answers and copies added from Mail do not change. That ID
 * differs from the event's own when a changed first date went into the item of its series. Without a delivery the record
 * holds the organizer's ID, which can look the same and is never taken for ours.
 */
const invitationUid = async (db: SqlExecutor, itemId: string, publicId: string): Promise<string> => {
  const [source] = await db<{ calendar_uid: string }[]>`
    SELECT source.calendar_uid FROM spaces.calendar_invitation_sources AS source
    WHERE source.item_id = ${itemId}::uuid
      AND EXISTS (SELECT 1 FROM spaces.calendar_invitation_deliveries AS delivery WHERE delivery.item_id = source.item_id)
  `;
  return source?.calendar_uid ?? buildSpaceCalendarUid(publicId);
};

// Deletion cascades from the parent item into sources and deliveries. Take their locks in the same order.
const lockCalendarItem = async (tx: SqlExecutor, itemId: string) => {
  const [item] = await tx<{ space_id: string; starts_at: Date | null; ends_at: Date | null }[]>`
    SELECT space_id, starts_at, ends_at FROM spaces.items WHERE id = ${itemId}::uuid FOR SHARE
  `;
  return item;
};

const lockCalendarSourceForItem = async (db: SqlExecutor, itemId: string, target?: { mailboxId: string; calendarUid: string }) => {
  const [observed] = await db<{ mailbox_id: string; calendar_uid: string }[]>`
    SELECT mailbox_id, calendar_uid
    FROM spaces.calendar_invitation_sources
    WHERE item_id = ${itemId}::uuid
  `;
  const sourceLockKeys = new Set<string>();
  if (observed) sourceLockKeys.add(calendarSourceLockKey(observed.mailbox_id, observed.calendar_uid));
  if (target) sourceLockKeys.add(calendarSourceLockKey(target.mailboxId, target.calendarUid));
  for (const lockKey of [...sourceLockKeys].sort()) {
    await db`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
  }
  await db`SELECT pg_advisory_xact_lock(hashtextextended(${calendarItemLockKey(itemId)}, 0))`;
  const item = await lockCalendarItem(db, itemId);
  if (!item) return null;
  const [current] = await db<{ mailbox_id: string; calendar_uid: string }[]>`
    SELECT mailbox_id, calendar_uid
    FROM spaces.calendar_invitation_sources
    WHERE item_id = ${itemId}::uuid
    FOR UPDATE
  `;
  const unchanged = observed
    ? current?.mailbox_id === observed.mailbox_id && current.calendar_uid === observed.calendar_uid
    : current === undefined;
  if (!unchanged) return null;
  if (!target) return item;
  const [targetSource] = await db<{ item_id: string }[]>`
    SELECT item_id
    FROM spaces.calendar_invitation_sources
    WHERE mailbox_id = ${target.mailboxId} AND calendar_uid = ${target.calendarUid}
    FOR UPDATE
  `;
  return !targetSource || targetSource.item_id === itemId ? item : null;
};

export const previewCalendarInvitation = async (
  input: CalendarInvitationPreviewInput,
): Promise<Result<InternalCalendarInvitationPreview>> => {
  const parsed = parseCalendarInvitation(input.calendar);
  if (!parsed.ok) return parsed;
  const existing = await findExisting(input.mailboxId, parsed.data.uid);
  if (!existing) return ok({ invitation: parsed.data, existing: null, response: null });
  const { response, messageId: _messageId, ...existingProjection } = existing;
  return ok({ invitation: parsed.data, existing: existingProjection, response });
};

export const getCalendarResponseCommitContext = async (params: {
  input: CalendarInvitationResponseCommitInput;
  requestAccess: SpaceRequest;
}): Promise<Result<{ itemId: string; spaceId: string; title: string }>> => {
  const [source] = await sql<{ item_id: string; space_id: string }[]>`
    SELECT source.item_id, item.space_id
    FROM spaces.calendar_invitation_sources source
    JOIN spaces.items item ON item.id = source.item_id
    WHERE source.mailbox_id = ${params.input.mailboxId}
      AND source.message_id = ${params.input.messageId}
  `;
  if (!source) return fail(err.badInput("Add this invitation to Spaces before responding"));
  const access = await params.requestAccess.permissions.require(spaceRule, source.space_id, "write");
  if (!access.ok) return fail(err.badInput("Add this invitation to Spaces before responding"));
  const item = await items.get({ id: source.item_id });
  return item && item.spaceId === authorizedId(access.data, spaceRule, "write")
    ? ok({ itemId: item.id, spaceId: item.spaceId, title: item.title })
    : fail(err.notFound("Event"));
};

// A Mail lookup or a wait for a worker may separate the entry check from this write.
const writableInTransaction = async (tx: SqlExecutor, request: SpaceRequest, lockedSpaceId: string, expectedSpaceId: string) => {
  if (lockedSpaceId !== expectedSpaceId) return false;
  const grant = await createPermissionContext(request.authority, { db: tx }).require(spaceRule, lockedSpaceId, "write");
  return grant.ok && authorizedId(grant.data, spaceRule, "write") === expectedSpaceId;
};

export const commitCalendarResponse = async (params: {
  input: CalendarInvitationResponseCommitInput;
  requestAccess: SpaceRequest;
}): Promise<Result<CalendarInvitationResponseState>> => {
  const source = await getCalendarResponseCommitContext(params);
  if (!source.ok) return source;
  const state: CalendarInvitationResponseState = {
    participationStatus: params.input.participationStatus,
    state: "drafted",
    draftId: params.input.draftId,
    updatedAt: new Date().toISOString(),
  };
  return sql.begin(async (tx) => {
    const locked = await lockCalendarSourceForItem(tx, source.data.itemId);
    if (!locked) {
      return fail(err.conflict("Calendar invitation linkage changed concurrently"));
    }
    const [current] = await tx<{ item_id: string }[]>`
      SELECT item_id
      FROM spaces.calendar_invitation_sources
      WHERE item_id = ${source.data.itemId}::uuid
        AND mailbox_id = ${params.input.mailboxId}
        AND message_id = ${params.input.messageId}
      FOR UPDATE
    `;
    if (!current) return fail(err.badInput("Add this invitation to Spaces before responding"));
    if (!(await writableInTransaction(tx, params.requestAccess, locked.space_id, source.data.spaceId)))
      return fail(err.badInput("Add this invitation to Spaces before responding"));
    await tx`
      UPDATE spaces.calendar_invitation_sources
      SET last_response = ${state}::jsonb, updated_at = now()
      WHERE item_id = ${current.item_id}::uuid
    `;
    return ok(state);
  });
};

export const decideCalendarImport = (params: {
  existing: { sequence: number; method: CalendarInvitation["method"] } | null;
  invitation: Pick<CalendarInvitation, "sequence" | "method" | "status">;
}): "create" | "apply" | "unchanged" | "reject_cancellation" => {
  const cancelled = params.invitation.method === "cancel" || params.invitation.status === "cancelled";
  if (!params.existing) return cancelled ? "reject_cancellation" : "create";
  if (params.existing.sequence > params.invitation.sequence) return "unchanged";
  if (params.existing.sequence === params.invitation.sequence && params.existing.method === params.invitation.method) return "unchanged";
  return "apply";
};

const importParsedCalendarInvitation = async (params: {
  input: InternalCalendarInvitationImportInput;
  invitation: CalendarInvitation;
  user: User;
  requestAccess: SpaceRequest;
}): Promise<Result<InternalCalendarInvitationImportResult>> => {
  const { invitation } = params;
  const requestedId = params.input.spaceId;
  let result: Result<InternalCalendarInvitationImportResult>;
  // Before the transaction: on a cold cache the setting would take a second connection.
  const timeZone = await installationTimeZone();
  try {
    result = await withShortId("item", (shortId) =>
      sql.begin(async (tx): Promise<Result<InternalCalendarInvitationImportResult>> => {
        await tx`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${calendarSourceLockKey(params.input.mailboxId, invitation.uid)}, 0)
      )
    `;
        let existing = await findExisting(params.input.mailboxId, invitation.uid, tx);
        if (existing) {
          await tx`SELECT pg_advisory_xact_lock(hashtextextended(${calendarItemLockKey(existing.itemId)}, 0))`;
          await tx`SELECT id FROM spaces.items WHERE id = ${existing.itemId}::uuid FOR UPDATE`;
          const current = await findExisting(params.input.mailboxId, invitation.uid, tx, true);
          if (!current || current.itemId !== existing.itemId) return fail(err.conflict("Calendar invitation linkage changed concurrently"));
          existing = current;
        }
        const access = await createPermissionContext(params.requestAccess.authority, { db: tx }).require(spaceRule, requestedId, "write");
        if (!access.ok) return fail(err.forbidden("Write access to the destination Space is required"));
        const spaceId = authorizedId(access.data, spaceRule, "write");

        if (existing && existing.spaceId !== spaceId) {
          return fail(err.conflict("This calendar event is already linked to another Space"));
        }
        const decision = decideCalendarImport({ existing, invitation });
        if (existing && decision === "unchanged") {
          await insertItemResourceReferences(tx, existing.itemId, [params.input.conversation]);
          await publishSpaceChange(tx, { type: "item.updated", spaceId, itemId: existing.itemId });
          return ok({ itemId: existing.itemId, spaceId, href: existing.href, outcome: "unchanged" });
        }
        const cancelled = invitation.method === "cancel" || invitation.status === "cancelled";
        if (decision === "reject_cancellation") return fail(err.badInput("A cancellation cannot create a new event"));
        const persisted = await items.persistCalendarEvent({
          db: tx,
          spaceId,
          itemId: existing?.itemId ?? null,
          createdBy: params.user.id,
          completed: cancelled,
          shortId,
          timeZone,
          data: {
            title: invitation.title,
            description: invitation.description,
            location: invitation.location,
            url: invitation.url,
            startsAt: invitation.startsAt,
            endsAt: invitation.endsAt,
            allDay: invitation.allDay,
            recurrenceRule: invitation.recurrenceRule,
          },
        });
        if (!persisted.ok) {
          return fail(
            persisted.status === 404
              ? err.notFound(persisted.error)
              : persisted.status === 500
                ? err.internal(persisted.error)
                : err.badInput(persisted.error),
          );
        }
        if (existing) {
          await tx`
        UPDATE spaces.calendar_invitation_sources
        SET message_id = ${params.input.messageId}, sequence = ${invitation.sequence}, method = ${invitation.method},
            organizer = ${invitation.organizer}::jsonb, attendees = ${invitation.attendees}::jsonb,
            last_response = NULL, updated_at = now()
        WHERE item_id = ${existing.itemId}::uuid
      `;
          await insertItemResourceReferences(tx, existing.itemId, [params.input.conversation]);
          await publishSpaceChange(tx, {
            type: cancelled ? "item.completed" : "item.updated",
            spaceId,
            itemId: existing.itemId,
          });
          return ok({
            itemId: existing.itemId,
            spaceId,
            href: existing.href,
            outcome: cancelled ? "cancelled" : "updated",
          });
        }
        await tx`
      INSERT INTO spaces.calendar_invitation_sources (
        item_id, mailbox_id, message_id, calendar_uid, sequence, method, organizer, attendees
      ) VALUES (
        ${persisted.data.id}::uuid, ${params.input.mailboxId}, ${params.input.messageId}, ${invitation.uid},
        ${invitation.sequence}, ${invitation.method}, ${invitation.organizer}::jsonb, ${invitation.attendees}::jsonb
      )
    `;
        const publicRef = await publicEventRef(persisted.data.id, tx);
        if (!publicRef) return fail(err.internal("Created calendar event has no public ID"));
        await insertItemResourceReferences(tx, persisted.data.id, [params.input.conversation]);
        await publishItemEvent(tx, "item.created", persisted.data.id, spaceId);
        await publishSpaceChange(tx, { type: "item.created", spaceId, itemId: persisted.data.id });
        return ok({
          itemId: persisted.data.id,
          spaceId,
          href: buildSpaceItemHref(publicRef.spaceId, publicRef.itemId),
          outcome: "created",
        });
      }),
    );
  } catch (error) {
    if (error instanceof ItemResourceReferenceLimitError) {
      return fail(err.conflict("Space item already has the maximum number of linked resources"));
    }
    throw error;
  }
  if (result.ok) spacesLive.wake();
  return result;
};

export const importCalendarInvitation = async (params: {
  input: InternalCalendarInvitationImportInput;
  user: User;
  requestAccess: SpaceRequest;
}): Promise<Result<InternalCalendarInvitationImportResult>> => {
  const access = await params.requestAccess.permissions.require(spaceRule, params.input.spaceId, "write");
  if (!access.ok) return fail(err.forbidden("Write access to the destination Space is required"));
  const input = { ...params.input, spaceId: authorizedId(access.data, spaceRule, "write") };
  const invitation = parseCalendarInvitation(input.calendar);
  if (!invitation.ok) return invitation;
  return importParsedCalendarInvitation({ ...params, input, invitation: invitation.data });
};

/** A person on an event, with their name when there is one. */
const addPerson = (event: ICAL.Component, name: string, person: CalendarAddress, parameters: Record<string, string> = {}) => {
  const property = event.addPropertyWithValue(name, `mailto:${person.address}`);
  for (const [parameter, value] of Object.entries(parameters)) property.setParameter(parameter, value);
  if (person.name) property.setParameter("cn", person.name);
};

export const buildCalendarResponse = (input: CalendarInvitationResponseInput): Result<CalendarInvitationResponse> => {
  const parsed = parseCalendarInvitation(input.calendar);
  if (!parsed.ok) return parsed;
  const invitation = parsed.data;
  if (!invitation.organizer) return fail(err.badInput("The invitation has no organizer address"));
  const partstat =
    input.participationStatus === "accepted" ? "ACCEPTED" : input.participationStatus === "tentative" ? "TENTATIVE" : "DECLINED";
  const label =
    input.participationStatus === "accepted" ? "Accepted" : input.participationStatus === "tentative" ? "Tentative" : "Declined";
  // The parser names every time in UTC, and an all-day date as midnight there.
  const file = calendarFile("UTC", [
    ["version", "2.0"],
    ["prodid", "-//Cloud Spaces//Calendar response//EN"],
    ["method", "REPLY"],
  ]);
  const event = file.addEvent({ ...invitation, recurrence: null });
  if (!event) return fail(err.internal("The answer has no event"));
  addText(event, "summary", invitation.title);
  addPerson(event, "attendee", input.attendee, { partstat });
  addPerson(event, "organizer", { name: null, address: invitation.organizer.address });
  return ok({
    to: invitation.organizer,
    subject: `${label}: ${invitation.title}`,
    body: `${input.attendee.name ?? input.attendee.address} responded ${label.toLowerCase()} to “${invitation.title}”.`,
    calendar: file.toString(),
  });
};

export const prepareCalendarResponse = async (params: {
  input: CalendarInvitationResponseInput;
  requestAccess: SpaceRequest;
}): Promise<Result<CalendarInvitationResponse>> => {
  const parsed = parseCalendarInvitation(params.input.calendar);
  if (!parsed.ok) return parsed;
  const existing = await findExisting(params.input.mailboxId, parsed.data.uid);
  if (!existing) return fail(err.badInput("Add this invitation to Spaces before responding"));
  const access = await params.requestAccess.permissions.require(spaceRule, existing.spaceId, "write");
  if (!access.ok) return fail(err.badInput("Add this invitation to Spaces before responding"));
  if (existing.sequence !== parsed.data.sequence || existing.messageId !== params.input.messageId) {
    return fail(err.conflict("A newer invitation is already linked in Spaces"));
  }
  return buildCalendarResponse(params.input);
};

const requireWritableEvent = async (params: { spaceId: string; itemId: string; requestAccess: SpaceRequest }) => {
  const access = await params.requestAccess.permissions.require(spaceRule, params.spaceId, "write");
  if (!access.ok) return fail(err.forbidden("Write access to this Space is required"));
  const item = await items.get({ id: params.itemId });
  if (!item || item.spaceId !== authorizedId(access.data, spaceRule, "write")) return fail(err.notFound("Event"));
  if (!item.startsAt || !item.endsAt) return fail(err.badInput("Calendar invitations require an event with a start and end time"));
  return ok(item);
};

const normalizeAttendees = (attendees: CalendarAddress[], organizerAddress: string): CalendarAddress[] => {
  const organizer = organizerAddress.trim().toLowerCase();
  const unique = new Map<string, CalendarAddress>();
  for (const attendee of attendees) {
    const address = attendee.address.trim().toLowerCase();
    if (!address || address === organizer || unique.has(address)) continue;
    unique.set(address, { name: attendee.name?.trim() || null, address });
  }
  return [...unique.values()];
};

export const buildEventInvitation = (params: {
  item: SpaceItem;
  uid: string;
  sequence: number;
  method: "request" | "cancel";
  organizer: CalendarAddress;
  attendees: CalendarAddress[];
  /** The zone whose clock the event keeps, also after a clock change. */
  timeZone: string;
}): string => {
  const { item } = params;
  const file = calendarFile(params.timeZone, [
    ["version", "2.0"],
    ["prodid", "-//Cloud Spaces//Event invitation//EN"],
    ["method", params.method.toUpperCase()],
  ]);
  const times = { uid: params.uid, sequence: params.sequence, startsAt: item.startsAt!, endsAt: item.endsAt!, allDay: item.allDay };
  const recurrence = item.recurrence
    ? { rrule: item.recurrence.rrule, dtstart: item.recurrence.dtstart ?? null, exdate: item.recurrence.exdate ?? [] }
    : null;
  // A series that ends before its first event has none; the invitation then names its start.
  const event = file.addEvent({ ...times, recurrence }) ?? file.addEvent(times)!;
  addText(event, "summary", item.title);
  addText(event, "description", item.description);
  addText(event, "location", item.location);
  if (item.url) event.addPropertyWithValue("url", item.url);
  addPerson(event, "organizer", params.organizer);
  for (const attendee of params.attendees)
    addPerson(event, "attendee", attendee, { role: "REQ-PARTICIPANT", partstat: "NEEDS-ACTION", rsvp: "TRUE" });
  event.addPropertyWithValue("status", params.method === "cancel" ? "CANCELLED" : "CONFIRMED");
  return file.toString();
};

export type PreparedEventInvitationAttachment = {
  deliveryId: string;
  itemId: string;
  mailboxId: string;
  draftId: string;
  sequence: number;
  filename: string;
  contentType: string;
  calendar: string;
};

class PreparedEventInvitationSizeError extends Error {}

// Measured as transported: JSON-encoded UTF-8 bytes are never fewer than the UTF-16 length, so this also enforces
// the schema's character max and leaves about 160 KiB of the 256 KiB result envelope for everything else.
export const preparedEventInvitationCalendarFits = (calendar: string): boolean =>
  Buffer.byteLength(JSON.stringify(calendar)) <= MAX_PREPARED_EVENT_INVITATION_CALENDAR_LENGTH;

export const prepareEventInvitationAttachment = async (params: {
  spaceId: string;
  itemId: string;
  requestAccess: SpaceRequest;
  deliveryId: string;
  mailboxId: string;
  draftId: string;
  senderIdentityId: string;
  organizer: CalendarAddress;
  attendees: CalendarAddress[];
}): Promise<Result<PreparedEventInvitationAttachment>> => {
  const item = await requireWritableEvent(params);
  if (!item.ok) return item;
  const organizer: CalendarAddress = {
    name: params.organizer.name?.trim() || null,
    address: params.organizer.address.trim().toLowerCase(),
  };
  const attendees = normalizeAttendees(params.attendees, organizer.address);
  if (attendees.length === 0) return fail(err.badInput("Add at least one To or Cc recipient other than the organizer"));
  const requestFingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        itemId: item.data.id,
        mailboxId: params.mailboxId,
        draftId: params.draftId,
        senderIdentityId: params.senderIdentityId,
        organizer,
        attendees,
      }),
    )
    .digest("hex");
  const filename = "invitation.ics";
  const contentType = "text/calendar; method=REQUEST; charset=utf-8";
  const publicRef = await publicEventRef(item.data.id);
  if (!publicRef) return fail(err.notFound("Event"));
  const uid = await invitationUid(sql, item.data.id, publicRef.itemId);
  const timeZone = await installationTimeZone();

  const preparation = sql.begin(async (tx) => {
    await tx`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${`spaces:event-invitation:${params.deliveryId}`}, 0)
      )
    `;
    const locked = await lockCalendarSourceForItem(tx, item.data.id, { mailboxId: params.mailboxId, calendarUid: uid });
    if (!locked || (await invitationUid(tx, item.data.id, publicRef.itemId)) !== uid)
      return fail(err.conflict("Calendar invitation linkage changed concurrently"));
    const [existing] = await tx<
      {
        item_id: string;
        mailbox_id: string;
        draft_id: string | null;
        request_fingerprint: string | null;
        sequence: number;
        calendar_payload: string | null;
        attachment_filename: string | null;
      }[]
    >`
      SELECT item_id, mailbox_id, draft_id, request_fingerprint, sequence, calendar_payload, attachment_filename
      FROM spaces.calendar_invitation_deliveries
      WHERE idempotency_key = ${params.deliveryId}::uuid
      FOR UPDATE
    `;
    if (!(await writableInTransaction(tx, params.requestAccess, locked.space_id, item.data.spaceId)))
      return fail(err.forbidden("Write access to this Space is required"));
    if (existing) {
      if (
        existing.item_id !== item.data.id ||
        existing.mailbox_id !== params.mailboxId ||
        existing.draft_id !== params.draftId ||
        existing.request_fingerprint !== requestFingerprint
      ) {
        return fail(capabilityIdempotencyConflict("Invitation idempotency key belongs to another request"));
      }
      if (!existing.calendar_payload || !existing.attachment_filename) {
        return fail(err.conflict("Invitation preparation is incomplete; use a new idempotency key"));
      }
      if (!preparedEventInvitationCalendarFits(existing.calendar_payload)) {
        return fail(err.conflict("Stored invitation is too large; reduce the event content or attendees and use a new idempotency key"));
      }
      return ok({
        deliveryId: params.deliveryId,
        itemId: item.data.id,
        mailboxId: params.mailboxId,
        draftId: params.draftId,
        sequence: existing.sequence,
        filename: existing.attachment_filename,
        contentType,
        calendar: existing.calendar_payload,
      });
    }

    const [insertedSource] = await tx<{ sequence: number }[]>`
      INSERT INTO spaces.calendar_invitation_sources (
        item_id, mailbox_id, message_id, calendar_uid, sequence, method, organizer, attendees
      ) VALUES (
        ${item.data.id}::uuid, ${params.mailboxId}, NULL, ${uid}, 0, 'request',
        ${organizer}::jsonb, ${attendees}::jsonb
      )
      ON CONFLICT (item_id) DO NOTHING
      RETURNING sequence
    `;
    let sequence = insertedSource?.sequence ?? 0;
    if (!insertedSource) {
      const [source] = await tx<{ sequence: number }[]>`
        SELECT sequence
        FROM spaces.calendar_invitation_sources
        WHERE item_id = ${item.data.id}::uuid
        FOR UPDATE
      `;
      if (!source) return fail(err.internal("Invitation source could not be reserved"));
      sequence = source.sequence + 1;
      await tx`
        UPDATE spaces.calendar_invitation_sources
        SET mailbox_id = ${params.mailboxId},
            calendar_uid = ${uid},
            sequence = ${sequence},
            method = 'request',
            organizer = ${organizer}::jsonb,
            attendees = ${attendees}::jsonb,
            updated_at = now()
        WHERE item_id = ${item.data.id}::uuid
      `;
    }
    const calendar = buildEventInvitation({
      item: item.data,
      uid,
      sequence,
      method: "request",
      organizer,
      attendees,
      timeZone,
    });
    // Throw inside the transaction so source/sequence changes roll back too.
    if (!preparedEventInvitationCalendarFits(calendar)) {
      throw new PreparedEventInvitationSizeError("Prepared calendar invitation is too large; reduce the event content or attendees");
    }
    await tx`
      INSERT INTO spaces.calendar_invitation_deliveries (
        idempotency_key, item_id, mailbox_id, sender_identity_id, sequence, method, state,
        draft_id, request_fingerprint, calendar_payload, attachment_filename
      ) VALUES (
        ${params.deliveryId}::uuid, ${item.data.id}::uuid, ${params.mailboxId},
        ${params.senderIdentityId}, ${sequence}, 'request', 'prepared', ${params.draftId},
        ${requestFingerprint}, ${calendar}, ${filename}
      )
    `;
    return ok({
      deliveryId: params.deliveryId,
      itemId: item.data.id,
      mailboxId: params.mailboxId,
      draftId: params.draftId,
      sequence,
      filename,
      contentType,
      calendar,
    });
  });
  return preparation.catch((error: unknown) => {
    if (error instanceof PreparedEventInvitationSizeError) return fail(err.badInput(error.message));
    throw error;
  });
};

export const getEventInvitationCommitContext = async (params: {
  deliveryId: string;
  requestAccess: SpaceRequest;
}): Promise<Result<{ deliveryId: string; itemId: string; spaceId: string; draftId: string; title: string }>> => {
  const [delivery] = await sql<{ item_id: string; draft_id: string | null }[]>`
    SELECT item_id, draft_id
    FROM spaces.calendar_invitation_deliveries
    WHERE idempotency_key = ${params.deliveryId}::uuid
  `;
  if (!delivery?.draft_id) return fail(err.notFound("Prepared invitation"));
  const item = await items.get({ id: delivery.item_id });
  if (!item) return fail(err.notFound("Event"));
  const writable = await requireWritableEvent({ spaceId: item.spaceId, itemId: item.id, requestAccess: params.requestAccess });
  if (!writable.ok) return writable.error.status === 403 ? fail(err.notFound("Event")) : writable;
  return ok({ deliveryId: params.deliveryId, itemId: item.id, spaceId: item.spaceId, draftId: delivery.draft_id, title: item.title });
};

export const commitEventInvitationAttachment = async ({
  deliveryId,
  itemId,
  spaceId,
  draftId,
  requestAccess,
}: {
  deliveryId: string;
  itemId: string;
  spaceId: string;
  draftId: string;
  requestAccess: SpaceRequest;
}) =>
  sql.begin(async (tx): Promise<Result<{ deliveryId: string; itemId: string; draftId: string; state: "drafted" }>> => {
    const locked = await lockCalendarItem(tx, itemId);
    if (!locked) return fail(err.notFound("Event"));
    const [delivery] = await tx<{ item_id: string; draft_id: string | null }[]>`
    SELECT item_id, draft_id FROM spaces.calendar_invitation_deliveries
    WHERE idempotency_key = ${deliveryId}::uuid FOR UPDATE
  `;
    if (!delivery || delivery.item_id !== itemId || delivery.draft_id !== draftId) return fail(err.notFound("Prepared invitation"));
    if (!(await writableInTransaction(tx, requestAccess, locked.space_id, spaceId))) return fail(err.notFound("Event"));
    if (!locked.starts_at || !locked.ends_at) return fail(err.badInput("Calendar invitations require an event with a start and end time"));
    const [updated] = await tx`
    UPDATE spaces.calendar_invitation_deliveries
    SET state = 'drafted', error_message = NULL, updated_at = now()
    WHERE idempotency_key = ${deliveryId}::uuid AND state IN ('prepared', 'drafted')
    RETURNING item_id
  `;
    if (!updated) return fail(err.conflict("Invitation is not ready to commit"));
    return ok({ deliveryId, itemId, draftId, state: "drafted" });
  });

export const getEventInvitationContext = async (params: {
  spaceId: string;
  itemId: string;
  requestAccess: SpaceRequest;
  request: MailIntegrationRequest;
}): Promise<Result<EventInvitationContext>> => {
  const item = await requireWritableEvent(params);
  if (!item.ok) return item;
  const mailboxes = await listInvitationMailboxes(params.request);
  if (!mailboxes.ok) return fail(err.internal(mailboxes.message));
  const current = await createPermissionContext(params.requestAccess.authority).require(spaceRule, item.data.spaceId, "write");
  if (!current.ok) return fail(err.forbidden("Write access to this Space is required"));
  const [source] = await sql<{ attendees: CalendarAddress[] | string; method: string }[]>`
    SELECT attendees, method FROM spaces.calendar_invitation_sources WHERE item_id = ${item.data.id}::uuid
      AND EXISTS (SELECT 1 FROM spaces.items WHERE id = item_id AND space_id = ${authorizedId(current.data, spaceRule, "write")}::uuid)
  `;
  const [delivery] = await sql<
    {
      sequence: number;
      method: "request" | "cancel";
      state: "preparing" | "prepared" | "drafted" | "failed";
      draft_id: string | null;
      error_message: string | null;
      updated_at: Date | string;
    }[]
  >`
    SELECT sequence, method, state, draft_id, error_message, updated_at
    FROM spaces.calendar_invitation_deliveries
    WHERE item_id = ${item.data.id}::uuid
      AND EXISTS (SELECT 1 FROM spaces.items WHERE id = item_id AND space_id = ${authorizedId(current.data, spaceRule, "write")}::uuid)
    ORDER BY updated_at DESC, created_at DESC
    LIMIT 1
  `;
  const attendees = source
    ? typeof source.attendees === "string"
      ? (JSON.parse(source.attendees) as CalendarAddress[])
      : source.attendees
    : [];
  return ok({
    mailboxes: mailboxes.data,
    attendees,
    canCancel: Boolean(source && source.method !== "cancel"),
    lastDelivery: delivery
      ? {
          sequence: delivery.sequence,
          method: delivery.method,
          state: delivery.state,
          draftId: delivery.draft_id,
          errorMessage: delivery.error_message,
          updatedAt: new Date(delivery.updated_at).toISOString(),
        }
      : null,
  });
};

export const createEventInvitationDraft = async (params: {
  spaceId: string;
  itemId: string;
  requestAccess: SpaceRequest;
  input: CreateEventInvitationDraftInput;
  request: MailIntegrationRequest;
}): Promise<Result<EventInvitationDraft>> => {
  const item = await requireWritableEvent(params);
  if (!item.ok) return item;
  const mailboxes = await listInvitationMailboxes(params.request);
  const current = await createPermissionContext(params.requestAccess.authority).require(spaceRule, item.data.spaceId, "write");
  if (!current.ok) return fail(err.forbidden("Write access to this Space is required"));
  if (!mailboxes.ok) return fail(err.internal(mailboxes.message));
  const spaceId = authorizedId(current.data, spaceRule, "write");
  const mailbox = mailboxes.data.find((candidate) => candidate.id === params.input.mailboxId);
  if (!mailbox) return fail(err.forbidden("The selected mailbox cannot send invitations"));
  const identity = mailbox.identities.find((candidate) => candidate.id === params.input.senderIdentityId);
  if (!identity) return fail(err.forbidden("The selected verified sender identity is unavailable"));
  const attendees = normalizeAttendees(params.input.attendees, identity.from.address);
  const publicRef = await publicEventRef(item.data.id);
  if (!publicRef) return fail(err.notFound("Event"));
  const uid = await invitationUid(sql, item.data.id, publicRef.itemId);
  const timeZone = await installationTimeZone();

  const prepared = await sql.begin(async (tx) => {
    const locked = await lockCalendarSourceForItem(tx, item.data.id, { mailboxId: mailbox.id, calendarUid: uid });
    if (!locked || (await invitationUid(tx, item.data.id, publicRef.itemId)) !== uid)
      return fail(err.conflict("Calendar invitation linkage changed concurrently"));
    const [delivery] = await tx<
      {
        item_id: string;
        mailbox_id: string;
        sender_identity_id: string | null;
        sequence: number;
        method: "request" | "cancel";
        state: "preparing" | "prepared" | "drafted" | "failed";
        draft_id: string | null;
      }[]
    >`
      SELECT item_id, mailbox_id, sender_identity_id, sequence, method, state, draft_id
      FROM spaces.calendar_invitation_deliveries
      WHERE idempotency_key = ${params.input.idempotencyKey}::uuid
      FOR UPDATE
    `;
    if (!(await writableInTransaction(tx, params.requestAccess, locked.space_id, spaceId)))
      return fail(err.forbidden("Write access to this Space is required"));
    if (attendees.length === 0) return fail(err.badInput("Add at least one attendee other than the organizer"));
    if (delivery) {
      if (
        delivery.item_id !== item.data.id ||
        delivery.mailbox_id !== mailbox.id ||
        (delivery.sender_identity_id !== null && delivery.sender_identity_id !== identity.id) ||
        delivery.method !== params.input.method
      ) {
        return fail(capabilityIdempotencyConflict("Invitation idempotency key belongs to another request"));
      }
      if (delivery.state === "drafted" && delivery.draft_id) {
        return ok({ sequence: delivery.sequence, draftId: delivery.draft_id, alreadyDrafted: true });
      }
      await tx`
        UPDATE spaces.calendar_invitation_deliveries
        SET state = 'preparing', error_message = NULL, updated_at = now()
        WHERE idempotency_key = ${params.input.idempotencyKey}::uuid
      `;
      return ok({ sequence: delivery.sequence, draftId: null, alreadyDrafted: false });
    }
    const [source] = await tx<{ sequence: number }[]>`
      SELECT sequence FROM spaces.calendar_invitation_sources WHERE item_id = ${item.data.id}::uuid FOR UPDATE
    `;
    if (!source && params.input.method === "cancel") {
      return fail(err.badInput("No invitation has been created for this event yet"));
    }
    const sequence = source ? source.sequence + 1 : 0;
    await tx`
      INSERT INTO spaces.calendar_invitation_sources (
        item_id, mailbox_id, message_id, calendar_uid, sequence, method, organizer, attendees
      ) VALUES (
        ${item.data.id}::uuid, ${mailbox.id}, NULL, ${uid}, ${sequence}, ${params.input.method},
        ${identity.from}::jsonb, ${attendees}::jsonb
      )
      ON CONFLICT (item_id) DO UPDATE SET
        mailbox_id = EXCLUDED.mailbox_id,
        calendar_uid = EXCLUDED.calendar_uid,
        sequence = EXCLUDED.sequence,
        method = EXCLUDED.method,
        organizer = EXCLUDED.organizer,
        attendees = EXCLUDED.attendees,
        updated_at = now()
    `;
    await tx`
      INSERT INTO spaces.calendar_invitation_deliveries (
        idempotency_key, item_id, mailbox_id, sender_identity_id, sequence, method, state
      ) VALUES (
        ${params.input.idempotencyKey}::uuid, ${item.data.id}::uuid, ${mailbox.id}, ${identity.id},
        ${sequence}, ${params.input.method}, 'preparing'
      )
    `;
    return ok({ sequence, draftId: null, alreadyDrafted: false });
  });
  if (!prepared.ok) return prepared;
  const hrefFor = (draftId: string) => `/app/mail/${mailbox.id}/compose/${draftId}`;
  if (prepared.data.alreadyDrafted && prepared.data.draftId) {
    return ok({
      mailboxId: mailbox.id,
      draftId: prepared.data.draftId,
      href: hrefFor(prepared.data.draftId),
      sequence: prepared.data.sequence,
      method: params.input.method,
    });
  }

  const calendar = buildEventInvitation({
    item: item.data,
    uid,
    sequence: prepared.data.sequence,
    method: params.input.method,
    organizer: identity.from,
    attendees,
    timeZone,
  });
  const label = params.input.method === "cancel" ? "Cancelled" : prepared.data.sequence === 0 ? "Invitation" : "Updated invitation";
  const mail = await createMailInvitationDraft(
    {
      idempotencyKey: params.input.idempotencyKey,
      mailboxId: mailbox.id,
      senderIdentityId: identity.id,
      to: attendees,
      subject: `${label}: ${item.data.title}`,
      body:
        params.input.method === "cancel"
          ? `The event “${item.data.title}” has been cancelled.`
          : `You are invited to “${item.data.title}”. Open the attached calendar invitation for the full event details.`,
      calendar,
    },
    params.request,
  );
  if (!mail.ok) {
    await sql`
      UPDATE spaces.calendar_invitation_deliveries
      SET state = 'failed', error_message = ${mail.message}, updated_at = now()
      WHERE idempotency_key = ${params.input.idempotencyKey}::uuid
    `;
    return fail(err.internal(mail.message));
  }
  await sql`
    UPDATE spaces.calendar_invitation_deliveries
    SET state = 'drafted', draft_id = ${mail.data.draftId}, updated_at = now()
    WHERE idempotency_key = ${params.input.idempotencyKey}::uuid
  `;
  return ok({
    ...mail.data,
    href: hrefFor(mail.data.draftId),
    sequence: prepared.data.sequence,
    method: params.input.method,
  });
};
