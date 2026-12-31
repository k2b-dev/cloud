import type { CapabilityPresentationCatalog } from "@k2b/cloud/contracts";

export const spacesCapabilityPresentation: CapabilityPresentationCatalog = {
  baseLocale: "en",
  results: {
    "task.create": { countText: "Tasks created", targetType: "item", kind: "task", text: "Created {target}" },
    "task.update": { countText: "Tasks updated", targetType: "item", kind: "task", text: "Updated {target}" },
    "event.create": { countText: "Events created", targetType: "item", kind: "event", text: "Created {target}" },
    "item.tags.set": { countText: "Item tags updated", targetType: "item", kind: "item", text: "Updated tags on {target}" },
  },
  // What a finished Query did, named in the chat's step list; each German translation gives its own `doneTitle`.
  doneTitles: {
    "space.containers": "Listed discussion containers",
    "space.activity": "Read item activity",
    "task.work.read": "Read task work state",
    "space.search": "Searched spaces",
    "item.search": "Searched Space items",
    "item.link-candidate.search": "Searched writable Space items",
    "task.focus": "Found actionable tasks",
    today: "Read today's events and to-dos",
    "calendar.list": "Listed calendars",
    "calendar.events": "Read calendar items",
    "event.agenda": "Read calendar occurrences",
    "space.browse": "Browsed Spaces",
    "task.checklist.list": "Listed task checklist",
    "space.list": "Listed spaces",
    "space.read": "Read space",
    "template.list": "Listed templates",
    "template.read": "Read template",
    "space.assignee.list": "Listed assignable Space members",
    "task.list": "Listed tasks",
    "event.list": "Listed events",
    "item.read": "Read Space item",
    "item.reference.find": "Found items linked to a resource",
    "item.reference.list": "Listed item resource links",
    "task.blocker.list": "Listed task blockers",
    "task.blocks.list": "Listed tasks blocked by a task",
    "comment.list": "Listed comments",
    "comment.read": "Read comment",
    "calendar-invitation.preview": "Previewed calendar invitation",
    "calendar-destination.list": "Listed calendar destinations",
    "calendar-invitation.response.prepare": "Prepared calendar response",
  },
  sentences: {
    "task.create": {
      approval: "Create the task {input.title}",
      done: "Created the task {data.title}",
      rejected: "Did not create the task {input.title}",
      notRun: "Task {input.title} not created",
    },
    "event.create": {
      approval: "Create the event {input.title} on {input.startsAt}",
      done: "Created the event {data.title} on {data.startsAt}",
      rejected: "Did not create the event {input.title}",
      notRun: "Event {input.title} not created",
    },
    "reaction.add": {
      approval: "React with {input.emoji}",
      done: "Reacted with {input.emoji}",
      rejected: "Did not react",
      notRun: "Reaction not added",
    },
    "reaction.remove": {
      approval: "Remove your {input.emoji} reaction",
      done: "Removed your {input.emoji} reaction",
      rejected: "Did not remove the reaction",
      notRun: "Reaction not removed",
    },
    "comment.create": {
      approval: "Add a comment",
      rejected: "Did not add the comment",
      notRun: "Comment not added",
    },
  },
  translations: {
    de: {
      commands: {
        "event.invite": {
          title: "Termineinladung vorbereiten",
          description: "Absender und Empfänger für Einladung, Aktualisierung oder Absage wählen. Es wird nichts gesendet.",
        },
        "task.compose": { title: "Neue Aufgabe", description: "Eine Aufgabe in Spaces erstellen." },
        "event.compose": { title: "Neuer Termin", description: "Einen Termin in Spaces erstellen." },
      },
      events: {
        "comment.created": { title: "Kommentar erstellt", description: "Ein Kommentar wurde zu einem Eintrag in einem Space hinzugefügt." },
        "item.updated": {
          title: "Eintrag geändert",
          description: "Zuständige, Fälligkeit oder Status eines bestehenden Eintrags wurden geändert.",
        },
        "item.due": { title: "Aufgabe fällig", description: "Eine offene Aufgabe hat ihre Fälligkeit erreicht." },
        "item.created": { title: "Eintrag erstellt", description: "Eine Aufgabe oder ein Termin wurde in einem Space erstellt." },
        "item.completed": { title: "Eintrag abgeschlossen", description: "Ein offener Eintrag wurde abgeschlossen." },
      },
      types: {
        comment: {
          title: "Space-Kommentar",
          description: "Ein vom Benutzer verfasster Kommentar, der an ein Space-Element angehängt ist.",
        },
        item: {
          title: "Aufgabe oder Termin",
          description: "Eine Aufgabe oder ein Ereignis innerhalb eines Raums.",
        },
        space: {
          title: "Space",
          description: "Ein berechtigungsbasierter Kollaborationsraum.",
        },
      },
      queries: {
        "space.managers": {
          title: "Verwaltende ermitteln",
          description: "Eine begrenzte Seite von Personen mit aktuellen Verwaltungsrechten ermitteln.",
          input: {
            id: "Öffentliche ID des Eintrags.",
            afterId: "Letzte Benutzer-UUID der vorherigen Seite.",
            userId: "Nur die Verwaltungsrechte dieser Person prüfen.",
            limit: "Höchstens so viele Verwaltende zurückgeben; Maximum 50.",
          },
        },
        "item.managers": {
          title: "Verwaltende ermitteln",
          description: "Eine begrenzte Seite von Personen mit aktuellen Verwaltungsrechten ermitteln.",
          input: {
            id: "Öffentliche ID des Eintrags.",
            afterId: "Letzte Benutzer-UUID der vorherigen Seite.",
            userId: "Nur die Verwaltungsrechte dieser Person prüfen.",
            limit: "Höchstens so viele Verwaltende zurückgeben; Maximum 50.",
          },
        },
        "space.containers": {
          title: "Diskussionsorte auflisten",
          doneTitle: "Diskussionsorte aufgelistet",
          description: "Lesbare Spaces mit Fortsetzung auflisten.",
          input: {
            query: "Optionaler Suchtext für Orte.",
            cursor: "Fortsetzung der vorherigen Seite.",
            limit: "Höchstens so viele Orte auf dieser Seite.",
          },
        },
        "space.readable": {
          title: "Leser für Space prüfen",
          description: "Prüfen, welche aktuellen Konten diesen Space lesen dürfen; ohne Grenzen einzelner Anmeldedaten.",
          input: {
            id: "Öffentliche ID der Ressource.",
            container: "Erwarteter aktueller Ort; nur bei Typen mit Ort.",
            "container.type": "Typ des erwarteten Orts.",
            "container.id": "Öffentliche ID des erwarteten Orts.",
            principals: "Konkrete Konten, deren Leserecht geprüft wird; höchstens 500.",
          },
        },
        "item.readable": {
          title: "Leser für Aufgabe oder Termin prüfen",
          description: "Prüfen, welche aktuellen Konten den Eintrag im erwarteten Container lesen dürfen; ohne Inhaltszugriff.",
          input: {
            id: "Öffentliche ID der Ressource.",
            container: "Erwarteter aktueller Ort der Ressource.",
            "container.type": "Deklarierter Typ des Orts.",
            "container.id": "Öffentliche ID des Orts.",
            principals: "Konkrete Konten, deren Leserecht geprüft wird; höchstens 500.",
          },
        },
        "calendar.list": {
          title: "Kalender auflisten",
          doneTitle: "Kalender aufgelistet",
          description:
            "Lesbare Space-Kalender auflisten; Kalender mit Mitgliedschaft werden vorgeschlagen. Diese Version bietet nur Lesezugriff.",
          input: {
            cursor: "Cursor aus next der vorigen Seite; für die erste Seite weglassen.",
            limit: "Maximale Anzahl von Kalendern pro Seite, höchstens 100.",
          },
        },
        "calendar.events": {
          title: "Kalendereinträge lesen",
          doneTitle: "Kalendereinträge gelesen",
          description:
            "Offene Termine und Fristen lesbarer Space-Kalender in höchstens 31 verstrichenen Tagen lesen. Spaces erweitert Wiederholungen; Seiten sind chronologisch.",
          input: {
            calendarIds: "IDs der Kalender aus calendar.list; unbekannte oder nicht mehr lesbare IDs werden ausgelassen.",
            from: "Beginn des Zeitraums einschließlich, als Zeitstempel mit Offset.",
            to: "Ende des Zeitraums ausschließlich, als Zeitstempel mit Offset; höchstens 31 verstrichene Tage nach from.",
            cursor: "Cursor aus next der vorigen Seite bei unveränderten Eingaben; für die erste Seite weglassen.",
            limit: "Maximale Anzahl von Einträgen pro Seite, höchstens 100.",
          },
        },
        "space.activity": {
          title: "Elementereignisse lesen",
          doneTitle: "Elementereignisse gelesen",
          description:
            "Berechtigte Änderungen an Aufgaben und Terminen eines Space lesen, neueste zuerst. Optional auf ein Element begrenzen. Kommentare und gelöschte Elemente werden ausgelassen. Dem Cursor folgen.",
          input: {
            container: "Öffentliche ID des Space; die bisherige Eingabe space bleibt möglich.",
            space: "Bisherige Eingabe für container; beide IDs müssen übereinstimmen.",
            item: "Optional auf ein Element in diesem Space begrenzen.",
            timeZone: "IANA-Zeitzone für die Datumsanzeige; ohne Angabe gilt die Zeitzone der Installation.",
            before: "Nur Ereignisse, deren letztes Auftreten vor diesem ISO-Zeitpunkt liegt.",
            after: "Nur Ereignisse, deren letztes Auftreten nach diesem ISO-Zeitpunkt liegt.",
            cursor: "Cursor der vorherigen Seite.",
            limit: "Höchstzahl der Ergebnisse von 1 bis 100; Standard ist 50.",
          },
        },
        "template.list": {
          title: "Vorlagen auflisten",
          doneTitle: "Vorlagen aufgelistet",
          description:
            "Aufgaben- und Terminvorlagen eines Space mit Datumsregel und den nächsten vorgeschlagenen Tagen in timeZone auflisten. Eine Vorlagen-ID und einen Vorschlag als date an task.create oder event.create übergeben.",
          input: {
            spaceId: "Öffentliche ID des Space.",
            kind: "Nur Aufgaben- oder nur Terminvorlagen.",
            timeZone: "IANA-Zeitzone der Person, etwa Europe/Berlin; ohne Angabe die Zone der Installation.",
          },
        },
        "template.read": {
          title: "Vorlage lesen",
          doneTitle: "Vorlage gelesen",
          description:
            "Alle Vorgaben einer Vorlage lesen: Titel, Beschreibung, Checkliste, Schlagwörter, Zuständige, Zeiten und Vorschläge.",
          input: {
            templateId: "ID der Vorlage aus template.list.",
            timeZone: "IANA-Zeitzone der Person, etwa Europe/Berlin; ohne Angabe die Zone der Installation.",
          },
        },
        "task.work.read": {
          title: "Arbeitsstand lesen",
          doneTitle: "Arbeitsstand gelesen",
          description:
            "Aktuelle Übernahme, vollständigen Fortschritt und letztes Abschlussergebnis lesen. Das Ergebnis bleibt beim Wiederöffnen erhalten.",
          input: {
            id: "Öffentliche Ressourcen-ID.",
          },
        },
        today: {
          title: "Heute",
          doneTitle: "Termine und To-dos von heute gelesen",
          description: "Termine und fällige To-dos von heute aus allen deinen Spaces.",
          input: { space: "Anzuzeigender Space; ohne Angabe alle lesbaren Spaces." },
          widget: { settings: { space: { label: "Space" } } },
        },
        "task.focus": {
          title: "Offene Aufgaben finden",
          doneTitle: "Offene Aufgaben gefunden",
          description:
            "Kompakte, seitenweise Aufgabenübersicht über zugängliche Spaces. Nach Zuständigkeit, Frist, Priorität, Blockern oder 30 Tagen Inaktivität filtern.",
          input: {
            cursor: "Cursor aus page.nextCursor bei unveränderten Filtern; für die erste Seite weglassen.",
            limit: "Maximale Anzahl von Ergebnissen pro Seite.",
            spaceId: "Öffentliche ID des ausgewählten Space.",
            assignedTo: "Nach Zuständigkeit filtern.",
            query: "Optionaler Suchtext.",
            deadlineFilter: "Nach Fälligkeit filtern.",
            activity: "Nach Aktivität filtern; stale bedeutet mindestens 30 Tage ohne Aktivität.",
            claimed: "Nur Aufgaben mit aktiver Übernahme; hat Vorrang vor activity.",
            priority: "Nach Aufgabenpriorität filtern.",
            blocked: "Nach offenen Blockern filtern.",
          },
        },
        "event.agenda": {
          title: "Kalendervorkommen lesen",
          doneTitle: "Kalendervorkommen gelesen",
          description:
            "Offene Termine in höchstens 31 Tagen lesen; Wiederholungen werden serverseitig aufgelöst. Auch nach leeren Seiten weiterblättern. Für eine vollständige chronologische Agenda alle Seiten sammeln und nach startsAt sortieren. Cursor nur mit unveränderten Filtern verwenden.",
          input: {
            cursor: "Cursor aus page.nextCursor bei unveränderten Filtern; für die erste Seite weglassen.",
            limit: "Maximale Anzahl von Ergebnissen pro Seite.",
            spaceId: "Öffentliche ID des ausgewählten Space.",
            assignedTo: "Nach Zuständigkeit filtern.",
            from: "Beginn des Zeitraums einschließlich, als ISO-Zeitstempel.",
            to: "Ende des Zeitraums ausschließlich, als ISO-Zeitstempel; höchstens 31 Tage nach from.",
          },
        },
        "space.browse": {
          title: "Spaces auswählen",
          doneTitle: "Spaces ausgewählt",
          description:
            "Kompakte, seitenweise Auswahl zugänglicher Spaces mit Berechtigung. Für neue Inhalte minimumPermission write verwenden; space.read nur für Spalten- oder Tag-IDs aufrufen.",
          input: {
            query: "Optionaler Suchtext.",
            minimumPermission: "Mindestens benötigte Berechtigung; write für neue Inhalte.",
            cursor: "Cursor aus page.nextCursor bei unveränderten Filtern; für die erste Seite weglassen.",
            limit: "Maximale Anzahl von Ergebnissen pro Seite.",
          },
        },
        "task.checklist.list": {
          title: "Aufgabencheckliste lesen",
          doneTitle: "Aufgabencheckliste gelesen",
          description:
            "Checklistenpunkte einer Aufgabe seitenweise mit ID, Text und Erledigt-Status lesen. Weitere Seiten über page.nextCursor abrufen.",
          input: {
            itemId: "Öffentliche ID der Aufgabe.",
            cursor: "Cursor aus page.nextCursor bei unveränderten Filtern; für die erste Seite weglassen.",
            limit: "Maximale Anzahl von Ergebnissen pro Seite.",
          },
        },
        "calendar-destination.list": {
          title: "Kalenderziele auflisten",
          doneTitle: "Kalenderziele aufgelistet",
          description:
            "Listen Sie das beschreibbare Ziel Spaces auf, nachdem calendar-invitation.preview kein verknüpftes Ereignis gefunden hat. Übergeben Sie eine zurückgegebene ID als space-Ziel an calendar-invitation.import.",
          input: { cursor: "Fortsetzung der vorherigen Seite.", limit: "Maximal 100 Ziele pro Seite; page.hasMore beachten." },
        },
        "calendar-invitation.preview": {
          title: "Vorschau der Kalendereinladung",
          doneTitle: "Kalendereinladung angesehen",
          description:
            "Starten Sie einen Mail-zu-Spaces-Einladungsfluss, indem Sie den begrenzten iCalendar-Inhalt mit seiner Mail-Mailbox-ID und -Nachrichten-ID analysieren. Zeigt ein sichtbares verknüpftes Ereignis an; Andernfalls verwenden Sie calendar-destination.list vor calendar-invitation.import.",
          input: {
            mailboxId: "Quelle Mail Postfach ID.",
            messageId: "Quelle Mail-Nachricht ID.",
            calendar: "Rohinhalt der iCalendar-Einladung, begrenzt auf 96 KiB.",
          },
        },
        "calendar-invitation.response.prepare": {
          title: "Eine Kalenderantwort vorbereiten",
          doneTitle: "Kalenderantwort vorbereitet",
          description:
            "Bereiten Sie eine standardbasierte Antwort vor, nachdem calendar-invitation.preview ein importiertes beschreibbares Space-Ereignis findet. Erstellen Sie die zurückgegebene Nutzlast mit mail.draft.create und rufen Sie dann calendar-invitation.response.commit auf. Mail IDs sind Korrelationswerte, keine Space-Autorisierung.",
          input: {
            mailboxId: "Quelle Mail Postfach ID.",
            messageId: "Quelle Mail-Nachricht ID.",
            calendar: "Rohinhalt der iCalendar-Einladung, begrenzt auf 96 KiB.",
            attendee: "Mailbox-Identität, die auf die Einladung antwortet.",
            "attendee.name": "Optionaler Anzeigename des Kalenderteilnehmers.",
            "attendee.address": "E-Mail-Adresse des Kalenderteilnehmers.",
            participationStatus: "Einladungsantwort zur Vorbereitung.",
          },
        },
        "comment.list": {
          title: "Kommentare auflisten",
          doneTitle: "Kommentare aufgelistet",
          description:
            "Listen Sie Kommentare zu einem bekannten Element oder wiederkehrenden Vorkommnis auf, nachdem Sie den Space-Zugriff überprüft haben. Holen Sie sich die Artikel-ID von einem spaces.item ref; Verwenden Sie das zurückgegebene spaces.comment refs mit comment.read.",
          input: {
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
            recurrenceId: "Optionaler Zeitstempel für wiederkehrende Vorkommnisse; für den Artikel oder die ganze Serie weglassen.",
            query: "Optionale Textsuche.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            limit: "Maximale Anzahl der zurückzugebenden Ergebnisse.",
          },
        },
        "comment.read": {
          title: "Kommentar lesen",
          doneTitle: "Kommentar gelesen",
          description:
            "Lesen Sie einen von comment.list zurückgegebenen spaces.comment ref, nachdem Sie dessen übergeordnetes Element und Space überprüft haben.",
          input: {
            id: "Kommentar ID, zurückgegeben von Listenkommentaren oder einem spaces.comment ref.",
          },
        },
        "event.list": {
          title: "Ereignisse auflisten",
          doneTitle: "Ereignisse aufgelistet",
          description:
            "Durchsuchen Sie Kalenderereignisse in einem bekannten Space. SpaceId, ColumnIds und TagIds von space.read abrufen; Verwenden Sie das zurückgegebene spaces.item refs mit item.read, Kommentaren oder dem Ereignis Actions.",
          input: {
            activity: "Nach Aktivität filtern; stale bedeutet mindestens 30 Tage ohne Aktivität.",
            deadlineFilter: "Nach Fälligkeit filtern.",
            spaceId: "Space ID zurückgegeben von Space Suche/Liste/Lesen oder einem spaces.space ref.",
            query: "Optionale Textsuche.",
            status: "Abschlussstatusfilter.",
            priority: "Optionaler Prioritätsfilter.",
            columnIds: "Optionale Spalte IDs, zurückgegeben vom Lesebereich.",
            tagIds: "Optionales Tag IDs, das vom Lesebereich zurückgegeben wird.",
            assigneeIds: "Optionale UUIDs von Personen, Agenten oder Dienstkonten aus der Liste zuweisbarer Space-Mitglieder.",
            assignedTo: "Zuweisungsstatusfilter; me verwendet den Benutzer, der den aktuellen Akteur unterstützt.",
            sort: "Sortierschlüssel für stabile Elemente.",
            sortDesc: "Wenn wahr, absteigend sortieren.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            limit: "Maximale Anzahl der zurückzugebenden Ergebnisse.",
          },
        },
        "item.link-candidate.search": {
          title: "Suche nach beschreibbaren Space-Elementen",
          doneTitle: "Beschreibbare Space-Einträge durchsucht",
          description:
            "Spezialisierte Cross-Space-Suche nach beschreibbaren Aufgaben oder Ereignissen vor item.reference.add. Verwenden Sie item.search für normales Lesen. Übergeben Sie einen zurückgegebenen spaces.item ref als Action-Ziel.",
          input: {
            query: "Optionale Artikeltitel- oder Inhaltssuche.",
            limit: "Maximale Anzahl beschreibbarer Elemente.",
          },
        },
        "item.read": {
          title: "Artikel Space lesen",
          doneTitle: "Space-Eintrag gelesen",
          description:
            "Lesen Sie einen spaces.item ref, der von item.search, task.list, event.list oder einer reference-Abfrage zurückgegeben wird. Das Art-Feld unterscheidet Aufgaben von Ereignissen für nachfolgende Actions.",
          input: {
            id: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
          },
        },
        "item.reference.find": {
          title: "Elementen, die mit einer Ressource verknüpft sind suchen",
          doneTitle: "Verknüpfte Einträge gefunden",
          description:
            "Finden Sie lesbare Space-Elemente, die mit einer bekannten Cloud-Ressource ref verknüpft sind. Verwenden Sie zurückgegebenes spaces.item refs mit item.read. Verwenden Sie stattdessen item.search für die Titel- oder Workflow-Erkennung.",
          input: {
            ref: "Cloud-Ressource, deren verknüpfte Space-Elemente gefunden werden sollen.",
            "ref.type": "Namespace-Ressourcentyp, der von der besitzenden App deklariert wird.",
            "ref.id": "Stabile App-eigene Ressourcenkennung.",
            limit: "Maximale Anzahl verknüpfter Elemente.",
          },
        },
        "item.reference.list": {
          title: "Ressourcenlinks für Artikel auflisten",
          doneTitle: "Verknüpfungen eines Eintrags aufgelistet",
          description:
            "Listen Sie die Cloud-Ressource refs auf, die an einen bekannten spaces.item ref angehängt ist. Zurückgegebene refs können direkt an die jeweiligen App-Reader weitergegeben werden; Verwenden Sie item.reference.find für die umgekehrte Suche.",
          input: {
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
          },
        },
        "item.search": {
          title: "Space-Artikeln suchen",
          doneTitle: "Space-Einträge durchsucht",
          description:
            "Direkter Space-übergreifender Eintrag zum Auffinden lesbarer Aufgaben und Ereignisse nach Text oder Workflow-Facetten. Verwenden Sie zurückgegebenes spaces.item refs mit item.read. Verwenden Sie task.list oder event.list, um einen bekannten Space zu durchsuchen.",
          input: {
            scope: "Optionaler Ressourcenkontext, der die Suche einschränkt.",
            "scope.type": "Qualifizierter Ressourcentyp des Suchkontexts.",
            "scope.id": "Stabile Ressourcen-ID des Suchkontexts.",
            query: "Vom Benutzer eingegebener Suchtext. Leerer Text ist zulässig, wenn eine Facette die Abfrage einschränkt.",
            tags: "Von dieser Abfrage unterstützte kanonische Suchfacetten.",
            refs: "Nur bei einer Abfrage mit lookup: bis zu 20 Ressourcen dieser App, die statt einer Suche beschrieben werden; gelöschte oder nicht lesbare fallen weg.",
            "refs[].type": "Qualifizierter Ressourcentyp.",
            "refs[].id": "Stabile Ressourcen-ID.",
            limit: "Maximale Anzahl der zurückzugebenden Ergebnisse.",
          },
          searchTags: {
            task: {
              title: "Aufgaben",
              description: "Nur Aufgabenelemente anzeigen.",
            },
            todo: {
              title: "Offene Aufgaben",
              description: "Nur offene Aufgaben anzeigen.",
            },
            event: {
              title: "Veranstaltungen",
              description: "Elemente mit einem Zeitbereich anzeigen.",
            },
            urgent: {
              title: "Dringend",
              description: "Nur dringende Artikel anzeigen.",
            },
          },
        },
        "space.assignee.list": {
          title: "Zuweisbare Space-Mitglieder auflisten",
          doneTitle: "Zuweisbare Space-Mitglieder aufgelistet",
          description:
            "Liste Personen, Agenten und Dienstkonten auf, die in einem beschreibbaren Space Aufgaben oder Terminen zugewiesen werden können. Agenten und Dienstkonten brauchen eigenen direkten Zugriff. Nutze eine Space-ID aus space.list oder space.search und übergib eine zurückgegebene ID an eine Eintragsaktion.",
          input: {
            spaceId: "Space ID zurückgegeben von Space Suche/Liste/Lesen oder einem spaces.space ref.",
            query: "Optionale Textsuche.",
            limit: "Maximale Anzahl der zurückzugebenden Ergebnisse.",
          },
        },
        "space.list": {
          title: "Leerzeichen auflisten",
          doneTitle: "Spaces aufgelistet",
          description:
            "Normaler Eintrag für Space-bezogene Arbeiten. Liste zugänglicher Spaces mit wirksamer Genehmigung; Verwenden Sie das zurückgegebene spaces.space refs oder IDs mit space.read, task.list, event.list und der Elementerstellung Actions.",
          input: {
            query: "Optionale Textsuche.",
            minimumPermission: "Für jeden zurückgegebenen Space ist eine wirksame Mindestgenehmigung erforderlich.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            limit: "Maximale Anzahl der zurückzugebenden Ergebnisse.",
          },
        },
        "space.read": {
          title: "Leseraum",
          doneTitle: "Space gelesen",
          description:
            "Lesen Sie einen von space.list oder space.search zurückgegebenen spaces.space ref, einschließlich der Spalte und des Tags IDs, die für gefilterte Listen und das Element Actions erforderlich sind.",
          input: {
            id: "Space ID zurückgegeben von Space Suche/Liste/Lesen oder einem spaces.space ref.",
          },
        },
        "space.search": {
          title: "Suchräume",
          doneTitle: "Spaces durchsucht",
          description:
            "Suchen Sie einen zugänglichen Space anhand des Namens oder der Beschreibung, wenn sein ID unbekannt ist. Verwenden Sie zurückgegebene spaces.space refs mit space.read oder deren IDs mit task.list, event.list und Artikel Actions.",
          input: {
            scope: "Optionaler Ressourcenkontext, der die Suche einschränkt.",
            "scope.type": "Qualifizierter Ressourcentyp des Suchkontexts.",
            "scope.id": "Stabile Ressourcen-ID des Suchkontexts.",
            query: "Vom Benutzer eingegebener Suchtext. Leerer Text ist zulässig, wenn eine Facette die Abfrage einschränkt.",
            tags: "Von dieser Abfrage unterstützte kanonische Suchfacetten.",
            refs: "Nur bei einer Abfrage mit lookup: bis zu 20 Ressourcen dieser App, die statt einer Suche beschrieben werden; gelöschte oder nicht lesbare fallen weg.",
            "refs[].type": "Qualifizierter Ressourcentyp.",
            "refs[].id": "Stabile Ressourcen-ID.",
            limit: "Maximale Anzahl der zurückzugebenden Ergebnisse.",
          },
          searchTags: {
            space: {
              title: "Spaces",
              description: "Nur Leerzeichen anzeigen.",
            },
          },
        },
        "task.blocker.list": {
          title: "Aufgabenblocker auflisten",
          doneTitle: "Blockierende Aufgaben aufgelistet",
          description:
            "Listen Sie Aufgaben auf, die eine bekannte Aufgabe blockieren. ItemId von task.list, item.search oder item.read abrufen; zurückgegebene spaces.item refs kann mit item.read geöffnet werden.",
          input: {
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
          },
        },
        "task.blocks.list": {
          title: "Durch eine Aufgabe blockierte Aufgaben auflisten",
          doneTitle: "Blockierte Aufgaben aufgelistet",
          description:
            "Listen Sie Aufgaben auf, die derzeit von einer bekannten Aufgabe blockiert werden, höchstens 100 pro Seite. Folgen Sie page.nextCursor, bis page.hasMore false ist. itemId von task.list, item.search oder item.read abrufen; task.blocker.list liefert die Gegenrichtung.",
          input: {
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
            cursor: "Cursor aus page.nextCursor bei unveränderten Filtern; für die erste Seite weglassen.",
            limit: "Maximal 100 abhängige Aufgaben pro Seite; page.hasMore beachten.",
          },
        },
        "task.list": {
          title: "Aufgaben auflisten",
          doneTitle: "Aufgaben aufgelistet",
          description:
            "Durchsuchen Sie Aufgaben in einem bekannten Space. SpaceId, ColumnIds und TagIds von space.read abrufen; Verwenden Sie das zurückgegebene spaces.item refs mit item.read, Abhängigkeitsabfragen, Kommentaren oder der Aufgabe Actions.",
          input: {
            activity: "Nach Aktivität filtern; stale bedeutet mindestens 30 Tage ohne Aktivität.",
            claimed: "Nur Aufgaben mit aktiver Übernahme; hat Vorrang vor activity.",
            deadlineFilter: "Nach Fälligkeit filtern.",
            spaceId: "Space ID zurückgegeben von Space Suche/Liste/Lesen oder einem spaces.space ref.",
            query: "Optionale Textsuche.",
            status: "Abschlussstatusfilter.",
            priority: "Optionaler Prioritätsfilter.",
            columnIds: "Optionale Spalte IDs, zurückgegeben vom Lesebereich.",
            tagIds: "Optionales Tag IDs, das vom Lesebereich zurückgegeben wird.",
            assigneeIds: "Optionale UUIDs von Personen, Agenten oder Dienstkonten aus der Liste zuweisbarer Space-Mitglieder.",
            assignedTo: "Zuweisungsstatusfilter; me verwendet den Benutzer, der den aktuellen Akteur unterstützt.",
            sort: "Sortierschlüssel für stabile Elemente.",
            sortDesc: "Wenn wahr, absteigend sortieren.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            limit: "Maximale Anzahl der zurückzugebenden Ergebnisse.",
          },
        },
      },
      actions: {
        "template.create": {
          title: "Vorlage anlegen",
          description:
            "Eine Aufgaben- oder Terminvorlage in einem Space anlegen, in den der Akteur schreiben darf. Namen sind je Space und Art eindeutig.",
          input: {
            kind: "Ob die Vorlage Aufgaben oder Termine anlegt.",
            name: "Name der Vorlage, je Space und Art eindeutig.",
            icon: "Tabler-Symbolklasse neben dem Namen, zum Beispiel ti ti-report; null nimmt das Standardsymbol der Art.",
            title: "Vorgabetitel; darf {{date}}, {{weekday}} und {{week}} enthalten.",
            description: "Vorgabebeschreibung (Markdown); darf dieselben Platzhalter enthalten.",
            priority: "Vorgabepriorität.",
            tagIds: "IDs der Vorgabe-Schlagwörter aus diesem Space.",
            assigneeIds: "UUIDs von Personen, Agenten oder Dienstkonten als Vorgabe-Zuständige mit Zugriff auf den Space.",
            assignCreator: "Auch die Person zuweisen, die den Eintrag anlegt.",
            checklist: "Checkliste einer neuen Aufgabe (nur Aufgaben).",
            estimatedDurationMinutes: "Schätzung einer Aufgabe in Minuten (nur Aufgaben).",
            location: "Ort eines Termins (nur Termine).",
            url: "Link eines Termins (nur Termine).",
            allDay: "Ob ein neuer Termin ganztägig ist (nur Termine).",
            durationMinutes: "Dauer eines Termins in Minuten (nur Termine).",
            timeOfDay: "Optionale Fälligkeitszeit einer Aufgabe (ohne Uhrzeit ganztägig) oder Beginn eines Termins als HH:MM.",
            dateRule: "Welche Daten ein neuer Eintrag vorschlägt.",
            "dateRule.type": "none schlägt kein Datum vor, weekdays die nächsten passenden Wochentage, offset heute plus days Tage.",
            "dateRule.weekdays": "Wochentage, auf die ein neuer Eintrag fallen darf; die nächsten passenden Tage werden vorgeschlagen.",
            "dateRule.days": "Tage nach heute; 0 schlägt heute vor.",
          },
        },
        "template.update": {
          title: "Vorlage ändern",
          description: "Ausgewählte Felder einer Vorlage ändern; bereits erstellte Einträge bleiben unverändert.",
          input: {
            templateId: "ID der Vorlage aus template.list.",
            name: "Name der Vorlage, je Space und Art eindeutig.",
            icon: "Tabler-Symbolklasse neben dem Namen, zum Beispiel ti ti-report; null nimmt das Standardsymbol der Art.",
            title: "Vorgabetitel; darf {{date}}, {{weekday}} und {{week}} enthalten.",
            description: "Vorgabebeschreibung (Markdown); darf dieselben Platzhalter enthalten.",
            priority: "Vorgabepriorität.",
            tagIds: "IDs der Vorgabe-Schlagwörter aus diesem Space.",
            assigneeIds: "UUIDs von Personen, Agenten oder Dienstkonten als Vorgabe-Zuständige mit Zugriff auf den Space.",
            assignCreator: "Auch die Person zuweisen, die den Eintrag anlegt.",
            checklist: "Checkliste einer neuen Aufgabe (nur Aufgaben).",
            estimatedDurationMinutes: "Schätzung einer Aufgabe in Minuten (nur Aufgaben).",
            location: "Ort eines Termins (nur Termine).",
            url: "Link eines Termins (nur Termine).",
            allDay: "Ob ein neuer Termin ganztägig ist (nur Termine).",
            durationMinutes: "Dauer eines Termins in Minuten (nur Termine).",
            timeOfDay: "Optionale Fälligkeitszeit einer Aufgabe (ohne Uhrzeit ganztägig) oder Beginn eines Termins als HH:MM.",
            dateRule: "Welche Daten ein neuer Eintrag vorschlägt.",
            "dateRule.type": "none schlägt kein Datum vor, weekdays die nächsten passenden Wochentage, offset heute plus days Tage.",
            "dateRule.weekdays": "Wochentage, auf die ein neuer Eintrag fallen darf; die nächsten passenden Tage werden vorgeschlagen.",
            "dateRule.days": "Tage nach heute; 0 schlägt heute vor.",
          },
        },
        "template.delete": {
          title: "Vorlage löschen",
          description: "Eine Vorlage löschen. Daraus erstellte Einträge bleiben erhalten.",
          input: {
            templateId: "ID der Vorlage aus template.list.",
          },
        },
        "task.claim": {
          title: "Aufgabe übernehmen",
          description:
            "Offene, unblockierte Aufgabe mit einer selbst erzeugten UUID für eine Sitzung übernehmen. Als Person, Agent oder Dienstkonto wirst du dabei auch zugewiesen, außer mit einem persönlichen API Key. Konkurrierende Übernahmen werden abgewiesen. Übernahmen koordinieren die Arbeit und sperren sie nicht: Alle mit Schreibzugriff können sie übernehmen; der nächste Aufruf mit der beendeten Kennung wird dann abgewiesen.",
          input: {
            claimId: "ID der aktuellen Aufgabenübernahme.",
            itemId: "Öffentliche ID der Aufgabe.",
          },
        },
        "task.release": {
          title: "Aufgabe freigeben",
          description:
            "Aktuelle Übernahme anhand ihrer genauen Kennung freigeben. Du bleibst zugewiesen. Mit force die genaue Übernahme eines anderen Kontos freigeben; dabei wird auch dessen Zuweisung entfernt. Das dürfen alle mit Schreibzugriff. Die Aktivität hält fest, wer die Übernahme beendet hat.",
          input: {
            claimId: "ID der aktuellen Aufgabenübernahme.",
            force: "Die genau beobachtete Übernahme einer anderen Person übernehmen und beenden.",
            itemId: "Öffentliche ID der Aufgabe.",
          },
        },
        "task.progress": {
          title: "Fortschritt festhalten",
          description:
            "Vollständige Fortschritts- und Übergabenotiz unter der tatsächlichen Benutzer- oder Service-Account-Identität speichern. Bei einer Übernahme deren Kennung angeben.",
          input: {
            content: "Vollständiger Fortschritts- und Übergabetext.",
            claimId: "ID der aktuellen Aufgabenübernahme.",
            itemId: "Öffentliche ID der Aufgabe.",
          },
        },
        "task.checklist.create": {
          title: "Checklistenpunkt hinzufügen",
          description: "Einen einfachen Checklistenpunkt an eine beschreibbare Aufgabe anhängen.",
          input: {
            label: "Text des Checklistenpunkts.",
            completed: "Ob der neue Checklistenpunkt bereits erledigt ist; ohne Angabe bleibt er offen.",
            itemId: "Öffentliche ID der Aufgabe.",
          },
        },
        "task.checklist.update": {
          title: "Checklistenpunkt ändern",
          description: "Nur den übergebenen Text oder Erledigt-Status eines Checklistenpunkts ändern.",
          input: {
            label: "Text des Checklistenpunkts.",
            completed: "Ob der Checklistenpunkt erledigt ist.",
            itemId: "Öffentliche ID der Aufgabe.",
            entryId: "ID des Checklistenpunkts.",
          },
        },
        "task.checklist.delete": {
          title: "Checklistenpunkt löschen",
          description: "Einen einzelnen Checklistenpunkt entfernen; die Aufgabe bleibt erhalten.",
          input: {
            itemId: "Öffentliche ID der Aufgabe.",
            entryId: "ID des Checklistenpunkts.",
          },
        },
        "calendar-invitation.import": {
          title: "Kalendereinladung importieren",
          description:
            "Erstellen, aktualisieren oder stornieren Sie das passende Ereignis idempotent in einem explizit ausgewählten beschreibbaren Space. Mail-Bezeichner sind undurchsichtige Korrelationswerte und gewähren keinen Space-Zugriff.",
          input: {
            mailboxId: "Quelle Mail Postfach ID.",
            messageId: "Quelle Mail-Nachricht ID.",
            calendar: "Rohinhalt der iCalendar-Einladung, begrenzt auf 96 KiB.",
            conversation: "Quell-Mail-Konversation, die mit dem importierten Ereignis verknüpft ist.",
            "conversation.ref": "Stabile Cloud-Ressource reference",
            "conversation.ref.type": "Namespace-Ressourcentyp, der von der besitzenden App deklariert wird.",
            "conversation.ref.id": "Stabile App-eigene Ressourcenkennung.",
            "conversation.label": "Snapshot des Space-eigenen Display-Labels",
          },
        },
        "calendar-invitation.response.commit": {
          title: "Kalenderantwortentwurf festschreiben",
          description:
            "Zeichnen Sie den korrelierten Mail-Entwurf auf, nachdem mail.draft.create erfolgreich war, und überprüfen Sie den Zugriff auf das verknüpfte Space-Ereignis erneut.",
          input: {
            mailboxId: "Quelle Mail Postfach ID.",
            messageId: "Quelle Mail-Nachricht ID.",
            participationStatus: "Antwort in Spaces gespeichert.",
            draftId: "Mail-Entwurf ID erstellt aus der vorbereiteten Antwort.",
          },
        },
        "reaction.add": {
          title: "Reaktion hinzufügen",
          sentences: {
            approval: "Mit {input.emoji} reagieren",
            done: "Mit {input.emoji} reagiert",
            rejected: "Nicht reagiert",
            notRun: "Reaktion nicht hinzugefügt",
          },
          description:
            "Die eigene Emoji-Reaktion zu einem Eintrag in einem beschreibbaren Space hinzufügen. Ohne Benachrichtigung und Aktivität.",
          input: {
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
            emoji: "Genau ein vollständig qualifiziertes Emoji, auch mit Hautton.",
          },
        },
        "reaction.remove": {
          title: "Reaktion entfernen",
          sentences: {
            approval: "Eigene {input.emoji}-Reaktion entfernen",
            done: "Eigene {input.emoji}-Reaktion entfernt",
            rejected: "Reaktion nicht entfernt",
            notRun: "Reaktion nicht entfernt",
          },
          description:
            "Die eigene Emoji-Reaktion von einem Eintrag in einem beschreibbaren Space entfernen. Ohne Benachrichtigung und Aktivität.",
          input: {
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
            emoji: "Genau ein vollständig qualifiziertes Emoji, auch mit Hautton.",
          },
        },
        "comment.create": {
          title: "Kommentar erstellen",
          sentences: {
            approval: "Kommentar hinzufügen",
            rejected: "Kommentar nicht hinzugefügt",
            notRun: "Kommentar nicht hinzugefügt",
          },
          description:
            "Fügen Sie einen vom Benutzer verfassten Kommentar zu einem Element oder einem wiederkehrenden Vorkommen in einem beschreibbaren Space hinzu.",
          input: {
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
            recurrenceId: "Optionaler Zeitstempel für wiederkehrende Vorkommnisse.",
            content: "Kommentieren Sie den Inhalt.",
          },
        },
        "comment.delete": {
          title: "Kommentar löschen",
          description: "Löschen Sie den eigenen Kommentar des aktuellen Benutzers innerhalb des bestehenden Zehn-Minuten-Fensters.",
          input: {
            commentId: "Stabiles öffentliches ID des letzten Kommentars des aktuellen Benutzers.",
          },
        },
        "comment.update": {
          title: "Kommentar aktualisieren",
          description:
            "Aktualisieren Sie den eigenen Kommentar des aktuellen Benutzers innerhalb von 10 Minuten in einem beschreibbaren Space.",
          input: {
            commentId: "Stabiles öffentliches ID des Kommentars des aktuellen Benutzers.",
            content: "Ersatzkommentarinhalt.",
          },
        },
        "event.create": {
          result: { targetType: "item", kind: "Termin", text: "{target} angelegt", countText: "Termine angelegt" },
          title: "Kalenderereignis erstellen",
          sentences: {
            approval: "Termin {input.title} am {input.startsAt} erstellen",
            done: "Termin {data.title} am {data.startsAt} erstellt",
            rejected: "Termin {input.title} nicht erstellt",
            notRun: "Termin {input.title} nicht erstellt",
          },
          description:
            "Einen Termin in einem beschreibbaren Space anlegen, mit gültigem Zeitraum oder mit templateId und einem Datum aus den Vorschlägen von template.list.",
          input: {
            columnId: "Zielspalte ID, zurückgegeben vom Lesebereich für den ausgewählten Space.",
            title: "Veranstaltungstitel.",
            description: "Optionale Ereignisbeschreibung.",
            location: "Optionaler Veranstaltungsort.",
            url: "Optionales Ereignis URL.",
            startsAt: "Zeitstempel des Ereignisstarts.",
            endsAt: "Zeitstempel für das Ende des Ereignisses nach „startsAt“.",
            allDay: "Ob die Veranstaltung eine ganztägige Präsentation nutzt.",
            recurrence: "Optionale Wiederholungsserie.",
            "recurrence.rrule": "RFC 5545 Wiederholungsregel ohne die RRULE prefix.",
            "recurrence.dtstart": "Optionaler Zeitstempel des Wiederholungsankers.",
            "recurrence.exdate": "Ausgeschlossene Wiederholungszeitstempel.",
            assigneeIds: "Optionale UUIDs zugewiesener Personen, Agenten oder Dienstkonten dieses Spaces.",
            tagIds: "Optionales Tag IDs von diesem Space.",
            references: "Cloud-Ressourcen, die mit dem neuen Ereignis verknüpft sind.",
            "references[].ref": "Stabile Cloud-Ressource reference",
            "references[].ref.type": "Namespace-Ressourcentyp, der von der besitzenden App deklariert wird.",
            "references[].ref.id": "Stabile App-eigene Ressourcenkennung.",
            "references[].label": "Snapshot des Space-eigenen Display-Labels",
            templateId: "ID einer Vorlage aus template.list; sie füllt jedes weggelassene Feld.",
            date: "Lokales Datum als YYYY-MM-DD, meist ein Vorschlag aus template.list; ohne Angabe der erste Vorschlag.",
            timeZone: "IANA-Zeitzone der Person, etwa Europe/Berlin; ohne Angabe die Zone der Installation.",
          },
        },
        "event.invitation.commit": {
          title: "Einladung zur Veranstaltung festlegen",
          description:
            "Notieren Sie, dass eine vorbereitete Veranstaltungseinladung an den entsprechenden Mail-Entwurf angehängt wurde, nachdem der Space-Veranstaltungszugriff erneut überprüft wurde.",
          input: {
            deliveryId: "Vorbereitete Einladungszustellung UUID.",
          },
        },
        "event.invitation.prepare": {
          title: "Eine Einladung zur Veranstaltung vorbereiten",
          description:
            "Bereiten Sie eine idempotente iCalendar-Einladung für ein beschreibbares Space-Ereignis vor. Mail-Bezeichner sind undurchsichtige Korrelationswerte und gewähren keinen Space-Zugriff.",
          input: {
            itemId: "Beschreibbares Ereigniselement ID.",
            mailboxId: "Mail-Postfach, das den Zielentwurf besitzt.",
            draftId: "Vorhandener Mail-Entwurf, der die Einladung erhält.",
            senderIdentityId: "Verifizierte Mail-Absenderidentität, die als Organisator verwendet wird.",
            organizer: "Organizer abgeleitet von der verifizierten Mail-Absenderidentität.",
            "organizer.name": "Optionaler Anzeigename des Kalenderteilnehmers.",
            "organizer.address": "E-Mail-Adresse des Kalenderteilnehmers.",
            attendees: "Sichtbare To- und Cc-Empfänger, abgeleitet vom aktuellen Mail-Entwurf.",
            "attendees[].name": "Optionaler Anzeigename des Kalenderteilnehmers.",
            "attendees[].address": "E-Mail-Adresse des Kalenderteilnehmers.",
          },
        },
        "event.update": {
          title: "Ereignis aktualisieren",
          description:
            "Aktualisieren Sie ausgewählte Ereignisfelder, ohne den Elementtyp zu konvertieren. Eine neue Wiederholung oder eine neue Zeit einer Serie braucht die zuvor gelesene expectedRecurrence; bei RECURRENCE_CONFLICT neu laden und prüfen.",
          input: {
            addAssigneeIds: "Diese Personen-, Agenten- oder Dienstkonto-UUIDs hinzufügen; andere bleiben zugewiesen.",
            removeAssigneeIds: "Nur diese Personen-, Agenten- oder Dienstkonto-UUIDs entfernen.",
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
            assigneeIds:
              "Vollständige Liste der Personen-, Agenten- oder Dienstkonto-UUIDs aus der Liste zuweisbarer Space-Mitglieder. Das arbeitende Konto kann erst nach Freigabe seiner aktiven Übernahme mit task.release entfernt werden.",
            tagIds: "Kompletter Ersatzsatz des Tags IDs, zurückgegeben von Read Space.",
            title: "Optionaler Veranstaltungstitel.",
            description: "Optionale Ereignisbeschreibung; null löscht es.",
            location: "Optionaler Veranstaltungsort; null löscht es.",
            url: "Optionales Ereignis URL; null löscht es.",
            startsAt: "Beginn der Ersatzveranstaltung; zusammen mit „endsAt“ bereitstellen.",
            endsAt: "Ende der Ersatzveranstaltung; zusammen mit „startsAt“ bereitstellen.",
            allDay: "Ob die Veranstaltung eine ganztägige Präsentation nutzt.",
            recurrence: "Optionale Wiederholungsserie; null entfernt Wiederholungen.",
            expectedRecurrence:
              "Zuvor gelesene Wiederholung, null für keine. Mit recurrence oder einer neuen Zeit einer Serie senden; bei RECURRENCE_CONFLICT neu laden und prüfen.",
            "expectedRecurrence.rrule": "Zuvor gelesene Regel.",
            "expectedRecurrence.dtstart": "Zuvor gelesener Beginn der Serie.",
            "expectedRecurrence.exdate": "Ausgeschlossene Zeitstempel; sie werden nicht verglichen.",
          },
        },
        "item.delete": {
          title: "Element Space löschen",
          description:
            "Eine Aufgabe oder einen Termin eines beschreibbaren Space endgültig löschen. Die itemId einer Serie ohne occurrence löscht alle ihre Termine. Für ein Datum oder den Rest einer Serie occurrence mit der recurrenceId des Termins aus spaces.event.agenda übergeben und dessen recurrence als expectedRecurrence; bei RECURRENCE_CONFLICT die Termine neu lesen. Eine Bitte um einen Termin an einem Tag ist scope this. Ein einzeln geänderter Termin löscht nur sich selbst.",
          input: {
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
            occurrence: "Termine einer Serie, die gelöscht werden. Weglassen für Aufgaben, einzelne Termine oder die ganze Serie.",
            "occurrence.recurrenceId": "recurrenceId des Termins, wie spaces.event.agenda sie liefert.",
            "occurrence.scope": "this löscht nur diesen Termin, following diesen und alle späteren.",
            "occurrence.expectedRecurrence":
              "Wiederholung der Serie, unverändert wie spaces.event.agenda sie mit dem Termin liefert oder spaces.item.read für die Serie. Wiederholt sich die Serie inzwischen anders oder beginnt sie zu einer anderen Zeit, auch nach bloßem Verschieben, wird nichts gelöscht: RECURRENCE_CONFLICT. Dann die Termine neu lesen und prüfen.",
            "occurrence.expectedRecurrence.rrule": "Zuvor gelesene Regel.",
            "occurrence.expectedRecurrence.dtstart": "Zuvor gelesener Beginn der Serie.",
            "occurrence.expectedRecurrence.exdate": "Ausgeschlossene Zeitstempel, wie gelesen.",
          },
        },
        "item.reference.add": {
          title: "Verknüpfen Sie eine Cloud-Ressource",
          description: "Verknüpfen Sie eine stabile Cloud-Ressource reference mit einem beschreibbaren Space-Element.",
          input: {
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
            reference: "Zu verknüpfende Cloud-Ressource.",
            "reference.ref": "Stabile Cloud-Ressource reference",
            "reference.ref.type": "Namespace-Ressourcentyp, der von der besitzenden App deklariert wird.",
            "reference.ref.id": "Stabile App-eigene Ressourcenkennung.",
            "reference.label": "Snapshot des Space-eigenen Display-Labels",
          },
        },
        "item.reference.remove": {
          title: "Heben Sie die Verknüpfung einer Cloud-Ressource auf",
          description:
            "Entfernen Sie eine Cloud-Ressource reference von einem beschreibbaren Space-Element, einschließlich frei hängender references.",
          input: {
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
            ref: "Cloud-Ressource zum Aufheben der Verknüpfung.",
            "ref.type": "Namespace-Ressourcentyp, der von der besitzenden App deklariert wird.",
            "ref.id": "Stabile App-eigene Ressourcenkennung.",
          },
        },
        "item.tags.set": {
          result: { targetType: "item", kind: "Eintrag", text: "Tags für {target} geändert", countText: "Tags für Einträge geändert" },
          title: "Artikel-Tags festlegen",
          description:
            "Ersetzen Sie die Tags für eine beschreibbare Aufgabe oder ein beschreibbares Ereignis, ohne die anderen Felder zu ändern.",
          input: {
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
            tagIds: "Kompletter Ersatzsatz des Tags IDs, zurückgegeben von Read Space.",
          },
        },
        "task.blocker.add": {
          title: "Aufgabenblocker hinzufügen",
          description: "Markieren Sie eine Aufgabe im selben Space als Blocker einer anderen Aufgabe.",
          input: {
            itemId: "Beschreibbare Aufgabe ID.",
            blockerItemId: "Same-Space-Aufgabe, die itemId blockiert.",
          },
        },
        "task.blocker.remove": {
          title: "Den Aufgabenblocker entfernen",
          description: "Entfernen Sie eine Blockierungsbeziehung zwischen zwei Aufgaben.",
          input: {
            itemId: "Beschreibbare Aufgabe ID.",
            blockerItemId: "Same-Space-Aufgabe, die itemId blockiert.",
          },
        },
        "task.create": {
          result: { targetType: "item", kind: "Aufgabe", text: "{target} angelegt", countText: "Aufgaben angelegt" },
          title: "Aufgabe erstellen",
          sentences: {
            approval: "Aufgabe {input.title} erstellen",
            done: "Aufgabe {data.title} erstellt",
            rejected: "Aufgabe {input.title} nicht erstellt",
            notRun: "Aufgabe {input.title} nicht erstellt",
          },
          description:
            "Eine Aufgabe in einem ausgewählten beschreibbaren Space und einer Spalte anlegen. Mit templateId füllt die Vorlage jedes weggelassene Feld samt Checkliste; date wählt den Fälligkeitstag aus den Vorschlägen.",
          input: {
            columnId: "Zielspalte ID, zurückgegeben vom Lesebereich für den ausgewählten Space.",
            title: "Aufgabentitel.",
            description: "Optionale Aufgabenbeschreibung.",
            deadline: "Optionale Fälligkeit: YYYY-MM-DD (ganztägig) oder ISO-Zeitpunkt (mit Uhrzeit).",
            estimatedDurationMinutes: "Optionaler Kostenvoranschlag in Minuten.",
            priority: "Optionale Aufgabenpriorität.",
            assigneeIds: "Optionale UUIDs zugewiesener Personen, Agenten oder Dienstkonten dieses Spaces.",
            tagIds: "Optionales Tag IDs von diesem Space.",
            references: "Cloud Ressourcen, die mit der neuen Aufgabe verknüpft sind.",
            "references[].ref": "Stabile Cloud-Ressource reference",
            "references[].ref.type": "Namespace-Ressourcentyp, der von der besitzenden App deklariert wird.",
            "references[].ref.id": "Stabile App-eigene Ressourcenkennung.",
            "references[].label": "Snapshot des Space-eigenen Display-Labels",
            templateId: "ID einer Vorlage aus template.list; sie füllt jedes weggelassene Feld.",
            date: "Lokales Datum als YYYY-MM-DD, meist ein Vorschlag aus template.list; ohne Angabe der erste Vorschlag.",
            timeZone: "IANA-Zeitzone der Person, etwa Europe/Berlin; ohne Angabe die Zone der Installation.",
            noDate: "Mit templateId: die Aufgabe ohne Fälligkeit der Vorlage anlegen.",
          },
        },
        "task.set-completed": {
          title: "Den Abschluss der Aufgabe festlegen",
          description:
            "Schließen Sie eine entsperrte Aufgabe ab oder öffnen Sie eine Aufgabe erneut, indem Sie die Workflow-Spalten Space verwenden.",
          input: {
            result: "Abschlussergebnis der Aufgabe.",
            commit: "Optionale Commit-Referenz zum Abschlussergebnis.",
            claimId: "ID der aktuellen Aufgabenübernahme.",
            force: "Die Übernahme einer anderen Person mit dieser Kennung übernehmen; der Abschluss beendet sie.",
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
            completed: "True schließt die Aufgabe ab; false öffnet es erneut.",
          },
        },
        "task.update": {
          result: { targetType: "item", kind: "Aufgabe", text: "{target} geändert", countText: "Aufgaben geändert" },
          title: "Aufgabe aktualisieren",
          description:
            "Aufgabenfelder ändern. Zuständige einzeln mit addAssigneeIds/removeAssigneeIds ändern. Ein neuer Titel braucht den zuvor gelesenen expectedTitle; bei TITLE_CONFLICT neu laden und prüfen.",
          input: {
            expectedTitle: "Exakter zuvor gelesener Titel; mit title erforderlich. Bei TITLE_CONFLICT neu laden und prüfen.",
            addAssigneeIds: "Diese Personen-, Agenten- oder Dienstkonto-UUIDs hinzufügen; andere bleiben zugewiesen.",
            removeAssigneeIds: "Nur diese Personen-, Agenten- oder Dienstkonto-UUIDs entfernen; Übernahmen zuerst freigeben.",
            itemId: "Aufgabe oder Ereignis ID, zurückgegeben durch Elementsuche/Liste/Lesen oder ein spaces.item ref.",
            assigneeIds:
              "Vollständige Liste der Personen-, Agenten- oder Dienstkonto-UUIDs aus der Liste zuweisbarer Space-Mitglieder. Das arbeitende Konto kann erst nach Freigabe seiner aktiven Übernahme mit task.release entfernt werden.",
            tagIds: "Kompletter Ersatzsatz des Tags IDs, zurückgegeben von Read Space.",
            title: "Optionaler Aufgabentitel.",
            description: "Optionale Aufgabenbeschreibung; null löscht es.",
            deadline: "Optionale Fälligkeit: YYYY-MM-DD (ganztägig) oder ISO-Zeitpunkt (mit Uhrzeit); null entfernt sie.",
            estimatedDurationMinutes: "Optionaler Kostenvoranschlag in Minuten; null löscht es.",
            priority: "Optionale Aufgabenpriorität; null löscht es.",
          },
        },
      },
    },
  },
};
