/**
 * The approved mockup's world for My work (spaces-v2-mockup v6, "Usual"): Monday 30 November, 10:40, Robin Example and
 * the Planning, Ideas, Trade fair, Support and Office Spaces. Invented data (example.org), nothing personal. It feeds
 * the experiment's side-by-side with the mockup, so the built screen shows the same rows the mockup draws.
 */
import type { OverviewWork } from "../overview-contracts";
import type { SidebarSpace } from "./[id]/_components/sidebar/spaces-navigation";

export const MOCKUP_NOW = "2026-11-30T10:40:00+01:00";

type WorkItem = OverviewWork["items"][number];
type Person = NonNullable<WorkItem["assigned"]>[number];
const person = (n: number, name: string): Person => ({ id: `00000000-0000-4000-8000-00000000000${n}`, name, avatarHash: null });
const P = {
  RE: person(1, "Robin Example"),
  KE: person(2, "Kim Example"),
  SE: person(3, "Sam Example"),
  AE: person(4, "Alex Example"),
  JE: person(5, "Jo Example"),
  ME: person(6, "Mika Example"),
};
const S = {
  plan: { spaceShortId: "Space1", spaceName: "Planning", spaceColor: "#15803d" },
  ideas: { spaceShortId: "Space2", spaceName: "Ideas", spaceColor: "#7c3aed" },
  fair: { spaceShortId: "Space3", spaceName: "Trade fair 2026", spaceColor: "#c2410c" },
  office: { spaceShortId: "Space5", spaceName: "Office", spaceColor: "#a16207" },
};
type Row = {
  id: string;
  title: string;
  space: keyof typeof S;
  people: Person[];
  status?: string;
  tags?: string[];
  location?: string;
  priority?: WorkItem["priority"];
  deadline?: string;
  startsAt?: string;
  endsAt?: string;
};
const row = (r: Row): WorkItem => ({
  shortId: r.id,
  ...S[r.space],
  title: r.title,
  priority: r.priority ?? null,
  startsAt: r.startsAt ?? null,
  endsAt: r.endsAt ?? null,
  deadline: r.deadline ?? null,
  deadlineAllDay: r.deadline !== undefined && !r.deadline.includes("T"),
  canWrite: true,
  // as the row's own statement reads them (`rowFacts`): the status, the first three people by name, the place and tags
  ...(r.status ? { status: r.status } : {}),
  assigned: [...r.people].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 3),
  assignedCount: r.people.length,
  ...(r.location ? { place: r.location } : {}),
  ...(r.tags?.length ? { tagNames: r.tags } : {}),
});

export const mockupSpaces: SidebarSpace[] = [
  { id: "Space1", name: "Planning", color: "#15803d", openItemCount: 41 },
  { id: "Space2", name: "Ideas", color: "#7c3aed", openItemCount: 18 },
  { id: "Space3", name: "Trade fair 2026", color: "#c2410c", openItemCount: 64 },
  { id: "Space4", name: "Support", color: "#0891b2", openItemCount: 9 },
  { id: "Space5", name: "Office", color: "#a16207", openItemCount: 6 },
];

const events = [
  row({
    id: "Ev0001",
    title: "Weekly planning",
    space: "plan",
    startsAt: "2026-11-30T09:30:00+01:00",
    endsAt: "2026-11-30T10:00:00+01:00",
    location: "Room 2",
    people: [P.RE, P.KE, P.SE, P.AE, P.JE, P.ME],
  }),
  row({
    id: "Ev0002",
    title: "Call with the venue",
    space: "fair",
    startsAt: "2026-11-30T14:00:00+01:00",
    endsAt: "2026-11-30T14:30:00+01:00",
    location: "meet.example.org",
    people: [P.RE, P.KE],
  }),
  // the reader's event later this week, as For me on the web lists it (mockup: "Wed 2 · Ideas jam · 10:00–11:30 · Studio")
  row({
    id: "Ev0003",
    title: "Ideas jam",
    space: "ideas",
    startsAt: "2026-12-02T10:00:00+01:00",
    endsAt: "2026-12-02T11:30:00+01:00",
    location: "Studio",
    people: [P.RE, P.KE, P.SE, P.AE, P.JE],
  }),
];

