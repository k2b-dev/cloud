import { i18n } from "@k2b/stdlib";

/** The words of the trash: its list, a note in it, and a link to one. */
export const trashMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      trash: "Trash",
      inTrash: "In the trash",
      empty: "The trash is empty. Deleted notes stay here for 30 days.",
      summary: ({ notes }: { notes: number }) =>
        `${i18n.plural(notes, "en", { one: "1 note", other: `${notes.toLocaleString("en")} notes` })} · kept for 30 days`,
      subnotes: ({ count }: { count: number }) =>
        i18n.plural(count, "en", { one: "1 subnote", other: `${count.toLocaleString("en")} subnotes` }),
      deleted: ({ name, when }: { name: string | null; when: string }) => (name ? `Deleted by ${name}, ${when}` : `Deleted ${when}`),
      gone: ({ when }: { when: string }) => `gone for good on ${when}`,
      withParent: ({ title }: { title: string }) => `It was deleted with “${title}” and comes back with it.`,
      openParent: ({ title }: { title: string }) => `Open “${title}”`,
      adminOnly: "Only admins can restore or delete notes in this notebook.",
      restore: "Restore",
      restoreNote: ({ title }: { title: string }) => `Restore ${title}`,
      deleteForGood: "Delete for good",
      deleteNoteForGood: ({ title }: { title: string }) => `Delete ${title} for good`,
      deleteConfirm: ({ title, subnotes }: { title: string; subnotes: number }) =>
        subnotes === 0
          ? `“${title}” will be deleted for good. This cannot be undone.`
          : `“${title}” and ${i18n.plural(subnotes, "en", { one: "1 subnote", other: `${subnotes.toLocaleString("en")} subnotes` })} will be deleted for good. This cannot be undone.`,
      deleteFailed: "Failed to delete the note for good",
      notLoaded: "The trash could not be loaded.",
      showMore: "Show more",
      moreNotLoaded: "More notes could not be loaded.",
      below: "Subnotes",
      noText: "This note has no text.",
      untitled: "Untitled",
      openNotebook: "Open the notebook",
      readerDescription: "This note was deleted. People who may edit this notebook can restore it from the trash.",
      start: "Start",
      notebooks: "Notebooks",
    },
    de: {
      trash: "Papierkorb",
      inTrash: "Im Papierkorb",
      empty: "Der Papierkorb ist leer. Gelöschte Notizen bleiben hier 30 Tage.",
      summary: ({ notes }) =>
        `${i18n.plural(notes, "de", { one: "1 Notiz", other: `${notes.toLocaleString("de")} Notizen` })} · 30 Tage aufbewahrt`,
      subnotes: ({ count }) => i18n.plural(count, "de", { one: "1 Unternotiz", other: `${count.toLocaleString("de")} Unternotizen` }),
      deleted: ({ name, when }) => (name ? `Gelöscht von ${name}, ${when}` : `Gelöscht ${when}`),
      gone: ({ when }) => `endgültig weg am ${when}`,
      withParent: ({ title }) => `Sie wurde mit „${title}“ gelöscht und kommt mit ihr zurück.`,
      openParent: ({ title }) => `„${title}“ öffnen`,
      adminOnly: "Wiederherstellen und Löschen ist in diesem Notizbuch Admins vorbehalten.",
      restore: "Wiederherstellen",
      restoreNote: ({ title }) => `${title} wiederherstellen`,
      deleteForGood: "Endgültig löschen",
      deleteNoteForGood: ({ title }) => `${title} endgültig löschen`,
      deleteConfirm: ({ title, subnotes }) =>
        subnotes === 0
          ? `„${title}“ wird endgültig gelöscht. Das lässt sich nicht rückgängig machen.`
          : `„${title}“ und ${i18n.plural(subnotes, "de", { one: "1 Unternotiz", other: `${subnotes.toLocaleString("de")} Unternotizen` })} werden endgültig gelöscht. Das lässt sich nicht rückgängig machen.`,
      deleteFailed: "Die Notiz konnte nicht endgültig gelöscht werden",
      notLoaded: "Der Papierkorb konnte nicht geladen werden.",
      showMore: "Mehr anzeigen",
      moreNotLoaded: "Weitere Notizen konnten nicht geladen werden.",
      below: "Unternotizen",
      noText: "Diese Notiz hat keinen Text.",
      untitled: "Ohne Titel",
      openNotebook: "Notizbuch öffnen",
      readerDescription: "Diese Notiz wurde gelöscht. Wer dieses Notizbuch bearbeiten darf, kann sie aus dem Papierkorb wiederherstellen.",
      start: "Start",
      notebooks: "Notizbücher",
    },
  },
});
