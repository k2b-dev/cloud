import type { CalendarItem, SpaceItem, SpaceItemAssignee, SpaceTag } from "@/contracts";
import type { SpacesWorkspaceState } from "./workspace-types";

type OkWorkspaceState = Extract<SpacesWorkspaceState, { kind: "ok" }>;
type Space = OkWorkspaceState["space"];
/** An entry as the first HTML carries it: the fields that differ from their default, tags and people by ID. */
type PackedEntry = Record<string, unknown>;
type PackedList<T> = Omit<T, "items"> & { items: PackedEntry[] };

/** The value a field of a Space's own entry holds unless it says otherwise. */
const itemDefaults = (space: Space): PackedEntry => ({
  spaceId: space.id,
  description: null,
  location: null,
  url: null,
  startsAt: null,
  endsAt: null,
  allDay: false,
  deadline: null,
  deadlineAllDay: false,
  estimatedDurationMinutes: null,
  activeBlockerCount: 0,
  priority: null,
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
  completedAt: null,
  createdBy: null,
  createdByWorkload: false,
  reactions: [],
  claim: null,
  tags: [],
  assignees: [],
});

/** In a Space's own calendar every entry is of that Space, so its name and colour come once, with the Space. */
const calendarDefaults = (space: Space): PackedEntry => ({
  spaceId: space.id,
  spaceName: space.name,
  spaceColor: space.color,
  descriptionPreview: null,
  location: null,
  url: null,
  startsAt: null,
  endsAt: null,
  allDay: false,
  deadline: null,
  deadlineAllDay: false,
  priority: null,
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
  activeBlockerCount: 0,
  tags: [],
  assignees: [],
});

/**
 * The Space page's state as its first HTML carries it into the island (#4690, #4487). The full state repeats per entry
 * what a Space has once: every tag and assignee as a whole object, the Space's name and colour, and a dozen fields at
 * their default. Here each tag and person comes once, entries name them by ID and leave defaults out. The island
 * restores the same state before it renders, on the server and in the browser, so both draw from identical objects.
 */
export type PackedWorkspaceState = Omit<OkWorkspaceState, "itemsResult" | "kanbanBuckets" | "calendarItems" | "calendarTray"> & {
  itemsResult: PackedList<OkWorkspaceState["itemsResult"]>;
  kanbanBuckets: PackedList<OkWorkspaceState["kanbanBuckets"][number]>[];
  calendarItems: PackedEntry[];
  calendarTray: {
    overdue: PackedList<{ items: SpaceItem[]; total: number }>;
    undated: PackedList<{ items: SpaceItem[]; total: number }>;
  } | null;
  /** Every tag and person the entries name, once; a tag the Space lists is the Space's own object. */
  tags: SpaceTag[];
  people: SpaceItemAssignee[];
};

const isDefault = (value: unknown, fallback: unknown) =>
  value === fallback || (Array.isArray(value) && Array.isArray(fallback) && value.length === 0 && fallback.length === 0);

/**
 * The entry without the fields at their default. A field with a default that the entry does not have at all stays as
 * `undefined`, which Seroval keeps, so the restored entry lacks it again.
 */
const pack = (entry: object, defaults: PackedEntry): PackedEntry => {
  const packed: PackedEntry = {};
  for (const [key, value] of Object.entries(entry)) if (!(key in defaults) || !isDefault(value, defaults[key])) packed[key] = value;
  for (const key of Object.keys(defaults)) if (!(key in entry)) packed[key] = undefined;
  return packed;
};

const unpack = (packed: PackedEntry, defaults: PackedEntry): PackedEntry => {
  const entry: PackedEntry = { ...defaults, ...packed };
  for (const [key, value] of Object.entries(packed)) if (value === undefined) delete entry[key];
  return entry;
};

const sameTag = (left: SpaceTag, right: SpaceTag) =>
  left.id === right.id && left.spaceId === right.spaceId && left.name === right.name && left.color === right.color;

export const packWorkspaceState = (state: OkWorkspaceState): PackedWorkspaceState => {
  const spaceTags = new Map(state.space.tags.map((tag) => [tag.id, tag]));
  const tags = new Map<string, SpaceTag>();
  const people = new Map<string, SpaceItemAssignee>();
  /** Names an entry's tags and people by ID and keeps each once; a tag the Space lists travels as its reference. */
  const named = <T extends { tags?: SpaceTag[]; assignees?: SpaceItemAssignee[] }>(entry: T) => ({
    ...entry,
    ...(entry.tags && {
      tags: entry.tags.map((tag) => {
        if (!tags.has(tag.id)) {
          const own = spaceTags.get(tag.id);
          tags.set(tag.id, own && sameTag(own, tag) ? own : tag);
        }
        return tag.id;
      }),
    }),
    ...(entry.assignees && {
      assignees: entry.assignees.map((person) => {
        if (!people.has(person.id)) people.set(person.id, person);
        return person.id;
      }),
    }),
  });
  const itemFallbacks = itemDefaults(state.space);
  const calendarFallbacks = calendarDefaults(state.space);
  const packList = <T extends { items: SpaceItem[] }>(list: T): PackedList<T> => ({
    ...list,
    items: list.items.map((item) => pack(named(item), itemFallbacks)),
  });
  const tray = state.calendarTray;
  return {
    ...state,
    itemsResult: packList(state.itemsResult),
    kanbanBuckets: state.kanbanBuckets.map(packList),
    calendarItems: state.calendarItems.map((item) => pack(named(item), calendarFallbacks)),
    calendarTray: tray ? { overdue: packList(tray.overdue), undated: packList(tray.undated) } : null,
    tags: [...tags.values()],
    people: [...people.values()],
  };
};

/** The state `packWorkspaceState` was given, with a fresh tag and person object per entry, as the server read them. */
export const restoreWorkspaceState = (packed: PackedWorkspaceState): OkWorkspaceState => {
  const { tags: tagList, people: personList, ...state } = packed;
  const tags = new Map(tagList.map((tag) => [tag.id, tag]));
  const people = new Map(personList.map((person) => [person.id, person]));
  const lookup = <T>(known: Map<string, T>, ids: unknown) => {
    if (!Array.isArray(ids)) throw new Error("The Space page names tags or people without a list");
    return ids.map((id) => {
      const found = typeof id === "string" ? known.get(id) : undefined;
      if (!found) throw new Error(`The Space page names an unknown tag or person ${String(id)}`);
      return { ...found };
    });
  };
  // Each entry gets its defaults fresh: a shared empty list would be one array that a store's reconcile fills for all.
  const restore = (packedEntry: PackedEntry, defaults: (space: Space) => PackedEntry) => {
    const entry = unpack(packedEntry, defaults(state.space));
    if (entry.tags) entry.tags = lookup(tags, entry.tags);
    if (entry.assignees) entry.assignees = lookup(people, entry.assignees);
    return entry;
  };
  // The entries are exactly what packWorkspaceState took apart: the round trip is pinned for every fixture state and view.
  const restoreList = <T extends { items: PackedEntry[] }>(list: T) => ({
    ...list,
    items: list.items.map((item) => restore(item, itemDefaults) as SpaceItem),
  });
  const tray = state.calendarTray;
  return {
    ...state,
    itemsResult: restoreList(state.itemsResult),
    kanbanBuckets: state.kanbanBuckets.map(restoreList),
    calendarItems: state.calendarItems.map((item) => restore(item, calendarDefaults) as CalendarItem),
    calendarTray: tray ? { overdue: restoreList(tray.overdue), undated: restoreList(tray.undated) } : null,
  };
};
