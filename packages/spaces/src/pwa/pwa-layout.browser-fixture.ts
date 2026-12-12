import type { PwaGroup, PwaRow, PwaSpace } from "./space";
import type { PwaTask } from "./task";

/** Invented demo data for the Cloud app part's layout test: a Space with 33 open tasks in its inbox, two in progress, seven done. */
export const row = (index: number, statusId = "Col001"): PwaRow => ({
  shortId: `Item${String(index).padStart(3, "0")}`,
  title: `Task ${index}`,
  statusId,
  completed: false,
  startsAt: null,
  endsAt: null,
  deadline: index % 3 ? null : "2026-10-15",
  deadlineAllDay: true,
  overdue: false,
  blocked: false,
  checklist: null,
  tags: [],
  people: [],
});

export const inbox = (pages: number): PwaGroup => ({
  statusId: "Col001",
  total: 33,
  pages,
  totalPages: 2,
  rows: Array.from({ length: Math.min(33, pages * 30) }, (_, index) => row(index + 1)),
});

export const summerFair = (): PwaSpace => ({
  shortId: "Space1",
  name: "Summer fair",
  color: "#16a34a",
  canWrite: true,
  statuses: [
    { id: "Col001", name: "Inbox", color: "#94a3b8", done: false },
    { id: "Col002", name: "In progress", color: "#2563eb", done: false },
    { id: "Col003", name: "Done", color: "#16a34a", done: true },
  ],
  tags: [],
  templates: [],
  filter: { mine: false, tagIds: [], search: "" },
  groups: [
    inbox(1),
    { statusId: "Col002", total: 2, pages: 1, totalPages: 1, rows: [row(40, "Col002"), row(41, "Col002")] },
    { statusId: "Col003", total: 7, pages: 0, totalPages: 1, rows: [] },
  ],
});

/** One task of the Space as its own address answers it. */
export const task = (index: number): PwaTask => ({
  ...row(index),
  spaceShortId: "Space1",
  spaceName: "Summer fair",
  spaceColor: "#16a34a",
  event: false,
  allDay: false,
  location: null,
  description: `About task ${index}: what to order, from whom, and by when.`,
  checklist: [
    { id: "Check01", label: "Ask two suppliers", completed: true },
    { id: "Check02", label: "Compare the offers", completed: false },
  ],
  canWrite: true,
  statuses: summerFair().statuses,
  claim: null,
});
