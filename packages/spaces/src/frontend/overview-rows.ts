import type { OverviewWork } from "../overview-contracts";

/** The most faces a row's stack shows before "+n" (`Avatar.Stack`'s default). */
const FACES = 3;

/**
 * One row of My work as the web page renders it, and nothing more: the page's props are what the browser parses
 * before it hydrates, so a row carries no field it does not show. What a row leaves out is its default: no time, not
 * all day, no urgency, nobody on it.
 */
export type WorkRow = {
  /** The item's short ID, for its link. */
  id: string;
  /** The Space's short ID, for the link and the Space's name and mark in `WorkPage.spaces`. */
  space: string;
  title: string;
  /** The status (column) the row names after its title. */
  status?: string;
  /** Where an event takes place. */
  place?: string;
  /** The first two tags, after the status. */
  tags?: string[];
  /** An event's start and end. */
  starts?: string;
  ends?: string;
  /** A task's due moment or day. */
  due?: string;
  /** A whole-day event or a date-only deadline. */
  allDay?: true;
  /** Only High and Urgent show. */
  urgency?: "high" | "urgent";
  /** The faces the stack shows: a name, and the picture's address where the person has one. */
  people?: { name: string; image?: string }[];
  /** How many more people are on it than the stack shows ("+n"). */
  more?: number;
  /** A task the reader may not change: its tick stays closed. */
  readOnly?: true;
  /** The claim the row saw, to send with a completion; `by` names its holder when it is someone else. */
  claim?: { id: string; by?: string };
};

/** A Space as its rows show it: its name, and its colour for its mark where it has one. */
export type WorkSpace = { name: string; color?: string };

/** A page of My work as the web page holds it: its rows, and each Space once. */
export type WorkPage = Omit<OverviewWork, "items"> & { rows: WorkRow[]; spaces: Record<string, WorkSpace> };

export const avatarOf = (person: { id: string | null; avatarHash: string | null }) =>
  person.id && person.avatarHash
    ? `/api/accounts/users/${encodeURIComponent(person.id)}/avatar?rev=${encodeURIComponent(person.avatarHash)}`
    : undefined;

/** A page of the work API as the web page holds it: the server sends it so, and each later page arrives so. */
export const toWorkPage = ({ items, ...page }: OverviewWork): WorkPage => {
  const spaces: Record<string, WorkSpace> = {};
  const rows = items.map((item): WorkRow => {
    spaces[item.spaceShortId] = item.spaceColor ? { name: item.spaceName, color: item.spaceColor } : { name: item.spaceName };
    const faces = (item.assigned ?? []).slice(0, FACES).map((person) => {
      const image = avatarOf(person);
      return image ? { name: person.name, image } : { name: person.name };
    });
    const more = Math.max(0, (item.assignedCount ?? faces.length) - faces.length);
    return {
      id: item.shortId,
      space: item.spaceShortId,
      title: item.title,
      ...(item.status ? { status: item.status } : {}),
      ...(item.place ? { place: item.place } : {}),
      ...(item.tagNames?.length ? { tags: item.tagNames } : {}),
      ...(item.startsAt ? { starts: item.startsAt } : {}),
      ...(item.endsAt ? { ends: item.endsAt } : {}),
      ...(item.deadline ? { due: item.deadline } : {}),
      ...((item.startsAt ? item.allDay : item.deadlineAllDay) ? { allDay: true as const } : {}),
      ...(item.priority === "high" || item.priority === "urgent" ? { urgency: item.priority } : {}),
      ...(faces.length ? { people: faces } : {}),
      ...(more ? { more } : {}),
      ...(!item.canWrite && !item.startsAt ? { readOnly: true as const } : {}),
      ...(item.claimed && !item.startsAt ? { claim: item.claimed } : {}),
    };
  });
  return { ...page, rows, spaces };
};
