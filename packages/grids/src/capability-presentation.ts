import type { CapabilityPresentationCatalog } from "@k2b/cloud/contracts";

export const gridsCapabilityPresentation: CapabilityPresentationCatalog = {
  baseLocale: "en",
  translations: {
    de: {
      events: {
        "v2_record.saved": { title: "Datensatz gespeichert", description: "Ein Datensatz wurde in einer Base angelegt oder geändert." },
      },
      types: {
        document: { title: "Grids-Dokument", description: "Ein gespeichertes unveränderliches Dokument mit Artefakt-Metadaten." },
        "workflow-run": { title: "Grids-Workflow-Lauf", description: "Status einer angenommenen Workflow-Ausführung." },
        base: {
          title: "Grids-Base",
          description: "Ein Grids-Arbeitsbereich mit Berechtigungsbereich.",
        },
        record: {
          title: "Grids-Datensatz",
          description: "Ein stabiler Datensatz in einer Grids-Tabelle.",
        },
        table: {
          title: "Grids-Tabelle",
          description: "Eine lesbare gespeicherte oder kombinierte Tabelle in einer Base.",
        },
        v2_base: {
          title: "Grids-Base",
          codeAccount: { name: "Code einer Grids-Base", description: "Dienstkonto einer Grids-Base" },
          description: "Eine Grids-v2-Base mit ihren Tabellen, solange v2 neben dem alten Grids entsteht.",
        },
        view: {
          title: "Grids-Ansicht",
          description: "Eine gespeicherte GQL-Datenansicht mit Berechtigungsbereich.",
        },
      },
      queries: {
        "code.owner.lookup": {
          title: "Verwalteten Code-Ort finden",
          description:
            "Eine Base anhand ihrer genauen ID oder ihres genauen Namens ohne Beachtung der Groß- und Kleinschreibung mit Verwaltungsrecht finden.",
          input: { reference: "Genaue Base-ID oder genauer Base-Name." },
        },
        "code.owner.read": {
          title: "Verwaltete Code-Orte lesen",
          description: "Aktuelle Namen genau benannter Code-Orte mit Verwaltungsrecht lesen.",
          input: {
            owners: "Genau benannte Code-Orte dieser Anwendung; höchstens 50.",
            "owners[].type": "Qualifizierter Ressourcentyp des Code-Orts.",
            "owners[].id": "Stabile öffentliche ID des Code-Orts.",
          },
        },
        "base.containers": {
          title: "Diskussionsbereiche auflisten",
          description: "Lesbare Grids-Bases seitenweise auflisten.",
          input: {
            query: "Optionaler Suchtext für den Namen der Base.",
            cursor: "Undurchsichtiger Cursor der vorherigen Seite.",
            limit: "Maximale Anzahl der zurückgegebenen Bases.",
          },
        },
        "base.managers": {
          title: "Verwaltende ermitteln",
          description: "Eine begrenzte Seite von Personen mit aktuellen Verwaltungsrechten ermitteln.",
          input: {
            id: "Öffentliche ID des Eintrags.",
            afterId: "Letzte Benutzer-UUID der vorherigen Seite.",
            userId: "Nur die Verwaltungsrechte dieser Person prüfen.",
            limit: "Höchstens so viele Verwaltende zurückgeben; Maximum 50.",
          },
        },
        "record.finalization.read": {
          title: "Abschlussbereitschaft lesen",
          description: "Aktuelle Pflichtfelder, Vier-Augen-Anfrage und Regelrevision vor dem Abschließen eines Datensatzes lesen.",
          input: {
            recordId: "Öffentliche ID des Datensatzes in dieser Tabelle.",
          },
        },
        "document.templates": {
          title: "Dokumentvorlagen finden",
          description:
            "Vorlagen einer Tabelle aus gql.context finden. Aktivierte Vorlagen mit document.create verwenden oder gespeicherte Dokumente mit document.list lesen.",
          input: {
            tableId: "Öffentliche Tabellen-ID aus gql.context.",
            offset: "Position der nächsten Seite aus der vorherigen Antwort.",
            limit: "Maximale Anzahl von Vorlagen pro Seite.",
          },
        },
        "document.list": {
          title: "Gespeicherte Dokumente finden",
          description:
            "Eine begrenzte Dokumentseite einer Vorlage aus document.templates lesen. Dokumentreferenzen mit document.read öffnen; es wird kein neues Dokument erzeugt.",
          input: {
            templateId: "Öffentliche Vorlagen-ID aus document.templates.",
            cursor: "Cursor aus der vorherigen Dokumentseite.",
            limit: "Maximale Anzahl von Dokumenten pro Seite.",
          },
        },
        "document.read": {
          title: "Gespeichertes Dokument lesen",
          description:
            "Metadaten und Prüfsummen einer Dokumentreferenz lesen. Der authentifizierte Download liefert gespeicherte PDF-Bytes, keine neue Darstellung.",
          input: {
            id: "Öffentliche ID des gespeicherten Dokuments.",
          },
        },
        "document.content.read": {
          title: "Dokumentinhalt lesen",
          description:
            "Ein gespeichertes unveränderliches Artefakt als authentifizierten Binärstream lesen. Erstellt oder versendet kein Dokument und extrahiert keinen Text.",
          input: {
            id: "Öffentliche Dokument-ID aus document.list/read/create.",
            artifactKey: "Artefakt-Schlüssel aus document.read; standardmäßig das primäre Artefakt.",
          },
        },
        "workflow.record-actions": {
          title: "Record-Aktionen finden",
          description:
            "Ausführbare Record-Aktionen einer Base aus base.list finden. Auch bei leeren gefilterten Seiten nextOffset folgen. Tabelle und Revision anschließend mit workflow.record-action verwenden.",
          input: {
            baseId: "Öffentliche Base-ID aus base.list.",
            offset: "Position der nächsten Seite aus der vorherigen Antwort; auch leeren Seiten folgen.",
            limit: "Maximale Anzahl von Record-Aktionen pro Seite.",
          },
        },
        "workflow.run.read": {
          title: "Workflow-Status lesen",
          description:
            "Status einer Laufreferenz aus workflow.record-action lesen. Benötigt Lesezugriff auf die Base; interne Eingaben, Ergebnisse und Ereignisse werden nicht ausgegeben.",
          input: {
            id: "Öffentliche ID der angenommenen Workflow-Ausführung.",
          },
        },
        "base.list": {
          title: "Liste der Grids-Bases",
          description:
            "Normaler Eintrag für Grids-Arbeiten mit Base-Bereich. Listen Sie zugängliche Bases auf und verwenden Sie zurückgegebenes grids.base refs oder IDs mit base.read, gql.context, gql.preview, gql.execute oder gql.view.execute.",
          input: {
            query: "Optionaler Base-Name, Beschreibung oder Kurz-ID-Suche.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            limit: "Maximale Anzahl der zurückzugebenden Artikel.",
          },
        },
        "base.readable": {
          title: "Leser für Base prüfen",
          description: "Prüfen, welche aktuellen Konten diese Ressource lesen dürfen; ohne Inhaltszugriff.",
          input: {
            id: "Öffentliche ID der Ressource.",
            container: "Erwarteter aktueller Ort; nur bei Typen mit Ort.",
            "container.type": "Typ des erwarteten Orts.",
            "container.id": "Öffentliche ID des erwarteten Orts.",
            principals: "Konkrete Konten, deren Leserecht geprüft wird; höchstens 500.",
          },
        },
        "v2_base.readable": {
          title: "Leser für Grids-v2-Base prüfen",
          description: "Prüfen, welche aktuellen Konten diese Ressource lesen dürfen; ohne Inhaltszugriff.",
          input: {
            id: "Öffentliche ID der Ressource.",
            container: "Erwarteter aktueller Ort; nur bei Typen mit Ort.",
            "container.type": "Typ des erwarteten Orts.",
            "container.id": "Öffentliche ID des erwarteten Orts.",
            principals: "Konkrete Konten, deren Leserecht geprüft wird; höchstens 500.",
          },
        },
        "v2.base.read": {
          title: "Grids-v2-Base lesen",
          description: "Einen grids.v2_base ref lesen: Name und eigene Berechtigung.",
          input: { id: "ID der Base." },
        },
        "v2.records.list": {
          title: "Grids-v2-Datensätze auflisten",
          description:
            "Eine Seite der Datensätze einer Grids-v2-Tabelle mit allen Feldern lesen, die neuesten zuerst, sofern nicht sortiert; höchstens 50 je Aufruf. matching zählt alle Datensätze, die die Suche findet: mit offset weiterlesen.",
          input: {
            table: "Name der Tabelle in der Base, wie ihre Adresse ihn hat.",
            filters: "Höchstens 20 Feldfilter vor dem Zählen und Blättern anwenden, wie in den Grids-Datensatzseiten.",
            "filters[].field": "Name des Felds in der Tabelle.",
            "filters[].in": "Einer dieser Werte muss übereinstimmen; null findet ein leeres Feld.",
            "filters[].contains": "Gesuchter Text, ohne Beachtung der Groß- und Kleinschreibung.",
            "filters[].min": "Untere Grenze einschließlich dieses Werts.",
            "filters[].max": "Obere Grenze einschließlich dieses Werts.",
            search: "In den durchsuchbaren Feldern der Tabelle suchen.",
            sort: "Reihenfolge der Datensätze; ohne sie die neuesten zuerst.",
            "sort.field": "Name des Felds, nach dem sortiert wird.",
            "sort.direction": "asc aufsteigend, desc absteigend.",
            limit: "Datensätze auf dieser Seite, 1 bis 50.",
            offset: "Zu überspringende Datensätze: offset der vorigen Seite plus ihre Zeilen.",
          },
        },
        "v2.record.read": {
          title: "Grids-v2-Datensatz lesen",
          description:
            "Einen Datensatz einer Grids-v2-Tabelle mit allen Feldern lesen, mit seiner Revision für eine Änderung und den Namen der Personen, die er nennt.",
          input: { table: "Name der Tabelle in der Base, wie ihre Adresse ihn hat.", record: "ID des Datensatzes." },
        },
        "v2.record.next-number": {
          title: "Nächste Grids-v2-Nummer ansehen",
          description:
            "Die Nummer lesen, die das nächste Finalisieren der Tabelle vergibt, ohne sie zu reservieren; als expectNumber an v2.record.finalize übergeben. Braucht Schreibrecht.",
          input: { table: "Name der Tabelle in der Base, wie ihre Adresse ihn hat." },
        },
        "v2_base.managers": {
          title: "Verwaltende ermitteln",
          description: "Eine begrenzte Seite von Personen mit aktuellen Verwaltungsrechten ermitteln.",
          input: {
            id: "ID der Base.",
            afterId: "Letzte Personen-UUID der vorherigen Seite; sortiert nach UUID.",
            userId: "Nur diese Person unmittelbar vor der Zustellung erneut prüfen.",
            limit: "Höchstzahl verwaltender Personen auf dieser Seite.",
          },
        },
        "base.read": {
          title: "Die Grids-Base lesen",
          description: "Lesen Sie einen von base.list oder base.search zurückgegebenen grids.base ref.",
          input: {
            id: "Stabile öffentliche Base ID.",
          },
        },
        "base.search": {
          title: "Grids-Bases suchen",
          description:
            "Suchen Sie eine zugängliche Grids-Base anhand des Namens, der Beschreibung oder der Kurzform ID, wenn der ID unbekannt ist. Verwenden Sie zurückgegebene grids.base refs mit base.read oder deren IDs mit gql.context- und GQL-Abfragen.",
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
            grid: {
              title: "Grids",
              description: "Nur Grids-Sockel anzeigen.",
            },
          },
        },
        "gql.context": {
          title: "Grids-Abfragekontext laden",
          description:
            "Lade das relevante Schema für eine konkrete Aufgabe. Bei unbekannter Quelle zuerst tables, sonst fields mit tableId. options benötigt tableId und fieldId. Unbenutzte IDs weglassen, keine leeren Strings senden. includeWriteContext nur vor Datensatzänderungen verwenden.",
          input: {
            kind: "Katalogabschnitt: Tabellen, Ansichten, Felder oder genaue Auswahloption IDs.",
            tableId: "Öffentlicher Tisch ID; Erforderlich für Felder und Optionen, optional für Ansichten.",
            fieldId: "Öffentliches Auswahlfeld ID; erforderlich, wenn Art Optionen ist.",
            includeWriteContext:
              "Nur bei fields: Schreibrechte, Pflichtfelder und Audit-Anforderungen vor einer Datensatzänderung mitladen. Für Abfragen weglassen.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            limit: "Maximale Anzahl der zurückzugebenden Artikel.",
          },
        },
        "gql.execute": {
          title: "Grids GQL ausführen",
          description:
            "Führen Sie das erlaubnissichere GQL nach gql.context und normalerweise nach gql.preview aus. Wählen Sie nur benötigte Felder aus; zurückgegebenes grids.record refs kann mit record.read geöffnet werden, und nextCursor setzt bytebegrenzte Seiten fort.",
          input: {
            showTableToUser: "Ergebnis als interaktive Tabelle für den Benutzer anzeigen.",
            parameters:
              "Werte für @params.name: Skalare, exakte {decimal: string}-Werte oder flache Listen. Kein Authentifizierungs- oder Seitenkontext; parametrisierte Ergebnisse enthalten keinen Editor-Link.",
            query: "Grids Query Auszuführende Sprachquelle.",
            currentTableId: "Optionale öffentliche Tabelle ID, die verwendet wird, wenn die Quelle eine explizite from-Klausel weglässt.",
            currentSource: "Optionale aktuelle Tabellen- oder Ansichtsquelle, die verwendet wird, wenn GQL weglässt.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            pageSize: "Maximale Anzahl an Zeilen, die auf dieser Cursorseite zurückgegeben werden sollen.",
            limit: "Optionale logische Ergebnisobergrenze über Cursorseiten hinweg.",
          },
        },
        "gql.preview": {
          title: "Vorschau Grids GQL",
          description:
            "Validieren Sie das berechtigungssichere GQL, nachdem IDs mit gql.context geladen wurde. Gibt eine kleine Probe oder umsetzbare Diagnose ohne Mutation zurück; Übergeben Sie gültiges GQL unverändert an gql.execute.",
          input: {
            showTableToUser: "Ergebnis als interaktive Tabelle für den Benutzer anzeigen.",
            parameters:
              "Werte für @params.name: Skalare, exakte {decimal: string}-Werte oder flache Listen. Kein Authentifizierungs- oder Seitenkontext; parametrisierte Ergebnisse enthalten keinen Editor-Link.",
            query: "Grids Query Auszuführende Sprachquelle.",
            currentTableId: "Optionale öffentliche Tabelle ID, die verwendet wird, wenn die Quelle eine explizite from-Klausel weglässt.",
            currentSource: "Optionale aktuelle Tabellen- oder Ansichtsquelle, die verwendet wird, wenn GQL weglässt.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
            pageSize: "Maximale Anzahl zurückzugebender Vorschauzeilen.",
          },
        },
        "gql.view.execute": {
          title: "Gespeicherte Grids-Ansicht ausführen",
          description:
            "Führen Sie die genaue gespeicherte Abfrage im Base-Ziel für eine Ansichts-ID aus, die von gql.context-Typansichten zurückgegeben wird. Dies ist der direkte Pfad zur gespeicherten Ansicht. Verwenden Sie gql.execute für Ad-hoc-GQL und nextCursor für weitere Seiten.",
          input: {
            showTableToUser: "Ergebnis als interaktive Tabelle für den Benutzer anzeigen.",
            viewId: "Öffentliche gespeicherte Ansicht ID, deren genau gespeicherter GQL ausgeführt werden soll.",
            pageSize: "Maximale Anzahl an Zeilen, die auf dieser Cursorseite zurückgegeben werden sollen.",
            cursor: "Undurchsichtiger Cursor, der von der vorherigen Seite zurückgegeben wurde.",
          },
        },
        "record.read": {
          title: "Den Grids-Datensatz lesen",
          description:
            "Lesen Sie einen von gql.execute, gql.preview oder einem Datensatz Action zurückgegebenen grids.record ref. Gibt Metadaten, den Finalisierungsstatus und die aktuelle Version für record.update zurück; Verwenden Sie gezielt gql.execute, um Feldwerte zu lesen.",
          input: {
            id: "Stabile öffentliche Live-Aufnahme ID.",
          },
        },
        "table.read": {
          title: "Die Tabelle Grids lesen",
          description:
            "Lesen Sie eine von gql.context-Typtabellen zurückgegebene grids.table ref, einschließlich des Base-Kontexts und der effektiven Berechtigung.",
          input: {
            id: "Stabiler öffentlicher Tisch ID.",
          },
        },
        "view.read": {
          title: "Die Grids-Ansicht lesen",
          description:
            "Lesen Sie einen von gql.context zurückgegebenen grids.view ref-Typ. Führen Sie es mit gql.view.execute und demselben Base-Ziel aus.",
          input: {
            id: "Stabile öffentliche Ansicht ID.",
          },
        },
      },
      actions: {
        "v2.record.create": {
          title: "Grids-v2-Datensatz anlegen",
          description:
            "Einen Datensatz in einer Grids-v2-Tabelle mit Werten nach Feldnamen anlegen; die Regeln der Tabelle prüfen sie. Gibt ID und Revision zurück. Den Idempotenzschlüssel nur wiederverwenden, um dieselbe Anlage zu wiederholen.",
          input: {
            table: "Name der Tabelle in der Base, wie ihre Adresse ihn hat.",
            values: "Feldwerte nach Feldnamen; nur die genannten Felder ändern sich. Die Regeln der Tabelle prüfen sie.",
          },
        },
        "v2.record.update": {
          title: "Grids-v2-Datensatz ändern",
          description:
            "Die genannten Felder eines Datensatzes bei der Revision aus v2.record.read ändern; ein seitdem geänderter Datensatz wird abgelehnt (RECORD_CHANGED): neu lesen. Ein finalisierter Datensatz ändert sich nicht mehr.",
          input: {
            table: "Name der Tabelle in der Base, wie ihre Adresse ihn hat.",
            record: "ID des Datensatzes.",
            revision:
              "Revision des Datensatzes, von der die Änderung ausgeht, aus v2.record.read; ein seitdem geänderter Datensatz wird abgelehnt.",
            values: "Feldwerte nach Feldnamen; nur die genannten Felder ändern sich. Die Regeln der Tabelle prüfen sie.",
          },
        },
        "v2.file.upload": {
          title: "Datei in eine Grids-v2-Base hochladen",
          description:
            "Eine FileRef für das Dateifeld einer Tabelle hochladen. Gibt eine Dateireferenz zum Anlegen, Ändern oder Finalisieren eines Datensatzes zurück; ändert selbst keinen Datensatz. Braucht Schreibrecht. Bei unterbrochener Antwort denselben Idempotenzschlüssel verwenden und den Stream-Status prüfen. Die Dateigröße der Installation gilt.",
          input: {
            table: "Name der Tabelle in der Base, wie ihre Adresse ihn hat.",
            field: "Name des Dateifelds in dieser Tabelle.",
            file: "Metadaten der hochzuladenden Datei; anschließend ihre Bytes über den vorbereiteten Stream senden.",
            "file.name": "Dateiname einschließlich Dateiendung.",
            "file.mediaType": "MIME-Typ der Datei.",
            "file.size": "Exakte Dateigröße in Bytes; die Dateigrößengrenze der Installation gilt.",
          },
        },
        "v2.record.finalize": {
          title: "Grids-v2-Datensatz finalisieren",
          description:
            "Einen Entwurf bei seiner Revision finalisieren: Er erhält die nächste Nummer der Tabelle und wird endgültig gesperrt; eine Korrektur ist danach ein Storno. expectNumber aus v2.record.next-number übergeben. Fragt immer nach.",
          input: {
            table: "Name der Tabelle in der Base, wie ihre Adresse ihn hat.",
            record: "ID des Datensatzes.",
            revision:
              "Revision des Datensatzes, von der die Änderung ausgeht, aus v2.record.read; ein seitdem geänderter Datensatz wird abgelehnt.",
            values: "Feldwerte, die sich im selben Schritt ändern; das Finalisieren prüft sie mit dem Rest.",
            expectNumber: "Die Nummer aus v2.record.next-number; abgelehnt, wenn der Datensatz eine andere erhielte.",
          },
        },
        "record.atomic": {
          title: "Datensätze atomar ändern",
          description:
            "Bis zu 50 Datensätze nach aktuellen Bedingungen in einer Transaktion erstellen oder ändern; höchstens 100 gesperrte Datensätze. Bei einem Fehler wird alles zurückgerollt.",
          input: {
            locks: "Vor den Prüfungen gesperrte Koordinationsdatensätze; insgesamt höchstens 100 verschiedene Sperren.",
            "locks[].tableId": "Öffentliche Tabellen-ID des gesperrten Datensatzes.",
            "locks[].recordId": "Öffentliche ID des gesperrten Datensatzes.",
            checks: "Aktuelle Bedingungen, die nach allen Sperren erfüllt sein müssen.",
            changes: "Bis zu 50 geordnete Erstellungs- oder Änderungsaufträge; bei einem Fehler wird alles zurückgerollt.",
          },
        },
        "record.close": {
          title: "Datensatz abschließen",
          description:
            "Nach der direkten Abschlussregel abschließen oder eine Vier-Augen-Anfrage erstellen. Benötigt aktuelle Datensatzversion und Regelrevision; fragt immer nach.",
          input: {
            recordId: "Öffentliche ID des abzuschließenden Datensatzes.",
            ifVersion: "Aktuelle Datensatzversion; Änderungen führen zur Ablehnung.",
            expectedPolicyRevision: "Regelrevision aus record.finalization.read.",
            approvalRequestId: "Vorhandene Vier-Augen-Anfrage; nur eine unabhängige berechtigte Person kann freigeben.",
          },
        },
        "record.finalize": {
          title: "Datensatz finalisieren",
          description: "Einen versionsgeprüften Datensatz nach den bestehenden Vier-Augen-Regeln finalisieren. Fragt immer nach.",
          input: {
            recordId: "Öffentliche ID des abzuschließenden Datensatzes.",
            ifVersion: "Aktuelle Datensatzversion; Änderungen führen zur Ablehnung.",
            expectedPolicyRevision: "Regelrevision aus record.finalization.read.",
            approvalRequestId: "Vorhandene Vier-Augen-Anfrage; nur eine unabhängige berechtigte Person kann freigeben.",
          },
        },
        "record.correction-draft": {
          title: "Korrekturentwurf erstellen",
          description:
            "Einen bearbeitbaren Korrektur- oder Stornoentwurf mit Verknüpfung zum abgeschlossenen Original erstellen. Das Original bleibt unverändert.",
          input: {
            recordId: "Öffentliche ID des abgeschlossenen Originals.",
            ifVersion: "Aktuelle Version des Originals.",
            typeFieldId: "Öffentliche ID des Auswahlfeldes für Korrektur oder Storno.",
            typeValue: "Vorhandene Options-ID für Korrektur oder Storno.",
            originalFieldId: "Öffentliche ID der einfachen Selbstverknüpfung zum Original.",
            values: "Explizite Entwurfswerte; Typ und Originalverknüpfung können nicht überschrieben werden.",
          },
        },
        "document.capture": {
          title: "Dokumentdaten festhalten",
          description:
            "Ein vollständiges berechtigungsgeprüftes GQL-Ergebnis unabhängig von Workflows unveränderlich speichern. Abgeschnittene Ergebnisse werden abgelehnt.",
          input: {
            query: "GQL-Abfrage für die vollständige unveränderliche Datenaufnahme.",
          },
        },
        "document.issue": {
          title: "Dokument ausgeben",
          description:
            "PDF, CSV, JSON, XML oder ZIP aus festgehaltenen Daten ausgeben. DATEV und SEPA benötigen Quellversionen und eine separate Bestätigung der genauen Vorschau; fragt immer nach.",
          input: {
            data: "Unveränderliche Datenaufnahme aus document.capture.",
            "data.id": "Öffentliche ID der gespeicherten Datenaufnahme.",
            "data.sha256": "SHA-256-Prüfsumme der Datenaufnahme.",
            "data.rowCount": "Vollständige Anzahl der aufgenommenen Zeilen.",
            "data.capturedAt": "Zeitpunkt der Datenaufnahme.",
            output: "Ausgabeformat und festgelegte Version: PDF, CSV, JSON, XML, ZIP, DATEV oder SEPA.",
            sourceVersions: "Aktuelle Quelldatensatzversionen; für Finanzexporte erforderlich.",
            filename: "Optionaler Dateiname der Ausgabe.",
            tags: "Bis zu 20 Dokument-Tags.",
          },
        },
        "document.confirm": {
          title: "Finanzdokument bestätigen",
          description:
            "Die genaue DATEV- oder SEPA-Vorschau als ursprünglicher Auftraggeber bestätigen und die Ausgabe nach erneuter Berechtigungs- und Versionsprüfung abschließen. Übermittelt keine Bankzahlung; fragt immer nach.",
          input: {
            receiptId: "Öffentliche ID des offenen Belegs aus document.issue.",
            sha256: "Genaue Bestätigungsprüfsumme der geprüften Vorschau.",
          },
        },
        "view.create": {
          title: "Abfrage als Grids-Ansicht speichern",
          description:
            "Eine geprüfte GQL-Abfrage als persönliche oder geteilte Ansicht speichern. Erfordert Base-Adminrechte und Bestätigung. Ändert keine Tabellen oder Datensätze. Bei ungewissem Ergebnis zuerst vorhandene Ansichten prüfen, nicht blind wiederholen.",
          input: {
            query: "Geprüfte GQL-Abfrage für die gespeicherte Ansicht.",
            currentSource: "Tabellen- oder Ansichtsquelle für eine Abfrage ohne from-Klausel.",
            name: "Name der neuen gespeicherten Ansicht.",
            shared: "Mit Lesern der Base teilen; sonst persönlich speichern. Beides erfordert Verwaltungsrechte für die Base.",
          },
        },
        "document.create": {
          title: "Unveränderliches Dokument ausstellen",
          description:
            "Ein Dokument aus einer Vorlage und einem Record ausstellen. Eine vergebene Nummer bleibt dauerhaft. Jede Ausstellung einzeln bestätigen; denselben Idempotenzschlüssel nur für Wiederholungen desselben Auftrags verwenden. Keine Konformitätsgarantie oder externe Zustellung.",
          input: {
            templateId: "Öffentliche ID der auszustellenden Dokumentvorlage.",
            recordId: "Öffentliche ID des Quelldatensatzes.",
          },
        },
        "workflow.record-action": {
          title: "Record-Workflow ausführen",
          description:
            "Mit der gefundenen Revision einen verknüpften Korrektur- oder Storno-Entwurf zu einem abgeschlossenen Original anlegen. Das Original bleibt unverändert; keine Ausstellung oder Zustellung. Immer ausdrücklich bestätigen; keine beliebigen Workflow-Quellen oder zusätzlichen Eingaben.",
          input: {
            launcherId: "Öffentliche ID der gefundenen Record-Aktion.",
            recordId: "Öffentliche ID des Quelldatensatzes.",
            expectedRevision: "Revision aus workflow.record-actions; bei Konflikten erneut laden und prüfen.",
          },
        },
        "record.create": {
          title: "Einen Grids-Datensatz erstellen",
          description:
            "Lade zuerst gql.context mit kind fields und includeWriteContext true. Erstelle dann einen Datensatz mit öffentlichen IDs beschreibbarer Felder als Schlüssel. Auswahlwerte verwenden Options-IDs. Gibt begrenzte Metadaten zurück; Feldwerte mit gezieltem GQL lesen. Verwende den Idempotenzschlüssel nur, um dieselbe Erstellung zu wiederholen.",
          input: {
            values: "Öffentliches Feld IDs, das explizit bereitgestellten Werten zugeordnet ist.",
          },
        },
        "record.update": {
          title: "Den Grids-Eintrag aktualisieren",
          description:
            "Lade gql.context mit kind fields und includeWriteContext true für Wert- und Audit-Anforderungen, danach record.read für ifVersion. Nur übergebene Felder werden geändert; veraltete Versionen werden abgelehnt. Gibt begrenzte Metadaten zurück; Feldwerte mit gezieltem GQL lesen.",
          input: {
            recordId: "Stabile öffentliche Live-Aufnahme ID zum Aktualisieren.",
            values: "Öffentliches Feld IDs, das explizit bereitgestellten Ersatzwerten zugeordnet ist.",
            ifVersion: "Von record.read zurückgegebene Datensatzversion; veraltete Versionen werden abgelehnt.",
            audit: "Antworten, die für die Tabellenüberwachungsrichtlinie erforderlich sind, sofern sie konfiguriert ist.",
            "audit.answers": "Prüffrage UUIDs ihren Antworten zugeordnet.",
          },
        },
        "record.upsert-external": {
          title: "Externen Grids-Datensatz hochladen",
          description:
            "Lade zuerst gql.context mit kind fields und includeWriteContext true. Ordne provider + providerAccount + resourceKind + externalId wiederholungssicher einem Datensatz zu. Der erste Aufruf erstellt ihn; spätere Änderungen benötigen ifVersion und ändern nur übergebene Felder.",
          input: {
            externalRef: "Groß- und Kleinschreibung beachtete dauerhafte Identität des Quelldatensatzes außerhalb von Grids.",
            "externalRef.provider": "Externer System- oder Connectorname.",
            "externalRef.providerAccount": "Stabiles Anbieterkonto oder Mieteridentität.",
            "externalRef.resourceKind": "Art der externen Ressource.",
            "externalRef.externalId": "Stabile ID innerhalb des externen Systems.",
            values: "Öffentliches Feld IDs, das explizit bereitgestellten Werten zugeordnet ist.",
            ifVersion: "Erforderliche aktuelle Datensatzversion, wenn die externe Identität bereits vorhanden ist.",
            audit: "Antworten, die von der Tabellenüberwachungsrichtlinie für eine vorhandene Datensatzaktualisierung gefordert werden.",
            "audit.answers": "Prüffrage UUIDs ihren Antworten zugeordnet.",
          },
        },
      },
    },
  },
};
