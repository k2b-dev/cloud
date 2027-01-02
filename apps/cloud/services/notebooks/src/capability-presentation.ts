import type { CapabilityPresentationCatalog } from "@k2b/cloud/contracts";

export const notebooksCapabilityPresentation: CapabilityPresentationCatalog = {
  baseLocale: "en",
  // What a finished Query did, named in the chat's step list; each German translation gives its own `doneTitle`.
  doneTitles: {
    "notebook.containers": "Listed discussion containers",
    "annotation.list": "Listed comments on the text",
    "annotation.read": "Read comment on the text",
    "annotation.replies": "Listed comment replies",
    "notebook.activity": "Read note activity",
    "note.preview": "Checked note blocks",
    "notebook.search": "Searched notebooks",
    "note.search": "Searched notes",
    "notebook.list": "Listed notebooks",
    "notebook.browse": "Chose a notebook",
    "notebook.read": "Read notebook",
    "note.tree": "Listed note tree",
    "note.children": "Browsed child notes",
    "note.read": "Read note",
    "note.links": "Listed note links and backlinks",
    "note.rows": "Read the rows of a database",
    "comment.list": "Listed page discussion",
    "comment.browse": "Browsed page discussion previews",
    "comment.read": "Read page discussion post",
    "template.list": "Listed page templates",
    "tag.list": "Listed notebook tags",
    "tag.notes": "Listed notes by tag",
    recent: "Listed recent notes",
  },
  sentences: {
    "annotation.create": {
      approval: "Add a comment",
      done: "Added a comment",
      rejected: "Comment not added",
      notRun: "Comment not added",
    },
    "annotation.reply": {
      approval: "Reply to a comment",
      done: "Added the reply",
      rejected: "Reply not added",
      notRun: "Reply not added",
    },
    "annotation.edit": {
      approval: "Edit a comment",
      done: "Edited the comment",
      rejected: "Comment not edited",
      notRun: "Comment not edited",
    },
    "annotation.delete": {
      approval: "Delete a comment",
      done: "Deleted the comment",
      rejected: "Comment not deleted",
      notRun: "Comment not deleted",
    },
    "annotation.restore": {
      approval: "Restore a comment",
      done: "Restored the comment",
      rejected: "Comment not restored",
      notRun: "Comment not restored",
    },
    "annotation.resolve": {
      approval: "Change comment status",
      done: "Changed the comment status",
      rejected: "Status not changed",
      notRun: "Status not changed",
    },
    "annotation.reject": {
      approval: "Change suggestion rejection status",
      done: "Changed the suggestion status",
      rejected: "Suggestion status not changed",
      notRun: "Suggestion status not changed",
    },
    "annotation.accept": {
      approval: "Accept a passage suggestion",
      done: "Accepted the suggestion",
      rejected: "Suggestion not accepted",
      notRun: "Suggestion not accepted",
    },
    "annotation.undo-accept": {
      approval: "Undo an accepted suggestion",
      done: "Undid the suggestion",
      rejected: "Suggestion not undone",
      notRun: "Suggestion not undone",
    },
  },
  translations: {
    de: {
      commands: { "note.compose": { title: "Neue Notiz", description: "Notizbuch auswählen und eine Notiz schreiben." } },
      events: {
        "comment.created": {
          title: "Beitrag zur Seitendiskussion erstellt",
          description: "Ein Beitrag wurde zur Seitendiskussion einer Notiz hinzugefügt.",
        },
        "notebook.created": { title: "Notizbuch erstellt", description: "Ein Notizbuch wurde erstellt." },
        "notebook.updated": { title: "Notizbuch geändert", description: "Metadaten oder Einstellungen eines Notizbuchs wurden geändert." },
        "note.created": { title: "Notiz erstellt", description: "Eine Notiz wurde erstellt." },
        "note.updated": {
          title: "Notiz geändert",
          description: "Gespeicherte Notizänderungen werden nach einer Ruhephase in begrenzten Durchläufen zusammengefasst.",
        },
      },
      types: {
        annotation: {
          title: "Kommentar",
          description: "Ein Kommentar zu einer Textstelle einer Notiz, mit Antworten und optionalem Änderungsvorschlag.",
        },
        note: {
          title: "Notiz",
          description: "Eine Markdown-Notiz in einem Notizbuch, auf das du Zugriff hast.",
        },
        notebook: {
          title: "Notizbuch",
          description: "Eine berechtigungsbezogene Sammlung von Markdown-Notizen.",
        },
        comment: {
          title: "Beitrag zur Seitendiskussion",
          description: "Ein Beitrag in der Seitendiskussion einer zugänglichen Notiz, nicht an eine Textstelle gebunden.",
        },
      },
      queries: {
        recent: {
          title: "Letzte Notizen",
          doneTitle: "Letzte Notizen aufgelistet",
          description: "Deine zuletzt geänderten Notizen.",
        },
        "notebook.managers": {
          title: "Verwaltende ermitteln",
          description: "Eine begrenzte Seite von Personen mit aktuellen Verwaltungsrechten ermitteln.",
          input: {
            id: "Öffentliche ID des Eintrags.",
            afterId: "Letzte Benutzer-UUID der vorherigen Seite.",
            userId: "Nur die Verwaltungsrechte dieser Person prüfen.",
            limit: "Höchstens so viele Verwaltende zurückgeben; Maximum 50.",
          },
        },
        "note.managers": {
          title: "Verwaltende ermitteln",
          description: "Eine begrenzte Seite von Personen mit aktuellen Verwaltungsrechten ermitteln.",
          input: {
            id: "Öffentliche ID des Eintrags.",
            afterId: "Letzte Benutzer-UUID der vorherigen Seite.",
            userId: "Nur die Verwaltungsrechte dieser Person prüfen.",
            limit: "Höchstens so viele Verwaltende zurückgeben; Maximum 50.",
          },
        },
        "notebook.containers": {
          title: "Diskussionsorte auflisten",
          doneTitle: "Diskussionsorte aufgelistet",
          description: "Lesbare Notizbücher mit Fortsetzung auflisten.",
          input: {
            query: "Optionaler Suchtext für Orte.",
            cursor: "Fortsetzung der vorherigen Seite.",
            limit: "Höchstens so viele Orte auf dieser Seite.",
          },
        },
        "notebook.readable": {
          title: "Leser für Notizbuch prüfen",
          description: "Prüfen, welche aktuellen Konten dieses Notizbuch lesen dürfen; ohne Grenzen einzelner Anmeldedaten.",
          input: {
            id: "Öffentliche ID der Ressource.",
            container: "Erwarteter aktueller Ort; nur bei Typen mit Ort.",
            "container.type": "Typ des erwarteten Orts.",
            "container.id": "Öffentliche ID des erwarteten Orts.",
            principals: "Konkrete Konten, deren Leserecht geprüft wird; höchstens 500.",
          },
        },
        "note.readable": {
          title: "Leser für Notiz prüfen",
          description: "Prüfen, welche aktuellen Konten den Eintrag im erwarteten Container lesen dürfen; ohne Inhaltszugriff.",
          input: {
            id: "Öffentliche ID der Ressource.",
            container: "Erwarteter aktueller Ort der Ressource.",
            "container.type": "Deklarierter Typ des Orts.",
            "container.id": "Öffentliche ID des Orts.",
            principals: "Konkrete Konten, deren Leserecht geprüft wird; höchstens 500.",
          },
        },
        "annotation.list": {
          title: "Kommentare zum Text auflisten",
          doneTitle: "Kommentare zum Text aufgelistet",
          description:
            "Kommentare einer Notiz mit Positionen, Status, Überschriftenpfad und verwaisten Stellen lesen. Vor der Seitenauswahl nach state und Hauptautor (author UUID oder me) filtern. Dem nextCursor folgen; Antworten sind separat paginiert. contentHash und cursor bezeichnen den zugehörigen Markdown-Stand.",
          input: {
            noteId: "Öffentliche notebooks.note-ID aus note.read, note.search oder dem Notizbuchbaum.",
            state: "Genauer Threadstatus; all umfasst jeden nicht gelöschten Thread.",
            author: "UUID des Hauptautors (Benutzer, Agent oder Dienstkonto) oder me für den angemeldeten Akteur.",
            cursor: "Undurchsichtiger nextCursor oder repliesNextCursor der vorherigen Seite.",
            limit: "Höchstzahl der Kommentare oder Antworten pro Seite, 1 bis 30; Bytegrenzen können die Seite kürzen.",
          },
        },
        "annotation.read": {
          title: "Kommentar zum Text lesen",
          doneTitle: "Kommentar zum Text gelesen",
          description:
            "Einen notebooks.annotation-Verweis mit Antworten und aktuellen Rechten lesen. repliesNextCursor mit annotation.replies fortsetzen.",
          input: {
            id: "ref.id eines notebooks.annotation-Verweises aus annotation.list oder annotation.create.",
          },
        },
        "annotation.replies": {
          title: "Kommentarantworten auflisten",
          doneTitle: "Kommentarantworten aufgelistet",
          description: "Weitere Antworten eines Kommentars mit vollständigem Text und aktuellen Bearbeitungsrechten lesen.",
          input: {
            noteId: "Öffentliche notebooks.note-ID aus note.read, note.search oder dem Notizbuchbaum.",
            annotationId: "Kommentar-ID aus annotation.list oder annotation.create.",
            cursor: "Undurchsichtiger nextCursor oder repliesNextCursor der vorherigen Seite.",
            limit: "Höchstzahl der Kommentare oder Antworten pro Seite, 1 bis 30; Bytegrenzen können die Seite kürzen.",
          },
        },
        "notebook.activity": {
          title: "Notizereignisse lesen",
          doneTitle: "Notizereignisse gelesen",
          description:
            "Berechtigte Änderungen an Notizen eines Notizbuchs lesen, neueste zuerst. Optional auf eine Notiz begrenzen. Kommentare und gelöschte Notizen werden ausgelassen. Dem Cursor folgen.",
          input: {
            container: "Öffentliche ID des Notizbuchs; die bisherige Eingabe notebook bleibt möglich.",
            notebook: "Bisherige Eingabe für container; beide IDs müssen übereinstimmen.",
            item: "Optional auf eine Notiz in diesem Notizbuch begrenzen.",
            timeZone: "IANA-Zeitzone für die Datumsanzeige; ohne Angabe gilt die Zeitzone der Installation.",
            before: "Nur Ereignisse, deren letztes Auftreten vor diesem ISO-Zeitpunkt liegt.",
            after: "Nur Ereignisse, deren letztes Auftreten nach diesem ISO-Zeitpunkt liegt.",
            cursor: "Cursor der vorherigen Seite.",
            limit: "Höchstzahl der Ergebnisse von 1 bis 100; Standard ist 50.",
          },
        },
        "notebook.browse": {
          title: "Notizbuch auswählen",
          doneTitle: "Notizbuch ausgewählt",
          description:
            "Notizbücher kompakt mit Berechtigung und Startseite auswählen. Vor dem Anlegen einer Notiz minimumPermission write verwenden. ref.id direkt mit note.children oder note.create nutzen; notebook.read ist nur für weitere Verwaltungsdaten nötig.",
          input: {
            query: "Optionaler Suchtext.",
            minimumPermission: "Erforderliche Mindestberechtigung.",
            cursor: "Cursor der vorherigen Seite.",
            limit: "Höchstzahl der Ergebnisse.",
          },
        },
        "note.children": {
          title: "Unterseiten durchsuchen",
          doneTitle: "Unterseiten durchsucht",
          description:
            "Direkte Unterseiten eines Notizbuchs lesen, ohne den gesamten Baum zu laden. Ohne parentId werden die obersten Seiten angezeigt. Dem Cursor folgen; ref.id mit note.read oder als Elternseite für note.create nutzen.",
          input: {
            notebookId: "Notizbuch-ID.",
            parentId: "Optionale Elternseite im selben Notizbuch.",
            cursor: "Cursor der vorherigen Seite.",
            limit: "Höchstzahl der Ergebnisse.",
          },
        },
        "comment.browse": {
          title: "Vorschauen der Seitendiskussion lesen",
          doneTitle: "Vorschauen der Seitendiskussion gelesen",
          description:
            "Kommentare anhand kurzer Vorschauen auswählen, neueste zuerst. Dem Cursor folgen. Bei previewTruncated den vollständigen Kommentar mit comment.read und ref.id lesen. canEdit und canDelete zeigen die aktuellen Bearbeitungsrechte.",
          input: { noteId: "Notiz-ID.", cursor: "Cursor der vorherigen Seite.", limit: "Höchstzahl der Kommentare." },
        },
        "note.preview": {
          title: "Notizblöcke prüfen",
          doneTitle: "Notizblöcke geprüft",
          description:
            "Query- und Inhaltsverzeichnis-Blöcke mit der Servervorschau prüfen. Gibt kompakte Diagnosen statt HTML oder Ergebniszeilen zurück. Benötigt ein Benutzerkonto; Entwürfe benötigen Schreibzugriff. Speichert nichts und prüft nicht alle Markdown- oder Tabellenformeln.",
          input: {
            noteId: "Vorhandene Notiz-ID aus Lesevorgang, Suche oder Notizbaum.",
            markdown:
              "Vollständiger Markdown-Entwurf mit höchstens 200.000 Zeichen. Ohne Angabe wird die gespeicherte Notiz geprüft. Entwürfe benötigen Schreibzugriff und eine nicht gesperrte Notiz; nichts wird gespeichert.",
          },
        },
        "comment.list": {
          title: "Seitendiskussion auflisten",
          doneTitle: "Seitendiskussion aufgelistet",
          description:
            "Vollständige Markdown-Kommentare zu einer Notiz lesen, neueste zuerst. Seiten können wegen der Antwortgröße kürzer ausfallen; immer page.nextCursor folgen. Für die Auswahl zunächst comment.browse verwenden.",
          input: {
            noteId: "Notiz-ID aus Notizsuche, Notizbaum, Lesevorgang oder einem notebooks.note-Verweis.",
            cursor: "Undurchsichtiger Cursor der vorherigen Seite.",
            limit: "Maximale Anzahl zurückzugebender Kommentare.",
          },
        },
        "comment.read": {
          title: "Beitrag zur Seitendiskussion lesen",
          doneTitle: "Beitrag zur Seitendiskussion gelesen",
          description:
            "Einen von comment.list zurückgegebenen notebooks.comment-Verweis lesen und den Zugriff auf die zugehörige Notiz prüfen.",
          input: {
            id: "Kommentar-ID aus comment.list oder einem notebooks.comment-Verweis.",
          },
        },
        "note.links": {
          title: "Notiz-Links und Backlinks auflisten",
          doneTitle: "Notiz-Links und Backlinks aufgelistet",
          description:
            "Listen Sie eingehende oder ausgehende Links auf, nachdem eine Notiz bekannt ist. NoteId von einem notebooks.note ref abrufen; Unzugängliche Ziele werden weggelassen und zurückgegeben. Hinweis refs kann mit note.read geöffnet werden.",
          input: {
            noteId: "Hinweis ID, zurückgegeben durch Notizensuche/-baum/-lesevorgang oder ein notebooks.note ref.",
            direction: "Verknüpfungsrichtung relativ zur ausgewählten Notiz.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            limit: "Maximale Anzahl der zurückzugebenden Ergebnisse.",
          },
        },
        "note.rows": {
          title: "Zeilen einer Datenbank lesen",
          doneTitle: "Zeilen einer Datenbank gelesen",
          description:
            "Die Notizen unter einer Notiz auf jeder Ebene mit den Werten ihrer Eigenschaften lesen, wie ihre Datenbank sie als Tabelle zeigt. page.nextCursor für weitere Zeilen folgen. Einen Wert mit set-property von note.edit in der Notiz der Zeile ändern.",
          input: {
            noteId: "Notiz, deren Datenbank gelesen wird: Die Zeilen sind die Notizen unter ihr, auf jeder Ebene.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            limit: "Maximale Anzahl der zurückzugebenden Ergebnisse.",
          },
        },
        "note.read": {
          title: "Notiz lesen",
          doneTitle: "Notiz gelesen",
          description:
            "Eine Notiz als Markdown-Fenster mit Hashes, Tags und Blockübersicht lesen. contentComplete ist nur wahr, wenn die gesamte Quelle enthalten ist. nextContentOffset folgen und unveränderten contentHash prüfen. Niemals eine vollständige Notiz durch ein Teilfenster ersetzen; gezielte Änderungen mit ifContentHash bevorzugen.",
          input: {
            id: "Hinweis ID, zurückgegeben durch Notizensuch-/Baum-/Link-/Tag-Ergebnisse oder ein notebooks.note ref.",
            contentOffset: "Nullbasierter Zeichenoffset in die Markdown-Quelle.",
            contentLimit: "Maximale Anzahl zurückzugebender Markdown-Zeichen.",
          },
        },
        "note.search": {
          title: "Notizen durchsuchen",
          doneTitle: "Notizen durchsucht",
          description:
            "Direkter notizbuchübergreifender Eintrag zum Auffinden von Markdown-Notizen nach Titel oder Inhalt. Verwenden Sie zurückgegebenes notebooks.note refs mit note.read. Verwenden Sie note.tree, um ein bekanntes Notizbuch ohne Volltextsuche zu durchsuchen.",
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
            note: {
              title: "Notizen",
              description: "Nur Notizen anzeigen.",
            },
          },
        },
        "note.tree": {
          title: "Notizbaum auflisten",
          doneTitle: "Notizbaum aufgelistet",
          description:
            "Die Hierarchie eines Notizbuchs ohne Markdown lesen. Pro Antwort werden höchstens 100 Einträge geliefert, auch bei höherem limit. page.nextCursor für weitere Einträge folgen. Zum Auswählen einer Elternseite note.children bevorzugen; Notizen mit note.read öffnen.",
          input: {
            notebookId: "Notebook ID zurückgegeben durch Notebook-Suche/-Liste/-Lesen oder ein notebooks.notebook ref.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            limit: "Maximale Anzahl an zurückzugebenden Lightweight-Baumeinträgen.",
          },
        },
        "notebook.list": {
          title: "Notizbücher auflisten",
          doneTitle: "Notizbücher aufgelistet",
          description:
            "Normaler Eintrag für Arbeiten im Notebook-Bereich. Listen Sie zugängliche Notizbücher mit wirksamer Genehmigung auf. Verwenden Sie das zurückgegebene notebooks.notebook refs oder IDs mit notebook.read, note.tree, tag.list oder note.create.",
          input: {
            query: "Optionale Textsuche.",
            minimumPermission: "Für zurückgegebene Notebooks ist eine wirksame Mindestgenehmigung erforderlich.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            limit: "Maximale Anzahl der zurückzugebenden Ergebnisse.",
          },
        },
        "notebook.read": {
          title: "Notizbuch lesen",
          doneTitle: "Notizbuch gelesen",
          description:
            "Lesen Sie einen von notebook.list oder notebook.search zurückgegebenen notebooks.notebook ref, einschließlich der Homepage-Notiz ID.",
          input: {
            id: "Notebook ID, zurückgegeben durch Notebook-Suche/-Liste oder ein notebooks.notebook ref.",
          },
        },
        "notebook.search": {
          title: "Notizbücher durchsuchen",
          doneTitle: "Notizbücher durchsucht",
          description:
            "Finden Sie zugängliche Notizbücher anhand des Namens oder der Beschreibung, wenn kein Notizbuch bekannt ist. Verwenden Sie zurückgegebene notebooks.notebook refs mit notebook.read oder deren IDs mit note.tree und tag.list.",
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
            notebook: {
              title: "Notizbücher",
              description: "Nur Notizbücher anzeigen.",
            },
          },
        },
        "tag.list": {
          title: "Notizbuch-Tags auflisten",
          doneTitle: "Notizbuch-Tags aufgelistet",
          description:
            "Listen Sie Tags und Notizanzahlen in einem bekannten Notizbuch auf. Holen Sie sich die Notebook-ID von notebook.list oder notebook.search. Verwenden Sie einen zurückgegebenen Tag-Wert mit tag.notes.",
          input: {
            notebookId: "Notebook ID zurückgegeben durch Notebook-Suche/-Liste/-Lesen oder ein notebooks.notebook ref.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            limit: "Maximale Anzahl der zurückzugebenden Ergebnisse.",
          },
        },
        "template.list": {
          title: "Seitenvorlagen auflisten",
          doneTitle: "Seitenvorlagen aufgelistet",
          description:
            "Listen Sie die Seitenvorlagen eines bekannten Notizbuchs auf: zuerst die eigenen nach Namen, dann die eingebauten. Verwenden Sie eine zurückgegebene ID als templateId mit note.create.",
          input: {
            notebookId: "Notebook ID zurückgegeben durch Notebook-Suche/-Liste/-Lesen oder ein notebooks.notebook ref.",
          },
        },
        "tag.notes": {
          title: "Notizen nach Tags auflisten",
          doneTitle: "Notizen nach Tags aufgelistet",
          description:
            "Listen Sie Notizen mit einem Tag in einem bekannten Notizbuch auf. Holen Sie sich die Notebook-ID von notebook.list und das Tag von tag.list. Verwenden Sie das zurückgegebene notebooks.note refs mit note.read.",
          input: {
            notebookId: "Notebook ID zurückgegeben durch Notebook-Suche/-Liste/-Lesen oder ein notebooks.notebook ref.",
            tag: "Notebook-Tag ohne führendes Rautezeichen.",
            query: "Optionale Textsuche.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            limit: "Maximale Anzahl der zurückzugebenden Ergebnisse.",
          },
        },
      },
      actions: {
        "annotation.create": {
          title: "Textstelle kommentieren",
          description:
            "Einen Kommentar oder Änderungsvorschlag zu einer beschreibbaren Notiz hinzufügen. Wiederholte Zitate mit occurrence (ab 1), Kontext oder offsetHint unterscheiden. Idempotency-Key ist erforderlich.",
          input: {
            noteId: "Öffentliche notebooks.note-ID aus note.read, note.search oder dem Notizbuchbaum.",
            quote: "Exakt ausgewählte Markdown-Textstelle mit höchstens 2.000 UTF-16-Zeichen.",
            prefix: "Exakter angrenzender Markdown-Kontext davor, höchstens 32 UTF-16-Zeichen.",
            suffix: "Exakter angrenzender Markdown-Kontext danach, höchstens 32 UTF-16-Zeichen.",
            occurrence: "Welches exakte Vorkommen des Zitats im aktuellen Markdown der Notiz gemeint ist, ab 1.",
            offsetHint: "Optionaler UTF-16-Startversatz im Markdown der Notiz, ohne gespiegeltes Front Matter.",
            body: "Markdown-Kommentar mit höchstens 5.000 Zeichen; darf leer sein, wenn ein Vorschlag das Zitat ändert.",
            suggestion:
              "Optionaler Ersatztext für die Textstelle mit höchstens 2.000 Zeichen. Leer bedeutet Löschen, null bedeutet kein Vorschlag.",
          },
          sentences: {
            approval: "Kommentar hinzufügen",
            done: "Kommentar hinzugefügt",
            rejected: "Kommentar nicht hinzugefügt",
            notRun: "Kommentar nicht hinzugefügt",
          },
        },
        "annotation.reply": {
          title: "Auf einen Kommentar antworten",
          description:
            "Mit Schreibzugriff als Benutzer, Agent oder Dienstkonto auf fremde Kommentare antworten, mit Text und/oder Änderungsvorschlag. Agents dürfen eigene Vorschläge nur auf ausdrücklichen Wunsch übernehmen. Idempotency-Key ist erforderlich.",
          input: {
            noteId: "Öffentliche notebooks.note-ID aus note.read, note.search oder dem Notizbuchbaum.",
            annotationId: "Kommentar-ID aus annotation.list oder annotation.create.",
            body: "Markdown-Antwort mit höchstens 5.000 Zeichen; darf mit einem Ersatzvorschlag leer sein.",
            suggestion: "Ersatztext für die Textstelle des Threads; leer bedeutet Löschen, null bedeutet kein Vorschlag.",
          },
          sentences: {
            approval: "Auf einen Kommentar antworten",
            done: "Antwort hinzugefügt",
            rejected: "Antwort nicht hinzugefügt",
            notRun: "Antwort nicht hinzugefügt",
          },
        },
        "annotation.edit": {
          title: "Eigenen neuen Kommentar bearbeiten",
          description: "Eigenen Kommentar oder eigene Antwort innerhalb von zehn Minuten mit aktuellem Schreibzugriff bearbeiten.",
          input: {
            noteId: "Öffentliche notebooks.note-ID aus note.read, note.search oder dem Notizbuchbaum.",
            annotationId: "Kommentar-ID aus annotation.list oder annotation.create.",
            replyId: "Antwort-ID aus annotation.reply oder annotation.replies; weglassen, um den Hauptkommentar zu ändern.",
            body: "Neuer Text des Kommentars oder der Antwort mit höchstens 5.000 Zeichen.",
            suggestion:
              "Optionaler Ersatztext für die Textstelle mit höchstens 2.000 Zeichen. Leer bedeutet Löschen, null bedeutet kein Vorschlag.",
          },
          sentences: {
            approval: "Kommentar bearbeiten",
            done: "Kommentar bearbeitet",
            rejected: "Kommentar nicht bearbeitet",
            notRun: "Kommentar nicht bearbeitet",
          },
        },
        "annotation.delete": {
          title: "Eigenen neuen Kommentar löschen",
          description:
            "Eigenen Kommentar oder eigene Antwort innerhalb von zehn Minuten löschen. Kommentare mit Antworten können nicht gelöscht werden.",
          input: {
            noteId: "Öffentliche notebooks.note-ID aus note.read, note.search oder dem Notizbuchbaum.",
            annotationId: "Kommentar-ID aus annotation.list oder annotation.create.",
            replyId: "Antwort-ID aus annotation.reply oder annotation.replies; weglassen, um den Hauptkommentar zu ändern.",
          },
          sentences: {
            approval: "Kommentar löschen",
            done: "Kommentar gelöscht",
            rejected: "Kommentar nicht gelöscht",
            notRun: "Kommentar nicht gelöscht",
          },
        },
        "annotation.restore": {
          title: "Eigenen gelöschten Kommentar wiederherstellen",
          description: "Gelöschten Kommentar oder gelöschte Antwort innerhalb des ursprünglichen Zehn-Minuten-Fensters wiederherstellen.",
          input: {
            noteId: "Öffentliche notebooks.note-ID aus note.read, note.search oder dem Notizbuchbaum.",
            annotationId: "Kommentar-ID aus annotation.list oder annotation.create.",
            replyId: "Antwort-ID aus annotation.reply oder annotation.replies; weglassen, um den Hauptkommentar zu ändern.",
          },
          sentences: {
            approval: "Kommentar wiederherstellen",
            done: "Kommentar wiederhergestellt",
            rejected: "Kommentar nicht wiederhergestellt",
            notRun: "Kommentar nicht wiederhergestellt",
          },
        },
        "annotation.resolve": {
          title: "Kommentar erledigen oder wieder öffnen",
          description: "Jeder mit Schreibzugriff kann Kommentare erledigen oder wieder öffnen, auch in gesperrten Notizen.",
          input: {
            noteId: "Öffentliche notebooks.note-ID aus note.read, note.search oder dem Notizbuchbaum.",
            annotationId: "Kommentar-ID aus annotation.list oder annotation.create.",
            resolved: "true erledigt den Kommentar, false öffnet ihn wieder. Übernommene Vorschläge brauchen annotation.undo-accept.",
          },
          sentences: {
            approval: "Kommentarstatus ändern",
            done: "Kommentarstatus geändert",
            rejected: "Status nicht geändert",
            notRun: "Status nicht geändert",
          },
        },
        "annotation.reject": {
          title: "Vorschlag ablehnen oder wieder öffnen",
          description:
            "Mit Schreibzugriff den Hauptvorschlag oder eine Antwort über replyId ablehnen oder mit rejected false wieder öffnen. Text und Kommentarstatus bleiben gleich.",
          input: {
            noteId: "Öffentliche notebooks.note-ID aus note.read, note.search oder dem Notizbuchbaum.",
            annotationId: "Kommentar-ID aus annotation.list oder annotation.create.",
            replyId: "Antwort mit dem Vorschlag; für den Hauptvorschlag weglassen.",
            rejected: "true lehnt den Vorschlag ab, false öffnet einen abgelehnten Vorschlag wieder. Ändert nie den Notiztext.",
          },
          sentences: {
            approval: "Ablehnungsstatus des Vorschlags ändern",
            done: "Vorschlagsstatus geändert",
            rejected: "Vorschlagsstatus nicht geändert",
            notRun: "Vorschlagsstatus nicht geändert",
          },
        },
        "annotation.accept": {
          title: "Änderungsvorschlag übernehmen",
          description:
            "Den Hauptvorschlag oder mit replyId einen Antwortvorschlag übernehmen. Kommentar und Vorschlag müssen offen sein. Nur die verankerte Textstelle einer entsperrten Notiz ersetzen. Bei unklarem Ergebnis dieselbe operationId erneut verwenden.",
          input: {
            noteId: "Öffentliche notebooks.note-ID aus note.read, note.search oder dem Notizbuchbaum.",
            annotationId: "Kommentar-ID aus annotation.list oder annotation.create.",
            replyId: "Antwort mit dem zu übernehmenden Vorschlag; für den Hauptvorschlag weglassen.",
            operationId:
              "Stabile Vorgangs-UUID des Aufrufers. Erneut verwenden, um ein unklares Ergebnis von Übernehmen oder Rückgängig zu klären.",
            expectedText:
              "Erwartete aktuelle Textstelle; beim Übernehmen standardmäßig das Zitat, beim Rückgängigmachen der eingesetzte Text.",
          },
          sentences: {
            approval: "Änderungsvorschlag übernehmen",
            done: "Änderungsvorschlag übernommen",
            rejected: "Vorschlag nicht übernommen",
            notRun: "Vorschlag nicht übernommen",
          },
        },
        "annotation.undo-accept": {
          title: "Übernommenen Vorschlag rückgängig machen",
          description:
            "Nur unveränderten eingesetzten Text zurücksetzen. Benötigt Schreibzugriff und eine entsperrte Notiz. Dieselbe operationId bei Wiederholung verwenden.",
          input: {
            noteId: "Öffentliche notebooks.note-ID aus note.read, note.search oder dem Notizbuchbaum.",
            annotationId: "Kommentar-ID aus annotation.list oder annotation.create.",
            operationId:
              "Stabile Vorgangs-UUID des Aufrufers. Erneut verwenden, um ein unklares Ergebnis von Übernehmen oder Rückgängig zu klären.",
            expectedText:
              "Erwartete aktuelle Textstelle; beim Übernehmen standardmäßig das Zitat, beim Rückgängigmachen der eingesetzte Text.",
          },
          sentences: {
            approval: "Änderungsvorschlag rückgängig machen",
            done: "Änderungsvorschlag rückgängig gemacht",
            rejected: "Vorschlag nicht rückgängig gemacht",
            notRun: "Vorschlag nicht rückgängig gemacht",
          },
        },
        "comment.update": {
          title: "Beitrag zur Seitendiskussion bearbeiten",
          description:
            "Eigenen Kommentar innerhalb von zehn Minuten nach dem Erstellen ersetzen. Benötigt Schreibzugriff auf das Notizbuch.",
          input: {
            commentId: "Eigene Kommentar-ID aus comment.list oder comment.read; zehn Minuten nach dem Erstellen bearbeitbar.",
            content: "Neuer Markdown-Kommentar mit höchstens 5.000 Zeichen.",
          },
        },
        "comment.delete": {
          title: "Beitrag zur Seitendiskussion löschen",
          description:
            "Eigenen Kommentar innerhalb von zehn Minuten nach dem Erstellen löschen. Benötigt Schreibzugriff auf das Notizbuch.",
          input: { commentId: "Eigene Kommentar-ID aus comment.list oder comment.read; zehn Minuten nach dem Erstellen löschbar." },
        },
        "comment.create": {
          title: "Beitrag zur Seitendiskussion hinzufügen",
          description: "Als aktueller Benutzer Markdown-Diskussionskontext zu einer beschreibbaren Notiz hinzufügen.",
          input: {
            noteId: "Beschreibbare Notiz-ID aus Notizsuche, Notizbaum, Lesevorgang oder einem notebooks.note-Verweis.",
            content: "Markdown-Kommentar mit höchstens 5.000 Zeichen.",
          },
        },
        "note.create": {
          title: "Notiz erstellen",
          description:
            "Erstellen Sie eine Markdown-Notiz in einem explizit ausgewählten beschreibbaren Notizbuch, aus Inhalt oder aus einer templateId von template.list.",
          input: {
            parentId: "Optionale Elternnotiz ID im selben Notizbuch.",
            position:
              "Optionale 0-basierte Position; Einordnen nummeriert alle Notizen der Ebene in der gewählten manuellen Reihenfolge. Ohne Position folgt die Notiz dem Ordnungsmodus der Ebene.",
            content: "Ursprüngliche Markdown-Quelle; Ein Titel wird vom Notizbuch abgeleitet oder generiert.",
            templateId:
              "Statt content mit dieser Seitenvorlage von template.list beginnen; {{date}} und {{author}} werden für den Aufrufer eingesetzt.",
          },
        },
        "note.edit": {
          title: "Notiz bearbeiten",
          description: "Wenden Sie konfliktbewusste strukturelle Markdown-Änderungen über den kollaborativen Notizdienst an.",
          input: {
            noteId: "Stabiler beschreibbarer Notizzettel ID.",
            operations: "Entweder ein kompletter Set-Content-Ersatz oder bis zu 20 geordnete strukturelle Markdown-Bearbeitungen.",
            ifUpdatedAt: "Ablehnen, wenn sich der Zeitstempel der Notiz geändert hat.",
            ifContentHash: "Ablehnen, wenn sich der komplette Markdown-Hash geändert hat.",
            ifBlockHash: "Ablehnen, wenn sich der ausgewählte benannte Block geändert hat.",
            blockLimit:
              "Höchstzahl zurückgegebener Blockbeschreibungen (Standard 500). Null liefert eine kompakte Bestätigung; Hashes bleiben enthalten.",
          },
        },
        "note.move": {
          title: "Notiz verschieben",
          description:
            "Eine Notiz unter eine andere übergeordnete Notiz verschieben und/oder unter ihren Geschwistern einordnen. Einordnen stellt die Ebene auf eine manuelle Reihenfolge um, der Seitenleiste und Buch folgen.",
          input: {
            noteId: "Stabiler beschreibbarer Notizzettel ID.",
            parentId:
              "Optionale ID der neuen übergeordneten Notiz im selben Notizbuch oder null für die oberste Ebene. Ohne Angabe bleibt die übergeordnete Notiz erhalten; bei before/after gilt die Ebene der Ankernotiz.",
            position:
              "Optionale 0-basierte Position: 0 ist die erste, ein Wert ab der Anzahl der Geschwister die letzte. Einordnen nummeriert alle Notizen der Ebene in der gewählten manuellen Reihenfolge, der Seitenleiste und Buch folgen. Ohne Platzierung bleibt der Ordnungsmodus erhalten.",
            before:
              "Direkt vor dieser Notiz im selben Notizbuch einordnen. Bei parentId muss die Ankernotiz zu dieser Ebene gehören. Stellt die Ebene auf manuelle Reihenfolge um.",
            after:
              "Direkt nach dieser Notiz im selben Notizbuch einordnen. Bei parentId muss die Ankernotiz zu dieser Ebene gehören. Stellt die Ebene auf manuelle Reihenfolge um.",
          },
        },
      },
    },
  },
};
