import { type DateContext, dates, i18n } from "@k2b/stdlib";
import { formatDeadline } from "../presentation/deadline";
import type { SpaceActivityEvent, SpaceActivityIdentity } from "./activity";
import { type ItemChanges, listDifference } from "./activity-metadata";
import { activityOrigin, type SpaceActivityOriginView } from "./activity-origins";
import { formerAccountMessages } from "./people";
import type { IdleClaim } from "./task-work";

/** `value` is the new value a line words, `before` the one it replaced; `names` the tags, people or fields it is about. */
type Words = { actor: string; self: boolean; kind: "task" | "event"; value: string; before?: string; names: readonly string[] };

/** Two names fit a line; more are counted there and named below it. */
const NAMED = 2;
const quoted = (names: readonly string[], open: string, close: string) => names.map((name) => `${open}${name}${close}`);
const tagsEn = ({ names }: Words) =>
  names.length > NAMED ? `${names.length} tags` : `${names.length === 1 ? "the tag" : "the tags"} ${quoted(names, "“", "”").join(" and ")}`;
const tagsDe = ({ names }: Words, article: boolean) =>
  names.length > NAMED
    ? `${names.length} Tags`
    : `${article ? (names.length === 1 ? "den " : "die ") : ""}${names.length === 1 ? "Tag" : "Tags"} ${quoted(names, "„", "“").join(" und ")}`;
const peopleEn = ({ names }: Words) => (names.length > NAMED ? `${names.length} people` : names.join(" and "));
const peopleDe = ({ names }: Words) => (names.length > NAMED ? `${names.length} Personen` : names.join(" und "));
/** The fields a line of several changes names, then how many more: "status, priority, due date and 2 more". */
const NAMED_FIELDS = 3;
const listed = (names: readonly string[], locale: "en" | "de") =>
  new Intl.ListFormat(locale, { type: "conjunction" }).format(
    names.length > NAMED_FIELDS + 1
      ? [...names.slice(0, NAMED_FIELDS), `${names.length - NAMED_FIELDS} ${locale === "de" ? "weitere Angaben" : "more"}`]
      : names,
  );
