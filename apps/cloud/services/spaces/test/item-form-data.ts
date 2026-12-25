import type { SpaceAssignableUser, SpaceColumn, SpaceItem, SpaceItemTemplate, SpaceTag } from "../src/contracts";
import type { ItemFormProps } from "../src/frontend/[id]/_components/shared/item-form/types";

// An invented Space for the item dialogs in a real browser: a website relaunch with a hundred people. No person,
// company or address here is real. Shared by the harness and the test that answers its requests.

/** Wednesday, 6 January 2027, 09:20 in Berlin. */
export const FORM_NOW = "2027-01-06T08:20:00.000Z";
export const TIME_ZONE = "Europe/Berlin";
export const SPACE = { id: "Space1", name: "Website-Relaunch", color: "#2563eb" };

const column = (id: string, name: string, color: string, isDone = false): SpaceColumn => ({
  id,
  spaceId: SPACE.id,
  name,
  color,
  rank: id,
  isDone,
});
export const columns = [
  column("Col001", "Offen", "#6b7280"),
  column("Col002", "In Arbeit", "#2563eb"),
  column("Col003", "Prüfung", "#ca8a04"),
  column("Col004", "Erledigt", "#16a34a", true),
];

export const tags: SpaceTag[] = [
  ["Inhalt", "#0891b2"],
  ["Technik", "#ea580c"],
  ["Design", "#9333ea"],
  ["Recht", "#e11d48"],
  ["Struktur", "#65a30d"],
  ["Bilder", "#2563eb"],
  ["Barrierefreiheit", "#0d9488"],
  ["Startseite", "#db2777"],
  ["Vor dem Start", "#ca8a04"],
  ["Mit der Agentur abstimmen", "#475569"],
  ["Newsletter", "#4f46e5"],
  ["Suche", "#059669"],
].map(([name, color], index) => ({ id: `Tag${String(index).padStart(3, "0")}`, spaceId: SPACE.id, name: name!, color: color! }));

const first = ["Mara", "Jonas", "Aylin", "Felix", "Ines", "Tom", "Greta", "Luca", "Nora", "Emil"];
const last = ["Seidel", "Kramer", "Reuter", "Thoma", "Moll", "Brandt", "Yildiz", "Hartwig", "Sommer", "Pfeiffer"];
/** Every first name with every surname. */
export const people: SpaceAssignableUser[] = last.flatMap((surname, row) =>
  first.map((_, index) => {
    const name = first[(index + row) % first.length]!;
    return {
      id: `00000000-0000-4000-8000-0000000000${row}${index}`,
      kind: "user",
      displayName: `${name} ${surname}`,
      avatarHash: null,
      uid: `${name.toLowerCase()}.${surname.toLowerCase()}`,
    };
  }),
);
/** The people whose names start with every word, as the Space's own search finds them. */
export const findPeople = (search: string) => {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (name: string, word: string) => name.split(" ").some((part) => part.startsWith(word));
  return people.filter((person) => words.every((word) => fits(person.displayName.toLowerCase(), word)));
};
const tagged = (...indexes: number[]) => indexes.map((index) => tags[index]!);
const assigned = (...indexes: number[]) => indexes.map((index) => people[index]!);

const item = (fields: Partial<SpaceItem>): SpaceItem => ({
  id: "Item01",
  spaceId: SPACE.id,
  columnId: "Col001",
  title: "",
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
  rank: "1024",
  completedAt: null,
  createdBy: people[0]!.id,
  createdAt: "2027-01-04T08:00:00.000Z",
  updatedAt: "2027-01-04T08:00:00.000Z",
  assignees: [],
  tags: [],
  ...fields,
});

