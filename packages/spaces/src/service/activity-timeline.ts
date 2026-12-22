import { type DateContext, dates, i18n } from "@k2b/stdlib";
import { formatDeadline } from "../presentation/deadline";
import type { SpaceActivityEvent, SpaceActivityIdentity } from "./activity";
import { activityOrigin, type SpaceActivityOriginView } from "./activity-origins";

type Words = { actor: string; self: boolean; kind: "task" | "event"; value: string };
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
      formerUser: "Former user",
      formerService: "Former agent or service account",
      changed: ({ actor, kind }: Words) => `${actor} changed the ${kind}`,
      created: ({ actor, kind }: Words) => `${actor} created the ${kind}`,
      completed: ({ actor, kind }: Words) => `${actor} completed the ${kind}`,
      reopened: ({ actor, kind }: Words) => `${actor} reopened the ${kind}`,
      status: ({ actor, value }: Words) => `${actor} set the status to “${value}”`,
      deadline: ({ actor, value }: Words) => `${actor} set the due date to ${value}`,
      deadlineRemoved: ({ actor }: Words) => `${actor} removed the due date`,
      schedule: ({ actor, value }: Words) => `${actor} moved the event to ${value}`,
      description: ({ actor }: Words) => `${actor} changed the description`,
      title: ({ actor }: Words) => `${actor} changed the title`,
      priority: ({ actor }: Words) => `${actor} changed the priority`,
      assignees: ({ actor, kind }: Words) => `${actor} changed the ${kind}'s assignees`,
      assignedToYou: ({ actor, kind }: Words) => `${actor} assigned the ${kind} to you`,
      unassignedYou: ({ actor, kind }: Words) => `${actor} unassigned you from the ${kind}`,
      attached: ({ actor, value }: Words) => `${actor} attached “${value}”`,
      detached: ({ actor, value }: Words) => `${actor} removed “${value}”`,
      checklist: ({ actor }: Words) => `${actor} changed the checklist`,
      checklistCompleted: ({ actor }: Words) => `${actor} checked a checklist entry`,
      checklistReopened: ({ actor }: Words) => `${actor} unchecked a checklist entry`,
    },
    de: {
      you: "Du",
      automation: "Automation",
      workOf: ({ type, owner }: { type: string; owner: string }) => `${type} von ${owner}`,
      deleted: ({ name }: { name: string }) => `${name} (gelöscht)`,
      createdBy: ({ actor, value }: Words) => (value ? `Angelegt von ${actor} (${value})` : `Angelegt von ${actor}`),
      system: "System",
      formerUser: "Ehemaliger Benutzer",
      formerService: "Ehemaliger Agent oder ehemaliges Dienstkonto",
      changed: ({ actor, self, kind }: Words) =>
        `${actor} ${self ? "hast" : "hat"} ${kind === "task" ? "die Aufgabe" : "den Termin"} geändert`,
      created: ({ actor, self, kind }: Words) =>
        `${actor} ${self ? "hast" : "hat"} ${kind === "task" ? "die Aufgabe" : "den Termin"} erstellt`,
      completed: ({ actor, self, kind }: Words) =>
        `${actor} ${self ? "hast" : "hat"} ${kind === "task" ? "die Aufgabe erledigt" : "den Termin abgeschlossen"}`,
      reopened: ({ actor, self, kind }: Words) =>
        `${actor} ${self ? "hast" : "hat"} ${kind === "task" ? "die Aufgabe" : "den Termin"} wieder geöffnet`,
      status: ({ actor, self, value }: Words) => `${actor} ${self ? "hast" : "hat"} den Status auf „${value}“ gesetzt`,
      deadline: ({ actor, self, value }: Words) => `${actor} ${self ? "hast" : "hat"} die Fälligkeit auf ${value} gesetzt`,
      deadlineRemoved: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Fälligkeit entfernt`,
      schedule: ({ actor, self, value }: Words) => `${actor} ${self ? "hast" : "hat"} den Termin auf ${value} verschoben`,
      description: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Beschreibung geändert`,
      title: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} den Titel geändert`,
      priority: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Priorität geändert`,
      assignees: ({ actor, self, kind }: Words) =>
        `${actor} ${self ? "hast" : "hat"} die Zuständigkeiten ${kind === "task" ? "der Aufgabe" : "des Termins"} geändert`,
      assignedToYou: ({ actor, self, kind }: Words) =>
        `${actor} ${self ? "hast" : "hat"} dir ${kind === "task" ? "die Aufgabe" : "den Termin"} zugewiesen`,
      unassignedYou: ({ actor, self, kind }: Words) =>
        `${actor} ${self ? "hast" : "hat"} deine Zuweisung ${kind === "task" ? "zur Aufgabe" : "zum Termin"} entfernt`,
      attached: ({ actor, self, value }: Words) => `${actor} ${self ? "hast" : "hat"} „${value}“ angehängt`,
      detached: ({ actor, self, value }: Words) => `${actor} ${self ? "hast" : "hat"} „${value}“ entfernt`,
      checklist: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} die Checkliste geändert`,
      checklistCompleted: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} einen Checklistenpunkt abgehakt`,
      checklistReopened: ({ actor, self }: Words) => `${actor} ${self ? "hast" : "hat"} einen Checklistenpunkt wieder geöffnet`,
    },
  },
});

