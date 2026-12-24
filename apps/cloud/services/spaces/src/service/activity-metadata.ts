import { z } from "zod";
import { PrioritySchema, type SpaceItem } from "../contracts";

type Fields = Pick<
  SpaceItem,
  | "title"
  | "description"
  | "location"
  | "url"
  | "startsAt"
  | "endsAt"
  | "allDay"
  | "deadline"
  | "estimatedDurationMinutes"
  | "priority"
  | "recurrence"
  | "recurringEventId"
  | "recurrenceId"
>;

const change = <T extends z.ZodType>(value: T) => z.object({ from: value, to: value });
/** A status or tag as it was called then: it can be renamed or deleted later. */
const NamedSchema = z.object({ id: z.string(), name: z.string() });
const ScheduleSchema = z.object({ startsAt: z.string().nullable(), endsAt: z.string().nullable(), allDay: z.boolean() });

/**
 * What a change did, field by field: the value before and the one after. A list is sorted by ID, so the same list is the
 * same value. People stay IDs, their names are read when someone reads the history.
 */
export const ItemChangesSchema = z
  .object({
    title: change(z.string()),
    status: change(NamedSchema.nullable()),
    priority: change(PrioritySchema.nullable()),
    deadline: change(z.string().nullable()),
    schedule: change(ScheduleSchema.nullable()),
    estimate: change(z.number().nullable()),
    location: change(z.string().nullable()),
    tags: change(z.array(NamedSchema)),
    assignees: change(z.array(z.string())),
    /** The words of one checklist entry. */
    entry: change(z.string()),
  })
  .partial();
export type ItemChanges = z.infer<typeof ItemChangesSchema>;

/** Fields whose text the history does not keep: removing it from the item removes it everywhere. */
const unkept = ["description", "url", "recurrence", "recurringEventId", "recurrenceId"] as const;

const same = (before: unknown, after: unknown) => JSON.stringify(before) === JSON.stringify(after);
/** One instant has many spellings ("…:00Z", "…:00.000Z", "…+01:00"); a day stays a day. */
const instant = (value: string | null) => (value && value.length > 10 ? new Date(value).toISOString() : value);
const onlyChanged = (changes: ItemChanges): ItemChanges =>
  Object.fromEntries(Object.entries(changes).filter(([, entry]) => entry && !same(entry.from, entry.to)));
const schedule = ({ startsAt, endsAt, allDay }: Fields) =>
  startsAt || endsAt ? { startsAt: instant(startsAt), endsAt: instant(endsAt), allDay } : null;
const byId = <T extends { id: string }>(entries: readonly T[]): T[] => entries.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

export type ItemChangeMetadata = { changed: string[]; changes: ItemChanges };

/** The facts of a change for the history. `more` carries what the item's own row does not say: status, tags, people. */
export const itemChangeMetadata = (before: Fields, after: Fields, more: ItemChanges = {}): ItemChangeMetadata => ({
  changed: unkept.filter((field) => !same(before[field], after[field])),
  changes: onlyChanged({
    title: { from: before.title, to: after.title },
    priority: { from: before.priority, to: after.priority },
    deadline: { from: instant(before.deadline), to: instant(after.deadline) },
    schedule: { from: schedule(before), to: schedule(after) },
    estimate: { from: before.estimatedDurationMinutes, to: after.estimatedDurationMinutes },
    location: { from: before.location, to: after.location },
    ...more,
  }),
});

/** Saving a form without a change is no event: nothing is recorded for it. */
export const hasChanges = ({ changed, changes }: ItemChangeMetadata) => changed.length > 0 || Object.keys(changes).length > 0;

export const assigneeChange = (before: readonly { id: string }[], after: readonly { id: string }[]) => ({
  from: byId(before).map(({ id }) => id),
  to: byId(after).map(({ id }) => id),
});

export const tagChange = (before: readonly { id: string; name: string }[], after: readonly { id: string; name: string }[]) => ({
  from: byId(before),
  to: byId(after),
});

/** What a change says without its old values: the names of the item's changed fields, and the new values a line words. */
export const changeFacts = ({
  status,
  schedule,
  estimate,
  deadline,
  assignees,
  ...rest
}: ItemChanges): { changed: string[]; [fact: string]: unknown } => ({
  changed: [
    ...(status ? ["columnId"] : []),
    ...(schedule ? (["startsAt", "endsAt", "allDay"] as const).filter((field) => schedule.from?.[field] !== schedule.to?.[field]) : []),
    ...(estimate ? ["estimatedDurationMinutes"] : []),
    ...(deadline ? ["deadline"] : []),
    ...(assignees ? ["assignees"] : []),
    ...Object.keys(rest),
  ],
  ...(status?.to ? { columnId: status.to.id, columnName: status.to.name } : {}),
  ...(schedule
    ? { startsAt: schedule.to?.startsAt ?? null, endsAt: schedule.to?.endsAt ?? null, allDay: schedule.to?.allDay ?? false }
    : {}),
  ...(deadline ? { deadline: deadline.to } : {}),
  ...(assignees ? { assignees: listDifference(assignees, (id) => id) } : {}),
});

/** What a list gained and what it lost. */
export const listDifference = <T>({ from, to }: { from: readonly T[]; to: readonly T[] }, key: (entry: T) => string) => ({
  added: to.filter((entry) => !from.some((old) => key(old) === key(entry))),
  removed: from.filter((entry) => !to.some((next) => key(next) === key(entry))),
});
