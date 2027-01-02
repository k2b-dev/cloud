import { i18n } from "@k2b/stdlib";
import { isNotebookActivityAction, type NotebookActivityAction } from "../lib/activity-actions";

type OverviewTarget = { target: string; notebook: string };
type MessageOptions = OverviewTarget & { self: boolean; overview: boolean };
type ActivityMessage = (options: MessageOptions) => string;
const label =
  (named: string, self: string, overview: (target: OverviewTarget) => string): ActivityMessage =>
  (options) =>
    options.overview ? overview(options) : options.self ? self : named;

/**
 * One catalog for note predicates and overview sentences. It stays exhaustive: the describers below index it with
 * every `NotebookActivityAction`, so a missing English key fails the typecheck, and the localization check holds
 * German to the same keys.
 */
export const activityMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      "notebook.created": label("created the notebook", "created the notebook", ({ notebook }) => `Created ${notebook}`),
      "note.created": label("created the note", "created the note", ({ target, notebook }) => `Created ${target} in ${notebook}`),
      "note.edited": label("edited", "edited", ({ target, notebook }) => `Edited ${target} in ${notebook}`),
      "note.restored": label("restored a version", "restored a version", ({ target, notebook }) => `Restored ${target} in ${notebook}`),
      "annotation.create": label(
        "commented on a passage",
        "commented on a passage",
        ({ target, notebook }) => `Commented on a passage in ${target} in ${notebook}`,
      ),
      "comment.created": label("commented", "commented", ({ target, notebook }) => `Commented on ${target} in ${notebook}`),
      "comment.updated": label(
        "changed a comment",
        "changed a comment",
        ({ target, notebook }) => `Updated a comment on ${target} in ${notebook}`,
      ),
      "comment.deleted": label(
        "deleted a comment",
        "deleted a comment",
        ({ target, notebook }) => `Deleted a comment from ${target} in ${notebook}`,
      ),
      "callout.changed": label(
        "changed how a kind of box looks",
        "changed how a kind of box looks",
        ({ notebook }) => `Changed how a kind of box looks in ${notebook}`,
      ),
      "callout.reset": label(
        "reset how a kind of box looks",
        "reset how a kind of box looks",
        ({ notebook }) => `Reset how a kind of box looks in ${notebook}`,
      ),
      "property.created": label("created a property", "created a property", ({ notebook }) => `Created a property in ${notebook}`),
      "property.changed": label("changed a property", "changed a property", ({ notebook }) => `Changed a property in ${notebook}`),
      "property.deleted": label("deleted a property", "deleted a property", ({ notebook }) => `Deleted a property in ${notebook}`),
      unknown: label("changed the note", "changed the note", ({ notebook }) => `Changed a note in ${notebook}`),
    },
    de: {
      "notebook.created": label("hat das Notizbuch erstellt", "hast das Notizbuch erstellt", ({ notebook }) => `${notebook} erstellt`),
      "note.created": label(
        "hat die Notiz erstellt",
        "hast die Notiz erstellt",
        ({ target, notebook }) => `${target} in ${notebook} erstellt`,
      ),
      "note.edited": label("hat bearbeitet", "hast bearbeitet", ({ target, notebook }) => `${target} in ${notebook} bearbeitet`),
      "note.restored": label(
        "hat eine Version wiederhergestellt",
        "hast eine Version wiederhergestellt",
        ({ target, notebook }) => `${target} in ${notebook} wiederhergestellt`,
      ),
      "annotation.create": label(
        "hat eine Textstelle kommentiert",
        "hast eine Textstelle kommentiert",
        ({ target, notebook }) => `Eine Textstelle in ${target} in ${notebook} kommentiert`,
      ),
      "comment.created": label("hat kommentiert", "hast kommentiert", ({ target, notebook }) => `${target} in ${notebook} kommentiert`),
      "comment.updated": label(
        "hat einen Kommentar geändert",
        "hast einen Kommentar geändert",
        ({ target, notebook }) => `Einen Kommentar zu ${target} in ${notebook} aktualisiert`,
      ),
      "comment.deleted": label(
        "hat einen Kommentar gelöscht",
        "hast einen Kommentar gelöscht",
        ({ target, notebook }) => `Einen Kommentar zu ${target} in ${notebook} gelöscht`,
      ),
      "callout.changed": label(
        "hat das Aussehen einer Art von Kasten geändert",
        "hast das Aussehen einer Art von Kasten geändert",
        ({ notebook }) => `Das Aussehen einer Art von Kasten in ${notebook} geändert`,
      ),
      "callout.reset": label(
        "hat das Aussehen einer Art von Kasten zurückgesetzt",
        "hast das Aussehen einer Art von Kasten zurückgesetzt",
        ({ notebook }) => `Das Aussehen einer Art von Kasten in ${notebook} zurückgesetzt`,
      ),
      "property.created": label(
        "hat eine Eigenschaft angelegt",
        "hast eine Eigenschaft angelegt",
        ({ notebook }) => `Eine Eigenschaft in ${notebook} angelegt`,
      ),
      "property.changed": label(
        "hat eine Eigenschaft geändert",
        "hast eine Eigenschaft geändert",
        ({ notebook }) => `Eine Eigenschaft in ${notebook} geändert`,
      ),
      "property.deleted": label(
        "hat eine Eigenschaft gelöscht",
        "hast eine Eigenschaft gelöscht",
        ({ notebook }) => `Eine Eigenschaft in ${notebook} gelöscht`,
      ),
      unknown: label("hat die Notiz geändert", "hast die Notiz geändert", ({ notebook }) => `Eine Notiz in ${notebook} geändert`),
    },
  },
});