// A capability reads the whole sentence. The item timeline puts the actor alongside the time.
// Both presentations use the same event, permissions, grouped fields and calendar values.
const itemHeadings = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      changed: ({ kind }: Words) => `Changed ${kind}`,
      created: ({ kind }: Words) => `Created ${kind}`,
      createdBy: ({ kind, value }: Words) => (value ? `Created ${kind} · ${value}` : `Created ${kind}`),
      completed: ({ kind }: Words) => `Completed ${kind}`,
      reopened: ({ kind }: Words) => `Reopened ${kind}`,
      status: ({ value }: Words) => `Set status to “${value}”`,
      deadline: ({ value }: Words) => `Set due date to ${value}`,
      deadlineRemoved: () => "Removed due date",
      schedule: ({ value }: Words) => `Moved event to ${value}`,
      description: () => "Changed description",
      title: () => "Changed title",
      priority: () => "Changed priority",
      assignees: () => "Changed assignees",
      assignedToYou: () => "Assigned to you",
      unassignedYou: () => "Removed your assignment",
      attached: ({ value }: Words) => `Attached “${value}”`,
      detached: ({ value }: Words) => `Removed “${value}”`,
      checklist: () => "Changed checklist",
      checklistCompleted: () => "Checked a checklist entry",
      checklistReopened: () => "Unchecked a checklist entry",
    },
    de: {
      changed: ({ kind }) => (kind === "task" ? "Aufgabe geändert" : "Termin geändert"),
      created: ({ kind }) => (kind === "task" ? "Aufgabe erstellt" : "Termin erstellt"),
      createdBy: ({ kind, value }) => [kind === "task" ? "Aufgabe erstellt" : "Termin erstellt", value].filter(Boolean).join(" · "),
      completed: ({ kind }) => (kind === "task" ? "Aufgabe erledigt" : "Termin abgeschlossen"),
      reopened: ({ kind }) => (kind === "task" ? "Aufgabe wieder geöffnet" : "Termin wieder geöffnet"),
      status: ({ value }) => `Status auf „${value}“ gesetzt`,
      deadline: ({ value }) => `Fälligkeit auf ${value} gesetzt`,
      deadlineRemoved: () => "Fälligkeit entfernt",
      schedule: ({ value }) => `Termin auf ${value} verschoben`,
      description: () => "Beschreibung geändert",
      title: () => "Titel geändert",
      priority: () => "Priorität geändert",
      assignees: () => "Zuständigkeiten geändert",
      assignedToYou: () => "Dir zugewiesen",
      unassignedYou: () => "Deine Zuweisung entfernt",
      attached: ({ value }) => `„${value}“ angehängt`,
      detached: ({ value }) => `„${value}“ entfernt`,
      checklist: () => "Checkliste geändert",
      checklistCompleted: () => "Checklistenpunkt abgehakt",
      checklistReopened: () => "Checklistenpunkt wieder geöffnet",
    },
  },
});