export const activityTimelineMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      you: "You",
      automation: "Automation",
      workOf: ({ type, owner }: { type: string; owner: string }) => `${type} of ${owner}`,
      deleted: ({ name }: { name: string }) => `${name} (deleted)`,
      createdBy: ({ actor, value }: Words) => (value ? `Created by ${actor} (${value})` : `Created by ${actor}`),
      system: "System",
      changed: ({ actor, kind, names }: Words) => `${actor} changed the ${names.length ? listed(names, "en") : kind}`,
      created: ({ actor, kind }: Words) => `${actor} created the ${kind}`,
      completed: ({ actor, kind }: Words) => `${actor} completed the ${kind}`,
      reopened: ({ actor, kind }: Words) => `${actor} reopened the ${kind}`,
      status: ({ actor, value, before }: Words) =>
        before ? `${actor} changed the status from “${before}” to “${value}”` : `${actor} set the status to “${value}”`,
      deadline: ({ actor, value, before }: Words) =>
        before ? `${actor} moved the due date from ${before} to ${value}` : `${actor} set the due date to ${value}`,
      deadlineRemoved: ({ actor }: Words) => `${actor} removed the due date`,
      schedule: ({ actor, value }: Words) => `${actor} moved the event to ${value}`,
      scheduled: ({ actor, value }: Words) => `${actor} set the event to ${value}`,
      scheduleRemoved: ({ actor }: Words) => `${actor} removed the event's time`,
      description: ({ actor }: Words) => `${actor} changed the description`,
      title: ({ actor }: Words) => `${actor} changed the title`,
      priority: ({ actor, value, before }: Words) =>
        before
          ? `${actor} changed the priority from ${before} to ${value}`
          : value
            ? `${actor} set the priority to ${value}`
            : `${actor} changed the priority`,
      priorityRemoved: ({ actor }: Words) => `${actor} removed the priority`,
      estimate: ({ actor, value }: Words) => (value ? `${actor} set the estimate to ${value}` : `${actor} changed the estimate`),
      estimateRemoved: ({ actor }: Words) => `${actor} removed the estimate`,
      location: ({ actor, value }: Words) => (value ? `${actor} set the place to “${value}”` : `${actor} changed the place`),
      locationRemoved: ({ actor }: Words) => `${actor} removed the place`,
      url: ({ actor }: Words) => `${actor} changed the link`,
      recurrence: ({ actor }: Words) => `${actor} changed how the event repeats`,
      tags: ({ actor }: Words) => `${actor} changed the tags`,
      tagsAdded: (words: Words) => `${words.actor} added ${tagsEn(words)}`,
      tagsRemoved: (words: Words) => `${words.actor} removed ${tagsEn(words)}`,
      assignees: ({ actor, kind }: Words) => `${actor} changed the ${kind}'s assignees`,
      assigned: (words: Words) => `${words.actor} assigned the ${words.kind} to ${peopleEn(words)}`,
      unassigned: (words: Words) => `${words.actor} unassigned ${peopleEn(words)} from the ${words.kind}`,
      assignedSelf: ({ actor, kind }: Words) => `${actor} assigned the ${kind} to themselves`,
      assignedToYou: ({ actor, kind }: Words) => `${actor} assigned the ${kind} to you`,
      unassignedYou: ({ actor, kind }: Words) => `${actor} unassigned you from the ${kind}`,
      attached: ({ actor, value }: Words) => `${actor} attached “${value}”`,
      detached: ({ actor, value }: Words) => `${actor} removed “${value}”`,
      checklist: ({ actor }: Words) => `${actor} changed the checklist`,
      checklistAdded: ({ actor, value }: Words) => `${actor} added “${value}” to the checklist`,
      checklistRenamed: ({ actor, value }: Words) => `${actor} changed a checklist entry to “${value}”`,
      checklistRemoved: ({ actor, value }: Words) => `${actor} removed “${value}” from the checklist`,
      checklistCompleted: ({ actor, value }: Words) => (value ? `${actor} checked “${value}”` : `${actor} checked a checklist entry`),
      checklistReopened: ({ actor, value }: Words) => (value ? `${actor} unchecked “${value}”` : `${actor} unchecked a checklist entry`),
      commented: ({ actor }: Words) => `${actor} added a comment`,
      commentChanged: ({ actor }: Words) => `${actor} changed a comment`,
      commentRemoved: ({ actor }: Words) => `${actor} deleted a comment`,
      claimed: ({ actor }: Words) => `${actor} took on the task`,
      released: ({ actor }: Words) => `${actor} released the task`,
      takenOver: ({ actor, value }: Words) => (value ? `${actor} took over the task from ${value}` : `${actor} took over the task`),
      progress: ({ actor }: Words) => `${actor} noted progress`,
    },
    de: {
      you: "Du",
      automation: "Automation",
      workOf: ({ type, owner }: { type: string; owner: string }) => `${type} von ${owner}`,
      deleted: ({ name }: { name: string }) => `${name} (gelöscht)`,
      createdBy: ({ actor, value }: Words) => (value ? `Angelegt von ${actor} (${value})` : `Angelegt von ${actor}`),
      system: "System",
      changed: ({ actor, self, kind, names }: Words) =>
        `${actor} ${self ? "hast" : "hat"} ${names.length ? listed(names, "de") : kind === "task" ? "die Aufgabe" : "den Termin"} geändert`,
      created: ({ actor, self, kind }: Words) =>
        `${actor} ${self ? "hast" : "hat"} ${kind === "task" ? "die Aufgabe" : "den Termin"} erstellt`,
      completed: ({ actor, self, kind }: Words) =>
        `${actor} ${self ? "hast" : "hat"} ${kind === "task" ? "die Aufgabe erledigt" : "den Termin abgeschlossen"}`,
      reopened: ({ actor, self, kind }: Words) =>
        `${actor} ${self ? "hast" : "hat"} ${kind === "task" ? "die Aufgabe" : "den Termin"} wieder geöffnet`,
      status: ({ actor, self, value, before }: Words) =>
        `${actor} ${self ? "hast" : "hat"} den Status ${before ? `von „${before}“ auf „${value}“ geändert` : `auf „${value}“ gesetzt`}`,
      deadline: ({ actor, self, value, before }: Words) =>
        `${actor} ${self ? "hast" : "hat"} die Fälligkeit ${before ? `von ${before} auf ${value} verschoben` : `auf ${value} gesetzt`}`,
      deadlineRemoved: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Fälligkeit entfernt`,
      schedule: ({ actor, self, value }: Words) => `${actor} ${self ? "hast" : "hat"} den Termin auf ${value} verschoben`,
      scheduled: ({ actor, self, value }: Words) => `${actor} ${self ? "hast" : "hat"} den Termin auf ${value} gelegt`,
      scheduleRemoved: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Zeit des Termins entfernt`,
      description: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Beschreibung geändert`,
      title: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} den Titel geändert`,
      priority: ({ actor, self, value, before }: Words) =>
        `${actor} ${self ? "hast" : "hat"} die Priorität ${before ? `von ${before} auf ${value} geändert` : value ? `auf ${value} gesetzt` : "geändert"}`,
      priorityRemoved: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Priorität entfernt`,
      estimate: ({ actor, self, value }: Words) =>
        `${actor} ${self ? "hast" : "hat"} die Schätzung ${value ? `auf ${value} gesetzt` : "geändert"}`,
      estimateRemoved: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Schätzung entfernt`,
      location: ({ actor, self, value }: Words) =>
        `${actor} ${self ? "hast" : "hat"} den Ort ${value ? `auf „${value}“ gesetzt` : "geändert"}`,
      locationRemoved: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} den Ort entfernt`,
      url: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} den Link geändert`,
      recurrence: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Wiederholung geändert`,
      tags: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Tags geändert`,
      tagsAdded: (words: Words) => `${words.actor} ${words.self ? "hast" : "hat"} ${tagsDe(words, true)} hinzugefügt`,
      tagsRemoved: (words: Words) => `${words.actor} ${words.self ? "hast" : "hat"} ${tagsDe(words, true)} entfernt`,
      assignees: ({ actor, self, kind }: Words) =>
        `${actor} ${self ? "hast" : "hat"} die Zuständigkeiten ${kind === "task" ? "der Aufgabe" : "des Termins"} geändert`,
      assigned: (words: Words) =>
        `${words.actor} ${words.self ? "hast" : "hat"} ${words.kind === "task" ? "die Aufgabe" : "den Termin"} ${peopleDe(words)} zugewiesen`,
      unassigned: (words: Words) =>
        `${words.actor} ${words.self ? "hast" : "hat"} die Zuweisung von ${peopleDe(words)} ${words.kind === "task" ? "zur Aufgabe" : "zum Termin"} entfernt`,
      assignedSelf: ({ actor, kind }: Words) => `${actor} hat sich ${kind === "task" ? "die Aufgabe" : "den Termin"} selbst zugewiesen`,
      assignedToYou: ({ actor, self, kind }: Words) =>
        `${actor} ${self ? "hast" : "hat"} dir ${kind === "task" ? "die Aufgabe" : "den Termin"} zugewiesen`,
      unassignedYou: ({ actor, self, kind }: Words) =>
        `${actor} ${self ? "hast" : "hat"} deine Zuweisung ${kind === "task" ? "zur Aufgabe" : "zum Termin"} entfernt`,
      attached: ({ actor, self, value }: Words) => `${actor} ${self ? "hast" : "hat"} „${value}“ angehängt`,
      detached: ({ actor, self, value }: Words) => `${actor} ${self ? "hast" : "hat"} „${value}“ entfernt`,
      checklist: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Checkliste geändert`,
      checklistAdded: ({ actor, self, value }: Words) => `${actor} ${self ? "hast" : "hat"} „${value}“ zur Checkliste hinzugefügt`,
      checklistRenamed: ({ actor, self, value }: Words) =>
        `${actor} ${self ? "hast" : "hat"} einen Checklistenpunkt in „${value}“ geändert`,
      checklistRemoved: ({ actor, self, value }: Words) => `${actor} ${self ? "hast" : "hat"} „${value}“ aus der Checkliste entfernt`,
      checklistCompleted: ({ actor, self, value }: Words) =>
        `${actor} ${self ? "hast" : "hat"} ${value ? `„${value}“` : "einen Checklistenpunkt"} abgehakt`,
      checklistReopened: ({ actor, self, value }: Words) =>
        `${actor} ${self ? "hast" : "hat"} ${value ? `„${value}“` : "einen Checklistenpunkt"} wieder geöffnet`,
      commented: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} einen Kommentar geschrieben`,
      commentChanged: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} einen Kommentar geändert`,
      commentRemoved: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} einen Kommentar gelöscht`,
      claimed: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Aufgabe übernommen`,
      released: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Aufgabe freigegeben`,
      takenOver: ({ actor, self, value }: Words) =>
        `${actor} ${self ? "hast" : "hat"} die Aufgabe ${value ? `von ${value} ` : ""}übernommen`,
      progress: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} den Fortschritt notiert`,
    },
  },
});

// A capability reads the whole sentence. The item timeline puts the actor alongside the time.
// Both presentations use the same event, permissions, grouped fields and calendar values.
const itemHeadings = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      changed: ({ kind, names }: Words) => `Changed ${names.length ? listed(names, "en") : kind}`,
      created: ({ kind }: Words) => `Created ${kind}`,
      createdBy: ({ kind, value }: Words) => (value ? `Created ${kind} · ${value}` : `Created ${kind}`),
      completed: ({ kind }: Words) => `Completed ${kind}`,
      reopened: ({ kind }: Words) => `Reopened ${kind}`,
      status: ({ value, before }: Words) => (before ? `Changed status from “${before}” to “${value}”` : `Set status to “${value}”`),
      deadline: ({ value, before }: Words) => (before ? `Moved due date from ${before} to ${value}` : `Set due date to ${value}`),
      deadlineRemoved: () => "Removed due date",
      schedule: ({ value }: Words) => `Moved event to ${value}`,
      scheduled: ({ value }: Words) => `Set event to ${value}`,
      scheduleRemoved: () => "Removed event time",
      description: () => "Changed description",
      title: () => "Changed title",
      priority: ({ value, before }: Words) =>
        before ? `Changed priority from ${before} to ${value}` : value ? `Set priority to ${value}` : "Changed priority",
      priorityRemoved: () => "Removed priority",
      estimate: ({ value }: Words) => (value ? `Set estimate to ${value}` : "Changed estimate"),
      estimateRemoved: () => "Removed estimate",
      location: ({ value }: Words) => (value ? `Set place to “${value}”` : "Changed place"),
      locationRemoved: () => "Removed place",
      url: () => "Changed link",
      recurrence: () => "Changed repetition",
      tags: () => "Changed tags",
      tagsAdded: (words: Words) => `Added ${tagsEn(words).replace(/^the /, "")}`,
      tagsRemoved: (words: Words) => `Removed ${tagsEn(words).replace(/^the /, "")}`,
      assignees: () => "Changed assignees",
      assigned: (words: Words) => `Assigned to ${peopleEn(words)}`,
      unassigned: (words: Words) => `Unassigned ${peopleEn(words)}`,
      assignedSelf: () => "Assigned to themselves",
      assignedToYou: () => "Assigned to you",
      unassignedYou: () => "Removed your assignment",
      attached: ({ value }: Words) => `Attached “${value}”`,
      detached: ({ value }: Words) => `Removed “${value}”`,
      checklist: () => "Changed checklist",
      checklistAdded: ({ value }: Words) => `Added “${value}” to the checklist`,
      checklistRenamed: ({ value }: Words) => `Changed a checklist entry to “${value}”`,
      checklistRemoved: ({ value }: Words) => `Removed “${value}” from the checklist`,
      checklistCompleted: ({ value }: Words) => (value ? `Checked “${value}”` : "Checked a checklist entry"),
      checklistReopened: ({ value }: Words) => (value ? `Unchecked “${value}”` : "Unchecked a checklist entry"),
      commented: () => "Added a comment",
      commentChanged: () => "Changed a comment",
      commentRemoved: () => "Deleted a comment",
      claimed: () => "Took on the task",
      released: () => "Released the task",
      takenOver: ({ value }: Words) => (value ? `Took over the task from ${value}` : "Took over the task"),
      progress: () => "Noted progress",
    },
    de: {
      changed: ({ kind, names }) => `${names.length ? listed(names, "de") : kind === "task" ? "Aufgabe" : "Termin"} geändert`,
      created: ({ kind }) => (kind === "task" ? "Aufgabe erstellt" : "Termin erstellt"),
      createdBy: ({ kind, value }) => [kind === "task" ? "Aufgabe erstellt" : "Termin erstellt", value].filter(Boolean).join(" · "),
      completed: ({ kind }) => (kind === "task" ? "Aufgabe erledigt" : "Termin abgeschlossen"),
      reopened: ({ kind }) => (kind === "task" ? "Aufgabe wieder geöffnet" : "Termin wieder geöffnet"),
      status: ({ value, before }) => (before ? `Status von „${before}“ auf „${value}“ geändert` : `Status auf „${value}“ gesetzt`),
      deadline: ({ value, before }) => (before ? `Fälligkeit von ${before} auf ${value} verschoben` : `Fälligkeit auf ${value} gesetzt`),
      deadlineRemoved: () => "Fälligkeit entfernt",
      schedule: ({ value }) => `Termin auf ${value} verschoben`,
      scheduled: ({ value }) => `Termin auf ${value} gelegt`,
      scheduleRemoved: () => "Zeit des Termins entfernt",
      description: () => "Beschreibung geändert",
      title: () => "Titel geändert",
      priority: ({ value, before }) =>
        before ? `Priorität von ${before} auf ${value} geändert` : value ? `Priorität auf ${value} gesetzt` : "Priorität geändert",
      priorityRemoved: () => "Priorität entfernt",
      estimate: ({ value }) => (value ? `Schätzung auf ${value} gesetzt` : "Schätzung geändert"),
      estimateRemoved: () => "Schätzung entfernt",
      location: ({ value }) => (value ? `Ort auf „${value}“ gesetzt` : "Ort geändert"),
      locationRemoved: () => "Ort entfernt",
      url: () => "Link geändert",
      recurrence: () => "Wiederholung geändert",
      tags: () => "Tags geändert",
      tagsAdded: (words) => `${tagsDe(words, false)} hinzugefügt`,
      tagsRemoved: (words) => `${tagsDe(words, false)} entfernt`,
      assignees: () => "Zuständigkeiten geändert",
      assigned: (words) => `${peopleDe(words)} zugewiesen`,
      unassigned: (words) => `Zuweisung von ${peopleDe(words)} entfernt`,
      assignedSelf: () => "Sich selbst zugewiesen",
      assignedToYou: () => "Dir zugewiesen",
      unassignedYou: () => "Deine Zuweisung entfernt",
      attached: ({ value }) => `„${value}“ angehängt`,
      detached: ({ value }) => `„${value}“ entfernt`,
      checklist: () => "Checkliste geändert",
      checklistAdded: ({ value }) => `„${value}“ zur Checkliste hinzugefügt`,
      checklistRenamed: ({ value }) => `Checklistenpunkt in „${value}“ geändert`,
      checklistRemoved: ({ value }) => `„${value}“ aus der Checkliste entfernt`,
      checklistCompleted: ({ value }) => (value ? `„${value}“ abgehakt` : "Checklistenpunkt abgehakt"),
      checklistReopened: ({ value }) => (value ? `„${value}“ wieder geöffnet` : "Checklistenpunkt wieder geöffnet"),
      commented: () => "Kommentar geschrieben",
      commentChanged: () => "Kommentar geändert",
      commentRemoved: () => "Kommentar gelöscht",
      claimed: () => "Aufgabe übernommen",
      released: () => "Aufgabe freigegeben",
      takenOver: ({ value }) => (value ? `Aufgabe von ${value} übernommen` : "Aufgabe übernommen"),
      progress: () => "Fortschritt notiert",
    },
  },
});

// What stands below a line: the names of the fields and the words around their values.
const detailWords = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      before: "Before",
      empty: "empty",
      edited: "changed",
      addedNames: ({ names }: { names: string }) => `${names} added`,
      removedNames: ({ names }: { names: string }) => `${names} removed`,
      freeDeleted: ({ date }: { date: string }) => `Free since ${date}: the service account was deleted`,
      freeGone: "Free again: the account no longer exists",
      freeDisabled: "Free again: the service account is disabled",
      freeWaiting: "Free again: the service account waits for its app",
      title: "Title",
      status: "Status",
      deadline: "Due date",
      schedule: "Time",
      estimate: "Estimate",
      location: "Place",
      priority: "Priority",
      description: "Description",
      url: "Link",
      recurrence: "Repeats",
      tags: "Tags",
      assignees: "Assignees",
      low: "Low",
      medium: "Medium",
      high: "High",
      urgent: "Urgent",
    },
    de: {
      before: "Bisher",
      empty: "leer",
      edited: "geändert",
      addedNames: ({ names }) => `${names} hinzugefügt`,
      removedNames: ({ names }) => `${names} entfernt`,
      freeDeleted: ({ date }) => `Frei seit ${date}: Das Dienstkonto wurde gelöscht`,
      freeGone: "Wieder frei: Das Konto gibt es nicht mehr",
      freeDisabled: "Wieder frei: Das Dienstkonto ist deaktiviert",
      freeWaiting: "Wieder frei: Das Dienstkonto wartet auf seine App",
      title: "Titel",
      status: "Status",
      deadline: "Fälligkeit",
      schedule: "Zeit",
      estimate: "Schätzung",
      location: "Ort",
      priority: "Priorität",
      description: "Beschreibung",
      url: "Link",
      recurrence: "Wiederholung",
      tags: "Tags",
      assignees: "Zuständig",
      low: "Niedrig",
      medium: "Mittel",
      high: "Hoch",
      urgent: "Dringend",
    },
  },
});

/** The fields as a sentence names them; `detailWords` heads their values below it. */
const fieldNouns = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "title",
      status: "status",
      priority: "priority",
      deadline: "due date",
      schedule: "time",
      estimate: "estimate",
      location: "place",
      description: "description",
      url: "link",
      recurrence: "repetition",
      tags: "tags",
      assignees: "assignees",
    },
    de: {
      title: "Titel",
      status: "Status",
      priority: "Priorität",
      deadline: "Fälligkeit",
      schedule: "Zeit",
      estimate: "Schätzung",
      location: "Ort",
      description: "Beschreibung",
      url: "Link",
      recurrence: "Wiederholung",
      tags: "Tags",
      assignees: "Zuständigkeit",
    },
  },
});

/** Two values up to this many letters fit the line; longer ones leave the one before to the detail. */
const BOTH_VALUES = 48;

type Options = {
  viewer: SpaceActivityIdentity;
  assigneeId: string;
  locale: string;
  timeZone: string;
  origin?: SpaceActivityOriginView;
  /** The names of the people an entry assigned or removed, by ID. */
  names?: ReadonlyMap<string, string>;
  /** The claim this entry recorded does not count any more, because its account does not. */
  idle?: Pick<IdleClaim, "reason" | "since">;
};
type Action = keyof ReturnType<typeof itemHeadings.resolve>["t"];

/** The entries that say all in one word. */
const plain: Partial<Record<string, { action: Action; icon: string }>> = {
  "comment.created": { action: "commented", icon: "ti ti-message" },
  "comment.updated": { action: "commentChanged", icon: "ti ti-message" },
  "comment.deleted": { action: "commentRemoved", icon: "ti ti-message" },
  "task.claimed": { action: "claimed", icon: "ti ti-user-check" },
  "task.released": { action: "released", icon: "ti ti-user-minus" },
  "task.taken_over": { action: "takenOver", icon: "ti ti-user-check" },
  "task.progress": { action: "progress", icon: "ti ti-notes" },
};

/** The item's fields as an entry groups them: an event's start and end are one time, a repetition is one rule. */
const kindOf = (field: string) =>
  field === "columnId"
    ? "status"
    : field === "startsAt" || field === "endsAt" || field === "allDay"
      ? "schedule"
      : field === "estimatedDurationMinutes"
        ? "estimate"
        : field === "recurringEventId" || field === "recurrenceId"
          ? "recurrence"
          : field;

/** The fields in the order a detail names them. */
const FIELDS = [
  "title",
  "status",
  "priority",
  "deadline",
  "schedule",
  "estimate",
  "location",
  "description",
  "url",
  "recurrence",
  "tags",
  "assignees",
] as const;

const duration = (minutes: number, locale: string) =>
  [
    { unit: "hour", amount: Math.floor(minutes / 60) },
    { unit: "minute", amount: minutes % 60 },
  ]
    .filter(({ amount }) => amount > 0)
    .map(({ unit, amount }) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(amount))
    .join(" ");

const describeActivity = (event: SpaceActivityEvent, options: Options) => {
  const { t } = activityTimelineMessages.resolve([options.locale]);
  const self = event.actor.kind === options.viewer.kind && event.actor.id !== null && event.actor.id === options.viewer.id;
  const origin = activityOrigin(event);
  // Work behind a person speaks as itself too; "you" stays for what the viewer did by hand. Without the reader's answer the
  // row names only what the viewer can already see here: the kind of work and a person's name, never the work's owner.
  const workKind = options.origin?.typeTitle ?? t.automation;
  const workName = origin
    ? (options.origin?.name ??
      (event.actor.kind === "user" ? t.workOf({ type: workKind, owner: event.actor.displayName.slice(0, 200) }) : workKind))
    : null;
  const workLabel = workName && (options.origin?.deleted ? t.deleted({ name: workName }) : workName);
  const actor = workLabel ? workLabel : event.actor.kind === "system" ? t.system : event.actor.displayName.slice(0, 1000);
  const words: Words = {
    actor: self && !workLabel ? t.you : actor,
    self: self && !workLabel,
    kind: event.item?.kind ?? (event.action.startsWith("event.") ? "event" : "task"),
    value: "",
    names: [],
  };
  const { t: d } = detailWords.resolve([options.locale]);
  const changes: ItemChanges = event.changes ?? {};
  const changed: string[] = Array.isArray(event.metadata.changed) ? event.metadata.changed.map(String) : [];
  let action: Action = "changed";
  let icon = "ti ti-pencil";
  const dateConfig: DateContext = { locale: options.locale, timeZone: options.timeZone, weekStartsOn: 1 };
  const date = (value: unknown, allDay = false) =>
    typeof value === "string" && Number.isFinite(Date.parse(value))
      ? formatDeadline(allDay ? dates.formatDateKey(value, dateConfig) : value, dateConfig)
      : null;
  /** From when to when, on one day with the day once; without an end, only the start. */
  const span = (start: unknown, end: unknown, allDay: boolean) => {
    const from = date(start ?? end, allDay);
    if (!from || typeof start !== "string" || typeof end !== "string" || start === end || !date(end)) return from;
    // A whole day ends at the next midnight, which belongs to the day before it.
    const last = allDay ? new Date(Date.parse(end) - 1).toISOString() : end;
    const sameDay = dates.formatDateKey(start, dateConfig) === dates.formatDateKey(last, dateConfig);
    if (sameDay) return allDay ? from : `${from}–${dates.formatTime(last, dateConfig)}`;
    return `${from} – ${date(last, allDay)}`;
  };
  const assignees = event.action === "item.assignees.updated" ? event.metadata : event.metadata.assignees;
  const assigneeList = (key: "added" | "removed"): unknown[] => {
    if (!assignees || typeof assignees !== "object") return [];
    const value: unknown = Reflect.get(assignees, key);
    return Array.isArray(value) ? value : [];
  };
  const assigneesChanged = assigneeList("added").length > 0 || assigneeList("removed").length > 0;
  const people = changes.assignees && listDifference(changes.assignees, (id) => id);
  const nameOf = (id: string) => options.names?.get(id) ?? formerAccountMessages.resolve([options.locale]).t.user;
  const tags = changes.tags && listDifference(changes.tags, (tag) => tag.id);
  // One row can stand for several changes of an hour. When they are of different kinds, no single one of them may
  // speak for the row: it names the fields, and the detail gives each its values.
  const kinds = new Set([
    ...changed.map(kindOf),
    ...(event.action === "item.moved" ? ["status"] : []),
    ...(assigneesChanged ? ["assignees"] : []),
  ]);
  const updated = event.action === "task.updated" || event.action === "event.updated" || event.action === "item.moved";
  const several = updated && kinds.size > 1;
  if (several) {
    const nouns = fieldNouns.resolve([options.locale]).t;
    words.names = FIELDS.filter((kind) => kinds.has(kind)).map((kind) => nouns[kind]);
  } else if ((event.action === "task.created" || event.action === "event.created") && workLabel) {
    action = "createdBy";
    words.value = options.origin?.detail ?? "";
    icon = "ti ti-code";
  } else if (event.action === "task.created" || event.action === "event.created") {
    action = "created";
    icon = "ti ti-plus";
  } else if (event.action === "task.completed" || event.action === "event.completed") {
    action = "completed";
    icon = "ti ti-check";
  } else if (event.action === "task.reopened" || event.action === "event.reopened") {
    action = "reopened";
    icon = "ti ti-arrow-back-up";
  } else if ((event.action === "item.moved" || changed.includes("columnId")) && typeof event.metadata.columnName === "string") {
    action = "status";
    words.value = event.metadata.columnName;
    icon = "ti ti-columns";
  } else if (changed.includes("deadline") && event.metadata.deadline === null) {
    action = "deadlineRemoved";
    icon = "ti ti-calendar-off";
  } else if (changed.includes("deadline") && date(event.metadata.deadline)) {
    action = "deadline";
    words.value = date(event.metadata.deadline)!;
    icon = "ti ti-calendar-due";
  } else if (kinds.has("schedule") && changes.schedule?.to === null) {
    action = "scheduleRemoved";
    icon = "ti ti-calendar-off";
  } else if (kinds.has("schedule") && span(event.metadata.startsAt, event.metadata.endsAt, event.metadata.allDay === true)) {
    action = changes.schedule?.from === null ? "scheduled" : "schedule";
    words.value = span(event.metadata.startsAt, event.metadata.endsAt, event.metadata.allDay === true)!;
    icon = "ti ti-calendar-event";
  } else if (
    (event.action === "attachment.added" || event.action === "attachment.deleted") &&
    typeof event.metadata.filename === "string"
  ) {
    action = event.action === "attachment.added" ? "attached" : "detached";
    words.value = event.metadata.filename;
    icon = "ti ti-paperclip";
  } else if (
    ["checklist.created", "checklist.updated", "checklist.deleted", "checklist.completed", "checklist.reopened"].includes(event.action)
  ) {
    // Entries recorded before their words were kept name only what happened.
    words.value = typeof event.metadata.entry === "string" ? event.metadata.entry : "";
    action =
      event.action === "checklist.completed"
        ? "checklistCompleted"
        : event.action === "checklist.reopened"
          ? "checklistReopened"
          : !words.value
            ? "checklist"
            : event.action === "checklist.created"
              ? "checklistAdded"
              : event.action === "checklist.deleted"
                ? "checklistRemoved"
                : "checklistRenamed";
    icon = "ti ti-list-check";
  } else if (Object.hasOwn(plain, event.action)) {
    ({ action, icon } = plain[event.action]!);
    if (action === "takenOver" && typeof event.metadata.fromName === "string") words.value = event.metadata.fromName;
  } else if (assigneesChanged) {
    const added = assigneeList("added");
    const removed = assigneeList("removed");
    action = added.includes(options.assigneeId)
      ? "assignedToYou"
      : removed.includes(options.assigneeId)
        ? "unassignedYou"
        : !people ||
            (people.added.length > 0 && people.removed.length > 0) ||
            // Without a name there is nobody to say it of; the detail says that the account is gone.
            [...people.added, ...people.removed].some((id) => !options.names?.has(id))
          ? "assignees"
          : people.added.length === 0
            ? "unassigned"
            : people.added.length === 1 && people.added[0] === event.actor.id
              ? "assignedSelf"
              : "assigned";
    words.names = people ? [...people.added, ...people.removed].map(nameOf) : [];
    icon = "ti ti-user-check";
  } else if (event.action === "item.tags.updated" || kinds.has("tags")) {
    action = !tags || tags.added.length > 0 === tags.removed.length > 0 ? "tags" : tags.added.length > 0 ? "tagsAdded" : "tagsRemoved";
    words.names = tags ? [...tags.added, ...tags.removed].map((tag) => tag.name) : [];
    icon = "ti ti-tag";
  } else if (kinds.has("description")) action = "description";
  else if (kinds.has("title")) action = "title";
  else if (kinds.has("priority")) {
    const to = changes.priority?.to;
    action = to === null ? "priorityRemoved" : "priority";
    words.value = to ? d[to] : "";
    icon = "ti ti-flag";
  } else if (kinds.has("estimate")) {
    const to = changes.estimate?.to;
    action = to === null ? "estimateRemoved" : "estimate";
    words.value = to ? duration(to, options.locale) : "";
    icon = "ti ti-hourglass";
  } else if (kinds.has("location")) {
    action = changes.location?.to === null ? "locationRemoved" : "location";
    words.value = changes.location?.to ?? "";
    icon = "ti ti-map-pin";
  } else if (kinds.has("url")) {
    action = "url";
    icon = "ti ti-link";
  } else if (kinds.has("recurrence")) {
    action = "recurrence";
    icon = "ti ti-repeat";
  }

  const before =
    action === "status"
      ? changes.status?.from?.name
      : action === "deadline"
        ? date(changes.deadline?.from)
        : action === "priority" && changes.priority?.from
          ? d[changes.priority.from]
          : null;
  if (before && words.value && before.length + words.value.length <= BOTH_VALUES) words.before = before;

  const free = ({ reason, since }: NonNullable<Options["idle"]>) => {
    if (reason === "disabled") return d.freeDisabled;
    if (reason === "waiting") return d.freeWaiting;
    const deletedAt = date(since?.toISOString());
    return deletedAt ? d.freeDeleted({ date: deletedAt }) : d.freeGone;
  };

  /** What the line leaves out: the value before, or, for several changes, every field with both values. */
  const details = (): string[] => {
    const pair = <T>(label: string, change: { from: T; to: T } | undefined, word: (value: T) => string | null | undefined) =>
      change ? [{ label, from: word(change.from) || null, to: word(change.to) || null }] : [];
    const pairs = [
      ...pair(d.title, changes.title, (value) => value),
      ...pair(d.status, changes.status, (value) => value?.name),
      ...pair(d.priority, changes.priority, (value) => value && d[value]),
      ...pair(d.deadline, changes.deadline, (value) => date(value)),
      ...pair(d.schedule, changes.schedule, (value) => value && span(value.startsAt, value.endsAt, value.allDay)),
      ...pair(d.estimate, changes.estimate, (value) => (value ? duration(value, options.locale) : null)),
      ...pair(d.location, changes.location, (value) => value),
      ...pair("", changes.entry, (value) => value),
    ];
    const both = ({ from, to }: (typeof pairs)[number]) => `${from ?? d.empty} → ${to ?? d.empty}`;
    const lists = [
      { label: d.tags, added: tags?.added.map((tag) => tag.name) ?? [], removed: tags?.removed.map((tag) => tag.name) ?? [] },
      { label: d.assignees, added: people?.added.map(nameOf) ?? [], removed: people?.removed.map(nameOf) ?? [] },
    ];
    if (several)
      return [
        ...pairs.map((entry) => `${entry.label}: ${both(entry)}`),
        // A text the history does not keep, and every field of an entry from before the values were kept.
        ...FIELDS.filter((kind) => kinds.has(kind) && !(kind in changes)).map((kind) => `${d[kind]}: ${d.edited}`),
        ...lists.flatMap(({ label, added, removed }) => [
          ...(added.length ? [`${label}: ${d.addedNames({ names: added.join(", ") })}`] : []),
          ...(removed.length ? [`${label}: ${d.removedNames({ names: removed.join(", ") })}`] : []),
        ]),
      ];
    // A line that words the new value leaves only the one before; the others give both.
    const single = pairs.flatMap((entry) =>
      action === "title"
        ? [both(entry)]
        : action === "completed" || action === "reopened"
          ? [`${entry.label}: ${both(entry)}`]
          : entry.from !== null && words.before === undefined
            ? [`${d.before} ${entry.from}`]
            : [],
    );
    const complete =
      action === "assignedToYou" || action === "unassignedYou" || action === "assignedSelf"
        ? words.names.length === 1
        : action !== "tags" && action !== "assignees" && words.names.length <= NAMED;
    // What someone noted while working, or as the result of the task.
    const note = event.action === "task.progress" ? event.metadata.content : action === "completed" ? event.metadata.result : undefined;
    return [
      ...single,
      ...(typeof note === "string" ? [note] : []),
      ...(options.idle ? [free(options.idle)] : []),
      ...(complete ? [] : lists).flatMap(({ added, removed }) => [
        ...(added.length ? [d.addedNames({ names: added.join(", ") })] : []),
        ...(removed.length ? [d.removedNames({ names: removed.join(", ") })] : []),
      ]),
    ];
  };
  const row = {
    id: event.id,
    at: event.lastOccurredAt,
    ref: event.item ? { type: "spaces.item" as const, id: event.item.shortId } : null,
    title: event.item ? event.item.title.slice(0, 500) : null,
    actor: { type: event.actor.kind, id: event.actor.id, name: actor },
    ...(workLabel ? { origin: { name: workLabel, href: options.origin?.href ?? null, runHref: options.origin?.runHref ?? null } } : {}),
    icon,
    sentence: t[action](words),
    count: event.occurrenceCount,
  };
  return { row, action, words, details };
};

export const spaceActivityRow = (event: SpaceActivityEvent, options: Options) => describeActivity(event, options).row;

export const itemActivityRow = (event: SpaceActivityEvent, options: Options) => {
  const { row, action, words, details } = describeActivity(event, options);
  return { ...row, by: words.actor, summary: itemHeadings.resolve([options.locale]).t[action](words), details: details() };
};