/** Sentence predicate following a named actor, or You/Du when self is true. */
export const describeNoteActivity = (action: string, options: { self: boolean; locale: string }): string => {
  const { t } = activityMessages.resolve([options.locale]);
  return t[isNotebookActivityAction(action) ? action : "unknown"]({ ...options, overview: false, target: "", notebook: "" });
};

export const describeOverviewActivity = (action: string, options: OverviewTarget & { locale: string }): string => {
  const { t } = activityMessages.resolve([options.locale]);
  return t[isNotebookActivityAction(action) ? action : "unknown"]({ ...options, self: false, overview: true });
};

/** A note's own timeline names what happened without the person; the person stands in the meta line. */
export const noteActivitySentences = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      "notebook.created": "Notebook created",
      "note.created": "Note created",
      "note.edited": "Edited",
      "note.restored": "Version restored",
      "annotation.create": "Passage commented on",
      "comment.created": "Commented",
      "comment.updated": "Comment changed",
      "comment.deleted": "Comment deleted",
      "callout.changed": "Look of a box changed",
      "callout.reset": "Look of a box reset",
      "property.created": "Property created",
      "property.changed": "Property changed",
      "property.deleted": "Property deleted",
      unknown: "Note changed",
    },
    de: {
      "notebook.created": "Notizbuch erstellt",
      "note.created": "Notiz erstellt",
      "note.edited": "Bearbeitet",
      "note.restored": "Version wiederhergestellt",
      "annotation.create": "Textstelle kommentiert",
      "comment.created": "Kommentiert",
      "comment.updated": "Kommentar geändert",
      "comment.deleted": "Kommentar gelöscht",
      "callout.changed": "Aussehen eines Kastens geändert",
      "callout.reset": "Aussehen eines Kastens zurückgesetzt",
      "property.created": "Eigenschaft angelegt",
      "property.changed": "Eigenschaft geändert",
      "property.deleted": "Eigenschaft gelöscht",
      unknown: "Notiz geändert",
    },
  },
});

export const describeNoteActivityEntry = (action: string, locale: string): string =>
  noteActivitySentences.resolve([locale]).t[isNotebookActivityAction(action) ? action : "unknown"];

const activityIcons = {
  "notebook.created": "ti ti-notebook",
  "note.created": "ti ti-plus",
  "note.edited": "ti ti-pencil",
  "note.restored": "ti ti-history",
  "annotation.create": "ti ti-message-plus",
  "comment.created": "ti ti-message-plus",
  "comment.updated": "ti ti-message-pencil",
  "comment.deleted": "ti ti-message-x",
  "callout.changed": "ti ti-palette",
  "callout.reset": "ti ti-restore",
  "property.created": "ti ti-list-details",
  "property.changed": "ti ti-list-details",
  "property.deleted": "ti ti-list-details",
} satisfies Record<NotebookActivityAction, string>;

/** One fixed icon per kind of activity. */
export const notebookActivityIcon = (action: string): string =>
  isNotebookActivityAction(action) ? activityIcons[action] : "ti ti-activity";