type Options = { viewer: SpaceActivityIdentity; assigneeId: string; locale: string; timeZone: string; origin?: SpaceActivityOriginView };
type Action = keyof ReturnType<typeof itemHeadings.resolve>["t"];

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
  const actor = workLabel
    ? workLabel
    : event.actor.kind === "system"
      ? t.system
      : event.actor.displayName === "Former user"
        ? t.formerUser
        : event.actor.displayName === "Former service account"
          ? t.formerService
          : event.actor.displayName.slice(0, 1000);
  const words: Words = {
    actor: self && !workLabel ? t.you : actor,
    self: self && !workLabel,
    kind: event.item?.kind ?? (event.action.startsWith("event.") ? "event" : "task"),
    value: "",
  };
  const changed = Array.isArray(event.metadata.changed) ? event.metadata.changed : [];
  let action: Action = "changed";
  let icon = "ti ti-pencil";
  const dateConfig: DateContext = { locale: options.locale, timeZone: options.timeZone, weekStartsOn: 1 };
  const date = (value: unknown, allDay = false) =>
    typeof value === "string" && Number.isFinite(Date.parse(value))
      ? formatDeadline(allDay ? dates.formatDateKey(value, dateConfig) : value, dateConfig)
      : null;
  const assignees = event.action === "item.assignees.updated" ? event.metadata : event.metadata.assignees;
  const assigneeList = (key: "added" | "removed"): unknown[] => {
    if (!assignees || typeof assignees !== "object") return [];
    const value: unknown = Reflect.get(assignees, key);
    return Array.isArray(value) ? value : [];
  };
  const assigneesChanged = assigneeList("added").length > 0 || assigneeList("removed").length > 0;
  // One row can stand for several changes of an hour. When they are of different kinds, no single one of them may
  // speak for the row: it says that the item changed.
  const kinds = new Set([
    ...changed.map((field) =>
      field === "columnId" ? "status" : field === "startsAt" || field === "endsAt" || field === "allDay" ? "schedule" : String(field),
    ),
    ...(event.action === "item.moved" ? ["status"] : []),
    ...(assigneesChanged ? ["assignees"] : []),
  ]);
  if ((event.action === "task.updated" || event.action === "event.updated" || event.action === "item.moved") && kinds.size > 1) {
    // The generic sentence and pencil already stand.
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
  } else if (
    (changed.includes("startsAt") || changed.includes("endsAt") || changed.includes("allDay")) &&
    date(event.metadata.startsAt ?? event.metadata.endsAt, event.metadata.allDay === true)
  ) {
    action = "schedule";
    words.value = date(event.metadata.startsAt ?? event.metadata.endsAt, event.metadata.allDay === true)!;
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
    action =
      event.action === "checklist.completed"
        ? "checklistCompleted"
        : event.action === "checklist.reopened"
          ? "checklistReopened"
          : "checklist";
    icon = "ti ti-list-check";
  } else if (assigneesChanged) {
    const added = assigneeList("added");
    const removed = assigneeList("removed");
    action = added.includes(options.assigneeId) ? "assignedToYou" : removed.includes(options.assigneeId) ? "unassignedYou" : "assignees";
    icon = "ti ti-user-check";
  } else if (changed.includes("description")) action = "description";
  else if (changed.includes("title")) action = "title";
  else if (changed.includes("priority")) action = "priority";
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
  return { row, action, words };
};

export const spaceActivityRow = (event: SpaceActivityEvent, options: Options) => describeActivity(event, options).row;

export const itemActivityRow = (event: SpaceActivityEvent, options: Options) => {
  const { row, action, words } = describeActivity(event, options);
  return { ...row, by: words.actor, summary: itemHeadings.resolve([options.locale]).t[action](words) };
};