const task = item({
  columnId: "Col002",
  title: "Startseite: Texte gegenlesen",
  description:
    "Vor allem die drei Absätze unter dem Titelbild. Bitte auf **kurze Sätze** achten.\n\n- Anrede einheitlich\n- Verweis auf die Hallenführung prüfen",
  deadline: "2027-01-08T11:00:00.000Z",
  estimatedDurationMinutes: 60,
  priority: "high",
  tags: tagged(0, 7),
  assignees: assigned(0, 20),
});
const start = "2027-01-14T09:00:00.000Z";
const event = item({
  title: "Abstimmung mit der Agentur",
  description: "Entwürfe für Startseite und Kontakt durchgehen. Offene Fragen vorher in die Aufgabe schreiben.",
  startsAt: start,
  endsAt: "2027-01-14T10:30:00.000Z",
  // The second event is cancelled.
  recurrence: {
    rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=TH;UNTIL=20270325T225959Z",
    dtstart: start,
    exdate: ["2027-01-28T09:00:00.000Z"],
  },
  location: "Besprechungsraum 2",
  url: "https://meet.example.com/agentur",
  tags: tagged(9),
  assignees: assigned(0, 10, 42),
});
const many = {
  tags: tags.slice(0, 10),
  assignees: assigned(0, 11, 22, 33, 44, 55, 66, 77, 88, 99, 5, 16, 27, 38),
};

const template = (fields: Partial<SpaceItemTemplate>): SpaceItemTemplate => ({
  id: "Tpl001",
  spaceId: SPACE.id,
  kind: "task",
  name: "Seite prüfen",
  icon: null,
  title: "Seite prüfen am {{weekday}}",
  description: "Texte, Bilder und Links der Seite ansehen.",
  priority: "medium",
  tags: tagged(0),
  assignees: assigned(10),
  assignCreator: true,
  checklist: ["Texte lesen", "Links öffnen", "Auf dem Telefon ansehen"],
  estimatedDurationMinutes: 30,
  location: null,
  url: null,
  allDay: false,
  durationMinutes: null,
  timeOfDay: null,
  dateRule: { type: "weekdays", weekdays: ["WE", "TH"] },
  createdAt: "2027-01-04T08:00:00.000Z",
  updatedAt: "2027-01-04T08:00:00.000Z",
  ...fields,
});
export const templates = [
  template({}),
  template({ id: "Tpl002", name: "Rückfrage", title: "Rückfrage klären", description: null, checklist: [], dateRule: { type: "none" } }),
];

type Scene = Pick<ItemFormProps, "item" | "defaults" | "quickCreate" | "templates">;
const slot = { type: "event" as const, startsAt: start, endsAt: "2027-01-14T10:00:00.000Z" };
/** The states the dialogs are opened in, as a person meets them. */
export const scenes: Record<string, Scene> = {
  "edit-task": { item: task },
  "edit-task-empty": { item: item({ title: task.title }) },
  "edit-task-many": {
    item: {
      ...task,
      ...many,
      priority: "urgent",
      title:
        "Startseite, Kontaktseite und Hallenführung: alle Texte gegenlesen und mit der Agentur abstimmen, bevor die Übersetzung beginnt",
    },
  },
  "new-task": {},
  "new-task-short": { quickCreate: true, templates, defaults: { type: "task", columnId: "Col002" } },
  "new-task-source": {
    quickCreate: true,
    templates,
    defaults: { type: "task", references: [{ ref: { type: "mail.message", id: "Mail01" }, label: "Re: Korrekturen zur Startseite" }] },
  },
  "new-event": { defaults: slot },
  "new-event-short": { quickCreate: true, defaults: slot },
  "edit-event": { item: event },
  "edit-event-empty": { item: item({ title: event.title, startsAt: event.startsAt, endsAt: event.endsAt }) },
  "edit-event-custom": {
    item: { ...event, recurrence: { rrule: "FREQ=WEEKLY;INTERVAL=3;BYDAY=TU,TH;COUNT=8", dtstart: start, exdate: [] } },
  },
  "edit-event-once": { item: { ...event, recurrence: null } },
  "edit-event-many": { item: { ...event, ...many } },
};