/** "For me": the reader's work, open tasks and events (`kinds: "work"`, as the server sends it to the web). */
export const mockupWork: OverviewWork = {
  view: "mine",
  counts: { mine: 12, today: 7, upcoming: 23 },
  items: [
    row({
      id: "It0001",
      title: "Confirm the hall booking for the spring meetup",
      space: "plan",
      status: "In progress",
      tags: ["venue"],
      deadline: "2026-11-26",
      people: [P.KE, P.RE],
      priority: "urgent",
    }),
    row({
      id: "It0002",
      title: "Send the signed contract to the caterer",
      space: "fair",
      status: "Waiting",
      deadline: "2026-11-27",
      people: [P.RE],
      priority: "high",
    }),
    row({
      id: "It0003",
      title: "Reply to the stand builder about power outlets",
      space: "fair",
      deadline: "2026-11-30T10:00:00+01:00",
      people: [P.RE],
    }),
    row({
      id: "It0004",
      title: "Draft the agenda for the partner day",
      space: "plan",
      status: "In progress",
      deadline: "2026-11-30T12:00:00+01:00",
      people: [P.RE, P.SE],
      priority: "high",
    }),
    row({
      id: "It0005",
      title: "Order name badges for 120 guests",
      space: "fair",
      status: "Planned",
      deadline: "2026-11-30T17:00:00+01:00",
      people: [P.RE, P.JE],
    }),
    row({
      id: "It0006",
      title: "Book rooms for the offsite",
      space: "plan",
      status: "Planned",
      tags: ["offsite"],
      deadline: "2026-12-01",
      people: [P.RE, P.AE],
    }),
    row({
      id: "It0007",
      title: "Collect feedback from the last retro",
      space: "plan",
      status: "Review",
      tags: ["retro"],
      deadline: "2026-12-03",
      people: [P.RE, P.SE],
    }),
    row({
      id: "It0008",
      title: "Print the booth floor plan",
      space: "fair",
      status: "Backlog",
      deadline: "2026-12-04",
      people: [P.RE],
      priority: "urgent",
    }),
    row({ id: "It0009", title: "Prepare the yearly report", space: "office", status: "Backlog", deadline: "2026-12-14", people: [P.RE] }),
    ...events,
  ],
  nextOffset: null,
  day: { at: "2026-11-30T09:40:00.000Z", overdue: 2 },
};

type Actor = { kind: "user"; id: string; displayName: string; avatarHash: null };
const actor = (p: Person): Actor => ({ kind: "user", id: p.id, displayName: p.name, avatarHash: null });
const act = (id: string, action: string, at: string, who: Person, space: keyof typeof S, title: string, metadata = {}) => ({
  id,
  space: { id: S[space].spaceShortId, name: S[space].spaceName, color: S[space].spaceColor },
  item: { id: `It${id.slice(-4)}`, title },
  actor: actor(who),
  action,
  metadata,
  occurrenceCount: 1,
  createdAt: at,
  lastOccurredAt: at,
});
const LE = person(7, "Lee Example");

export const mockupActivity = [
  act("Ac1001", "item.moved", "2026-11-30T09:32:00.000Z", P.KE, "fair", "Booth layout v3"),
  act("Ac1002", "comment.created", "2026-11-30T09:15:00.000Z", P.SE, "plan", "Draft the agenda for the partner day"),
  act("Ac1003", "task.completed", "2026-11-30T08:40:00.000Z", P.AE, "plan", "Send the hotel list"),
  act("Ac1004", "item.assignees.updated", "2026-11-30T07:40:00.000Z", P.JE, "fair", "Order name badges for 120 guests"),
  act("Ac1005", "event.created", "2026-11-29T15:20:00.000Z", LE, "ideas", "Ideas jam"),
  act("Ac1006", "task.taken_over", "2026-11-29T10:05:00.000Z", P.KE, "plan", "Confirm the hall booking", { fromName: "Sam" }),
];
