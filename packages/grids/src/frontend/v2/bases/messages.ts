import { i18n } from "@k2b/stdlib";

/** Words of the v2 pages of a base: the first base, the base's home and its settings. */
export const basesMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      // the first start, and a new base
      firstLine: "Create your first base",
      startWays: "Ways to start",
      blankBase: "Empty base",
      noTablesYet: "No tables yet",
      newBase: "New base",
      newBaseMeta: "A base holds tables, and everyone you give access to sees them.",
      name: "Name",
      create: "Create",
      cancel: "Cancel",
      nameMissing: "The base needs a name.",
      createFailed: "The base could not be created.",
      // the home
      baseMeta: ({ tables }: { tables: number }) => `Base · ${tables === 1 ? "1 table" : `${tables} tables`}`,
      moreActions: "More for this base",
      settings: "Settings",
      overview: "Overview",
      access: "Access",
      tables: "Tables",
      noTableYet: "No table yet",
      noTableText: "A table holds your records.",
      homeMeta: ({ tables, members }: { tables: number; members: number }) =>
        `${tables === 1 ? "1 table" : `${tables} tables`} · ${members === 1 ? "1 member" : `${members} members`}`,
      place: "Place",
      entries: "Entries",
      newSinceMonday: "New since Mon.",
      lastChanged: "Last changed",
      recentlyChanged: "Recently changed",
      codeAccount: "Code",
      machine: "Machine account",
      // what waits in a table that finalises: "3 Rechnungen are not finalised yet, the oldest since Fri, 27/11."
      unfinalised: ({ records, table, noun, since }: { records: number; table: string; noun: string; since: string }) =>
        records > 1
          ? `${records} ${table} are not finalised yet, the oldest since ${since}.`
          : noun
            ? `1 ${noun} has been waiting to be finalised since ${since}.`
            : `1 record in ${table} has been waiting to be finalised since ${since}.`,
      unfinalisedShort: ({ records, table, noun }: { records: number; table: string; noun: string }) =>
        records > 1
          ? `${records} ${table} not finalised yet.`
          : noun
            ? `1 ${noun} not finalised yet.`
            : `1 record in ${table} not finalised yet.`,
      look: "View",
      toTrash: "Move to trash",
      withAssistant: ({ name }: { name: string }) => `Page or automation with ${name}`,
      // the account the code runs as, by the platform's name for it ("Code of Werkstatt")
      assistantHint: ({ name, base }: { name: string; base: string }) => `${name} writes the base's code. It runs as “Code of ${base}”.`,
      // "Anna changed record 4": the words before and after the record
      beforeRecord: ({ op }: { op: "insert" | "update" | "delete" }) => ({ insert: "created", update: "changed", delete: "deleted" })[op],
      afterRecord: (_: { op: "insert" | "update" | "delete" }) => "",
      recordNo: ({ record }: { record: number }) => `record ${record}`,
      newTable: "New table",
      newAction: "New",
      tableName: "Name of the table",
      tableHint: "Such as “Orders” or “Customers”. You add fields next.",
      tableNameMissing: "The table needs a name.",
      tableFailed: "The table could not be created.",
      tableTaken: "This base already has a table of this name.",
      table: "Table",
      baseChanged: "The base changed in the meantime. Reload the page and try again.",
      // the settings
      settingsOf: ({ base }: { base: string }) => `Settings of ${base}`,
      tabs: "Areas of the settings",
      tabGeneral: "General",
      tabAccess: "Access",
      base: "Base",
      nameHint: "Only those who manage the base can rename it.",
      saveFailed: "The changes could not be saved.",
      icon: "Icon",
      color: "Colour",
      colorName: ({ color }: { color: string }) =>
        ({
          blue: "Blue",
          emerald: "Emerald",
          violet: "Violet",
          orange: "Orange",
          red: "Red",
          amber: "Amber",
          zinc: "Grey",
          cyan: "Cyan",
          rose: "Rose",
        })[color] ?? color,
      dangerZone: "Danger zone",
      deleteBase: "Delete base",
      deleteText: ({ tables }: { tables: number }) =>
        tables === 0
          ? "Moves the base to the trash."
          : `Moves the base with ${tables === 1 ? "its table" : `its ${tables} tables`} and all their records to the trash.`,
      deleteQuestion: ({ base }: { base: string }) => `Delete ${base}?`,
      deleteDetail:
        "The base goes to the trash. An administrator can restore it or permanently delete it after checking holds and retention.",
      delete: "Delete",
      deleteFailed: "The base could not be deleted.",
      whoHasAccess: "Who has access",
      accessSummary: "Everyone listed sees every table of the base. Changes apply when you save them.",
      editAccess: "Edit access",
      accessFailed: "The access could not be changed.",
      onlyManagers: "Only those who manage the base can change who has access.",
      needsManage: "This needs Manage on the base.",
    },
    de: {
      firstLine: "Leg deine erste Base an",
      startWays: "Wege zum Start",
      blankBase: "Leere Base",
      noTablesYet: "Noch ohne Tabellen",
      newBase: "Neue Base",
      newBaseMeta: "Eine Base hält Tabellen. Alle, denen du Zugriff gibst, sehen sie.",
      name: "Name",
      create: "Anlegen",
      cancel: "Abbrechen",
      nameMissing: "Die Base braucht einen Namen.",
      createFailed: "Die Base ließ sich nicht anlegen.",
      baseMeta: ({ tables }: { tables: number }) => `Base · ${tables === 1 ? "1 Tabelle" : `${tables} Tabellen`}`,
      moreActions: "Mehr zu dieser Base",
      settings: "Einstellungen",
      overview: "Übersicht",
      access: "Zugriff",
      tables: "Tabellen",
      noTableYet: "Noch keine Tabelle",
      noTableText: "Eine Tabelle hält deine Einträge.",
      homeMeta: ({ tables, members }: { tables: number; members: number }) =>
        `${tables === 1 ? "1 Tabelle" : `${tables} Tabellen`} · ${members === 1 ? "1 Mitglied" : `${members} Mitglieder`}`,
      place: "Ort",
      entries: "Einträge",
      newSinceMonday: "Neu seit Mo.",
      lastChanged: "Zuletzt geändert",
      recentlyChanged: "Zuletzt geändert",
      codeAccount: "Code",
      machine: "Dienstkonto",
      // „3 Rechnungen sind noch nicht finalisiert, die älteste seit Fr., 27.11.“: the day ends the sentence with its own dot
      unfinalised: ({ records, table, noun, since }: { records: number; table: string; noun: string; since: string }) =>
        records > 1
          ? `${records} ${table} sind noch nicht finalisiert, die älteste seit ${since}`
          : noun
            ? `1 ${noun} ist seit ${since} noch nicht finalisiert.`
            : `In ${table} ist 1 Eintrag seit ${since} noch nicht finalisiert.`,
      unfinalisedShort: ({ records, table, noun }: { records: number; table: string; noun: string }) =>
        records > 1
          ? `${records} ${table} noch nicht finalisiert.`
          : noun
            ? `1 ${noun} noch nicht finalisiert.`
            : `1 Eintrag in ${table} noch nicht finalisiert.`,
      look: "Ansehen",
      toTrash: "In den Papierkorb",
      withAssistant: ({ name }: { name: string }) => `Seite oder Automation mit ${name}`,
      assistantHint: ({ name, base }: { name: string; base: string }) =>
        `${name} schreibt den Code der Base. Er läuft als „Code von ${base}“.`,
      // "Anna hat Datensatz 4 geändert"
      beforeRecord: (_: { op: "insert" | "update" | "delete" }) => "hat",
      afterRecord: ({ op }: { op: "insert" | "update" | "delete" }) => ({ insert: "angelegt", update: "geändert", delete: "gelöscht" })[op],
      recordNo: ({ record }: { record: number }) => `Datensatz ${record}`,
      newTable: "Neue Tabelle",
      newAction: "Neu",
      tableName: "Name der Tabelle",
      tableHint: "Etwa „Aufträge“ oder „Kunden“. Die Felder legst du danach an.",
      tableNameMissing: "Die Tabelle braucht einen Namen.",
      tableFailed: "Die Tabelle ließ sich nicht anlegen.",
      tableTaken: "In dieser Base gibt es schon eine Tabelle mit diesem Namen.",
      table: "Tabelle",
      baseChanged: "Die Base hat sich inzwischen geändert. Lade die Seite neu und versuch es noch einmal.",
      settingsOf: ({ base }: { base: string }) => `Einstellungen von ${base}`,
      tabs: "Bereiche der Einstellungen",
      tabGeneral: "Allgemein",
      tabAccess: "Zugriff",
      base: "Base",
      nameHint: "Nur wer die Base verwaltet, kann sie umbenennen.",
      saveFailed: "Die Änderungen ließen sich nicht speichern.",
      icon: "Symbol",
      color: "Farbe",
      colorName: ({ color }: { color: string }) =>
        ({
          blue: "Blau",
          emerald: "Smaragd",
          violet: "Violett",
          orange: "Orange",
          red: "Rot",
          amber: "Bernstein",
          zinc: "Grau",
          cyan: "Cyan",
          rose: "Rosa",
        })[color] ?? color,
      dangerZone: "Gefahrenbereich",
      deleteBase: "Base löschen",
      deleteText: ({ tables }: { tables: number }) =>
        tables === 0
          ? "Verschiebt die Base in den Papierkorb."
          : `Verschiebt die Base mit ${tables === 1 ? "ihrer Tabelle" : `ihren ${tables} Tabellen`} und allen Datensätzen darin in den Papierkorb.`,
      deleteQuestion: ({ base }: { base: string }) => `${base} löschen?`,
      deleteDetail:
        "Die Base kommt in den Papierkorb. Ein Administrator kann sie wiederherstellen oder nach Prüfung von Aufbewahrung und Sperren endgültig löschen.",
      delete: "Löschen",
      deleteFailed: "Die Base ließ sich nicht löschen.",
      whoHasAccess: "Wer Zugriff hat",
      accessSummary: "Alle hier sehen jede Tabelle der Base. Änderungen gelten, sobald du sie speicherst.",
      editAccess: "Zugriff bearbeiten",
      accessFailed: "Der Zugriff ließ sich nicht ändern.",
      onlyManagers: "Nur wer die Base verwaltet, kann ändern, wer Zugriff hat.",
      needsManage: "Dafür musst du die Base verwalten.",
    },
  },
});
